/**
 * Client half of `dsh-run-script-button`.
 *
 * Adds one compact action immediately left of the Session header's More
 * actions button. Left-click runs the configured script; right-click opens
 * the native script picker and writes the chosen path back into the plugin
 * configuration. The chevron at its right opens editable, persisted prompt
 * shortcuts stored separately for each Session; clicking a prompt submits it
 * as a user message through the same per-session Conversation service as the
 * composer.
 */

window.__ModuleLoader__.load({
  // Must match the package name: the client module loader looks up the
  // factory by the boot-graph row id (the package id), not a legacy alias.
  id: 'dsh-run-script-button',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } = React

    const SETTINGS_NAMESPACE = 'run-script-button'
    const RUN_COMMAND = '/run-script'
    const CHOOSE_COMMAND = '/run-script choose'
    const FALLBACK_LABEL = '运行脚本'
    /** Built-in shortcuts; keep in sync with DEFAULT_PROMPTS in index.js. */
    const DEFAULT_PROMPTS = Object.freeze([
      '继续完成当前任务。',
      '运行测试并修复所有失败的测试。',
      '检查当前改动，修复潜在问题。',
      '分析最近的构建或运行报错，定位原因并修复。',
      '总结当前进度并给出下一步建议。',
    ])
    const PROMPT_COUNT = DEFAULT_PROMPTS.length
    const MAX_PROMPTS = 20
    const PROMPTS_STORAGE_PREFIX = 'dsh-run-script-button:prompts:v1:'
    /**
     * Button text budget: one CJK / fullwidth glyph costs 2 units, one ASCII
     * glyph costs 1, so the budget of 10 means at most 5 Han characters or
     * 10 English characters. Overflow is replaced with "...".
     */
    const MAX_TEXT_UNITS = 10
    function charUnits(ch) {
      const code = ch.codePointAt(0)
      return code >= 0x1100 && (
        code <= 0x115f || code === 0x2329 || code === 0x232a
        || (code >= 0x2e80 && code <= 0xa4cf && code !== 0x303f)
        || (code >= 0xac00 && code <= 0xd7a3)
        || (code >= 0xf900 && code <= 0xfaff)
        || (code >= 0xfe10 && code <= 0xfe19)
        || (code >= 0xfe30 && code <= 0xfe6f)
        || (code >= 0xff00 && code <= 0xff60)
        || (code >= 0xffe0 && code <= 0xffe6)
        || (code >= 0x1f300 && code <= 0x1faff)
      ) ? 2 : 1
    }
    /** Drop a leading "运行" (the stored labels still carry it for tooltips). */
    function stripRunPrefix(text) {
      return String(text ?? '').trim().replace(/^运行\s*/u, '')
    }
    /** Truncate by display units, appending "..." only when something was cut. */
    function truncateText(text) {
      const source = String(text ?? '')
      let units = 0
      let result = ''
      let truncated = false
      for (const ch of source) {
        const width = charUnits(ch)
        if (units + width > MAX_TEXT_UNITS) { truncated = true; break }
        result += ch
        units += width
      }
      return truncated ? `${result}...` : result
    }
    /** The single place that produces visible button text. */
    function displayText(text) {
      return truncateText(stripRunPrefix(text))
    }
    /** Mirror of the Host's workspaceKey: trim trailing separators, lowercase on Windows. */
    function normalizeWorkspaceKey(directory) {
      const raw = String(directory ?? '').trim()
      if (raw === '') return ''
      const normalized = raw.replace(/[\\/]+$/, '')
      return /^win/i.test(String(navigator?.userAgentData?.platform ?? navigator?.platform ?? ''))
        ? normalized.toLowerCase()
        : normalized
    }
    /** Read a label from one script override entry; an omitted label falls back to the script basename. */
    function labelFromOverride(entry) {
      if (entry === null || entry === undefined || typeof entry !== 'object') return ''
      const label = String(entry.label ?? '').trim()
      if (label !== '') return label
      const script = String(entry.script ?? '').trim()
      if (script !== '') return script.split(/[\\/]/).pop()
      return ''
    }

    /**
     * Compute the same effective label the Host uses for this Session:
     * per-session override, legacy workspace override, then global default.
     */
    function effectiveLabel(value, workspaceDirectory, sessionId) {
      const id = sessionId === undefined || sessionId === null ? '' : String(sessionId)
      const sessionOverrides = value?.sessions
      if (id !== '' && sessionOverrides && typeof sessionOverrides === 'object') {
        const sessionLabel = labelFromOverride(sessionOverrides[id])
        if (sessionLabel !== '') return sessionLabel
      }
      const key = normalizeWorkspaceKey(workspaceDirectory)
      const overrides = value?.workspaces
      if (key !== '' && overrides && typeof overrides === 'object') {
        let found = overrides[key]
        if (found === undefined) {
          const lowered = key.toLowerCase()
          for (const candidate of Object.keys(overrides)) {
            if (candidate.toLowerCase() === lowered) { found = overrides[candidate]; break }
          }
        }
        const workspaceLabel = labelFromOverride(found)
        if (workspaceLabel !== '') return workspaceLabel
      }
      const global = typeof value?.label === 'string' && value.label.trim() !== ''
        ? value.label.trim()
        : FALLBACK_LABEL
      return global
    }
    const VISUALLY_HIDDEN = {
      position: 'absolute',
      width: '1px',
      height: '1px',
      margin: '-1px',
      padding: '0',
      overflow: 'hidden',
      clip: 'rect(0 0 0 0)',
      whiteSpace: 'nowrap',
      border: '0',
    }

    function playIcon() {
      return h('svg', {
        width: 13,
        height: 13,
        viewBox: '0 0 16 16',
        'aria-hidden': true,
        style: { flex: 'none', display: 'block' },
      }, h('path', { d: 'M5.2 3.3 12.6 8l-7.4 4.7z', fill: 'currentColor' }))
    }

    function promptChevron() {
      return h('svg', {
        width: 14,
        height: 14,
        viewBox: '0 0 16 16',
        'aria-hidden': true,
        style: { flex: 'none', display: 'block' },
      }, h('path', {
        d: 'M4 6.25 8 10.25l4-4',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.3,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
      }))
    }

    function editIcon() {
      return h('svg', {
        width: 13,
        height: 13,
        viewBox: '0 0 16 16',
        'aria-hidden': true,
        style: { flex: 'none', display: 'block' },
      },
      h('path', {
        d: 'M10.8 2.9a1.3 1.3 0 0 1 1.8 1.8L6 11.3l-3 .8.8-3 7-6.2Z',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.2,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
      }),
      h('path', {
        d: 'm9.5 4.2 2.3 2.3',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.2,
        strokeLinecap: 'round',
      }))
    }

    function deleteIcon() {
      return h('svg', {
        width: 13,
        height: 13,
        viewBox: '0 0 16 16',
        'aria-hidden': true,
        style: { flex: 'none', display: 'block' },
      },
      h('path', {
        d: 'M3.5 4.5h9M6.5 4.5V3.2h3v1.3M5 4.5l.45 8h5.1l.45-8M6.8 6.7v3.8M9.2 6.7v3.8',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.2,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
      }))
    }

    function dragHandleIcon() {
      return h('svg', {
        width: 12,
        height: 16,
        viewBox: '0 0 12 16',
        'aria-hidden': true,
        style: { flex: 'none', display: 'block' },
      },
      h('circle', { cx: 3.5, cy: 4, r: 1.15, fill: 'currentColor' }),
      h('circle', { cx: 8.5, cy: 4, r: 1.15, fill: 'currentColor' }),
      h('circle', { cx: 3.5, cy: 8, r: 1.15, fill: 'currentColor' }),
      h('circle', { cx: 8.5, cy: 8, r: 1.15, fill: 'currentColor' }),
      h('circle', { cx: 3.5, cy: 12, r: 1.15, fill: 'currentColor' }),
      h('circle', { cx: 8.5, cy: 12, r: 1.15, fill: 'currentColor' }))
    }

    /** Keep the inherited/fallback list at five rows if an older config is short. */
    function normalizeDefaultPrompts(raw) {
      const source = Array.isArray(raw) ? raw : []
      return Array.from({ length: PROMPT_COUNT }, (_, index) => (
        typeof source[index] === 'string' ? source[index] : DEFAULT_PROMPTS[index]
      ))
    }

    /**
     * Parse one Session's stored prompt list.
     * @param {string | null} raw - serialized list read from localStorage.
     * @returns {string[] | undefined} a valid list, including the empty list; undefined when absent/corrupt.
     */
    function parseStoredPrompts(raw) {
      if (typeof raw !== 'string') return undefined
      let value
      try {
        value = JSON.parse(raw)
      } catch {
        return undefined
      }
      if (!Array.isArray(value) || value.length > MAX_PROMPTS) return undefined
      if (!value.every(item => typeof item === 'string' && item.trim() !== '')) return undefined
      return value.map(item => item.trim())
    }

    /** Prefer this Session's list; fall back to the profile's default prompts until it customizes one. */
    function resolveSessionPrompts(raw, fallback) {
      return parseStoredPrompts(raw) ?? fallback
    }

    function addPrompt(prompts, value) {
      if (!Array.isArray(prompts) || prompts.length >= MAX_PROMPTS) return null
      const text = String(value ?? '').trim()
      if (text === '') return null
      return [...prompts, text]
    }

    function replacePrompt(prompts, index, value) {
      if (!Array.isArray(prompts) || !Number.isInteger(index) || index < 0 || index >= prompts.length) return null
      const text = String(value ?? '').trim()
      if (text === '') return null
      const next = prompts.slice()
      next[index] = text
      return next
    }

    function deletePrompt(prompts, index) {
      if (!Array.isArray(prompts) || !Number.isInteger(index) || index < 0 || index >= prompts.length) return null
      return prompts.filter((_, candidate) => candidate !== index)
    }

    function movePrompt(prompts, fromIndex, toIndex) {
      if (!Array.isArray(prompts)
        || !Number.isInteger(fromIndex) || !Number.isInteger(toIndex)
        || fromIndex < 0 || toIndex < 0 || fromIndex >= prompts.length || toIndex >= prompts.length) return null
      const next = prompts.slice()
      const [moved] = next.splice(fromIndex, 1)
      next.splice(toIndex, 0, moved)
      return next
    }

    function promptStorageKey(sessionId) {
      const id = sessionId === undefined || sessionId === null ? '' : String(sessionId)
      return id === '' ? null : `${PROMPTS_STORAGE_PREFIX}${id}`
    }

    /**
     * Per-Session prompt persistence over a Web Storage-compatible object.
     * Every Session owns its own key, so writes in one Session cannot alter
     * another Session's list. Listeners are notified for same-tab writes and
     * by the apply() storage listener for writes from other windows.
     * @param {() => Storage | undefined} resolveStorage - returns localStorage or undefined when unavailable.
     */
    function createPromptStorage(resolveStorage = () => window.localStorage) {
      const listeners = new Set()
      const storage = () => {
        try {
          return resolveStorage()
        } catch {
          return undefined
        }
      }

      function getRaw(sessionId) {
        const key = promptStorageKey(sessionId)
        if (key === null) return null
        const target = storage()
        if (target === undefined || target === null) return null
        try {
          return target.getItem(key)
        } catch {
          return null
        }
      }

      function write(sessionId, prompts) {
        const key = promptStorageKey(sessionId)
        if (key === null) return { ok: false, error: '当前会话不可用，无法保存提示词。' }
        if (!Array.isArray(prompts) || prompts.length > MAX_PROMPTS) {
          return { ok: false, error: `最多保存 ${MAX_PROMPTS} 条提示词。` }
        }
        const normalized = prompts.map(item => typeof item === 'string' ? item.trim() : '')
        if (normalized.some(item => item === '')) return { ok: false, error: '提示词不能为空。' }
        const target = storage()
        if (target === undefined || target === null) {
          return { ok: false, error: '当前环境不支持本地存储，无法保存提示词。' }
        }
        try {
          target.setItem(key, JSON.stringify(normalized))
        } catch (error) {
          return { ok: false, error: `无法保存到当前会话的本地存储：${String(error?.message ?? error)}` }
        }
        for (const listener of listeners) listener()
        return { ok: true }
      }

      function subscribe(listener) {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      }

      function notify() {
        for (const listener of listeners) listener()
      }

      return { keyOf: promptStorageKey, getRaw, write, subscribe, notify }
    }

    /** Keep transport codes in the console while showing a concise, actionable send error. */
    function userFacingSendError(error) {
      const raw = error instanceof Error ? error.message : String(error ?? '')
      const wrapped = raw.match(/^conversation\.send failed:\s*([^:]+):\s*([\s\S]+)$/)
      if (wrapped === null) return raw || '请稍后重试。'
      const code = wrapped[1].trim()
      const detail = wrapped[2].trim()
      const messages = {
        'session/not-found': '当前会话不存在或已关闭。',
        'session/agent-busy': '当前会话正忙，暂时无法发送，请稍后再试。',
        'session/writer-held': '当前会话正被另一个窗口使用，请稍后再试。',
        'gateway/cancelled': '发送已取消。',
      }
      return messages[code] ?? (detail || '请稍后重试。')
    }

    const TAIL_POLL_MS = 1000
    const TAIL_RETRY_MS = 2000
    const TAIL_MAX_FAILURES = 3
    const TAIL_AUTO_OPEN_WINDOW_MS = 10 * 60 * 1000

    /** Read the log path and initial tail that the Host embeds in a running result. */
    function parseRunOutcome(text) {
      const value = String(text ?? '')
      const lines = value.split(/\r?\n/)
      let logPath = ''
      let lineCount = 0
      let tailLines = []
      for (let index = 0; index < lines.length; index += 1) {
        const line = lines[index]
        if (line.startsWith('日志：') || line.startsWith('日志:')) logPath = line.slice(3).trim()
        const heading = line.match(/^最近日志（最后\s*(\d+)\s*行）[：:]\s*$/)
        if (heading !== null) {
          lineCount = Number(heading[1])
          tailLines = lines.slice(index + 1)
          break
        }
      }
      return {
        logPath,
        logName: logPath.split(/[\\/]/).pop() ?? '',
        lineCount,
        tailLines,
        firstLine: lines[0] ?? '',
        stillRunning: value.includes('仍在运行'),
      }
    }

    function commandGlyph() {
      return h('svg', {
        width: 14,
        height: 14,
        viewBox: '0 0 16 16',
        'aria-hidden': true,
        style: { flex: 'none', display: 'block', marginRight: '6px' },
      },
      h('rect', { x: 1.5, y: 2.5, width: 13, height: 11, rx: 2, fill: 'none', stroke: 'currentColor', strokeWidth: 1.2 }),
      h('path', { d: 'M5 6l2 2-2 2M8.5 10h3', fill: 'none', stroke: 'currentColor', strokeWidth: 1.2, strokeLinecap: 'round', strokeLinejoin: 'round' }))
    }

    function commandChevron(open) {
      return h('svg', {
        width: 14,
        height: 14,
        viewBox: '0 0 16 16',
        'aria-hidden': true,
        style: { flex: 'none', display: 'block', marginLeft: '6px', opacity: 0.7 },
      }, h('path', {
        d: open ? 'M4.5 6.25 8 9.75l3.5-3.5' : 'M6.25 4.5 9.75 8l-3.5 3.5',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.2,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
      }))
    }

    /**
     * Custom renderer for the `run-script` command row. The command itself is
     * still a normal one-shot DSH command; its Host half also exposes a
     * read-only tail endpoint so this row can keep showing the last log lines
     * while the script continues in the background.
     */
    function RunScriptCommandRow({ node }) {
      const outcome = node?.outcome
      const text = typeof outcome?.text === 'string' ? outcome.text : ''
      const parsed = useMemo(() => parseRunOutcome(text), [text])
      const [pollState, setPollState] = useState(null)
      const [tailLines, setTailLines] = useState(null)
      const [lineCount, setLineCount] = useState(0)
      const [exitCode, setExitCode] = useState(null)
      const [expanded, setExpanded] = useState(false)
      const autoOpened = useRef(false)
      const live = parsed.logName !== '' && parsed.stillRunning

      useEffect(() => {
        if (!live) return undefined
        let cancelled = false
        let failures = 0
        let timer
        const controller = new AbortController()
        const url = new URL('api/run-script-button/tail', document.baseURI)
        url.searchParams.set('log', parsed.logName)
        const poll = async () => {
          try {
            const response = await fetch(url, {
              cache: 'no-store',
              credentials: 'same-origin',
              signal: controller.signal,
            })
            if (!response.ok) throw new Error(`HTTP ${response.status}`)
            const data = await response.json()
            if (cancelled) return
            if (data?.ok !== true) throw new Error('tail unavailable')
            setTailLines(Array.isArray(data.lines) ? data.lines.map(String) : [])
            setLineCount(Number.isFinite(data.lineCount) ? data.lineCount : 0)
            setExitCode(Number.isInteger(data.exitCode) ? data.exitCode : null)
            setPollState(data.running === true)
            if (data.running === true) timer = setTimeout(poll, TAIL_POLL_MS)
          } catch {
            if (cancelled) return
            failures += 1
            if (failures < TAIL_MAX_FAILURES) timer = setTimeout(poll, TAIL_RETRY_MS)
          }
        }
        void poll()
        return () => {
          cancelled = true
          controller.abort()
          if (timer !== undefined) clearTimeout(timer)
        }
      }, [live, parsed.logName])

      useEffect(() => {
        if (autoOpened.current) return
        if (!parsed.logName || !parsed.stillRunning) return
        const time = node?.time
        const startedAt = typeof time === 'number' ? time : Date.parse(String(time ?? ''))
        if (!Number.isFinite(startedAt) || Math.abs(Date.now() - startedAt) > TAIL_AUTO_OPEN_WINDOW_MS) return
        autoOpened.current = true
        setExpanded(true)
      }, [node?.time, parsed.logName, parsed.stillRunning])

      const running = parsed.stillRunning && pollState !== false
      const liveFinished = parsed.stillRunning && pollState === false
      const exitFailed = liveFinished && Number.isInteger(exitCode) && exitCode !== 0
      const state = outcome === null
        ? 'running'
        : outcome.kind === 'error' || exitFailed
          ? 'error'
          : running ? 'running' : 'ok'
      let summary
      let body = null
      if (outcome === null) {
        summary = '正在运行…'
      } else if (parsed.stillRunning && parsed.logName !== '') {
        summary = running
          ? (parsed.firstLine || '仍在运行')
          : `运行结束${Number.isInteger(exitCode) ? `（退出码 ${exitCode}）` : ''}`
        const lines = Array.isArray(tailLines) ? tailLines : parsed.tailLines
        const count = lineCount > 0 ? lineCount : (parsed.lineCount > 0 ? parsed.lineCount : 10)
        body = [
          `日志：${parsed.logPath}`,
          `最后 ${count} 行日志：`,
          lines.length > 0 ? lines.join('\n') : '（暂无日志输出）',
        ].join('\n')
      } else {
        summary = text || (outcome.kind === 'error' ? '命令失败' : '命令完成')
        body = text.includes('\n') ? text : null
      }
      const clickable = body !== null
      const open = expanded && clickable

      return h('div', {
        style: { display: 'flex', flexDirection: 'column', minWidth: 0 },
        'data-run-script-command': '',
        'data-state': state,
      },
      h('button', {
        type: 'button',
        title: parsed.logPath || undefined,
        'aria-expanded': clickable ? open : undefined,
        disabled: !clickable,
        onClick: () => { if (clickable) setExpanded(value => !value) },
        style: {
          display: 'flex',
          alignItems: 'center',
          width: '100%',
          minWidth: 0,
          margin: 0,
          padding: 0,
          border: 0,
          background: 'transparent',
          font: 'inherit',
          textAlign: 'left',
          color: 'var(--dsw-alias-label-tertiary)',
          cursor: clickable ? 'pointer' : 'default',
          appearance: 'none',
        },
      },
      commandGlyph(),
      h('span', {
        style: { flex: 'none', fontWeight: 400, whiteSpace: 'nowrap' },
      }, node?.name ?? 'run-script'),
      h('span', {
        'aria-hidden': true,
        style: {
          flex: 'none',
          width: '2px',
          height: '2px',
          margin: '0 8px',
          borderRadius: '1px',
          background: 'var(--dsw-alias-label-caption)',
        },
      }),
      h('span', {
        style: {
          flex: 'auto',
          minWidth: 0,
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
          fontSize: 'var(--dsh-content-font-size-secondary, 13px)',
          lineHeight: 'calc(24px + var(--dsh-content-font-delta, 0px))',
          ...(state === 'error' ? { color: 'var(--dsw-alias-state-error-primary)' } : {}),
        },
      }, summary),
      clickable ? commandChevron(open) : null),
      open
        ? h('pre', {
            style: {
              margin: '4px 0 4px 4px',
              padding: '12px 16px',
              border: '0.5px solid var(--dsw-alias-border-l1)',
              borderRadius: 'var(--dsw-radius-lg)',
              background: 'var(--dsw-alias-markdown-code-block)',
              maxHeight: '260px',
              overflow: 'auto',
              color: state === 'error'
                ? 'var(--dsw-alias-state-error-primary)'
                : 'var(--dsw-alias-label-primary)',
              font: 'var(--dsw-font-markdown-code-block-small)',
              whiteSpace: 'pre-wrap',
              overflowWrap: 'anywhere',
            },
          }, body)
        : null)
    }

    /**
     * A real textarea mounted inside a shadow root.
     *
     * With a shadow textarea, document.activeElement is the non-editable host
     * while KeyboardEvent.composedPath() still exposes the real textarea.
     * DSH's shortcut adapter reads composedPath() and keeps treating this as
     * an editable region, while global plugins that only check
     * document.activeElement.tagName cannot claim the editor's Ctrl+Enter
     * shortcut for the main composer.
     */
    function PromptTextEditor({
      initialValue,
      label,
      describedBy,
      disabled,
      invalid,
      onInput,
      onSave,
      textareaRef,
    }) {
      const hostRef = useRef(null)
      const callbacks = useRef({ onInput, onSave })
      callbacks.current = { onInput, onSave }

      useLayoutEffect(() => {
        const host = hostRef.current
        if (host === null) return undefined
        const root = host.shadowRoot ?? host.attachShadow({ mode: 'open' })
        root.replaceChildren()
        const style = document.createElement('style')
        style.textContent = [
          ':host { display: block; width: 100%; }',
          'textarea { display: block; box-sizing: border-box; width: 100%; min-height: 56px; max-height: 180px; margin: 0; padding: 8px 9px; resize: vertical; border: 1px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-sm); background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); font: inherit; font-size: 13px; line-height: 20px; outline: none; }',
          'textarea[aria-invalid="true"] { border-color: var(--dsw-alias-state-error-primary); }',
          'textarea:focus { border-color: var(--dsw-alias-state-business-primary); }',
          'textarea:disabled { opacity: 0.6; }',
        ].join('\n')
        const textarea = document.createElement('textarea')
        textarea.rows = 2
        textarea.spellcheck = false
        textarea.value = initialValue
        textarea.disabled = disabled
        textarea.setAttribute('aria-label', label)
        if (describedBy !== '') textarea.setAttribute('aria-describedby', describedBy)
        if (invalid) textarea.setAttribute('aria-invalid', 'true')
        textarea.addEventListener('input', () => {
          callbacks.current.onInput(textarea.value)
        })
        textarea.addEventListener('keydown', (event) => {
          if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey)) return
          if (event.shiftKey || event.altKey) return
          event.preventDefault()
          event.stopPropagation()
          if (!event.isComposing && !event.repeat) callbacks.current.onSave()
        })
        root.append(style, textarea)
        textareaRef.current = textarea
        return () => {
          textareaRef.current = null
          root.replaceChildren()
        }
      }, [])

      useLayoutEffect(() => {
        const textarea = textareaRef.current
        if (textarea === null) return
        textarea.disabled = disabled
      }, [disabled, textareaRef])

      useLayoutEffect(() => {
        const textarea = textareaRef.current
        if (textarea === null) return
        textarea.setAttribute('aria-label', label)
        if (invalid) textarea.setAttribute('aria-invalid', 'true')
        else textarea.removeAttribute('aria-invalid')
      }, [invalid, label, textareaRef])

      return h('div', {
        ref: hostRef,
        'data-prompt-shadow-editor': '',
        style: { display: 'block', width: '100%', marginTop: '6px' },
      })
    }

    /**
     * @param {object} props - injected settings/actions plus the standard Session slot props.
     * @returns {React.ReactElement | null} the header action and its prompt popover.
     */
    function RunScriptButton({
      form,
      sessionId,
      promptStorage,
      runScript,
      chooseScript,
      sendPrompt,
      useProjection,
      useDocumentPortal,
    }) {
      const [activity, setActivity] = useState(null)
      const [hoveredControl, setHoveredControl] = useState(null)
      const [failure, setFailure] = useState(null)
      const [liveMessage, setLiveMessage] = useState('')
      const [menuOpen, setMenuOpen] = useState(false)
      const [menuPosition, setMenuPosition] = useState(null)
      const [editing, setEditing] = useState(null)
      const [editText, setEditText] = useState('')
      const [editError, setEditError] = useState('')
      const [savingEdit, setSavingEdit] = useState(false)
      const [sendingPrompt, setSendingPrompt] = useState(null)
      const [savingOrder, setSavingOrder] = useState(false)
      const [dragState, setDragState] = useState(null)
      const [panelMessage, setPanelMessage] = useState(null)
      const promptActionBusy = savingEdit || sendingPrompt !== null || savingOrder
      const promptInteractionLocked = promptActionBusy || editing !== null
      const inFlight = useRef(false)
      const rootRef = useRef(null)
      const arrowRef = useRef(null)
      const panelRef = useRef(null)
      const listRef = useRef(null)
      const editRef = useRef(null)
      const menuOpenRef = useRef(false)
      const actionBusyRef = useRef(false)
      const dragRef = useRef(null)
      menuOpenRef.current = menuOpen
      actionBusyRef.current = promptActionBusy
      const menuId = useId()
      const headingId = useId()
      const Portal = typeof useDocumentPortal === 'function' ? useDocumentPortal() : React.Fragment

      const subscribe = useCallback((listener) => form.subscribe(listener), [form])
      const getSnapshot = useCallback(() => form.getSnapshot(), [form])
      const snapshot = useSyncExternalStore(subscribe, getSnapshot)
      const value = snapshot.value ?? {}
      const enabled = value.enabled !== false
      // The working directory is the workspace identity for this plugin. The
      // wire projection keeps it current as the session's workspace changes,
      // so the label reflects the right workspace without any extra RPC.
      const workspaceDirectory = typeof useProjection === 'function'
        ? useProjection('workingDirectory')
        : ''
      // Normalize once: drop any legacy "运行" prefix so it never appears in
      // the visible text, tooltip, or accessible name. Full value (without the
      // prefix) is kept for title / aria-label; only visible text is truncated.
      const label = stripRunPrefix(effectiveLabel(value, workspaceDirectory, sessionId))
      const fallbackPrompts = useMemo(() => normalizeDefaultPrompts(value.prompts), [value.prompts])
      const subscribePrompts = useCallback(
        listener => promptStorage.subscribe(listener),
        [promptStorage],
      )
      const getStoredPrompts = useCallback(
        () => promptStorage.getRaw(sessionId),
        [promptStorage, sessionId],
      )
      const storedPrompts = useSyncExternalStore(subscribePrompts, getStoredPrompts)
      const prompts = useMemo(
        () => resolveSessionPrompts(storedPrompts, fallbackPrompts),
        [storedPrompts, fallbackPrompts],
      )
      const menuVisible = menuOpen && menuPosition !== null
      const hoverOn = useCallback((key) => () => { setHoveredControl(key) }, [])
      const hoverOff = useCallback((key) => () => {
        setHoveredControl(current => current === key ? null : current)
      }, [])

      const announceFailure = useCallback((message) => {
        setFailure(message)
        const firstLine = String(message).split('\n')[0]
        setLiveMessage(`操作失败：${firstLine}`)
      }, [])

      const closeMenu = useCallback((restoreFocus = false) => {
        if (restoreFocus) arrowRef.current?.focus()
        setMenuOpen(false)
        setMenuPosition(null)
        dragRef.current = null
        setDragState(null)
        setEditing(null)
        setEditText('')
        setEditError('')
        setPanelMessage(null)
      }, [])

      // A Session switch always shows that Session's prompt list. Any edit
      // that was still open belongs to the old Session and must not leak into
      // the newly selected Session.
      useEffect(() => {
        closeMenu(false)
        setSendingPrompt(null)
        setFailure(null)
      }, [closeMenu, sessionId])

      // Run the configured script on left-click.
      const onClick = useCallback(async () => {
        if (inFlight.current) return
        inFlight.current = true
        setActivity('run')
        setFailure(null)
        setLiveMessage('正在运行脚本')
        try {
          const response = await runScript()
          if (response?.ok !== true) {
            announceFailure(response?.error?.message ?? '命令未执行')
            return
          }
          const outcome = response.value?.result
          if (outcome === undefined || outcome.kind !== 'success') {
            announceFailure(outcome?.text ?? '命令未执行')
            return
          }
          setLiveMessage('脚本已运行')
        } catch (error) {
          announceFailure(error instanceof Error ? error.message : String(error))
          console.error('[run-script-button] run request failed', error)
        } finally {
          inFlight.current = false
          setActivity(null)
        }
      }, [announceFailure, runScript])

      // Right-click opens the native picker; the Host saves the chosen path
      // into this entry's config before answering.
      const onContextMenu = useCallback(async (event) => {
        event.preventDefault()
        if (actionBusyRef.current) return
        closeMenu(false)
        if (inFlight.current) return
        inFlight.current = true
        setActivity('choose')
        setFailure(null)
        setLiveMessage('正在选择脚本')
        try {
          const response = await chooseScript()
          if (response?.ok !== true) {
            announceFailure(response?.error?.message ?? '无法打开脚本选择器')
            return
          }
          const outcome = response.value?.result
          if (outcome === undefined || outcome.kind !== 'success') {
            announceFailure(outcome?.text ?? '选择脚本失败')
            return
          }
          const text = String(outcome.text ?? '')
          if (text.startsWith('已取消')) {
            setLiveMessage('已取消选择脚本')
            return
          }
          setLiveMessage('脚本已配置')
        } catch (error) {
          announceFailure(error instanceof Error ? error.message : String(error))
          console.error('[run-script-button] choose request failed', error)
        } finally {
          inFlight.current = false
          setActivity(null)
        }
      }, [announceFailure, chooseScript, closeMenu])

      const toggleMenu = useCallback(() => {
        if (menuOpen) {
          if (actionBusyRef.current) return
          closeMenu(true)
          return
        }
        setMenuOpen(true)
        setPanelMessage(null)
      }, [closeMenu, menuOpen])

      const cancelEdit = useCallback(() => {
        const target = editing
        setEditing(null)
        setEditText('')
        setEditError('')
        if (target !== null) {
          requestAnimationFrame(() => {
            if (target.mode === 'add') {
              panelRef.current?.querySelector('[data-prompt-add]')?.focus()
            } else {
              panelRef.current?.querySelector(`[data-prompt-edit="${target.index}"]`)?.focus()
            }
          })
        }
      }, [editing])

      const beginEdit = useCallback((index) => {
        if (promptInteractionLocked) return
        const original = prompts[index]
        if (typeof original !== 'string') return
        setEditing({ mode: 'edit', index, original })
        setEditText(original)
        setEditError('')
        setPanelMessage(null)
      }, [promptInteractionLocked, prompts])

      const beginAdd = useCallback(() => {
        if (promptInteractionLocked) return
        if (prompts.length >= MAX_PROMPTS) {
          const message = `当前会话最多保存 ${MAX_PROMPTS} 条提示词。`
          setPanelMessage({ tone: 'error', text: message })
          setLiveMessage(message)
          return
        }
        setEditing({ mode: 'add' })
        setEditText('')
        setEditError('')
        setPanelMessage(null)
      }, [promptInteractionLocked, prompts.length])

      const saveEdit = useCallback(async () => {
        if (editing === null || savingEdit) return
        const target = editing
        const trimmed = editText.trim()
        if (trimmed === '') {
          setEditError('')
          setLiveMessage('提示词不能为空。')
          editRef.current?.focus()
          return
        }
        let nextPrompts
        if (target.mode === 'add') {
          nextPrompts = addPrompt(prompts, trimmed)
          if (nextPrompts === null) {
            const message = prompts.length >= MAX_PROMPTS
              ? `当前会话最多保存 ${MAX_PROMPTS} 条提示词。`
              : '提示词不能为空。'
            setEditError(message)
            setLiveMessage(message)
            return
          }
        } else {
          if (typeof prompts[target.index] !== 'string') {
            setEditError('这条提示词已不存在，请取消后重新选择。')
            return
          }
          if (prompts[target.index] !== target.original) {
            setEditError('这条提示词已在其他窗口中修改，请取消后重新编辑。')
            return
          }
          if (trimmed === prompts[target.index]) {
            setEditing(null)
            setEditText('')
            setEditError('')
            setPanelMessage({ tone: 'success', text: `第 ${target.index + 1} 条未修改。` })
            setLiveMessage(`第 ${target.index + 1} 条提示词未修改`)
            requestAnimationFrame(() => {
              panelRef.current?.querySelector(`[data-prompt-edit="${target.index}"]`)?.focus()
            })
            return
          }
          nextPrompts = replacePrompt(prompts, target.index, trimmed)
          if (nextPrompts === null) {
            setEditError('提示词不能为空。')
            return
          }
        }
        setSavingEdit(true)
        setEditError('')
        setPanelMessage(null)
        let restoreEditorFocus = false
        try {
          const result = promptStorage.write(sessionId, nextPrompts)
          if (!result.ok) {
            setEditError(`保存失败：${result.error}`)
            setLiveMessage(`提示词保存失败：${result.error}`)
            restoreEditorFocus = true
            return
          }
          const newIndex = target.mode === 'add' ? nextPrompts.length - 1 : target.index
          setEditing(null)
          setEditText('')
          setEditError('')
          setPanelMessage({
            tone: 'success',
            text: target.mode === 'add'
              ? `第 ${newIndex + 1} 条提示词已添加。`
              : `第 ${newIndex + 1} 条提示词已保存。`,
          })
          setLiveMessage(
            target.mode === 'add'
              ? `第 ${newIndex + 1} 条提示词已添加，仅当前会话生效`
              : `第 ${newIndex + 1} 条提示词已保存，仅当前会话生效`,
          )
          requestAnimationFrame(() => {
            panelRef.current?.querySelector(`[data-prompt-edit="${newIndex}"]`)?.focus()
          })
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          setEditError(`保存失败：${message}`)
          setLiveMessage(`提示词保存失败：${message}`)
          console.error('[run-script-button] prompt save failed', error)
          restoreEditorFocus = true
        } finally {
          setSavingEdit(false)
          if (restoreEditorFocus) {
            requestAnimationFrame(() => editRef.current?.focus())
          }
        }
      }, [editText, editing, promptStorage, prompts, savingEdit, sessionId])

      const sendPromptAt = useCallback(async (index) => {
        if (promptInteractionLocked) return
        const text = prompts[index] ?? ''
        if (text.trim() === '') {
          setPanelMessage({ tone: 'error', text: '这条提示词为空，请先编辑后再发送。' })
          return
        }
        if (typeof sendPrompt !== 'function') {
          setPanelMessage({ tone: 'error', text: '当前版本不支持发送提示词。' })
          return
        }
        setSendingPrompt(index)
        setPanelMessage(null)
        setLiveMessage(`正在发送第 ${index + 1} 条提示词`)
        try {
          await sendPrompt(text)
          setLiveMessage(`第 ${index + 1} 条提示词已发送`)
          if (menuOpenRef.current) closeMenu(true)
        } catch (error) {
          const message = userFacingSendError(error)
          setPanelMessage({ tone: 'error', text: `发送失败：${message}` })
          setLiveMessage(`发送提示词失败：${message}`)
          console.error('[run-script-button] prompt send failed', error)
        } finally {
          setSendingPrompt(null)
        }
      }, [closeMenu, promptInteractionLocked, prompts, sendPrompt])

      const persistPromptOrder = useCallback(async (fromIndex, toIndex) => {
        if (fromIndex === toIndex || fromIndex < 0 || toIndex < 0
          || fromIndex >= prompts.length || toIndex >= prompts.length) return
        const nextPrompts = movePrompt(prompts, fromIndex, toIndex)
        if (nextPrompts === null) return
        setSavingOrder(true)
        setPanelMessage(null)
        setLiveMessage(`正在保存提示词顺序：第 ${fromIndex + 1} 条移到第 ${toIndex + 1} 条`)
        try {
          const result = promptStorage.write(sessionId, nextPrompts)
          if (!result.ok) {
            setPanelMessage({ tone: 'error', text: `顺序保存失败：${result.error}` })
            setLiveMessage(`提示词顺序保存失败：${result.error}`)
            return
          }
          setPanelMessage({
            tone: 'success',
            text: `第 ${fromIndex + 1} 条已移到第 ${toIndex + 1} 条，顺序已保存。`,
          })
          setLiveMessage(`提示词顺序已保存（仅当前会话），第 ${fromIndex + 1} 条已移到第 ${toIndex + 1} 条`)
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          setPanelMessage({ tone: 'error', text: `顺序保存失败：${message}` })
          setLiveMessage(`提示词顺序保存失败：${message}`)
          console.error('[run-script-button] prompt reorder save failed', error)
        } finally {
          setSavingOrder(false)
        }
      }, [promptStorage, prompts, savingOrder, sessionId])

      const deletePromptAt = useCallback((index) => {
        if (promptInteractionLocked) return
        const nextPrompts = deletePrompt(prompts, index)
        if (nextPrompts === null) return
        const result = promptStorage.write(sessionId, nextPrompts)
        if (!result.ok) {
          setPanelMessage({ tone: 'error', text: `删除失败：${result.error}` })
          setLiveMessage(`提示词删除失败：${result.error}`)
          return
        }
        setPanelMessage({ tone: 'success', text: `第 ${index + 1} 条提示词已删除。` })
        setLiveMessage(`第 ${index + 1} 条提示词已删除，仅当前会话生效`)
        requestAnimationFrame(() => {
          const selector = nextPrompts.length === 0
            ? '[data-prompt-add]'
            : index < nextPrompts.length
              ? `[data-prompt-edit="${index}"]`
              : `[data-prompt-edit="${nextPrompts.length - 1}"]`
          panelRef.current?.querySelector(selector)?.focus()
        })
      }, [promptInteractionLocked, promptStorage, prompts, sessionId])

      const findInsertionIndex = useCallback((clientY) => {
        const list = listRef.current
        if (list === null) return null
        const rows = list.querySelectorAll('[data-prompt-row]')
        for (let index = 0; index < rows.length; index += 1) {
          const rect = rows[index].getBoundingClientRect()
          if (clientY < rect.top + rect.height / 2) return index
        }
        return rows.length
      }, [])

      const beginPromptDrag = useCallback((event, index) => {
        if (event.button !== 0 || promptInteractionLocked || dragRef.current !== null) return
        event.preventDefault()
        const drag = {
          pointerId: event.pointerId,
          fromIndex: index,
          insertion: index + 1,
        }
        dragRef.current = drag
        setDragState(drag)
        setPanelMessage(null)
        setLiveMessage(`正在拖动第 ${index + 1} 条提示词`)
        try {
          event.currentTarget.setPointerCapture(event.pointerId)
        } catch {
          // Pointer capture is optional; row bounds still drive the drop target.
        }
      }, [promptInteractionLocked])

      const movePromptDrag = useCallback((event) => {
        const drag = dragRef.current
        if (drag === null || drag.pointerId !== event.pointerId) return
        event.preventDefault()
        const insertion = findInsertionIndex(event.clientY)
        if (insertion === null || insertion === drag.insertion) return
        drag.insertion = insertion
        setDragState({ ...drag })
      }, [findInsertionIndex])

      const cancelPromptDrag = useCallback(() => {
        const drag = dragRef.current
        if (drag === null) return
        dragRef.current = null
        setDragState(null)
        setLiveMessage('已取消调整提示词顺序')
        try {
          panelRef.current?.querySelector(`[data-prompt-drag="${drag.fromIndex}"]`)
            ?.releasePointerCapture(drag.pointerId)
        } catch {
          // Capture may already belong to the browser after pointer cancellation.
        }
      }, [])

      const finishPromptDrag = useCallback((event, cancelled = false) => {
        const drag = dragRef.current
        if (drag === null || drag.pointerId !== event.pointerId) return
        dragRef.current = null
        setDragState(null)
        try {
          if (event.currentTarget.hasPointerCapture(event.pointerId)) {
            event.currentTarget.releasePointerCapture(event.pointerId)
          }
        } catch {
          // The browser may have released capture already.
        }
        if (cancelled) {
          setLiveMessage('已取消调整提示词顺序')
          return
        }
        const target = drag.insertion > drag.fromIndex ? drag.insertion - 1 : drag.insertion
        if (target === drag.fromIndex) {
          setLiveMessage('提示词顺序未改变')
          return
        }
        void persistPromptOrder(drag.fromIndex, target)
      }, [persistPromptOrder])

      const losePromptDrag = useCallback((event) => {
        const drag = dragRef.current
        if (drag === null || drag.pointerId !== event.pointerId) return
        dragRef.current = null
        setDragState(null)
      }, [])

      // Positioning is cached and refreshed by the browser before paint; the
      // panel is portaled outside the header so the conversation column cannot
      // clip or cover it.
      useLayoutEffect(() => {
        if (!menuOpen) return undefined
        const updatePosition = () => {
          const rect = arrowRef.current?.getBoundingClientRect()
          if (rect === undefined) return
          const width = Math.min(400, Math.max(200, window.innerWidth - 24))
          const rightLimit = Math.max(12, window.innerWidth - width - 12)
          const right = Math.min(Math.max(12, window.innerWidth - rect.right), rightLimit)
          const top = Math.max(8, rect.bottom + 6)
          const maxHeight = Math.max(160, window.innerHeight - top - 12)
          setMenuPosition(previous => (
            previous !== null
            && previous.top === top
            && previous.right === right
            && previous.width === width
            && previous.maxHeight === maxHeight
              ? previous
              : { top, right, width, maxHeight }
          ))
        }
        updatePosition()
        window.addEventListener('resize', updatePosition)
        window.addEventListener('scroll', updatePosition, true)
        return () => {
          window.removeEventListener('resize', updatePosition)
          window.removeEventListener('scroll', updatePosition, true)
        }
      }, [menuOpen])

      // Opening moves focus into the popover (standard menu behavior); resizing
      // or scrolling the same open panel does not steal focus back repeatedly.
      useEffect(() => {
        if (!menuVisible) return undefined
        const frame = requestAnimationFrame(() => {
          const firstPrompt = panelRef.current?.querySelector('[data-prompt-send]:not(:disabled)')
          if (firstPrompt instanceof HTMLElement) firstPrompt.focus()
          else panelRef.current?.focus()
        })
        return () => cancelAnimationFrame(frame)
      }, [menuVisible])

      useEffect(() => {
        if (editing === null) return undefined
        const frame = requestAnimationFrame(() => {
          const editor = editRef.current
          if (editor === null) return
          editor.focus()
          try {
            editor.setSelectionRange(editor.value.length, editor.value.length)
          } catch {
            // Selection APIs are unavailable on some test doubles; focus still works.
          }
        })
        return () => cancelAnimationFrame(frame)
      }, [editing])

      // Dismissal works from the portal as well as the trigger. Escape cancels
      // an edit first, then closes the popover and returns focus to its arrow.
      useEffect(() => {
        if (!menuOpen) return undefined
        const onPointerDown = (event) => {
          const target = event.target
          if (!(target instanceof Node)) return
          if (rootRef.current?.contains(target) || panelRef.current?.contains(target)) return
          if (actionBusyRef.current) return
          closeMenu(false)
        }
        const onKeyDown = (event) => {
          if (event.isComposing || event.key !== 'Escape' || event.defaultPrevented) return
          if (actionBusyRef.current) return
          event.preventDefault()
          event.stopPropagation()
          if (dragRef.current !== null) {
            cancelPromptDrag()
            return
          }
          if (editing !== null) {
            cancelEdit()
            return
          }
          const focusInsidePanel = panelRef.current?.contains(document.activeElement) ?? false
          closeMenu(focusInsidePanel || document.activeElement === arrowRef.current)
        }
        const onFocusIn = (event) => {
          const target = event.target
          if (!(target instanceof Node)) return
          if (rootRef.current?.contains(target) || panelRef.current?.contains(target)) return
          if (actionBusyRef.current) return
          closeMenu(false)
        }
        document.addEventListener('pointerdown', onPointerDown, true)
        document.addEventListener('keydown', onKeyDown, true)
        document.addEventListener('focusin', onFocusIn)
        return () => {
          document.removeEventListener('pointerdown', onPointerDown, true)
          document.removeEventListener('keydown', onKeyDown, true)
          document.removeEventListener('focusin', onFocusIn)
        }
      }, [cancelEdit, cancelPromptDrag, closeMenu, editing, menuOpen])

      // The component hides itself while the configured switch is off, and
      // waits for the first settings snapshot so the label does not flash.
      if (snapshot.status === 'loading') return null
      if (!enabled) return null

      const busy = activity !== null
      const accessibleLabel = activity === 'run'
        ? `${label}，正在运行`
        : activity === 'choose'
          ? '正在选择脚本'
          : failure !== null ? `${label}，失败` : `${label}，右键选择脚本`
      const buttonTitle = activity === 'run'
        ? `正在运行 ${label}`
        : activity === 'choose'
          ? '正在选择脚本…'
          : failure ?? `${label}（左键运行，右键选择脚本）`
      // Visible text goes through the shared formatter: no "运行" prefix and
      // at most 5 Han / 10 ASCII display units, with "..." on overflow. The
      // full label stays in `title` / `aria-label` for tooltips and a11y.
      const baseText = displayText(label)
      const buttonText = activity === 'run'
        ? `${baseText}…`
        : activity === 'choose'
          ? displayText('选择脚本')
          : failure === null ? baseText : `${baseText} · 失败`

      const groupStyle = {
        display: 'inline-flex',
        alignItems: 'stretch',
        height: '28px',
        maxWidth: '288px',
        minWidth: '0',
        boxSizing: 'border-box',
        border: '0.5px solid var(--dsw-alias-border-l3)',
        borderRadius: 'var(--dsw-radius-md)',
        background: 'transparent',
        color: 'var(--dsw-alias-label-secondary)',
        fontFamily: 'inherit',
        fontSize: '13px',
        fontWeight: 500,
        lineHeight: '16px',
        whiteSpace: 'nowrap',
        verticalAlign: 'middle',
        overflow: 'hidden',
      }
      const mainButtonStyle = {
        display: 'inline-flex',
        alignItems: 'center',
        gap: '6px',
        flex: '0 1 auto',
        height: '100%',
        maxWidth: '260px',
        minWidth: '0',
        margin: 0,
        padding: '0 4px 0 10px',
        border: 0,
        borderRadius: '0',
        backgroundColor: hoveredControl === 'run' && !busy
          ? 'var(--dsw-alias-interactive-bg-hover)'
          : 'transparent',
        color: 'inherit',
        font: 'inherit',
        cursor: busy ? 'default' : 'pointer',
        opacity: busy ? 0.65 : 1,
        appearance: 'none',
      }
      const arrowStyle = {
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        flex: 'none',
        width: '26px',
        height: '100%',
        margin: 0,
        padding: 0,
        border: 0,
        borderLeft: '0.5px solid var(--dsw-alias-border-l2)',
        borderRadius: '0',
        backgroundColor: menuVisible || hoveredControl === 'arrow'
          ? 'var(--dsw-alias-interactive-bg-hover)'
          : 'transparent',
        color: 'inherit',
        cursor: 'pointer',
        appearance: 'none',
      }
      const smallSecondaryButtonStyle = (disabled = false) => ({
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        minHeight: '26px',
        boxSizing: 'border-box',
        margin: 0,
        padding: '0 10px',
        border: '0.5px solid var(--dsw-alias-border-l2)',
        borderRadius: 'var(--dsw-radius-sm)',
        background: 'transparent',
        color: 'var(--dsw-alias-label-secondary)',
        font: 'inherit',
        fontSize: '12px',
        lineHeight: '18px',
        whiteSpace: 'nowrap',
        cursor: disabled ? 'default' : 'pointer',
        opacity: disabled ? 0.55 : 1,
        appearance: 'none',
      })
      const smallPrimaryButtonStyle = (disabled, hovered) => ({
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        minHeight: '26px',
        boxSizing: 'border-box',
        margin: 0,
        padding: '0 12px',
        border: 0,
        borderRadius: 'var(--dsw-radius-sm)',
        backgroundColor: disabled
          ? 'var(--dsw-alias-button-primary-fill)'
          : hovered ? 'var(--dsw-alias-button-primary-hover)' : 'var(--dsw-alias-button-primary-fill)',
        color: 'var(--dsw-alias-label-primary-foreground)',
        font: 'inherit',
        fontSize: '12px',
        fontWeight: 500,
        lineHeight: '18px',
        whiteSpace: 'nowrap',
        cursor: disabled ? 'default' : 'pointer',
        opacity: disabled ? 0.55 : 1,
        appearance: 'none',
      })

      const mainButton = h('button', {
        type: 'button',
        'data-run-script-button': '',
        title: buttonTitle,
        'aria-label': accessibleLabel,
        'aria-busy': busy ? 'true' : undefined,
        'aria-disabled': busy ? 'true' : undefined,
        onClick,
        onMouseEnter: hoverOn('run'),
        onMouseLeave: hoverOff('run'),
        style: mainButtonStyle,
      }, playIcon(), h('span', {
        style: { overflow: 'hidden', textOverflow: 'ellipsis', minWidth: '0' },
      }, buttonText))

      const arrowButton = h('button', {
        type: 'button',
        ref: arrowRef,
        'data-run-script-prompts-toggle': '',
        title: menuOpen ? '收起常用提示词' : '展开常用提示词',
        'aria-label': menuOpen ? '收起常用提示词' : '展开常用提示词',
        'aria-haspopup': 'dialog',
        'aria-expanded': menuOpen ? 'true' : 'false',
        'aria-controls': menuOpen ? menuId : undefined,
        onClick: toggleMenu,
        onMouseEnter: hoverOn('arrow'),
        onMouseLeave: hoverOff('arrow'),
        style: arrowStyle,
      }, h('span', {
        'aria-hidden': true,
        style: {
          display: 'inline-flex',
          transform: menuOpen ? 'rotate(180deg)' : 'none',
        },
      }, promptChevron()))

      const renderPromptEditor = (editor, index) => {
        const isNew = editor.mode === 'add'
        const editEmpty = editText.trim() === ''
        const editHelperId = `${menuId}-prompt-help-${isNew ? 'new' : index}`
        const editorLabel = isNew ? '新增提示词' : `编辑第 ${index + 1} 条提示词`
        return h('div', {
          key: isNew ? 'new' : index,
          role: 'listitem',
          'data-prompt-editor': isNew ? 'new' : String(index),
          style: {
            boxSizing: 'border-box',
            padding: '9px 10px 8px',
            border: '0.5px solid var(--dsw-alias-border-l2)',
            borderRadius: 'var(--dsw-radius-md)',
            backgroundColor: 'var(--dsw-alias-bg-layer-1)',
          },
        },
        h('span', {
          style: {
            display: 'block',
            fontSize: '12px',
            lineHeight: '18px',
            color: 'var(--dsw-alias-label-tertiary)',
          },
        }, editorLabel),
        h(PromptTextEditor, {
          initialValue: editText,
          label: editorLabel,
          describedBy: editHelperId,
          disabled: savingEdit,
          invalid: editEmpty,
          textareaRef: editRef,
          onInput: (value) => {
            setEditText(value)
            setEditError('')
          },
          onSave: () => { void saveEdit() },
        }),
        editError === ''
          ? null
          : h('div', {
              style: {
                marginTop: '4px',
                color: 'var(--dsw-alias-state-error-primary)',
                fontSize: '12px',
                lineHeight: '18px',
              },
            }, editError),
        h('div', {
          style: {
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '8px',
            marginTop: '6px',
          },
        },
        h('span', {
          id: editHelperId,
          style: {
            fontSize: '12px',
            lineHeight: '18px',
            color: editEmpty
              ? 'var(--dsw-alias-state-error-primary)'
              : 'var(--dsw-alias-label-tertiary)',
          },
        }, editEmpty ? '提示词不能为空。' : 'Ctrl+Enter 保存'),
        h('div', { style: { display: 'flex', gap: '6px' } },
          h('button', {
            type: 'button',
            onClick: cancelEdit,
            onMouseEnter: savingEdit ? undefined : hoverOn('cancel'),
            onMouseLeave: hoverOff('cancel'),
            disabled: savingEdit,
            style: {
              ...smallSecondaryButtonStyle(savingEdit),
              backgroundColor: hoveredControl === 'cancel' && !savingEdit
                ? 'var(--dsw-alias-interactive-bg-hover)'
                : 'transparent',
            },
          }, '取消'),
          h('button', {
            type: 'button',
            onClick: () => { void saveEdit() },
            onMouseEnter: hoverOn('save'),
            onMouseLeave: hoverOff('save'),
            disabled: savingEdit,
            'aria-busy': savingEdit ? 'true' : undefined,
            style: smallPrimaryButtonStyle(savingEdit, hoveredControl === 'save'),
          }, savingEdit ? '保存中…' : '保存'))))
      }

      const promptItems = prompts.map((prompt, index) => {
        if (editing !== null && editing.mode === 'edit' && editing.index === index) {
          return renderPromptEditor(editing, index)
        }

        const empty = prompt.trim() === ''
        const rowInteractionLocked = promptInteractionLocked || dragState !== null
        const sendDisabled = rowInteractionLocked || empty
        const sendTitle = empty
          ? '提示词为空，请先编辑'
          : editing !== null
            ? '请先保存或取消当前编辑'
            : savingOrder
              ? '正在保存顺序，请稍候'
              : sendingPrompt !== null
                ? '正在发送提示词'
                : `发送：${prompt}`
        const editTitle = rowInteractionLocked ? '请先完成当前操作' : `编辑第 ${index + 1} 条提示词`
        const deleteTitle = rowInteractionLocked
          ? '请先完成当前操作'
          : `删除第 ${index + 1} 条提示词（仅当前会话）`
        let dropEdge = null
        if (dragState !== null) {
          const target = dragState.insertion > dragState.fromIndex
            ? dragState.insertion - 1
            : dragState.insertion
          if (target !== dragState.fromIndex) {
            if (index === dragState.insertion) dropEdge = 'top'
            else if (dragState.insertion === prompts.length && index === prompts.length - 1) {
              dropEdge = 'bottom'
            }
          }
        }
        const dragActive = dragState !== null && dragState.fromIndex === index
        return h('div', {
          key: index,
          role: 'listitem',
          'data-prompt-row': String(index),
          style: {
            position: 'relative',
            display: 'flex',
            alignItems: 'stretch',
            gap: '2px',
            minWidth: '0',
            borderRadius: 'var(--dsw-radius-md)',
            opacity: dragActive ? 0.55 : 1,
          },
        },
        dropEdge === null ? null : h('div', {
          'aria-hidden': true,
          style: {
            position: 'absolute',
            left: '2px',
            right: '2px',
            top: dropEdge === 'top' ? '-3px' : 'auto',
            bottom: dropEdge === 'bottom' ? '-3px' : 'auto',
            zIndex: 1,
            height: '2px',
            borderRadius: '1px',
            backgroundColor: 'var(--dsw-alias-state-business-primary)',
            pointerEvents: 'none',
          },
        }),
        h('button', {
          type: 'button',
          'data-prompt-drag': String(index),
          title: promptInteractionLocked ? '请先完成当前操作' : '按住拖动调整顺序',
          'aria-label': `拖动第 ${index + 1} 条提示词以调整顺序`,
          disabled: promptInteractionLocked,
          onPointerDown: (event) => beginPromptDrag(event, index),
          onPointerMove: movePromptDrag,
          onPointerUp: (event) => finishPromptDrag(event, false),
          onPointerCancel: (event) => finishPromptDrag(event, true),
          onLostPointerCapture: losePromptDrag,
          onMouseEnter: hoverOn(`drag-${index}`),
          onMouseLeave: hoverOff(`drag-${index}`),
          style: {
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            flex: 'none',
            alignSelf: 'stretch',
            width: '22px',
            margin: 0,
            padding: 0,
            border: 0,
            borderRadius: 'var(--dsw-radius-sm)',
            backgroundColor: dragActive || hoveredControl === `drag-${index}`
              ? 'var(--dsw-alias-interactive-bg-hover)'
              : 'transparent',
            color: dragActive
              ? 'var(--dsw-alias-state-business-primary)'
              : 'var(--dsw-alias-label-tertiary)',
            cursor: promptInteractionLocked ? 'default' : dragActive ? 'grabbing' : 'grab',
            opacity: promptInteractionLocked ? 0.45 : 1,
            touchAction: 'none',
            userSelect: 'none',
            appearance: 'none',
          },
        }, dragHandleIcon()),
        h('button', {
          type: 'button',
          'data-prompt-send': String(index),
          title: sendTitle,
          'aria-label': `发送第 ${index + 1} 条提示词：${prompt}`,
          'aria-busy': sendingPrompt === index ? 'true' : undefined,
          disabled: sendDisabled,
          onClick: () => { void sendPromptAt(index) },
          onMouseEnter: hoverOn(`send-${index}`),
          onMouseLeave: hoverOff(`send-${index}`),
          style: {
            display: 'flex',
            alignItems: 'flex-start',
            flex: '1 1 auto',
            minWidth: '0',
            margin: 0,
            padding: '8px 8px 8px 4px',
            border: 0,
            borderRadius: 'var(--dsw-radius-sm)',
            backgroundColor: hoveredControl === `send-${index}` && !sendDisabled
              ? 'var(--dsw-alias-interactive-bg-hover)'
              : 'transparent',
            color: 'var(--dsw-alias-label-primary)',
            font: 'inherit',
            fontSize: '13px',
            fontWeight: 400,
            lineHeight: '20px',
            textAlign: 'left',
            whiteSpace: 'normal',
            cursor: sendDisabled ? 'default' : 'pointer',
            opacity: sendDisabled && !empty ? 0.55 : empty ? 0.55 : 1,
            appearance: 'none',
          },
        },
        h('span', {
          style: {
            flex: '1 1 auto',
            minWidth: '0',
            whiteSpace: 'pre-wrap',
            overflowWrap: 'anywhere',
          },
        }, empty ? '（空提示词）' : prompt)),
        h('button', {
          type: 'button',
          'data-prompt-edit': String(index),
          title: editTitle,
          'aria-label': `编辑第 ${index + 1} 条提示词`,
          disabled: rowInteractionLocked,
          onClick: () => beginEdit(index),
          onMouseEnter: hoverOn(`edit-${index}`),
          onMouseLeave: hoverOff(`edit-${index}`),
          style: {
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '4px',
            flex: 'none',
            alignSelf: 'stretch',
            margin: 0,
            padding: '0 8px',
            border: 0,
            borderRadius: 'var(--dsw-radius-sm)',
            backgroundColor: hoveredControl === `edit-${index}` && !rowInteractionLocked
              ? 'var(--dsw-alias-interactive-bg-hover)'
              : 'transparent',
            color: 'var(--dsw-alias-label-tertiary)',
            font: 'inherit',
            fontSize: '12px',
            lineHeight: '18px',
            whiteSpace: 'nowrap',
            cursor: rowInteractionLocked ? 'default' : 'pointer',
            opacity: rowInteractionLocked ? 0.45 : 1,
            appearance: 'none',
          },
        }, editIcon(), h('span', null, '编辑')),
        h('button', {
          type: 'button',
          'data-prompt-delete': String(index),
          title: deleteTitle,
          'aria-label': `删除第 ${index + 1} 条提示词`,
          disabled: rowInteractionLocked,
          onClick: (event) => {
            event.stopPropagation()
            deletePromptAt(index)
          },
          onMouseEnter: hoverOn(`delete-${index}`),
          onMouseLeave: hoverOff(`delete-${index}`),
          style: {
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            flex: 'none',
            alignSelf: 'stretch',
            margin: 0,
            padding: '0 7px',
            border: 0,
            borderRadius: 'var(--dsw-radius-sm)',
            backgroundColor: hoveredControl === `delete-${index}` && !rowInteractionLocked
              ? 'var(--dsw-alias-interactive-bg-hover)'
              : 'transparent',
            color: hoveredControl === `delete-${index}` && !rowInteractionLocked
              ? 'var(--dsw-alias-state-error-primary)'
              : 'var(--dsw-alias-label-tertiary)',
            cursor: rowInteractionLocked ? 'default' : 'pointer',
            opacity: rowInteractionLocked ? 0.45 : 1,
            appearance: 'none',
          },
        }, deleteIcon()))
      })

      if (editing !== null && editing.mode === 'add') {
        promptItems.push(renderPromptEditor(editing, prompts.length))
      }

      const addDisabled = promptInteractionLocked || dragState !== null || prompts.length >= MAX_PROMPTS
      const panel = menuVisible
        ? h('div', {
            ref: panelRef,
            id: menuId,
            role: 'dialog',
            'aria-labelledby': headingId,
            tabIndex: -1,
            'data-run-script-prompt-menu': '',
            onMouseDown: (event) => {
              if (event.target instanceof Element
                && event.target.closest('button, textarea, input, select, a, label, [data-prompt-shadow-editor], [role="button"]') !== null) return
              event.preventDefault()
              panelRef.current?.focus()
            },
            style: {
              position: 'fixed',
              top: `${menuPosition.top}px`,
              right: `${menuPosition.right}px`,
              width: `${menuPosition.width}px`,
              maxHeight: `${menuPosition.maxHeight}px`,
              boxSizing: 'border-box',
              zIndex: 1200,
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
              border: '0.5px solid var(--dsw-alias-border-l2)',
              borderRadius: 'var(--dsw-radius-lg)',
              background: 'var(--dsw-menu-surface-fill, var(--dsw-alias-bg-overlay))',
              backdropFilter: 'var(--dsw-menu-backdrop-filter, none)',
              WebkitBackdropFilter: 'var(--dsw-menu-backdrop-filter, none)',
              boxShadow: 'var(--dsw-elevation-prominent, var(--dsw-shadow-lv2))',
              color: 'var(--dsw-alias-label-primary)',
              fontFamily: 'inherit',
              fontSize: '13px',
              lineHeight: '20px',
              textAlign: 'left',
              outline: 'none',
            },
          },
          h('div', {
            style: {
              flex: 'none',
              padding: '12px 14px 9px',
              borderBottom: '0.5px solid var(--dsw-alias-border-l1)',
            },
          },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px' } },
            h('span', {
              id: headingId,
              style: {
                color: 'var(--dsw-alias-label-primary)',
                fontSize: '14px',
                fontWeight: 600,
                lineHeight: '20px',
              },
            }, '常用提示词'),
            h('span', {
              style: {
                display: 'inline-flex',
                alignItems: 'center',
                padding: '1px 6px',
                borderRadius: '999px',
                backgroundColor: 'var(--dsw-alias-bg-layer-2)',
                color: 'var(--dsw-alias-label-tertiary)',
                fontSize: '11px',
                lineHeight: '16px',
                fontWeight: 400,
              },
            }, `${prompts.length} 条`),
            h('button', {
              type: 'button',
              'data-prompt-add': '',
              title: prompts.length >= MAX_PROMPTS
                ? `最多保存 ${MAX_PROMPTS} 条提示词`
                : '新增一条提示词（仅当前会话）',
              disabled: addDisabled,
              onClick: beginAdd,
              onMouseEnter: addDisabled ? undefined : hoverOn('add'),
              onMouseLeave: hoverOff('add'),
              style: {
                ...smallSecondaryButtonStyle(addDisabled),
                marginLeft: 'auto',
                backgroundColor: hoveredControl === 'add' && !addDisabled
                  ? 'var(--dsw-alias-interactive-bg-hover)'
                  : 'transparent',
              },
            }, '添加')),
          h('p', {
            style: {
              margin: '4px 0 0',
              color: 'var(--dsw-alias-label-tertiary)',
              fontSize: '12px',
              lineHeight: '18px',
            },
          }, '拖动左侧手柄可排序；点击提示词发送。提示词按会话独立保存。')),
          h('div', {
            ref: listRef,
            role: 'list',
            style: {
              display: 'flex',
              flexDirection: 'column',
              gap: '4px',
              flex: '1 1 auto',
              minHeight: 0,
              padding: '6px 8px 8px',
              overflowY: 'auto',
            },
          }, promptItems.length === 0
            ? h('div', {
                role: 'listitem',
                style: {
                  padding: '18px 12px',
                  color: 'var(--dsw-alias-label-tertiary)',
                  fontSize: '12px',
                  lineHeight: '18px',
                  textAlign: 'center',
                },
              }, '当前会话还没有提示词。点击右上角「添加」创建第一条。')
            : promptItems),
          h('div', {
            style: {
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '8px',
              flex: 'none',
              minHeight: '36px',
              boxSizing: 'border-box',
              padding: '5px 10px 6px 12px',
              borderTop: '0.5px solid var(--dsw-alias-border-l1)',
            },
          },
          panelMessage !== null
            ? h('span', {
                style: {
                  minWidth: 0,
                  color: panelMessage.tone === 'error'
                    ? 'var(--dsw-alias-state-error-primary)'
                    : panelMessage.tone === 'success'
                      ? 'var(--dsw-alias-state-success-primary)'
                      : 'var(--dsw-alias-label-tertiary)',
                  fontSize: '12px',
                  lineHeight: '18px',
                  overflowWrap: 'anywhere',
                },
              }, panelMessage.text)
            : dragState !== null
              ? h('span', {
                  style: {
                    minWidth: 0,
                    color: 'var(--dsw-alias-label-secondary)',
                    fontSize: '12px',
                    lineHeight: '18px',
                  },
                }, '拖动到目标位置后松开鼠标。')
              : savingOrder
                ? h('span', {
                    style: {
                      minWidth: 0,
                      color: 'var(--dsw-alias-label-secondary)',
                      fontSize: '12px',
                      lineHeight: '18px',
                    },
                  }, '正在保存顺序…')
                : sendingPrompt !== null
                  ? h('span', {
                      style: {
                        minWidth: 0,
                        color: 'var(--dsw-alias-label-secondary)',
                        fontSize: '12px',
                        lineHeight: '18px',
                      },
                    }, `正在发送第 ${sendingPrompt + 1} 条提示词…`)
                  : h('span', {
                  style: {
                    minWidth: 0,
                    color: 'var(--dsw-alias-label-tertiary)',
                    fontSize: '12px',
                    lineHeight: '18px',
                  },
                    }, editing === null
                      ? '仅保存在当前会话；其他会话不受影响。'
                      : '请先保存或取消当前编辑。'),
          h('button', {
            type: 'button',
            title: '收起常用提示词',
            'aria-label': '收起常用提示词',
            disabled: promptActionBusy,
            onClick: () => closeMenu(true),
            onMouseEnter: promptActionBusy ? undefined : hoverOn('close'),
            onMouseLeave: hoverOff('close'),
            style: {
              ...smallSecondaryButtonStyle(promptActionBusy),
              flex: 'none',
              border: 0,
              backgroundColor: hoveredControl === 'close' && !promptActionBusy
                ? 'var(--dsw-alias-interactive-bg-hover)'
                : 'transparent',
              color: 'var(--dsw-alias-label-tertiary)',
            },
          }, '收起')))
        : null

      return h(React.Fragment, null,
        h('div', {
          ref: rootRef,
          'data-run-script-control': '',
          'data-open': menuVisible ? 'true' : 'false',
          onContextMenu,
          style: { ...groupStyle, position: 'relative' },
        }, mainButton, arrowButton),
        panel === null ? null : h(Portal, null, panel),
        h('span', { role: 'status', 'aria-live': 'polite', style: VISUALLY_HIDDEN }, liveMessage))
    }

    return {
      inject: ['slots', 'sessions', 'remote', 'configForms'],
      apply(ctx) {
        const form = ctx.configForms.get(SETTINGS_NAMESPACE)
        const promptStorage = createPromptStorage()
        ctx.effect(() => {
          const onStorage = (event) => {
            if (event.key === null || event.key.startsWith(PROMPTS_STORAGE_PREFIX)) {
              promptStorage.notify()
            }
          }
          window.addEventListener('storage', onStorage)
          return () => window.removeEventListener('storage', onStorage)
        })
        // Send through the same per-session Conversation service as the
        // composer, so local submission echoes, queueing, and promptError
        // behave exactly like a manually submitted message.
        const sendPrompt = (sessionId, text) => {
          const scope = ctx.sessions.scope(sessionId)
          if (scope === undefined) throw new Error('当前会话已不可用，无法发送提示词')
          const conversation = scope.get('conversation')
          if (conversation === undefined) throw new Error('当前会话暂不支持发送消息')
          return conversation.send(text)
        }
        ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({
          name: 'conversation.session.header.utilities',
          id: 'run-script-button',
          // The header renders utility contributions in ascending order and
          // the More actions button after them; a high order keeps this last
          // among utilities, directly beside More.
          order: 100,
          inject: sessionId => ({
            form,
            sessionId,
            promptStorage,
            runScript: () => ctx.remote.commands.execute(sessionId, RUN_COMMAND, []),
            chooseScript: () => ctx.remote.commands.execute(sessionId, CHOOSE_COMMAND, []),
            sendPrompt: text => sendPrompt(sessionId, text),
          }),
        }, RunScriptButton))
        // The default command row renders only the one-shot command result.
        // Reuse the same slot keyed by the command name so running scripts can
        // keep showing a fresh log tail until the background process exits.
        ctx.slots.inject('conversation.chat.commandview', () => ctx.slots.register({
          name: 'conversation.chat.commandview',
          key: 'run-script',
        }, RunScriptCommandRow))
      },
      __test: {
        createPromptStorage,
        addPrompt,
        replacePrompt,
        deletePrompt,
        movePrompt,
        parseStoredPrompts,
        resolveSessionPrompts,
        normalizeDefaultPrompts,
        promptStorageKey,
        effectiveLabel,
        MAX_PROMPTS,
        PROMPTS_STORAGE_PREFIX,
      },
    }
  },
})
