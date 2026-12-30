# Run script button

English | [中文](README.md)

Adds a fixed button to the left of the session header's More actions button. Clicking the button body runs a configured local `.bat`, `.cmd`, or `.ps1` file without involving the model; the command lifecycle and output appear as a command result card in the conversation. A running card directly shows the last 10 log lines and keeps refreshing them while the script runs. The chevron on the button's right opens that session's reusable prompts: click one to send it directly to the current session. Prompts are stored per session and support adding, editing, deleting, and drag reordering.

## Compatibility

This release was verified on DSH `0.4.0-rc.1`. The plugin does not declare a DSH version ceiling; future DSH releases with breaking changes may require a plugin update.

## Usage

1. Open a session that already has a conversation. The button appears at the top right, next to `⋯` More actions.
2. **Left-click** the button body. DSH executes `/run-script` and starts the script on the local Host.
3. **Right-click** it to open the native file picker on the host desktop (filtered to `.bat`, `.cmd`, and `.ps1`), starting in the current session's working directory (the current workspace directory). Choosing a script saves it **for the current workspace only** and changes the button label to the filename; the button updates immediately. Other workspaces are unaffected.
4. **Click the `﹀` chevron** on the right to open the current session's reusable prompts (a new session inherits the five defaults initially). Clicking any prompt sends it as an ordinary user message to the current session; if the session is already running, the normal queue rules apply.
5. Use **Add** at the top right of the list to create a prompt; click **Edit** on a row to change its text, then click **Save** (or press `Ctrl+Enter`); click the trash icon to delete the row. A prompt cannot be empty. Add, edit, and delete apply only to the current session.
6. Press and hold the six-dot handle on the left of a prompt row, drag it up or down, then release to reorder the prompts. The new order is saved to the current session and accepts drops at either end or between any two rows.
7. The exit code, output, and log path appear in the conversation's command result card.
8. If the script does not exit within the wait window, the card reports that it is still running and the script continues in the background while its log file keeps growing. The card then shows the last 10 log lines, refreshes them about once a second while the process runs, and keeps the final 10-line tail plus the exit code after the process exits.

The default configuration points at the bundled `sample.ps1`; the button shows only the filename (no "运行" prefix). Button text is capped at 5 Han characters or 10 English characters, with `...` for overflow; the full name remains in the tooltip and accessible name. Use the button's right-click picker to select your own script after trying it.

### Reusable prompts

- The popover shows **this session's own prompts**. A session that has not saved a list yet inherits the five defaults from `prompts`: continuing the task, running tests, reviewing the current changes, investigating a recent build/runtime error, and summarizing progress. Each session can save up to 20 prompts and add, edit, delete, and reorder them independently.
- Prompts are stored per session ID in the DSH client's local storage for its current origin. Switching sessions loads that session's list; changes in one session never affect another.
- Use **Add** at the top right to create a prompt, **Edit** to modify it, then **Save** to commit, or the trash icon to delete it. Unsaved text is discarded on Cancel, Escape, outside click, or closing the popover. Deleting every prompt leaves that session with an explicit empty list; it does not fall back to the defaults.
- Press and hold a row's six-dot handle to drag it up or down. Releasing saves the new order to the current session; a failed save shows the reason and keeps the old order.
- Clicking a prompt's text sends its currently saved value to the session that owns the button. Sending reuses DSH's normal composer submission path, closes the popover on success, and shows the reason at the bottom of the popover on failure.
- `prompts` in the config remains the default list inherited by sessions that have not customized their own prompts. It still requires exactly five non-empty strings and can be edited in YAML. Once a session saves its own list, later changes to this default do not overwrite that session.

### Per-workspace configuration

Each workspace (identified by the session's working directory) can have its own script, independent of the others:

- A script chosen by right-click is saved **only for the current workspace**; only that workspace's button label and run behavior change.
- Switching to another workspace automatically shows that workspace's script (or the global default if it has none), and left-click runs that workspace's script.
- Configuration is persisted in the profile and survives a DSH restart.
- You can edit the `workspaces` field in `cordis.patch.yml` directly, keyed by workspace directory:

```yaml
workspaces:
  "D:\\Code\\1\\WardenHG":
    script: "D:\\Code\\1\\WardenHG\\build_apk.bat"
    label: "build_apk.bat"
  "D:\\Code\\1\\Other":
    script: "D:\\Code\\1\\Other\\test.ps1"
    label: "test.ps1"
```

The script picker relies on Windows PowerShell and WinForms and currently works on Windows only; the dialog opens on the desktop of the DSH host.

To keep each right-click fast, the plugin pre-warms one background PowerShell chooser process after it loads (PowerShell, WinForms, and the foreground-key helper are initialized once), then sends it one request per click. That process exits when the plugin is unloaded. If pre-warming has not finished or the helper is unavailable, the plugin falls back to the cold one-shot PowerShell path; the feature still works, but that click can be slower.

### Android build script reference (`build_apk.bat`)

For a practical Android `build_apk.bat` example with a line-by-line explanation, see my blog post: [Dissecting an Android one-click build script: the pitfalls behind every line](https://blog.csdn.net/qq_30878303/article/details/167471360). It covers pinning the JDK, Android SDK, and Gradle paths, debug/release builds, copying APKs, and installing them automatically with `adb install`. Adjust the paths to match your own environment.

## Configuration

The effective defaults live in this bundle's `cordis.patch.yml` (`id: run-script-button`); a fresh install does not create a separate profile-level `run-script-button` override row. Choosing a script from the button's right-click picker writes `script` and `label` into the profile's user layer through DSH's configuration editor, so no YAML editing is needed for those two fields. Edit the bundle patch directly, or add an override with the same id to the profile's `cordis.patch.yml` (overrides win):

```yaml
- id: run-script-button
  name: 'dsh-run-script-button'
  config:
    label: emulator.bat
    script: D:\My\emulator.bat
    waitMs: 1500
```

These fields are declared volatile (DSH's configuration system can hot-update them). The plugin has no dedicated settings page: `script` and `label` can be set through the button's right-click picker, prompts are managed per session in the popover, while `args`, `cwd`, `waitMs`, and the other fields are edited in YAML. After editing YAML, restart DSH if the change does not appear.

| Field | Default | Meaning |
|---|---|---|
| `enabled` | `true` | `false` hides the button and refuses `/run-script` |
| `label` | `sample.ps1` | Button text (no "运行" prefix; capped at 5 Han / 10 English chars with `...`), while the full value is still used for the tooltip and accessible name |
| `script` | `sample.ps1` | Script path; supports `%ENV%`; relative paths resolve against this plugin directory. Prefer an absolute path |
| `args` | empty | Extra arguments appended to the script; split on whitespace with simple quoting |
| `cwd` | empty | Working directory; empty uses the script's directory |
| `waitMs` | `1500` | How long a click waits for exit and output before reporting the process as running in the background |
| `maxOutputChars` | `2000` | Maximum characters shown from stdout and from stderr (tail retained) |
| `tailLines` | `10` | Number of recent log lines the running card shows and keeps refreshing (1–100) |
| `workspaces` | `{}` | Per-workspace `{ script, label }` overrides keyed by workspace directory; workspaces without an entry fall back to the global `script` / `label` |
| `prompts` | five built-in coding prompts | The default prompts and order inherited by sessions that have not customized their own list; exactly five non-empty strings. Session edits, deletions, and reordering are not written back here |

Only `.bat`, `.cmd`, and `.ps1` are supported. `.ps1` runs through Windows PowerShell 5.1 with `-ExecutionPolicy Bypass -File`; if group policy enforces signatures the system rejects it and a `.bat` wrapper is the workaround.

## Behavior and boundaries

- The button body and right-click picker are **direct user actions**: the script starts with the current Windows user's permissions, outside the Agent sandbox and permission approvals, without sending a model message. Anyone who can operate this DSH window (or call the session command interface) can trigger it through the button or by typing `/run-script`, and can open the chooser on the host desktop with `/run-script choose`; do not use it on a shared or untrusted DSH instance.
- Clicking a saved prompt sends an ordinary user message to the current session as the current user. This enters the model conversation and may start a new turn; it does not add hidden instructions or bypass DSH permission approvals. Prompt edits are stored per session in local storage for the current browser origin, so different browser profiles or origins (for example desktop client vs. web page) do not share them.
- `args` is appended verbatim to the command line; in `.bat`/`.cmd` files `&`, `|`, `%VAR%`, and similar syntax is interpreted by `cmd.exe`. Only enter arguments you trust.
- Script stdin is ignored; scripts must not wait for interactive input. Wrap programs that need input in a non-interactive batch or script.
- Script output is logged under `%TEMP%\dsh-run-script-button\`, and the result card names the file and shows the tail of the log. On plugin load and whenever a script starts, the plugin prunes its own log directory to keep only the newest five `.log` files. Logs belonging to scripts that are still running are protected and reconsidered after the process exits. Other files are never touched.
- Long-running scripts keep running after `waitMs`; the click itself waits only briefly. The button re-enables afterwards, and clicking again starts another instance. There is no stop button; make the script itself single-instance if needed.
- A running card refreshes its log tail through DSH's authenticated read-only route. The route accepts only `.log` filenames this plugin created inside its own temp directory, and polling stops when the process exits. After a plugin reload or DSH restart, an old card can still read the final log tail, but the process's in-memory status is no longer available.
- The script button itself does not change DSH approvals, model behaviour, or session data; prompt sending only writes to the current session through DSH's normal conversation submission interface.
