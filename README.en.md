# Run script button

English | [中文](README.md)

Adds a fixed button to the left of the session header's More actions button. Clicking the button body runs the local `.bat`, `.cmd`, or `.ps1` file configured for the current session without involving the model; the command lifecycle and output appear as a command result card in the conversation. A running card directly shows the last 10 log lines and keeps refreshing them while the script runs. The chevron on the button's right opens that session's reusable prompts: click one to send it directly to the current session. Prompts are stored per session and support adding, editing, deleting, and drag reordering. A script picked with the button's right-click menu is stored per session as well.

## Compatibility

This release was verified on DSH `0.4.0-rc.2` (and remains compatible with client-module builds based on `0.4.0-rc.1`). The plugin does not declare a DSH version ceiling; future DSH releases with breaking changes may require a plugin update.

> Since 1.3.1: the client module registers under the package id `dsh-run-script-button` (DSH's client-modules looks up the factory by the boot-graph row id), and the client no longer injects `remote.commands` as a standalone service. It is an endpoint collection on the `remote` service name, not a Cordis service key; listing it in `inject` prevents the client plugin from starting, so the header button never appears.

## Usage

1. Open a session that already has a conversation. The button appears at the top right, next to `⋯` More actions.
2. **Left-click** the button body. DSH executes `/run-script` and starts the script configured for the current session on the local Host.
3. **Right-click** it to open the native file picker on the host desktop (filtered to `.bat`, `.cmd`, and `.ps1`), starting in the current session's working directory (the current workspace directory). Choosing a script saves it **for the current session only** and changes the button label to the filename; the button updates immediately. Other sessions are unaffected, even when they share the workspace.
4. **Click the `﹀` chevron** on the right to open the current session's reusable prompts (a new session inherits the five defaults initially). Clicking any prompt sends it as an ordinary user message to the current session; if the session is already running, the normal queue rules apply.
5. Use **Add** at the top right of the list to create a prompt; click **Edit** on a row to change its text, then click **Save** (or press `Ctrl+Enter`); click the trash icon to delete the row. A prompt cannot be empty. Add, edit, and delete apply only to the current session.
6. Press and hold the six-dot handle on the left of a prompt row, drag it up or down, then release to reorder the prompts. The new order is saved to the current session and accepts drops at either end or between any two rows.
7. The exit code, output, and log path appear in the conversation's command result card.
8. If the script does not exit within the wait window, the card reports that it is still running and the script continues in the background while its log file keeps growing. The card then shows the last 10 log lines, refreshes them about once a second while the process runs, and keeps the final 10-line tail plus the exit code after the process exits.

The default configuration points at the bundled `sample.ps1`; the button shows only the filename (no "运行" prefix). Button text is capped at 5 Han characters or 10 English characters, with `...` for overflow; the full name remains in the tooltip and accessible name. Use the button's right-click picker to select your own script after trying it; the choice affects only the current session.

### Reusable prompts

- The popover shows **this session's own prompts**. A session that has not saved a list yet inherits the five defaults from `prompts`: continuing the task, running tests, reviewing the current changes, investigating a recent build/runtime error, and summarizing progress. Each session can save up to 20 prompts and add, edit, delete, and reorder them independently.
- Prompts are stored per session ID in the DSH client's local storage for its current origin. Switching sessions loads that session's list; changes in one session never affect another.
- Use **Add** at the top right to create a prompt, **Edit** to modify it, then **Save** to commit, or the trash icon to delete it. Unsaved text is discarded on Cancel, Escape, outside click, or closing the popover. Deleting every prompt leaves that session with an explicit empty list; it does not fall back to the defaults.
- Press and hold a row's six-dot handle to drag it up or down. Releasing saves the new order to the current session; a failed save shows the reason and keeps the old order.
- Clicking a prompt's text sends its currently saved value to the session that owns the button. Sending reuses DSH's normal composer submission path, closes the popover on success, and shows the reason at the bottom of the popover on failure.
- `prompts` in the config remains the default list inherited by sessions that have not customized their own prompts. It still requires exactly five non-empty strings and can be edited in YAML. Once a session saves its own list, later changes to this default do not overwrite that session.

### Per-session script configuration

Each session (identified by its full Session ID) can have its own script, independent of the others:

- A script chosen by right-click is saved **only in this session's `sessions[sessionId]` entry**; only that session's button label and run behavior change. Other sessions in the same workspace keep their own choices.
- Switching to another session automatically shows that session's script. If the session has not chosen one yet, it falls back to the legacy `workspaces` override, then to the global `script` / `label`.
- Configuration is persisted in the profile's plugin config, survives a DSH restart, and is shared between the desktop client and the web client.
- You can edit the `sessions` field in `cordis.patch.yml` directly, keyed by the full Session ID:

```yaml
sessions:
  "session-11111111-1111-1111-1111-111111111111":
    script: "D:\\Code\\1\\WardenHG\\build_apk.bat"
    label: "build_apk.bat"
  "session-22222222-2222-2222-2222-222222222222":
    script: "D:\\Code\\1\\Other\\test.ps1"
    label: "test.ps1"
```

The legacy `workspaces` field remains as a compatibility fallback: a session without its own script first uses its workspace override, then the global default. Right-click selection no longer writes to `workspaces` and never changes another session's script.

The script picker relies on Windows PowerShell and WinForms and currently works on Windows only; the dialog opens on the desktop of the DSH host.

To keep each right-click fast, the plugin pre-warms one background PowerShell chooser process after it loads (PowerShell, WinForms, and the foreground-key helper are initialized once), then sends it one request per click. That process exits when the plugin is unloaded. If pre-warming has not finished or the helper is unavailable, the plugin falls back to the cold one-shot PowerShell path; the feature still works, but that click can be slower.

### Android build script reference (`build_apk.bat`)

For a practical Android `build_apk.bat` example with a line-by-line explanation, see my blog post: [Dissecting an Android one-click build script: the pitfalls behind every line](https://blog.csdn.net/qq_30878303/article/details/167471360). It covers pinning the JDK, Android SDK, and Gradle paths, debug/release builds, copying APKs, and installing them automatically with `adb install`. Adjust the paths to match your own environment.

## Configuration

The effective defaults live in this bundle's `cordis.patch.yml` (`id: run-script-button`); a fresh install does not create a separate profile-level `run-script-button` override row. Choosing a script from the button's right-click picker writes `script` and `label` into `sessions[sessionId]` in the profile's user layer through DSH's configuration editor, without changing other sessions, so no YAML editing is needed for those fields. Edit the bundle patch directly, or add an override with the same id to the profile's `cordis.patch.yml` (overrides win):

```yaml
- id: run-script-button
  name: dsh-run-script-button
  config:
    label: emulator.bat
    script: D:\My\emulator.bat
    waitMs: 1500
```

These fields are declared volatile (DSH's configuration system can hot-update them). The plugin has no dedicated settings page: right-clicking the button maintains the script and label per session, prompts are managed per session in the popover, while `args`, `cwd`, `waitMs`, and the other fields are edited in YAML. After editing YAML, restart DSH if the change does not appear.

| Field | Default | Meaning |
|---|---|---|
| `enabled` | `true` | `false` hides the button and refuses `/run-script` |
| `label` | `sample.ps1` | Default button text when the session has no override (no "运行" prefix; capped at 5 Han / 10 English chars with `...`), while the full value is still used for the tooltip and accessible name |
| `script` | `sample.ps1` | Default script path when the session has no override; supports `%ENV%`; relative paths resolve against this plugin directory. Prefer an absolute path |
| `args` | empty | Extra arguments appended to the script; split on whitespace with simple quoting |
| `cwd` | empty | Working directory; empty uses the script's directory |
| `waitMs` | `1500` | How long a click waits for exit and output before reporting the process as running in the background |
| `maxOutputChars` | `2000` | Maximum characters shown from stdout and from stderr (tail retained) |
| `tailLines` | `10` | Number of recent log lines the running card shows and keeps refreshing (1–100) |
| `sessions` | `{}` | Per-session `{ script, label }` overrides keyed by the full Session ID; right-click writes only the current session. Sessions without an entry fall back to `workspaces`, then the global `script` / `label` |
| `workspaces` | `{}` | Legacy per-workspace `{ script, label }` overrides keyed by workspace directory; only a fallback for sessions without an entry. Right-click no longer writes here |
| `prompts` | five built-in coding prompts | The default prompts and order inherited by sessions that have not customized their own list; exactly five non-empty strings. Session edits, deletions, and reordering are not written back here |

Only `.bat`, `.cmd`, and `.ps1` are supported. `.ps1` runs through Windows PowerShell 5.1 with `-ExecutionPolicy Bypass -File`; if group policy enforces signatures the system rejects it and a `.bat` wrapper is the workaround.

## Behavior and boundaries

- The button body and right-click picker are **direct user actions**: the script starts with the current Windows user's permissions, outside the Agent sandbox and permission approvals, without sending a model message. A script picked by right-click is saved only in the current session's config entry. Anyone who can operate this DSH window (or call the session command interface) can trigger it through the button or by typing `/run-script`, and can open the chooser on the host desktop with `/run-script choose`; do not use it on a shared or untrusted DSH instance.
- Clicking a saved prompt sends an ordinary user message to the current session as the current user. This enters the model conversation and may start a new turn; it does not add hidden instructions or bypass DSH permission approvals. Prompt edits are stored per session in local storage for the current browser origin, so different browser profiles or origins (for example desktop client vs. web page) do not share them.
- `args` is appended verbatim to the command line; in `.bat`/`.cmd` files `&`, `|`, `%VAR%`, and similar syntax is interpreted by `cmd.exe`. Only enter arguments you trust.
- Script stdin is ignored; scripts must not wait for interactive input. Wrap programs that need input in a non-interactive batch or script.
- Script output is logged under `%TEMP%\dsh-run-script-button\`, and the result card names the file and shows the tail of the log. On plugin load and whenever a script starts, the plugin prunes its own log directory to keep only the newest five `.log` files. Logs belonging to scripts that are still running are protected and reconsidered after the process exits. Other files are never touched.
- Long-running scripts keep running after `waitMs`; the click itself waits only briefly. The button re-enables afterwards, and clicking again starts another instance. There is no stop button; make the script itself single-instance if needed.
- A running card refreshes its log tail through DSH's authenticated read-only route. The route accepts only `.log` filenames this plugin created inside its own temp directory, and polling stops when the process exits. After a plugin reload or DSH restart, an old card can still read the final log tail, but the process's in-memory status is no longer available.
- The script button itself does not change DSH approvals, model behaviour, or session data; prompt sending only writes to the current session through DSH's normal conversation submission interface.
