import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const clientSource = fs.readFileSync(path.join(root, 'client.js'), 'utf8')

function memoryStorage() {
  const values = new Map()
  return {
    getItem(key) {
      return values.has(key) ? values.get(key) : null
    },
    setItem(key, value) {
      values.set(String(key), String(value))
    },
    removeItem(key) {
      values.delete(key)
    },
    clear() {
      values.clear()
    },
  }
}

function reactStub() {
  return {
    createElement: () => null,
    Fragment: Symbol('Fragment'),
    useCallback: callback => callback,
    useEffect: () => {},
    useId: () => 'test-id',
    useLayoutEffect: () => {},
    useMemo: factory => factory(),
    useRef: () => ({ current: null }),
    useState: () => [undefined, () => {}],
    useSyncExternalStore: () => null,
  }
}

function loadClient() {
  let definition
  const storage = memoryStorage()
  const listeners = new Map()
  const window = {
    __ModuleLoader__: {
      load(value) {
        definition = value
      },
    },
    localStorage: storage,
    addEventListener(type, listener) {
      if (!listeners.has(type)) listeners.set(type, new Set())
      listeners.get(type).add(listener)
    },
    removeEventListener(type, listener) {
      listeners.get(type)?.delete(listener)
    },
  }
  const sandbox = {
    window,
    console,
    navigator: { platform: '' },
    setTimeout,
    clearTimeout,
    requestAnimationFrame: callback => {
      callback()
      return 1
    },
    cancelAnimationFrame: () => {},
  }
  vm.createContext(sandbox)
  vm.runInContext(clientSource, sandbox, { filename: 'client.js' })
  const module = definition.factory((specifier) => {
    if (specifier === 'react') return reactStub()
    throw new Error(`unexpected client require: ${specifier}`)
  })
  return { module, storage, listeners }
}

const client = loadClient()
const prompts = client.module.__test
const defaults = [...prompts.normalizeDefaultPrompts(undefined)]

test('each Session owns an isolated prompt list', () => {
  const storage = memoryStorage()
  const store = prompts.createPromptStorage(() => storage)
  const sessionA = [...defaults.slice(0, 4), '仅属于会话 A']
  const sessionB = [defaults[0], '仅属于会话 B']

  assert.equal(store.getRaw('session-A'), null)
  assert.equal(store.write('session-A', sessionA).ok, true)
  assert.equal(store.write('session-B', sessionB).ok, true)

  assert.deepEqual([...prompts.resolveSessionPrompts(store.getRaw('session-A'), defaults)], sessionA)
  assert.deepEqual([...prompts.resolveSessionPrompts(store.getRaw('session-B'), defaults)], sessionB)
  assert.equal(store.keyOf('session-A') === store.keyOf('session-B'), false)
})

test('switching the active Session resolves only that Session and preserves an empty override', () => {
  const storage = memoryStorage()
  const store = prompts.createPromptStorage(() => storage)
  store.write('session-A', ['A-1', 'A-2'])
  store.write('session-B', ['B-1'])
  store.write('session-C', [])

  const view = sessionId => [...prompts.resolveSessionPrompts(store.getRaw(sessionId), defaults)]
  assert.deepEqual(view('session-A'), ['A-1', 'A-2'])
  assert.deepEqual(view('session-B'), ['B-1'])
  assert.deepEqual(view('session-A'), ['A-1', 'A-2'])
  assert.deepEqual(view('session-C'), [])
  assert.deepEqual(view('never-seen'), defaults)
})

test('add, edit, delete, and reorder operate on one Session list only', () => {
  const storage = memoryStorage()
  const store = prompts.createPromptStorage(() => storage)
  store.write('session-B', ['B unchanged'])

  let active = [...defaults]
  active = prompts.addPrompt(active, '  新提示词  ')
  assert.equal(active.length, defaults.length + 1)
  assert.equal(active.at(-1), '新提示词')

  active = prompts.replacePrompt(active, 0, '  修改后的第一条  ')
  assert.equal(active[0], '修改后的第一条')

  active = prompts.movePrompt(active, active.length - 1, 0)
  assert.equal(active[0], '新提示词')

  active = prompts.deletePrompt(active, 1)
  assert.equal(active.includes('修改后的第一条'), false)

  assert.equal(store.write('session-A', active).ok, true)
  assert.deepEqual([...prompts.resolveSessionPrompts(store.getRaw('session-B'), defaults)], ['B unchanged'])
  assert.deepEqual([...prompts.resolveSessionPrompts(store.getRaw('session-A'), defaults)], [...active])

  assert.equal(prompts.addPrompt(active, '   '), null)
  assert.equal(prompts.replacePrompt(active, -1, 'x'), null)
  assert.equal(prompts.deletePrompt(active, active.length), null)
  assert.equal(prompts.movePrompt(active, 0, 999), null)
})

test('malformed stored data falls back, and the prompt count is bounded', () => {
  const storage = memoryStorage()
  const store = prompts.createPromptStorage(() => storage)
  const key = store.keyOf('session-A')
  for (const bad of ['{broken', '{"prompts":[]}', '["ok",""]', '["ok",1]']) {
    storage.setItem(key, bad)
    assert.equal(prompts.parseStoredPrompts(store.getRaw('session-A')), undefined)
    assert.deepEqual([...prompts.resolveSessionPrompts(store.getRaw('session-A'), defaults)], defaults)
  }

  const max = Array.from({ length: prompts.MAX_PROMPTS }, (_, index) => `p${index}`)
  assert.equal(prompts.addPrompt(max, 'one more'), null)
  assert.equal(store.write('session-A', [...max, 'one more']).ok, false)
  assert.equal(store.write('session-A', ['good', '']).ok, false)
})

test('storage failures do not overwrite the last valid Session list', () => {
  let failWrites = false
  const base = memoryStorage()
  const storage = {
    ...base,
    setItem(key, value) {
      if (failWrites) throw new Error('quota exceeded')
      base.setItem(key, value)
    },
  }
  const store = prompts.createPromptStorage(() => storage)

  assert.equal(store.write('session-A', ['valid']).ok, true)
  failWrites = true
  const result = store.write('session-A', ['would replace'])
  assert.equal(result.ok, false)
  assert.match(result.error, /quota exceeded/)
  assert.deepEqual(JSON.parse(store.getRaw('session-A')), ['valid'])

  const unavailable = prompts.createPromptStorage(() => undefined)
  assert.equal(unavailable.write('session-A', ['x']).ok, false)
  assert.equal(unavailable.write('', ['x']).ok, false)
})

test('the button label prefers the Session script, then workspace fallback, then global', () => {
  const value = {
    label: 'global.ps1',
    workspaces: {
      'C:/work': { script: 'C:/work/workspace.bat', label: 'workspace.bat' },
    },
    sessions: {
      'session-a': { script: 'C:/a/only.bat', label: 'only-a.bat' },
      'session-b': { script: 'C:/b/only.ps1', label: '' },
    },
  }
  const label = (workspace, sessionId) => prompts.effectiveLabel(value, workspace, sessionId)

  assert.equal(label('C:/work', 'session-a'), 'only-a.bat')
  assert.equal(label('C:/work', 'session-b'), 'only.ps1')
  assert.equal(label('C:/work', 'session-c'), 'workspace.bat')
  assert.equal(label('C:/other', 'session-a'), 'only-a.bat')
  assert.equal(label('C:/other', 'session-c'), 'global.ps1')
  assert.equal(label('C:/work', undefined), 'workspace.bat')
})

test('apply injects the Session id, keeps prompt sending working, and observes cross-window storage updates', async () => {
  const isolated = loadClient()
  const registrations = []
  const cleanups = []
  const sent = []
  const ctx = {
    configForms: { get: () => ({}) },
    effect(callback) {
      const cleanup = callback()
      cleanups.push(cleanup)
      return cleanup
    },
    remote: {
      commands: {
        execute: async () => ({ ok: true, value: { result: { kind: 'success', text: '' } } }),
      },
    },
    sessions: {
      scope: sessionId => ({
        get: service => service === 'conversation'
          ? {
              send: async (text) => {
                sent.push({ sessionId, text })
              },
            }
          : undefined,
      }),
    },
    slots: {
      inject(owner, callback) {
        callback()
      },
      register(definition, component) {
        registrations.push({ definition, component })
        return () => {}
      },
    },
  }

  isolated.module.apply(ctx)
  const header = registrations.find(entry => entry.definition.id === 'run-script-button')
  assert.ok(header)
  const propsA = header.definition.inject('session-A')
  const propsB = header.definition.inject('session-B')
  assert.equal(propsA.sessionId, 'session-A')
  assert.equal(propsB.sessionId, 'session-B')
  assert.equal(propsA.promptStorage, propsB.promptStorage)
  await propsA.sendPrompt('发送到会话 A')
  await propsB.sendPrompt('发送到会话 B')
  assert.deepEqual(sent, [
    { sessionId: 'session-A', text: '发送到会话 A' },
    { sessionId: 'session-B', text: '发送到会话 B' },
  ])

  let notifications = 0
  const unsubscribe = propsA.promptStorage.subscribe(() => { notifications += 1 })
  const storageEventListener = [...isolated.listeners.get('storage')][0]
  const keyB = propsA.promptStorage.keyOf('session-B')
  isolated.storage.setItem(keyB, JSON.stringify(['B from another window']))
  storageEventListener({ key: keyB })
  assert.equal(notifications, 1)
  assert.deepEqual(JSON.parse(propsB.promptStorage.getRaw('session-B')), ['B from another window'])
  assert.equal(propsA.promptStorage.getRaw('session-A'), null)

  storageEventListener({ key: 'unrelated-plugin:key' })
  assert.equal(notifications, 1)

  unsubscribe()
  cleanups.forEach(cleanup => typeof cleanup === 'function' && cleanup())
  assert.equal(isolated.listeners.get('storage').size, 0)
})
