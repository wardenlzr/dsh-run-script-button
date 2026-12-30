import assert from 'node:assert/strict'
import test from 'node:test'
import {
  Config,
  effectiveForSession,
  readSessionOverride,
  withSessionScript,
} from '../index.js'

const globalSettings = { script: 'C:/global.ps1', label: 'global.ps1' }
const config = {
  script: 'C:/global.ps1',
  label: 'global.ps1',
  workspaces: {
    'C:/work': { script: 'C:/work/workspace.bat', label: 'workspace.bat' },
  },
  sessions: {
    'session-a': { script: 'C:/a/a-only.bat', label: 'a-only.bat' },
    'session-b': { script: 'C:/b/b-only.bat', label: 'b-only.bat' },
  },
}

test('the Session override wins over the workspace and global fallbacks', () => {
  assert.deepEqual(
    effectiveForSession(config, 'session-a', 'C:/work', globalSettings),
    { script: 'C:/a/a-only.bat', label: 'a-only.bat' },
  )
  assert.deepEqual(
    effectiveForSession(config, 'session-b', 'C:/work', globalSettings),
    { script: 'C:/b/b-only.bat', label: 'b-only.bat' },
  )
})

test('sessions without an override use the legacy workspace, then the global defaults', () => {
  assert.deepEqual(
    effectiveForSession(config, 'session-c', 'C:/work', globalSettings),
    { script: 'C:/work/workspace.bat', label: 'workspace.bat' },
  )
  assert.deepEqual(
    effectiveForSession(config, 'session-c', 'C:/other', globalSettings),
    globalSettings,
  )
  assert.deepEqual(
    effectiveForSession(config, '', 'C:/work', globalSettings),
    { script: 'C:/work/workspace.bat', label: 'workspace.bat' },
  )
})

test('an incomplete Session override falls through and session ids match exactly', () => {
  const incomplete = {
    ...config,
    sessions: {
      ...config.sessions,
      'session-empty': { script: '', label: '' },
    },
  }
  assert.deepEqual(
    effectiveForSession(incomplete, 'session-empty', 'C:/work', globalSettings),
    { script: 'C:/work/workspace.bat', label: 'workspace.bat' },
  )
  assert.equal(readSessionOverride(config, 'session-a')?.script, 'C:/a/a-only.bat')
  assert.equal(readSessionOverride(config, 'session-A'), undefined)
  assert.equal(readSessionOverride(config, ''), undefined)
  assert.equal(readSessionOverride(config, undefined), undefined)
})

test('a Session entry without a label derives the label from its script basename', () => {
  const noLabel = {
    ...config,
    sessions: {
      ...config.sessions,
      'session-d': { script: 'C:/d/chosen.cmd', label: '' },
    },
  }
  assert.deepEqual(
    effectiveForSession(noLabel, 'session-d', 'C:/work', globalSettings),
    { script: 'C:/d/chosen.cmd', label: 'chosen.cmd' },
  )
})

test('saving one Session only changes that Session entry', () => {
  const original = structuredClone(config)
  const next = withSessionScript(config, 'session-c', 'C:/c/new-script.ps1')

  assert.deepEqual(next.sessions['session-a'], original.sessions['session-a'])
  assert.deepEqual(next.sessions['session-b'], original.sessions['session-b'])
  assert.deepEqual(next.sessions['session-c'], {
    script: 'C:/c/new-script.ps1',
    label: 'new-script.ps1',
  })
  assert.deepEqual(next.workspaces, original.workspaces)
  assert.equal(next.script, original.script)
  assert.equal(next.label, original.label)
  assert.deepEqual(config, original)
  assert.deepEqual(
    effectiveForSession(next, 'session-a', 'C:/work', globalSettings),
    { script: 'C:/a/a-only.bat', label: 'a-only.bat' },
  )
})

test('saving a Session script rejects a missing Session or an empty selection', () => {
  assert.throws(() => withSessionScript(config, '', 'C:/c/new.ps1'), /无法确定当前会话/)
  assert.throws(() => withSessionScript(config, 'session-c', '  '), /未选择脚本文件/)
})

test('the Host Config exposes an empty default sessions table', () => {
  const value = Config({})
  assert.equal(typeof value.sessions.get, 'function')
  assert.deepEqual(value.sessions.get(), {})
})

test('Session resolution and saving work with volatile config getters', () => {
  const volatileConfig = {
    workspaces: { get: () => config.workspaces },
    sessions: { get: () => config.sessions },
  }
  assert.deepEqual(
    effectiveForSession(volatileConfig, 'session-a', 'C:/work', globalSettings),
    { script: 'C:/a/a-only.bat', label: 'a-only.bat' },
  )
  const next = withSessionScript(volatileConfig, 'session-c', 'C:/c/new-script.ps1')
  assert.deepEqual(next.sessions['session-a'], config.sessions['session-a'])
  assert.deepEqual(next.sessions['session-c'], {
    script: 'C:/c/new-script.ps1',
    label: 'new-script.ps1',
  })
})
