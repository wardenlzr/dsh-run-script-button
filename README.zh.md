# 运行脚本按钮

在会话头部的“更多操作”按钮左侧加一个固定按钮。点击后直接运行配置好的本地 `.bat`、`.cmd` 或 `.ps1` 脚本，不经过模型；命令的生命周期和输出会在会话中显示为一条命令结果卡片。

## 安装

在 DSH 的插件页添加 `github:wardenlzr/dsh-run-script-button`，或使用命令行：

```sh
dsh plugin --profile desktop add github:wardenlzr/dsh-run-script-button
```

需要 DSH 0.2.2-rc.5 或更新的 0.2.x，且仅支持 Windows。当前通过 GitHub 源码安装，尚未发布到 npm。

## 使用

1. 打开一个有对话的会话，按钮出现在头部右上角、`⋯` 更多操作旁边。
2. **左键**点击按钮，DSH 会执行 `/run-script` 命令并在本地启动脚本。
3. **右键**点击按钮，会在宿主桌面弹出系统的文件选择框（只列出 `.bat` / `.cmd` / `.ps1`），并从**当前会话的工作目录（当前工作区目录）**打开；选中脚本后，`script` 会自动改为该路径、`label` 会自动改为“运行 <文件名>”，并在按钮上立即生效。
4. 脚本的退出码、输出和日志路径会出现在会话的命令结果卡片中。
5. 脚本在等待窗口内没有退出时，按钮会回报“仍在运行”，脚本继续在后台执行；日志继续写入日志文件。

默认绑定的是本包自带的示例脚本 `sample.ps1`，按钮文字为“运行 sample.ps1”。在测试完插件后请用右键选择你自己的脚本。

脚本选择器依赖 Windows PowerShell 和 WinForms，目前仅支持 Windows；文件对话框会在 DSH 宿主机的桌面上弹出。

## 配置

当前生效的默认值在本包自己的 `cordis.patch.yml` 中（`id: run-script-button` 那一行）；首次安装到 profile 时并不会额外生成 profile 级的 `run-script-button` 覆盖行。通过按钮右键选择脚本后，插件会通过 DSH 的配置编辑机制把 `script` 和 `label` 写入 profile 的用户层覆盖，不需要手工编辑。也可以直接改本包的 `cordis.patch.yml`，或在 profile 的 `cordis.patch.yml` 中增加同 id 的覆盖项（覆盖层优先）：

```yaml
- id: run-script-button
  name: dsh-run-script-button
  config:
    label: 运行 emulator.bat
    script: D:\My\emulator.bat
    waitMs: 1500
```

这些字段声明为 volatile（DSH 的配置系统支持热更新）。本插件没有单独的设置页：脚本和按钮文字可通过按钮右键写入，其余字段（参数、工作目录、等待时间等）请直接编辑 YAML。直接编辑 YAML 后，如果不确定有没有立即生效，重启一次 DSH 即可。

| 字段 | 默认值 | 说明 |
|---|---|---|
| `enabled` | `true` | `false` 时隐藏按钮，并拒绝 `/run-script` 命令 |
| `label` | `运行 sample.ps1` | 按钮文字，同时作为按钮的提示和可访问名称 |
| `script` | `sample.ps1` | 脚本路径。支持 `%环境变量%`；相对路径解析到本插件目录；建议填绝对路径 |
| `args` | 空 | 追加到脚本后面的参数；按空白分隔，支持简单双引号/单引号分组 |
| `cwd` | 空 | 工作目录；留空时使用脚本所在目录 |
| `waitMs` | `1500` | 点击后最多等多久获取退出码和输出；到时仍在运行就作为后台进程回报 |
| `maxOutputChars` | `2000` | 命令结果中 stdout、stderr 各自最多显示的字符数（尾部截断） |

支持的类型只有 `.bat`、`.cmd`、`.ps1`。`.ps1` 通过 Windows PowerShell 5.1 以 `-ExecutionPolicy Bypass -File` 运行；如果公司组策略强制脚本签名，会被系统拒绝，改为调用 `.bat` 包装脚本即可。

## 运行方式与边界

- 按钮是**用户直接操作**：命令在 Host 进程以当前 Windows 用户权限启动脚本，不经过 Agent 的沙箱或权限审批，也不会给模型发消息。任何能操作这个 DSH 窗口（或能调用该会话命令接口）的人都能通过按钮或输入 `/run-script` 触发它，也能用 `/run-script choose` 在宿主桌面弹出选择框，请不要在共享或不可信的 DSH 实例上使用。
- `args` 会原样拼到命令后面，`.bat/.cmd` 中 `&`、`|`、`%VAR%` 等会被 `cmd.exe` 解释；请只填自己信任的参数。
- 脚本的 stdin 被忽略，脚本不要等待交互输入；需要输入的程序请用 `.bat` 包一层或改成非交互方式。
- 脚本输出会写入 `%TEMP%\dsh-run-script-button\` 下的日志文件，命令结果卡片会给出该路径。日志不会自动清理。
- 如果脚本长期运行（开发服务器、模拟器等），`waitMs` 之后会返回“仍在运行”，脚本保持运行；点击后的等待很短。此时按钮恢复可点，再点一次会再启动一个实例，本插件没有停止按钮；需要防重请让脚本自己处理。
- 本插件不修改 DSH 的审批、模型或会话数据。

## 文件

- `index.js`：Host 端命令注册与脚本启动逻辑
- `client.js`：会话头部按钮的浏览器端实现
- `cordis.patch.yml`：插件行与默认配置
- `sample.ps1`：示例脚本
- `choose-script.ps1`：右键选择脚本时弹出的 Windows 文件选择框
- `locale/`、`icon.svg`：插件列表展示元数据
