/**
 * Host half of `@local/run-script-button`.
 *
 * Registers one global slash command, `run-script`, which launches the local
 * .bat/.cmd/.ps1 configured in this row. The client half places a button in
 * the Session header and dispatches that command; the command surface gives
 * the click a durable result card without sending anything to the model.
 *
 * Configuration fields are `volatile()` so the button label, enabled switch,
 * and script path can be changed from the settings form without restarting
 * the plugin. The command reads the live values at invocation time.
 */

import { spawn } from 'node:child_process'
import { closeSync, createWriteStream, mkdirSync, openSync, readdirSync, readSync, statSync, unlinkSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { createInterface } from 'node:readline'
import { basename, dirname, extname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import z from '@deepseek-ai/schemastery'

/** Plugin instance name; also the settings namespace on the Client. */
export const name = 'run-script-button'

/** Built-in prompt shortcuts used until a Session saves its own list. */
export const DEFAULT_PROMPTS = Object.freeze([
  '继续完成当前任务。',
  '运行测试并修复所有失败的测试。',
  '检查当前改动，修复潜在问题。',
  '分析最近的构建或运行报错，定位原因并修复。',
  '总结当前进度并给出下一步建议。',
])

/** Live configuration. Every field is volatile so edits apply without a restart. */
export const Config = z.object({
  /** Show the header button and allow the command to run. */
  enabled: z.boolean().default(true).volatile(),
  /** Text shown on the Session-header button. */
  label: z.string().default('sample.ps1').volatile(),
  /** Absolute .bat/.cmd/.ps1 path, or a path relative to this plugin directory. */
  script: z.string().default('sample.ps1').volatile(),
  /** Extra command-line arguments, kept verbatim. */
  args: z.string().default('').volatile(),
  /** Working directory; empty means the script's own directory. */
  cwd: z.string().default('').volatile(),
  /** How long a click waits for the process to exit before reporting it as background. */
  waitMs: z.number().default(1500).volatile(),
  /** Maximum characters of stdout/stderr included in the command result. */
  maxOutputChars: z.number().default(2000).volatile(),
  /** How many recent log lines the running card shows and keeps refreshing. */
  tailLines: z.number().default(10).volatile(),
  /**
   * Per-workspace script overrides, keyed by a normalized workspace directory
   * path. Sessions without their own entry use this legacy fallback before the
   * global `script` / `label` above. Declared volatile so config edits apply
   * without a restart.
   */
  workspaces: z.dict(z.object({
    script: z.string(),
    label: z.string(),
  })).default({}).volatile(),
  /**
   * Per-session script overrides, keyed by Session id. Choosing a script from
   * the header button writes only this map, so other sessions keep their own
   * effective script even when they share a workspace. Declared volatile so
   * the button label and the next run pick up the choice without a restart.
   */
  sessions: z.dict(z.object({
    script: z.string(),
    label: z.string(),
  })).default({}).volatile(),
  /**
   * Default prompts inherited by a Session until it saves a Session-specific
   * list. The Client keeps each Session's edited list in browser local storage,
   * keyed by Session id, so edits no longer change this profile-level default.
   */
  prompts: z.array(z.string().min(1)).min(5).max(5).default([...DEFAULT_PROMPTS]).volatile(),
})

/** Required Host service. */
export const inject = ['commands']

const PLUGIN_DIR = dirname(fileURLToPath(import.meta.url))
const LOG_DIR = join(tmpdir(), 'dsh-run-script-button')
const CHOOSER_SCRIPT = join(PLUGIN_DIR, 'choose-script.ps1')
const CHOOSER_SERVER_SCRIPT = join(PLUGIN_DIR, 'choose-script-server.ps1')
const CHOOSER_SERVER_START_TIMEOUT_MS = 10000
const MAX_TAIL_BYTES = 512 * 1024
const MAX_TAIL_LINES = 100
const MAX_REMEMBERED_RUNS = 200
const MAX_LOG_FILES = 5

/** Read one config field, accepting either the volatile getter or a plain value. */
function readField(config, key, fallback) {
  const field = config?.[key]
  if (field !== undefined && field !== null && typeof field.get === 'function') {
    const value = field.get()
    return value === undefined || value === null ? fallback : value
  }
  return field === undefined || field === null ? fallback : field
}

/** Read the live configuration, clamped to safe execution limits. */
function readConfig(config) {
  const wait = Number(readField(config, 'waitMs', 1500))
  const maxChars = Number(readField(config, 'maxOutputChars', 2000))
  const tail = Number(readField(config, 'tailLines', 10))
  return {
    enabled: readField(config, 'enabled', true) !== false,
    label: String(readField(config, 'label', 'sample.ps1')),
    script: String(readField(config, 'script', 'sample.ps1') ?? ''),
    args: String(readField(config, 'args', '') ?? ''),
    cwd: String(readField(config, 'cwd', '') ?? ''),
    waitMs: Number.isFinite(wait) ? Math.min(30000, Math.max(0, Math.round(wait))) : 1500,
    maxOutputChars: Number.isFinite(maxChars) ? Math.min(20000, Math.max(200, Math.round(maxChars))) : 2000,
    tailLines: Number.isFinite(tail) ? Math.min(MAX_TAIL_LINES, Math.max(1, Math.round(tail))) : 10,
  }
}

/**
 * Normalize a workspace directory path so the same workspace always maps to
 * the same config key regardless of casing or a trailing separator on Windows.
 */
export function workspaceKey(directory) {
  const raw = String(directory ?? '').trim()
  if (raw === '') return ''
  // Keep this identical to the Client's normalizeWorkspaceKey so the button
  // label (computed in the browser) matches the script chosen by this Host.
  const normalized = raw.replace(/[\\/]+$/, '')
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

/** Read the per-workspace override table from config, tolerating volatile getters. */
function readWorkspaceOverrides(config) {
  const raw = readField(config, 'workspaces', {})
  if (raw === null || typeof raw !== 'object') return {}
  return raw
}

/** Read one workspace override (already-keyed or case-insensitive match). */
export function readWorkspaceOverride(config, directory) {
  const key = workspaceKey(directory)
  if (key === '') return undefined
  const table = readWorkspaceOverrides(config)
  if (Object.prototype.hasOwnProperty.call(table, key)) return table[key]
  if (process.platform === 'win32') {
    const lowered = key.toLowerCase()
    for (const [candidate, value] of Object.entries(table)) {
      if (candidate.toLowerCase() === lowered) return value
    }
  }
  return undefined
}

/**
 * Resolve the effective script and label for a workspace. A workspace with its
 * own override uses that; every other workspace inherits the global values.
 */
export function effectiveForWorkspace(config, directory, settings) {
  const override = readWorkspaceOverride(config, directory)
  return pickOverride(override, settings)
}

/** Resolve one script override entry, falling back to `fallback` when it is absent or incomplete. */
function pickOverride(override, fallback) {
  if (override !== undefined && override !== null && typeof override === 'object') {
    const script = String(override.script ?? '').trim()
    const label = String(override.label ?? '').trim()
    if (script !== '') {
      return { script, label: label === '' ? basename(resolvePath(script)) : label }
    }
  }
  return fallback
}

/** Read one per-session script override by exact Session id. */
export function readSessionOverride(config, sessionId) {
  const id = sessionId === undefined || sessionId === null ? '' : String(sessionId)
  if (id === '') return undefined
  const table = readField(config, 'sessions', {})
  if (table === null || typeof table !== 'object') return undefined
  return Object.prototype.hasOwnProperty.call(table, id) ? table[id] : undefined
}

/**
 * Resolve the effective script and label for one Session. The precedence is:
 * per-session override, legacy per-workspace override, then global defaults.
 */
export function effectiveForSession(config, sessionId, workspaceDirectory, settings) {
  const sessionOverride = readSessionOverride(config, sessionId)
  const workspaceSelection = effectiveForWorkspace(config, workspaceDirectory, settings)
  return pickOverride(sessionOverride, workspaceSelection)
}

/**
 * Return a config copy whose `sessions` table records only this Session's
 * chosen script. Every other Session, workspace entry, and global default is
 * preserved unchanged.
 */
export function withSessionScript(current, sessionId, selectedPath) {
  const id = sessionId === undefined || sessionId === null ? '' : String(sessionId)
  if (id.trim() === '') throw new Error('无法确定当前会话，脚本未保存')
  const script = String(selectedPath ?? '').trim()
  if (script === '') throw new Error('未选择脚本文件')
  const previous = readField(current, 'sessions', {})
  const nextSessions = previous !== null && typeof previous === 'object' ? { ...previous } : {}
  nextSessions[id] = { script, label: basename(script) }
  return { ...current, sessions: nextSessions }
}

/** Read the invoker's current workspace directory, or '' when unavailable. */
function readSessionWorkspace(ctx, invocation) {
  const service = ctx.get('workingDirectory')
  if (service === undefined || invocation?.agent?.session === undefined) return ''
  try {
    const directory = service.get(invocation.agent.session)
    return typeof directory === 'string' && directory.trim() !== '' ? directory : ''
  } catch {
    return ''
  }
}

/** Read the command invoker's exact Session id, or '' when unavailable. */
function readSessionId(invocation) {
  const id = invocation?.agent?.session?.id
  return typeof id === 'string' ? id : ''
}

/** Expand `%VAR%` references and a leading `~`; resolve relative paths against the plugin directory. */
function resolvePath(raw, fallbackDir = PLUGIN_DIR) {
  let value = String(raw ?? '').trim()
  value = value.replace(/%([^%]+)%/g, (whole, name) => process.env[name] ?? whole)
  if (value.startsWith('~')) value = join(homedir(), value.slice(1))
  if (value === '') return ''
  return isAbsolute(value) ? value : resolve(fallbackDir, value)
}

/** Split whitespace-separated arguments while preserving basic double-quoted groups. */
function splitArgs(source) {
  const result = []
  let current = ''
  let quote = null
  for (const char of String(source ?? '')) {
    if (quote !== null) {
      if (char === quote) quote = null
      else current += char
    } else if (char === '"' || char === "'") {
      quote = char
    } else if (/\s/.test(char)) {
      if (current !== '') { result.push(current); current = '' }
    } else {
      current += char
    }
  }
  if (current !== '') result.push(current)
  return result
}

/** Decode captured child output: UTF-8 when valid, otherwise the Windows ANSI code page (GBK). */
function decodeOutput(buffer) {
  if (!buffer || buffer.length === 0) return ''
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer)
  } catch {
    try {
      return new TextDecoder('gbk').decode(buffer)
    } catch {
      return new TextDecoder('utf-8').decode(buffer)
    }
  }
}

/** Read the last `maxLines` non-empty lines from a UTF-8/GBK script log. */
function readLogTail(logPath, maxLines) {
  if (typeof logPath !== 'string' || logPath === '') return []
  try {
    const size = statSync(logPath).size
    if (size <= 0) return []
    const start = Math.max(0, size - MAX_TAIL_BYTES)
    const length = size - start
    const buffer = Buffer.alloc(length)
    const fd = openSync(logPath, 'r')
    let bytesRead = 0
    try {
      bytesRead = readSync(fd, buffer, 0, length, start)
    } finally {
      closeSync(fd)
    }
    let slice = buffer.subarray(0, bytesRead)
    if (start > 0) {
      // A tail read can start in the middle of a line or even a multi-byte
      // character. Drop that first partial line at the byte level so the
      // decoder only ever sees complete lines.
      const firstNewline = slice.indexOf(0x0A)
      if (firstNewline >= 0) slice = slice.subarray(firstNewline + 1)
    }
    const lines = decodeOutput(slice).replace(/\r\n?/g, '\n').split('\n')
    while (lines.length > 0 && lines[lines.length - 1].trim() === '') lines.pop()
    return lines.slice(-Math.max(1, maxLines))
  } catch {
    return []
  }
}

/** Only logs this plugin created in its own temp directory may be queried. */
function validLogName(name) {
  return typeof name === 'string'
    && name.length > 4
    && name.length <= 255
    && !/[\\/]/.test(name)
    && /^[A-Za-z0-9._-]+\.log$/.test(name)
}

/**
 * Keep the newest plugin logs and remove older ones. Logs belonging to a
 * script that is still running are always kept so the live tail can continue
 * reading them; they are reconsidered after the process exits.
 * @param {Map<string, {running?: boolean}>|undefined} runs - in-memory run states.
 * @param {string} directory - log directory (injectable for tests).
 * @returns {number} number of log files removed.
 */
export function pruneOldLogs(runs, directory = LOG_DIR) {
  let entries
  try {
    entries = readdirSync(directory, { withFileTypes: true })
  } catch {
    return 0
  }
  const files = []
  for (const entry of entries) {
    // Do not follow links or touch anything that was not created by this plugin.
    if (!entry.isFile() || !validLogName(entry.name)) continue
    const filePath = join(directory, entry.name)
    try {
      const info = statSync(filePath)
      if (!info.isFile()) continue
      files.push({ name: entry.name, path: filePath, mtimeMs: info.mtimeMs })
    } catch {
      // A log may disappear concurrently; there is nothing to prune then.
    }
  }
  files.sort((left, right) => right.mtimeMs - left.mtimeMs || right.name.localeCompare(left.name))
  const keep = new Set(files.slice(0, MAX_LOG_FILES).map(file => file.name))
  if (runs instanceof Map) {
    for (const [name, state] of runs) {
      if (state?.running === true) keep.add(name)
    }
  }
  let removed = 0
  for (const file of files) {
    if (keep.has(file.name)) continue
    try {
      unlinkSync(file.path)
      removed += 1
    } catch {
      // Never fail a script run because an old log cannot be deleted.
    }
  }
  return removed
}

/** Serve the bounded tail of one run log to the custom command row. */
function serveLogTail(request, response, runs, config) {
  const reply = (status, payload, extraHeaders = {}) => {
    response.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...extraHeaders,
    })
    response.end(JSON.stringify(payload))
  }
  if (request.method !== 'GET') {
    reply(405, { ok: false, error: 'method not allowed' }, { allow: 'GET' })
    return
  }
  let logName = ''
  try {
    logName = new URL(request.url ?? '/', 'http://localhost').searchParams.get('log') ?? ''
  } catch {
    // Treated as an invalid log name below.
  }
  if (!validLogName(logName)) {
    reply(400, { ok: false, error: 'invalid log name' })
    return
  }
  const logPath = resolve(LOG_DIR, logName)
  if (dirname(logPath) !== resolve(LOG_DIR)) {
    reply(400, { ok: false, error: 'invalid log name' })
    return
  }
  let stat
  try {
    stat = statSync(logPath)
    if (!stat.isFile()) throw new Error('not a file')
  } catch {
    reply(404, { ok: false, error: 'log not found' })
    return
  }
  const settings = readConfig(config)
  const run = runs instanceof Map ? runs.get(logName) : undefined
  reply(200, {
    ok: true,
    log: logName,
    running: run?.running === true,
    exitCode: Number.isInteger(run?.exitCode) ? run.exitCode : null,
    signal: typeof run?.signal === 'string' ? run.signal : null,
    lineCount: settings.tailLines,
    lines: readLogTail(logPath, settings.tailLines),
    size: stat.size,
    modifiedAt: stat.mtimeMs,
  })
}

/** Return enough of the tail to stay within the configured character budget. */
function clip(text, max) {
  const trimmed = text.replace(/\s+$/u, '')
  if (trimmed.length <= max) return trimmed
  return `…${trimmed.slice(trimmed.length - (max - 1))}`
}

/** Timestamp safe for a Windows filename. */
function stamp() {
  const now = new Date()
  const pad = value => String(value).padStart(2, '0')
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}-${pad(now.getMilliseconds())}`
}

/** Build the process launch for one script extension. */
function buildLaunch(scriptPath, args) {
  const extension = extname(scriptPath).toLowerCase()
  const extra = String(args ?? '').trim()
  if (extension === '.ps1') {
    return {
      file: 'powershell.exe',
      arguments: ['-NoProfile', '-NoLogo', '-ExecutionPolicy', 'Bypass', '-File', scriptPath, ...splitArgs(extra)],
    }
  }
  if (extension === '.bat' || extension === '.cmd') {
    // cmd.exe needs its /s /c payload quoted as a single command line. The
    // outer pair is consumed by /s; the inner pair protects the script path.
    const command = `"${scriptPath.replace(/"/g, '""')}"${extra === '' ? '' : ` ${extra}`}`
    return {
      file: process.env.ComSpec ?? 'cmd.exe',
      arguments: ['/d', '/s', '/c', `"${command}"`],
      windowsVerbatimArguments: true,
    }
  }
  throw new Error(`不支持的脚本类型“${extension || '无扩展名'}”，仅支持 .bat、.cmd、.ps1`)
}

/**
 * Fallback native script picker for the case where the warm helper cannot
 * start. It pays the full PowerShell/WinForms startup cost but preserves the
 * feature when the persistent helper is unavailable.
 * @param {string} initialDirectory - directory to open in, when available.
 * @returns {Promise<{kind: 'success', selectedPath?: string, cancelled?: boolean}|{kind: 'error', text: string}>}
 *   the selected path, a cancellation, or a dialog failure.
 */
function chooseScriptViaDialogOnce(initialDirectory) {
  return new Promise((resolveResult) => {
    if (process.platform !== 'win32') {
      resolveResult({ kind: 'error', text: '脚本选择器目前仅支持 Windows' })
      return
    }
    const args = ['-NoProfile', '-NoLogo', '-STA', '-ExecutionPolicy', 'Bypass', '-File', CHOOSER_SCRIPT]
    if (initialDirectory !== '') args.push('-InitialDirectory', initialDirectory)
    const child = spawn('powershell.exe', args, {
      cwd: PLUGIN_DIR,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const stdoutChunks = []
    const stderrChunks = []
    child.stdout.on('data', chunk => stdoutChunks.push(chunk))
    child.stderr.on('data', chunk => stderrChunks.push(chunk))
    child.on('error', (error) => {
      resolveResult({ kind: 'error', text: `打开脚本选择器失败：${error.message}` })
    })
    child.on('close', (code) => {
      const stderr = decodeOutput(Buffer.concat(stderrChunks)).trim()
      if (code !== 0) {
        resolveResult({ kind: 'error', text: `打开脚本选择器失败：${stderr || `退出码 ${code}`}` })
        return
      }
      const marker = 'DSH_RUN_SCRIPT_PATH='
      const line = decodeOutput(Buffer.concat(stdoutChunks))
        .split(/\r?\n/)
        .map(value => value.trim())
        .find(value => value.startsWith(marker))
      if (line === undefined) {
        resolveResult({ kind: 'success', cancelled: true })
        return
      }
      const selectedPath = line.slice(marker.length).trim()
      if (selectedPath === '') {
        resolveResult({ kind: 'success', cancelled: true })
        return
      }
      const extension = extname(selectedPath).toLowerCase()
      if (extension !== '.bat' && extension !== '.cmd' && extension !== '.ps1') {
        resolveResult({ kind: 'error', text: `只能选择 .bat、.cmd 或 .ps1 脚本：${selectedPath}` })
        return
      }
      try {
        if (!statSync(selectedPath).isFile()) throw new Error('not a file')
      } catch {
        resolveResult({ kind: 'error', text: `选择的路径不是文件：${selectedPath}` })
        return
      }
      resolveResult({ kind: 'success', selectedPath })
    })
  })
}

/** Error used internally when the warm chooser is not available and the one-shot path should handle the click. */
function chooserUnavailableError(message) {
  const error = new Error(message)
  error.code = 'CHOOSER_UNAVAILABLE'
  return error
}

/** Encode one protocol field as base64 so paths never need shell/console quoting. */
function encodeChooserText(text) {
  return Buffer.from(String(text), 'utf8').toString('base64')
}

/** Decode one protocol field; malformed input is handled as an error by the caller. */
function decodeChooserText(text) {
  return Buffer.from(String(text), 'base64').toString('utf8')
}

/**
 * A warm PowerShell process that keeps WinForms and the C# P/Invoke helper
 * loaded between right-clicks. Spawning Windows PowerShell and initializing
 * WinForms costs roughly 1.2s on every one-shot invocation; reusing a helper
 * removes that cost from each click while keeping the real native file picker.
 * Requests are serialized because a modal dialog can handle one selection at
 * a time.
 */
class PersistentScriptChooser {
  constructor() {
    this.child = null
    this.readyPromise = null
    this.readyResolved = false
    this.readyResolve = null
    this.readyReject = null
    this.pending = null
    this.startTimer = null
    this.lines = null
    this.stderrChunks = []
    this.disposed = false
    this.queue = Promise.resolve()
  }

  /** Start (or reuse) the helper and return the promise that settles when it is ready. */
  start() {
    if (this.disposed) return Promise.reject(chooserUnavailableError('脚本选择器已关闭'))
    if (this.child !== null) return this.readyPromise

    this.stderrChunks = []
    this.readyResolved = false
    const child = spawn('powershell.exe', [
      '-NoProfile',
      '-NoLogo',
      '-STA',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      CHOOSER_SERVER_SCRIPT,
    ], {
      cwd: PLUGIN_DIR,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    this.child = child
    this.readyPromise = new Promise((resolve, reject) => {
      this.readyResolve = resolve
      this.readyReject = reject
    })

    this.startTimer = setTimeout(() => {
      this.fail(child, chooserUnavailableError('脚本选择器启动超时'))
    }, CHOOSER_SERVER_START_TIMEOUT_MS)
    this.startTimer.unref?.()

    this.lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
    this.lines.on('line', line => this.handleLine(child, line))
    child.stdout.on('error', () => {})
    child.stderr.on('error', () => {})
    child.stderr.on('data', chunk => this.stderrChunks.push(chunk))
    child.stdin.on('error', (error) => {
      const pending = this.pending
      if (pending !== null && this.child === child) {
        this.pending = null
        pending.reject(chooserUnavailableError(`无法写入脚本选择器：${error.message}`))
      }
    })

    child.on('error', (error) => {
      this.fail(child, chooserUnavailableError(`无法启动脚本选择器：${error.message}`))
    })
    child.on('exit', (code, signal) => {
      const detail = this.stderrText()
      const reason = signal !== null ? `信号 ${signal}` : `退出码 ${code ?? '未知'}`
      this.fail(child, chooserUnavailableError(`脚本选择器已退出（${reason}）${detail === '' ? '' : `：${detail}`}`))
    })

    // Keep the helper alive while the plugin is loaded, but never let its pipes
    // prevent the Host process from exiting. The dispose hook stops it cleanly.
    child.unref()
    for (const stream of [child.stdin, child.stdout, child.stderr]) stream.unref?.()
    return this.readyPromise
  }

  /** Return the last part of the helper's stderr for a useful failure message. */
  stderrText() {
    const text = decodeOutput(Buffer.concat(this.stderrChunks)).trim()
    return text.length > 600 ? text.slice(-600) : text
  }

  /** Process one line of the helper protocol. */
  handleLine(child, line) {
    if (this.child !== child) return

    if (line === 'DSH_CHOOSER_READY') {
      if (this.readyResolved) return
      this.readyResolved = true
      if (this.startTimer !== null) {
        clearTimeout(this.startTimer)
        this.startTimer = null
      }
      const resolve = this.readyResolve
      this.readyResolve = null
      this.readyReject = null
      resolve?.()
      return
    }

    const pending = this.pending
    if (pending === null) return

    if (line === 'CANCEL') {
      this.pending = null
      pending.resolve({ kind: 'success', cancelled: true })
      return
    }
    if (line.startsWith('OK ')) {
      this.pending = null
      pending.resolve({ kind: 'success', selectedPath: decodeChooserText(line.slice(3)).trim() })
      return
    }
    if (line.startsWith('ERR ')) {
      this.pending = null
      pending.reject(new Error(decodeChooserText(line.slice(4)).trim() || '脚本选择器返回错误'))
    }
  }

  /** Tear down a helper that failed to start or exited unexpectedly. */
  fail(child, error) {
    if (this.child !== child) return
    this.child = null
    this.readyResolved = false
    if (this.startTimer !== null) {
      clearTimeout(this.startTimer)
      this.startTimer = null
    }
    if (this.lines !== null) {
      this.lines.close()
      this.lines = null
    }
    try { child.kill() } catch {}

    const rejectReady = this.readyReject
    this.readyResolve = null
    this.readyReject = null
    if (rejectReady !== null) rejectReady(error)

    const pending = this.pending
    this.pending = null
    if (pending !== null) pending.reject(error)
    this.readyPromise = null
  }

  /** Send one CHOOSE request once the helper has reported readiness. */
  async perform(initialDirectory) {
    await this.start()
    if (this.pending !== null) throw chooserUnavailableError('脚本选择器正忙')
    const child = this.child
    if (child === null) throw chooserUnavailableError('脚本选择器不可用')

    return await new Promise((resolve, reject) => {
      this.pending = { resolve, reject }
      const line = `CHOOSE ${encodeChooserText(initialDirectory)}\n`
      child.stdin.write(line, (error) => {
        if (!error) return
        if (this.pending !== null && this.child === child) {
          this.pending = null
          reject(chooserUnavailableError(`无法写入脚本选择器：${error.message}`))
        }
      })
    })
  }

  /** Serialize modal dialogs across the whole plugin instance. */
  choose(initialDirectory) {
    const next = this.queue.then(
      () => this.perform(initialDirectory),
      () => this.perform(initialDirectory),
    )
    this.queue = next.catch(() => {})
    return next
  }

  /** Stop the helper when the plugin is disabled or unloaded. */
  dispose() {
    if (this.disposed) return
    this.disposed = true
    if (this.startTimer !== null) {
      clearTimeout(this.startTimer)
      this.startTimer = null
    }
    if (this.lines !== null) {
      this.lines.close()
      this.lines = null
    }
    const error = chooserUnavailableError('脚本选择器已关闭')
    const pending = this.pending
    this.pending = null
    if (pending !== null) pending.reject(error)
    const rejectReady = this.readyReject
    this.readyResolve = null
    this.readyReject = null
    if (rejectReady !== null) rejectReady(error)

    const child = this.child
    this.child = null
    this.readyPromise = null
    if (child !== null) {
      try { child.stdin.write('QUIT\n') } catch {}
      try { child.kill() } catch {}
    }
  }
}

/**
 * Open the native script picker. Reuse the warm helper when possible; fall
 * back to a cold one-shot PowerShell process if it cannot start. The returned
 * shape is shared by both paths so the command handler and client are
 * unaffected.
 * @param {PersistentScriptChooser} chooser - per-plugin-instance warm helper.
 * @param {string} initialDirectory - directory to open in, when available.
 */
async function chooseScriptViaDialog(chooser, initialDirectory) {
  if (process.platform !== 'win32') return { kind: 'error', text: '脚本选择器目前仅支持 Windows' }
  try {
    return await chooser.choose(initialDirectory)
  } catch (error) {
    if (error !== null && typeof error === 'object' && error.code === 'CHOOSER_UNAVAILABLE') {
      return await chooseScriptViaDialogOnce(initialDirectory)
    }
    return {
      kind: 'error',
      text: `打开脚本选择器失败：${error instanceof Error ? error.message : String(error)}`,
    }
  }
}

/**
 * Launch one configured script. Resolves quickly if the process outlives the
 * wait window, keeping the process running and its output in the log file.
 * @param {object} options - resolved script, args, cwd, wait window and limits.
 * @returns {Promise<{kind: 'success'|'error', text: string}>} command result for the UI.
 */
function runScript(options) {
  const { scriptPath, args, cwd, waitMs, maxOutputChars, runs } = options
  const tailLines = Number.isFinite(Number(options.tailLines))
    ? Math.min(MAX_TAIL_LINES, Math.max(1, Math.round(Number(options.tailLines))))
    : 10
  return new Promise((resolveResult) => {
    let launch
    try {
      launch = buildLaunch(scriptPath, args)
    } catch (error) {
      resolveResult({ kind: 'error', text: error instanceof Error ? error.message : String(error) })
      return
    }

    let logStream
    let logPath = ''
    let runState
    try {
      mkdirSync(LOG_DIR, { recursive: true })
      const safeName = basename(scriptPath).replace(/[^\w.-]+/g, '_').slice(0, 60)
      logPath = join(LOG_DIR, `${safeName}-${stamp()}.log`)
      logStream = createWriteStream(logPath, { flags: 'a' })
      logStream.on('error', () => { logStream = undefined })
      logStream.on('open', () => pruneOldLogs(runs))
      logStream.on('finish', () => pruneOldLogs(runs))
      logStream.write(`[${new Date().toISOString()}] ${launch.file} ${launch.arguments.join(' ')}\n`)
      logStream.write(`cwd: ${cwd}\n\n`)
      if (runs instanceof Map) {
        runState = {
          logPath,
          running: true,
          exitCode: null,
          signal: null,
          startedAt: Date.now(),
        }
        runs.set(basename(logPath), runState)
        if (runs.size > MAX_REMEMBERED_RUNS) {
          for (const [key, state] of runs) {
            if (state.running !== true) {
              runs.delete(key)
              break
            }
          }
        }
      }
    } catch {
      logStream = undefined
    }

    // Keep the child attached: on Windows a detached child loses its piped
    // stdout/stderr. The plugin still reports long-running processes as
    // background work after waitMs; unref lets them outlive a short click.
    const child = spawn(launch.file, launch.arguments, {
      cwd,
      windowsHide: true,
      windowsVerbatimArguments: launch.windowsVerbatimArguments === true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })

    const stdoutChunks = []
    const stderrChunks = []
    let capturedBytes = 0
    const captureLimitBytes = Math.max(65536, maxOutputChars * 8)
    const capture = (target, chunk) => {
      if (capturedBytes < captureLimitBytes) {
        const remaining = captureLimitBytes - capturedBytes
        const piece = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk
        target.push(piece)
        capturedBytes += piece.length
      }
      if (logStream !== undefined) logStream.write(chunk)
    }
    child.stdout.on('data', chunk => capture(stdoutChunks, chunk))
    child.stderr.on('data', chunk => capture(stderrChunks, chunk))

    let settled = false
    let timer
    const finish = (result) => {
      if (settled) return
      settled = true
      if (timer !== undefined) clearTimeout(timer)
      resolveResult(result)
    }

    child.on('error', (error) => {
      if (runState !== undefined) {
        runState.running = false
        runState.finishedAt = Date.now()
      }
      if (logStream !== undefined) logStream.end()
      finish({ kind: 'error', text: `启动 ${basename(scriptPath)} 失败：${error.message}${logPath === '' ? '' : `\n日志：${logPath}`}` })
    })

    child.on('close', (code, signal) => {
      if (runState !== undefined) {
        runState.running = false
        runState.exitCode = code
        runState.signal = signal
        runState.finishedAt = Date.now()
      }
      // Close the log after the child's streams end. A click that timed out
      // has already settled its result; this still finishes the background
      // process's log without touching that result.
      if (logStream !== undefined) {
        logStream.end()
        logStream = undefined
      }
      const stdout = decodeOutput(Buffer.concat(stdoutChunks))
      const stderr = decodeOutput(Buffer.concat(stderrChunks))
      const head = code === 0
        ? `已运行 ${basename(scriptPath)}（退出码 0）`
        : `运行 ${basename(scriptPath)} 失败（${signal !== null ? `信号 ${signal}` : `退出码 ${code ?? '未知'}`}）`
      const sections = [head]
      if (stdout.trim() !== '') sections.push(clip(stdout, maxOutputChars))
      if (stderr.trim() !== '') sections.push(`[stderr]\n${clip(stderr, maxOutputChars)}`)
      if (logPath !== '') sections.push(`日志：${logPath}`)
      finish({ kind: code === 0 ? 'success' : 'error', text: sections.join('\n') })
    })

    // Start the wait clock only after the spawn actually succeeds; an error
    // event before this point settles without reporting a bogus background run.
    child.on('spawn', () => {
      timer = setTimeout(() => {
        if (settled) return
        // Release the child handle so it can outlive this click; the still-open
        // pipes keep draining its output into the log until it exits.
        child.unref()
        const sections = [`已启动 ${basename(scriptPath)}（PID ${child.pid ?? '未知'}），仍在运行`]
        if (logPath !== '') sections.push(`日志：${logPath}`)
        const tail = readLogTail(logPath, tailLines)
        if (tail.length > 0) {
          sections.push(`最近日志（最后 ${tailLines} 行）：`)
          sections.push(tail.join('\n'))
        }
        finish({ kind: 'success', text: sections.join('\n') })
      }, waitMs)
    })
  })
}

/**
 * Register the command that the Session-header button dispatches.
 * @param ctx - Host plugin context.
 * @param config - validated live configuration object.
 */
export function apply(ctx, config) {
  const chooser = new PersistentScriptChooser()
  const runs = new Map()
  pruneOldLogs(runs)
  ctx.effect(() => ctx.commands.register({
    name: 'run-script',
    description: '运行会话头部按钮配置的本地脚本',
    handler: async (invocation) => {
      const settings = readConfig(config)
      if (!settings.enabled) return { kind: 'error', text: '运行脚本按钮已禁用' }
      if (String(invocation?.rawInput ?? '').trim().toLowerCase() === 'choose') {
        const sessionId = readSessionId(invocation)
        if (sessionId === '') return { kind: 'error', text: '无法确定当前会话，脚本未保存' }
        // The invoker's current workspace directory is the preferred picker
        // start folder; the chosen script itself is saved under the Session id.
        const workspaceDirectory = readSessionWorkspace(ctx, invocation)
        let initialDirectory = ''
        if (workspaceDirectory !== '') {
          try {
            if (statSync(workspaceDirectory).isDirectory()) initialDirectory = workspaceDirectory
          } catch {}
        }
        if (initialDirectory === '') {
          const currentScript = resolvePath(effectiveForSession(config, sessionId, workspaceDirectory, settings).script)
          if (currentScript !== '') {
            try {
              const directory = dirname(currentScript)
              if (statSync(directory).isDirectory()) initialDirectory = directory
            } catch {}
          }
        }
        const picked = await chooseScriptViaDialog(chooser, initialDirectory)
        if (picked.kind !== 'success') return picked
        if (picked.cancelled === true) return { kind: 'success', text: '已取消选择脚本' }
        const selectedPath = picked.selectedPath
        const entry = ctx.fiber?.entry
        const editor = ctx.get('configEditor')
        if (entry === undefined || editor === undefined) {
          return { kind: 'error', text: '无法保存脚本配置；当前 profile 不支持配置编辑' }
        }
        try {
          await editor.edit(entry, current => withSessionScript(current, sessionId, selectedPath))
        } catch (error) {
          return {
            kind: 'error',
            text: `保存脚本配置失败：${error instanceof Error ? error.message : String(error)}`,
          }
        }
        return { kind: 'success', text: `已配置脚本：${selectedPath}（仅当前会话）` }
      }
      // Left-click runs this Session's effective script.
      const sessionId = readSessionId(invocation)
      const workspaceDirectory = readSessionWorkspace(ctx, invocation)
      const effective = effectiveForSession(config, sessionId, workspaceDirectory, settings)
      const scriptPath = resolvePath(effective.script)
      if (scriptPath === '') return { kind: 'error', text: '未配置脚本路径（script）' }
      try {
        if (!statSync(scriptPath).isFile()) {
          return { kind: 'error', text: `不是脚本文件：${scriptPath}` }
        }
      } catch {
        return { kind: 'error', text: `脚本不存在：${scriptPath}` }
      }
      const workingDirectory = settings.cwd.trim() === ''
        ? dirname(scriptPath)
        : resolvePath(settings.cwd)
      try {
        if (!statSync(workingDirectory).isDirectory()) {
          return { kind: 'error', text: `工作目录不是文件夹：${workingDirectory}` }
        }
      } catch {
        return { kind: 'error', text: `工作目录不存在：${workingDirectory}` }
      }
      return runScript({
        scriptPath,
        args: settings.args,
        cwd: workingDirectory,
        waitMs: settings.waitMs,
        maxOutputChars: settings.maxOutputChars,
        tailLines: settings.tailLines,
        runs,
      })
    },
  }), 'run-script-button: command')

  ctx.inject(['webServer'], (scoped) => {
    scoped.effect(() => scoped.webServer.register({
      kind: 'exact',
      path: '/api/run-script-button/tail',
      auth: 'required',
      handler: (request, response) => serveLogTail(request, response, runs, config),
    }), 'run-script-button: tail route')
  })

  ctx.effect(() => {
    if (process.platform === 'win32' && readConfig(config).enabled) {
      chooser.start().catch(() => {})
    }
    return () => chooser.dispose()
  }, 'run-script-button: chooser')
}
