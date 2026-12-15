/**
 * Host half of `dsh-run-script-button`.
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
import { createWriteStream, mkdirSync, statSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, extname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import z from '@deepseek-ai/schemastery'

/** Plugin instance name; also the settings namespace on the Client. */
export const name = 'run-script-button'

/** Live configuration. Every field is volatile so edits apply without a restart. */
export const Config = z.object({
  /** Show the header button and allow the command to run. */
  enabled: z.boolean().default(true).volatile(),
  /** Text shown on the Session-header button. */
  label: z.string().default('运行 sample.ps1').volatile(),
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
})

/** Required Host service. */
export const inject = ['commands']

const PLUGIN_DIR = dirname(fileURLToPath(import.meta.url))
const LOG_DIR = join(tmpdir(), 'dsh-run-script-button')
const CHOOSER_SCRIPT = join(PLUGIN_DIR, 'choose-script.ps1')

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
  return {
    enabled: readField(config, 'enabled', true) !== false,
    label: String(readField(config, 'label', '运行 sample.ps1')),
    script: String(readField(config, 'script', 'sample.ps1') ?? ''),
    args: String(readField(config, 'args', '') ?? ''),
    cwd: String(readField(config, 'cwd', '') ?? ''),
    waitMs: Number.isFinite(wait) ? Math.min(30000, Math.max(0, Math.round(wait))) : 1500,
    maxOutputChars: Number.isFinite(maxChars) ? Math.min(20000, Math.max(200, Math.round(maxChars))) : 2000,
  }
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
 * Open the native script picker.
 * @param {string} initialDirectory - directory to open in, when available.
 * @returns {Promise<{kind: 'success', selectedPath?: string, cancelled?: boolean}|{kind: 'error', text: string}>}
 *   the selected path, a cancellation, or a dialog failure.
 */
function chooseScriptViaDialog(initialDirectory) {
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

/**
 * Launch one configured script. Resolves quickly if the process outlives the
 * wait window, keeping the process running and its output in the log file.
 * @param {object} options - resolved script, args, cwd, wait window and limits.
 * @returns {Promise<{kind: 'success'|'error', text: string}>} command result for the UI.
 */
function runScript(options) {
  const { scriptPath, args, cwd, waitMs, maxOutputChars } = options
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
    try {
      mkdirSync(LOG_DIR, { recursive: true })
      const safeName = basename(scriptPath).replace(/[^\w.-]+/g, '_').slice(0, 60)
      logPath = join(LOG_DIR, `${safeName}-${stamp()}.log`)
      logStream = createWriteStream(logPath, { flags: 'a' })
      logStream.on('error', () => { logStream = undefined })
      logStream.write(`[${new Date().toISOString()}] ${launch.file} ${launch.arguments.join(' ')}\n`)
      logStream.write(`cwd: ${cwd}\n\n`)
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
      if (logStream !== undefined) logStream.end()
      finish({ kind: 'error', text: `启动 ${basename(scriptPath)} 失败：${error.message}${logPath === '' ? '' : `\n日志：${logPath}`}` })
    })

    child.on('close', (code, signal) => {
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
  ctx.effect(() => ctx.commands.register({
    name: 'run-script',
    description: '运行会话头部按钮配置的本地脚本',
    handler: async (invocation) => {
      const settings = readConfig(config)
      if (!settings.enabled) return { kind: 'error', text: '运行脚本按钮已禁用' }
      if (String(invocation?.rawInput ?? '').trim().toLowerCase() === 'choose') {
        // Open in the invoker's current working directory (the Workspace
        // directory), falling back to the current script's directory when that
        // service is unavailable.
        let initialDirectory = ''
        const workingDirectoryService = ctx.get('workingDirectory')
        if (workingDirectoryService !== undefined && invocation?.agent?.session !== undefined) {
          try {
            const workspaceDirectory = workingDirectoryService.get(invocation.agent.session)
            if (typeof workspaceDirectory === 'string' && workspaceDirectory !== '' && statSync(workspaceDirectory).isDirectory()) {
              initialDirectory = workspaceDirectory
            }
          } catch {}
        }
        if (initialDirectory === '') {
          const currentScript = resolvePath(settings.script)
          if (currentScript !== '') {
            try {
              const directory = dirname(currentScript)
              if (statSync(directory).isDirectory()) initialDirectory = directory
            } catch {}
          }
        }
        const picked = await chooseScriptViaDialog(initialDirectory)
        if (picked.kind !== 'success') return picked
        if (picked.cancelled === true) return { kind: 'success', text: '已取消选择脚本' }
        const selectedPath = picked.selectedPath
        const entry = ctx.fiber?.entry
        const editor = ctx.get('configEditor')
        if (entry === undefined || editor === undefined) {
          return { kind: 'error', text: `无法保存配置；请手动把 script 设为 ${selectedPath}` }
        }
        try {
          await editor.edit(entry, current => ({
            ...current,
            script: selectedPath,
            label: `运行 ${basename(selectedPath)}`,
          }))
        } catch (error) {
          return {
            kind: 'error',
            text: `保存脚本配置失败：${error instanceof Error ? error.message : String(error)}`,
          }
        }
        return { kind: 'success', text: `已配置脚本：${selectedPath}` }
      }
      const scriptPath = resolvePath(settings.script)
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
      })
    },
  }), 'run-script-button: command')
}
