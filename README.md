# Minecraft Dev Bridge

在 Windows 上用独立的 Fabric 客户端验证 Minecraft Java 插件。客户端以隐藏窗口运行，动作由游戏执行，图像来自游戏帧缓冲。可以通过 MCP 或命令行控制测试，键盘和鼠标仍可用于其他程序。

[安装与首次验证](docs/独立安装.md) · [命令、场景和跑酷](docs/自动化测试.md) · [Windows 与 RTX](docs/Windows与RTX.md) · [存储配额](docs/存续管理.md) · [共享测试环境](docs/共享实验室.md)

## 从这里开始

1. 准备 Node.js 22.13+、JDK 25、完整的 Fabric 启动配置和独立的本机测试服。默认目标为 26.4，保留 26.3 兼容。隐藏窗口需要可用的图形会话和显卡。
2. [完成配置](#构建与安装)后，在仓库根目录运行 `node scripts/mcp.mjs`。使用插件时可直接读取仓库中的相对路径配置。共享测试环境可选。
3. 先用 `mc_status` 检查状态。使用项目绑定时，每次调用都在最外层传入 `project` 绝对路径。需要验证画面时才启动客户端，结束后释放输入并关闭本轮启动的进程。

## 项目结构

| 位置 | 内容 |
| --- | --- |
| `src/main/` | Fabric 模组、输入和渲染、移动逻辑、版本适配 |
| `scripts/` | MCP 和 CLI 入口、项目绑定、命令、场景、录制及诊断 |
| `scripts/storage/` | SQLite 索引、额度预留、保护与回收 |
| `dist/` | 两个兼容目标的 JAR、源码及产物指纹 |
| `tests/` | Node.js 测试和 Java 测试用例 |
| `docs/`、`skills/` | 操作手册和验证流程 |
| `.agents/`、`.codex-plugin/`、`.claude-plugin/`、`.claude/`、`.mcp.json` | 插件市场和 MCP 接入配置 |

源码与许可见 [HappyWithMin/Minecraft-Dev-Bridge](https://github.com/HappyWithMin/Minecraft-Dev-Bridge) 和 [MIT 许可](LICENSE)。仓库中的历史验证记录与样例仅供参考。游戏目录、服务端、运行日志、数据库和个人配置保存在本地。

## 已实现

- 本地 RCON 服务端命令和服务端日志。
- 独立客户端启动/退出、玩家命令、走跑跳潜行、视角、第一/第三人称、快捷栏、攻击/使用物品、背包与插件菜单操作。
- 默认 1080p、最高 4K 的实际渲染截图，MCP 直接返回图像。完成后自动恢复原分辨率。
- 后台连续帧采集，保存无损 PNG、逐帧时间/游戏状态、漏采统计，以及可播放和逐帧检查的离线页面。
- 场景串行执行、状态断言、失败清理和 JSON 验证记录。
- 服务端插件 JAR 暂存到 `plugins/update`，SHA-256 与旧暂存文件备份。
- 45 个 MCP 工具，无第三方 npm 依赖。工具参数以当前进程返回的 `tools/list` 为准。
- 支持普通聊天、命令补全、事件等待和按需读取 HUD、计分板、玩家列表、附近实体及手持物提示。
- 先检查 `mc_status`。启动前或遇到错误时调用 `mc_diagnose`，一次核实进程、GPU、界面、崩溃报告和下一步。给 `mc_launch` 传 `waitMs` 可等待入服，用 `viewport` 指定本次初始窗口。读日志时使用 `cursor` 接收增量。
- `mc_wait` 等待可观测状态，`mc_history` 离线复查，`mc_terrain` 读取碰撞顶面，`mc_motion` 执行逐刻输入，`mc_parkour` 按给定落点走跳并记录轨迹。

## 玩家、界面与命令

先用 `mc_players` 查看本项目的客户端归属和 PID。每个具名角色使用独立的游戏目录、回环控制端口和采集目录。指定 `player` 可选中角色，`project` 始终指向所属项目。常用调用见[自动化测试手册](docs/自动化测试.md)。

| 目标 | 工具与关键参数 |
| --- | --- |
| 不重启客户端就断开或重连 | `mc_connection` 的 `action` 取 `disconnect` 或 `connect` |
| 查看和调整选项 | `mc_options`。例如 `{"set":{"fov":80}}`，恢复默认用 `{"reset":true}` |
| 平滑转向 | `mc_turn` 的 `yaw`、`pitch`、`durationMs`，再等 `turnRemainingMs` 为 0 |
| 输入并替换文本 | `mc_type` 的 `replace:true`，换行会触发回车。预编辑用 `mc_text` |
| 点击聊天交互 | 先用 `mc_events` 取得 `session` 和条目，再把 `session`、`seq`、`index` 传给 `mc_chat_click` |
| 分配物品及操作菜单 | `mc_click_slot`、`mc_drag_slots`、`mc_container_button`，操作前重新确认 `containerId` |

## 本机配置

默认使用独立配置。需要复用多个项目的测试服时，设置 `MCTESTLAB_HOME` 指向已初始化的共享测试目录。显式设为 `off` 可关闭此功能。没有设置环境变量时，桥接器会检查相对仓库根目录的 `../../.dev/testlab.json`。详见[目录及缓存管理](docs/共享实验室.md)。

使用 plugdev 管理的实例时，服务端在 `instances/<项目>/server`，项目绑定在 `instances/<项目>/bridge/config.json`，客户端使用该实例下的 `bridge/client`。截图、连续帧和场景报告保存在共享测试目录的 `evidence/<项目>/`。每个项目使用单独的端口和游戏目录。

证据命名：截图 `captures/<yyyyMMdd-HHmmss>-shot-<label>-<短id>/frame-0000.png`，连续帧 `captures/<时间>-clip-<label>-<短id>/`，
场景报告 `reports/<时间>-scenario-<name>-<短id>.json`。`mc_screenshot`、`mc_capture_start` 可传 `label`（字母数字 `-_`，≤40）。
独立模式和共享实验室共用用户级账本，原有文件位置保持不变。默认全局 100 GiB、每盘 80 GiB、每项目 30 GiB。通过校验的共享运行文件单独限 30 GiB，同时占用全局和磁盘配额。用 `node scripts/storage-cli.mjs summary` 查看合计。启动时默认保留下载缓存，清理选项见[存储管理](docs/存续管理.md)。

共享实例就绪后，在仓库根目录绑定并检查项目。省略 `--version` 时自动选择匹配的 Fabric 启动配置。

```powershell
node scripts/project.mjs prepare "<项目绝对路径>"
node scripts/project.mjs show "<项目绝对路径>"
```

重复 `prepare` 复用项目端口、身份与游戏目录。自动绑定会随迁移目标更新。显式固定用 `--version <Fabric 配置名>`，解除固定用 `--version auto`。单次旧版回归可以给 `mc_launch` 传 `game`。旧独立配置默认保留已有 Fabric 版本，若要跟随迁移目标，可设 `profilePinned:false`。

使用项目绑定时，每次调用都传入 `project`，场景仅在最外层传一次。启用共享测试环境后，缺少目标项目会返回 `PROJECT_REQUIRED`。执行 `validateOnly` 离线预检无需绑定。切换世界类型或清理实例前，请先确认已有世界是否需要保留。

配置按 `MCBRIDGE_CONFIG`、工具链的 `开发环境/运行数据/minecraft-dev-bridge/config.json`、`%USERPROFILE%\.minecraft-dev-bridge\config.json` 的顺序选取。它为项目绑定提供 Minecraft 根目录、Fabric 配置、JDK 和构建临时目录。共享实验室始终使用项目绑定，避免在多个项目之间误操作。

桥接器使用已安装的 Fabric 配置提供游戏和依赖，其他模组不会复制到独立客户端。

## 使用

可以直接描述验证目标。

> 用 minecraft-dev-bridge 在后台验证 PlayerModel：进入模型菜单，测试走跑跳、第三人称和持物，截图并报告。

MCP 名称可能带插件前缀。最常用的是 `mc_launch`、`mc_status`、`mc_server_command`、`mc_key`、`mc_mouse`、`mc_text`、`mc_input`、`mc_screenshot`、`mc_run_scenario`、`mc_shutdown`。截图也能通过 `view_image` 打开返回的本地路径。

只需连接与界面状态时用 `mc_status {"brief":true}`。可用 `fields` 限定要读的字段，`compact:true` 跳过空槽。场景可指定 `detail:"full"` 或 `detail:"summary"`，报告保存在 `reportPath`。若配额只够保存执行摘要，会返回 `reportTruncated:true`。带 `projectId` 且没有 `projectRoot` 的独立配置默认返回完整记录，其余默认返回摘要。

在 Bridge 安装目录运行 CLI 时，先把参数和项目路径写入 UTF-8 JSON 文件。以下为单次右 Shift 的调用，项目需已绑定且客户端已启动。

```powershell
node scripts/cli.mjs mc_key '@C:\path\right-shift.json'
```

```json
{"project":"D:/path/to/project","key":"right_shift"}
```

## 隐藏客户端键鼠操作

要测试快捷键、模组面板或自绘菜单，先读 `mc_status` 的 `screen`、`gui`、`input` 和 `widgets`。初次操作时确认 `hidden=true`、`focused=false`、`mouseGrabbed=false`。客户端内部的 `input.virtualFocus` 和游戏世界中的 `input.virtualGrab` 允许按键与移动生效。它们与 SDL 的真实焦点、鼠标捕获分开。

下表省略每次调用最外层的项目绝对路径 `project`。在 `mc_run_scenario` 中只给场景传一次项目。

| 目的 | 工具 | 参数 |
| --- | --- | --- |
| 按一次右 Shift | `mc_key` | `{"key":"right_shift"}` |
| 兼容原有输入脚本 | `mc_input` | `{"keys":["right_shift"],"durationMs":100}` |
| 右 Ctrl 全选 | `mc_key` | `{"key":"right_ctrl+A"}` |
| 按实际绑定打开背包 | `mc_key` | `{"key":"bind:key.inventory"}` |
| 按住修饰键或移动键 | `mc_key` | `{"key":"right_shift","action":"down","durationMs":3000}` |
| 单独松开 | `mc_key` | `{"key":"right_shift","action":"up"}` |
| 原版键位表和当前按住状态 | `mc_status` | `{"fields":["bindings","input","gui","screen"]}` |
| 中文、表情、其它 Unicode | `mc_text` | `{"text":"隐藏输入🌿"}` |
| 模拟输入法预编辑，再提交 | `mc_text` | `{"action":"preedit","text":"pin","caret":2}`，再传 `{"text":"拼"}` |
| 仅写入私有剪贴板，或写入并粘贴 | `mc_text` | `{"action":"clipboard","text":"内容"}` 或 `{"action":"paste","text":"内容"}` |
| 核对方块、实体和挖掘状态 | `mc_status` | `{"fields":["target","player"]}` |
| 游戏内鼠标转向 | `mc_mouse` | `{"action":"move","dx":46,"dy":18}` |
| 点击游戏世界或当前位置 | `mc_mouse` | `{"action":"click","button":"left"}` |
| 按界面坐标点击 | `mc_mouse` | `{"action":"click","button":"right","x":100,"y":120}` |
| 在当前渲染分辨率指定像素 | `mc_mouse` | `{"action":"move","space":"pixels","x":480,"y":210}` |
| 滚轮，正数向上 | `mc_mouse` | `{"action":"scroll","dy":1}` |
| 停止全部按键、预编辑和进行中的场景 | `mc_stop` | `{}` |

- `mc_key` 按物理键调用。支持 `RShift`、`key.keyboard.right.shift`、左右 Ctrl/Alt/Super、`F1` 到 `F24`、方向键、小键盘以及 SDL 扫描码 `scan:229`。不要把 GLFW 键码当 SDL 扫描码。用 `bind:<键位名>` 可按当前绑定触发原版或已注册的模组按键。右 Shift 与默认绑定左 Shift 的潜行是两个键。
- `tap` 在下一个游戏刻松开，轮询键位的模组也能接到。组合键按书写顺序按下、逆序释放。`down` 默认保持 10 秒，可设 `durationMs` 1–10000。默认约 450 毫秒后自动重复，可用 `autoRepeat:false` 关闭，再显式发 `repeat`。仅需按键回调时设 `text:false`。中文等文本应走 `mc_text`，提交回车单独按 `Enter`。
- `mc_input` 会替换上一次的按住集合，`left/right` 指游戏移动，方向键写 `ArrowLeft/ArrowRight`。要在长按时继续操作其它键鼠，请使用 `mc_key`、`mc_mouse`。
- 界面坐标默认按 `gui.width/height` 计算，`space:"normalized"` 接受 0–1。控件的 x/y 是左上角，`slots` 内的 x/y 是当前可用槽位的中心。鼠标支持 left、middle、right、x1、x2 和 1–32 的 SDL 按钮编号字符串。拖动按 `down → move → move → up` 执行，双击连续两次 `click` 交给原版计时。截图会临时调整分辨率，精确点选宜按 `render.width/height` 截图。
- 对于会切换页面的操作，可以给输入工具和 `mc_interact` 传 `screen`，要求与当前界面类名严格一致，空字符串要求已进入世界且没有菜单。操作后检查界面、选择区、物品、服务端行为或新截图。回调派发成功本身无法证明模组已处理。
- 连接或界面切换时释放旧输入。长按到期、场景失败、停止和关机也会清理。每个独立进程有自己的虚拟键位和游戏剪贴板。全屏切换、桌面光标移动和物理焦点请求保持隔离。直接查询系统硬件、原生输入法候选窗口或独立外部窗口的程序仍需单独验证。

## 场景示例

```json
{
  "project": "D:/path/to/project",
  "name": "background-walk",
  "steps": [
    {"assert":{"path":"hidden","equals":true}},
    {"assert":{"path":"focused","equals":false}},
    {"tool":"mc_camera","args":{"mode":"THIRD_PERSON_FRONT"}},
    {"tool":"mc_input","args":{"keys":["forward"],"durationMs":800}},
    {"waitMs":1000},
    {"assert":{"path":"inputRemainingMs","equals":0}},
    {"tool":"mc_screenshot","args":{"label":"background-walk"}}
  ]
}
```

传给 `mc_run_scenario` 或保存为 JSON 后通过 CLI 调用。共享实验室的报告和截图保存在对应项目的 `evidence` 目录。场景中 `waitMs` 累计至多 45 秒，长测试分段进行。

## 高分辨率截图与连续帧

`mc_screenshot` 不传参数时输出 1920×1080。传 `{"width":3840,"height":2160}` 输出 4K。直接调整独立隐藏客户端的实际渲染尺寸，等待新尺寸稳定后读取帧缓冲区，保存无损 PNG，再恢复原尺寸和帧率限制。返回 `path`、`width`、`height`、`capturedAt`、`frame`、`tick`、`manifestPath` 和 `restored`。分辨率越高，细节检查越清楚，但采集开销也越高。

连续采集使用以下四个工具。开始后仍能正常发送动作与视角命令：

| 工具 | 参数示例 | 作用 |
| --- | --- | --- |
| `mc_capture_start` | `{"width":1920,"height":1080,"fps":10,"durationMs":3000}` | 异步启动，返回本次 `id` |
| `mc_capture_status` | `{"id":"返回的 UUID"}` | 等待 `state=recording` 后执行动作。等待 `terminal=true` 后检查结果 |
| `mc_capture_frame` | `{"id":"返回的 UUID","index":5}` | 读取已保存列表中的第 6 帧，直接返回 MCP 图像 |
| `mc_capture_stop` | `{"id":"返回的 UUID"}` | 提前停止，保留已有帧。继续查询直到恢复完成 |

不传采集参数时为 1080p、10 FPS、2 秒。允许宽 640–3840、高 360–2160、1–30 FPS、100–10000 ms。同时限制为最多 120 帧、累计 2.5 亿像素。例如 1080p/10 FPS/3 秒、720p/30 FPS/2 秒、4K/5 FPS/2 秒均在预算内。超限会在动作开始前拒绝，不自动降低用户指定的画质。

共享实验室的采集保存在 `evidence/<项目>/captures/<id>/`。关闭实验室后，新式项目绑定使用 `.tmp/minecraft-validation/screenshots/captures/<id>/`。`manifest.json` 包含采样间隔、漏采数量、渲染序号、tick、位置、朝向和持物状态。完成后的 `mc_capture_status` 返回 `viewerPath`，打开 `index.html` 可离线逐帧检查 PNG。

一次只能有一个截图或采集任务。PNG 在后台无损编码，Windows RTX 上的 1080p 及以下录制启用有上限的并行编码。其它情况最多两帧待处理。显卡、游戏或写盘跟不上时会记录漏采，不补帧。设定 FPS 是采样目标，判断动画应结合实际间隔与漏帧数据。采集本身会增加负载。

`mc_run_scenario` 可包含 `mc_capture_start`，结束或失败时会停止该场景启动的采集、恢复渲染设置，并把记录加入 `captures`。独立启动的采集到时自动结束。`mc_stop` 只释放输入/取消场景，提前结束独立采集请调用 `mc_capture_stop`。

## 构建与安装

需要 Windows、Node.js 22.13+、JDK 25，以及已安装且包含完整依赖的 Fabric 启动配置。使用 Node 内置 SQLite，部分版本可能在 stderr 输出实验性接口提示。源码不包含 Minecraft 游戏或账号凭证。

在仓库根目录执行以下命令，并将示例路径替换为本机路径。

```powershell
node scripts/setup.mjs 'D:\Minecraft\.minecraft' '<已安装的 Fabric 配置名>' 'D:\test-server' 'C:\Program Files\Java\jdk-25'
node scripts/build.mjs
node --test tests/*.test.mjs
```

setup 不覆盖现有配置。构建直接使用该启动配置里的游戏/Fabric/Mixin 编译依赖，输出 `dist/minecraft-dev-bridge-<游戏版本>.jar`。

仓库内的 `.mcp.json` 从根目录相对启动。需要复制到个人插件目录时，可选用 `node scripts/install-local.mjs`。它会将插件安装到 `%USERPROFILE%/plugins/minecraft-dev-bridge`，在独立安装副本里写入本机启动路径。不要将个人配置提交到仓库。

[实机回归说明](docs/独立安装.md#可选的实机回归)包含测试服准备、动作、交互、存储、跑酷与具名玩家的验证入口。

## 边界与恢复

- 迁移目标优先取上级目录的 `minecraft-versions.json`，独立使用时读取仓库内同名文件。启动前校验源码和 JAR 的 SHA-256 指纹。游戏兼容性需要另做入服和截图验证。
- 启动器使用独立离线测试身份，只连接本机已配置的 offline-mode 测试服。不会修改服务器认证设置。正版服需要另外接入合法账号启动流程。
- 隐藏客户端仍需显卡和图形会话，不是无 GPU 的纯服务端机器人。默认 960×600、30 FPS、2 GiB 最大堆内存，仍会消耗 GPU/RAM。
- 控制端仅监听 127.0.0.1，使用每次启动生成的随机令牌。普通安装该 mod 但未启用 dedicated JVM 参数时不会启用接口或隐藏窗口。
- 一次输入最多 10 秒。游戏线程恢复执行时也会检查真实时间并释放过期输入。失去连接、菜单打开和场景结束都会释放。
- 首次连接看到资源包确认窗口时，先看 `mc_status.widgets`，再以当前 screen 类名和索引调用 `mc_ui_click`。
- JAR 暂存不代表已加载。不做危险的插件热卸载或通用 `/reload`。现有服务器生命周期由项目原有启动流程管理。
- 启动失败查看 `mc_logs` 的 `launcher`。已有进程尚在启动/退出时会拒绝重复启动。普通退出使用 `mc_shutdown`，无需操作桌面。
- 首次 MCP 工具加载需要新聊天。当前聊天可以使用同一实现的 CLI。

## 技术依据

- [Fabric 26.3 版本说明](https://www.fabricmc.net/2026/09/15/263.html)
- [MCP stdio 传输规范](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports)
- [Codex 插件打包说明](https://developers.openai.com/plugins/build/plugins)

实际客户端 API 以本机目标版本 jar 的 `javap` 结果和真实运行验证为准。
