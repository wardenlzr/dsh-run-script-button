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
    const { useCallback, useRef, useState, useSyncExternalStore } = React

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
      },
    }
  },
})
