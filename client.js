/**
 * Client half of `dsh-run-script-button`.
 *
 * Adds one compact action immediately left of the Session header's More
 * actions button. Left-click runs the configured script; right-click opens
 * the native script picker and writes the chosen path back into the plugin
 * configuration. Both actions dispatch a command through the existing Remote
 * surface, so the click result is visible in the conversation without sending
 * anything to the model.
 */

window.__ModuleLoader__.load({
  id: 'dsh-run-script-button',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } = React

    const SETTINGS_NAMESPACE = 'run-script-button'
    const RUN_COMMAND = '/run-script'
    const CHOOSE_COMMAND = '/run-script choose'
    const FALLBACK_LABEL = '运行脚本'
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
    /** Compute the same effective label the Host uses for this workspace. */
    function effectiveLabel(value, workspaceDirectory) {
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
        if (found && typeof found === 'object') {
          const label = String(found.label ?? '').trim()
          if (label !== '') return label
          const script = String(found.script ?? '').trim()
          if (script !== '') return script.split(/[\\/]/).pop()
        }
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
     * @param {object} props - injected `form`, `runScript`, `chooseScript`, `useProjection` and slot props.
     * @returns {React.ReactElement | null} the header action.
     */
    function RunScriptButton({ form, runScript, chooseScript, useProjection }) {
      const [activity, setActivity] = useState(null)
      const [hovered, setHovered] = useState(false)
      const [failure, setFailure] = useState(null)
      const [liveMessage, setLiveMessage] = useState('')
      const inFlight = useRef(false)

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
      const label = stripRunPrefix(effectiveLabel(value, workspaceDirectory))

      const announceFailure = useCallback((message) => {
        setFailure(message)
        const firstLine = String(message).split('\n')[0]
        setLiveMessage(`操作失败：${firstLine}`)
      }, [])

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
      }, [announceFailure, chooseScript])

      // The component hides itself while the configured switch is off, and
      // waits for the first settings snapshot so the label does not flash.
      if (snapshot.status === 'loading') return null
      if (!enabled) return null

      const busy = activity !== null
      const style = {
        display: 'inline-flex',
        alignItems: 'center',
        gap: '6px',
        height: '28px',
        boxSizing: 'border-box',
        maxWidth: '260px',
        minWidth: '0',
        padding: '0 10px',
        border: '0.5px solid var(--dsw-alias-border-l3)',
        borderRadius: 'var(--dsw-radius-md)',
        backgroundColor: hovered && !busy ? 'var(--dsw-alias-interactive-bg-hover)' : 'transparent',
        color: 'var(--dsw-alias-label-secondary)',
        fontFamily: 'inherit',
        fontSize: '13px',
        fontWeight: 500,
        lineHeight: '16px',
        whiteSpace: 'nowrap',
        cursor: busy ? 'default' : 'pointer',
        opacity: busy ? 0.65 : 1,
        appearance: 'none',
      }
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

      const button = h('button', {
        type: 'button',
        'data-run-script-button': '',
        title: buttonTitle,
        'aria-label': accessibleLabel,
        'aria-busy': busy ? 'true' : undefined,
        'aria-disabled': busy ? 'true' : undefined,
        onClick,
        onContextMenu,
        onMouseEnter: () => { setHovered(true) },
        onMouseLeave: () => { setHovered(false) },
        style,
      }, playIcon(), h('span', {
        style: { overflow: 'hidden', textOverflow: 'ellipsis', minWidth: '0' },
      }, buttonText))

      return h(React.Fragment, null,
        button,
        h('span', { role: 'status', 'aria-live': 'polite', style: VISUALLY_HIDDEN }, liveMessage))
    }

    return {
      inject: ['slots', 'remote', 'remote.commands', 'configForms'],
      apply(ctx) {
        const form = ctx.configForms.get(SETTINGS_NAMESPACE)
        ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({
          name: 'conversation.session.header.utilities',
          id: 'run-script-button',
          // The header renders utility contributions in ascending order and
          // the More actions button after them; a high order keeps this last
          // among utilities, directly beside More.
          order: 100,
          inject: sessionId => ({
            form,
            runScript: () => ctx.remote.commands.execute(sessionId, RUN_COMMAND, []),
            chooseScript: () => ctx.remote.commands.execute(sessionId, CHOOSE_COMMAND, []),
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
    }
  },
})
