# Minecraft Dev Bridge

给 Codex 和 Claude Code 使用的 Minecraft 插件验证工具。独立测试客户端以**隐藏窗口**运行；动作由游戏内部执行，截图直接读取游戏帧缓冲区。你可以继续操作电脑或另一个游戏客户端。

源码仓库：[HappyWithMin/Minecraft-Dev-Bridge](https://github.com/HappyWithMin/Minecraft-Dev-Bridge)。仓库包含桥接模组源码、已构建的桥接 JAR、MCP 工具、技能、测试和验证样例；不包含 Minecraft 游戏依赖或本机运行配置。

## 已实现

- 本地 RCON 服务端命令和服务端日志。
- 独立客户端启动/退出、不重启进程的断线重连、玩家命令、玩家聊天消息、走跑跳潜行、视角、第一/第三人称、快捷栏、攻击/使用物品、丢物品、交换副手、选取方块、背包与插件菜单操作。
- 攻击、使用、丢弃等动作走原版自己的按键处理代码，服务端收到的包序列与真实玩家一致（包括生存模式挖掘的开始、中止、完成）。
- 容器的全部点击方式：左右键、Shift 点击、数字键、副手键、Q / Ctrl+Q、中键、双击收集、拖拽分配、点窗口外；以及附魔选项、切石机配方等菜单按钮。
- 通用按键、文字和鼠标输入：铁砧改名、告示牌、书、聊天框、服务端对话框的输入框，按坐标点击、悬停、滚轮、拖拽，按住 Tab 显示玩家列表，F1 / F3 等。
- 运行时调整客户端设置（语言、视距、主手、皮肤部件、聊天可见性、粒子、GUI 缩放、FOV 等），服务端可见的项立即同步。
- 结构化读回：收到的聊天/系统消息、动作栏、标题及其点击动作，Boss 栏、记分板、玩家列表，物品提示框全文（名称、附魔、lore），玩家状态，准星指向的方块或实体，附近实体；命令 Tab 补全。
- 条件等待（等到某状态或某条消息出现，带超时），断言支持包含和正则。
- 同一个 MCP 服务里同时控制多个测试玩家（交易、组队、PvP、可见性等多人场景），场景可以在玩家之间交替操作和断言。
- 平滑转动视角：逐帧把鼠标位移送进原版的灵敏度换算和转向代码，效果等同真实玩家移动鼠标。
- 支持 Minecraft Java 版 26.3 和 26.4，按启动配置自动选用对应的桥接模组。
- 默认 1080p、最高 4K 的实际渲染截图，MCP 直接返回图像；完成后自动恢复原分辨率。
- 后台连续帧采集，保存无损 PNG、逐帧时间/游戏状态、漏采统计，以及可播放和逐帧检查的离线页面。
- 场景串行执行、状态断言、失败清理和 JSON 验证记录。
- 服务端插件 JAR 暂存到 `plugins/update`，SHA-256 与旧暂存文件备份。
- 各服务独立保存文件，统一统计容量、预留空间和预览清理。历史画面和验证证据受保护。
- 39 个 MCP 工具、一个 `minecraft-validation` 技能，无 npm 第三方依赖。

## 使用

按下方 [安装](#安装) 完成安装和首次配置后，在新的 Codex 或 Claude Code 会话中说：

> 用 minecraft-dev-bridge 在后台验证 PlayerModel：进入模型菜单，测试走跑跳、第三人称和持物，截图并报告。

MCP 名称可能带插件前缀。最常用的是 `mc_launch`、`mc_status`、`mc_events`、`mc_wait`、`mc_server_command`、`mc_input`、`mc_interact`、`mc_click_slot`、`mc_chat`、`mc_turn`、`mc_screenshot`、`mc_run_scenario`、`mc_shutdown`。截图也能通过 `view_image`（Codex）或 Read（Claude Code）打开返回的本地路径。Claude Code 中工具全名形如 `mcp__plugin_minecraft-dev-bridge_minecraft_dev_bridge__mc_status`。

在仓库或插件根目录的终端中也可直接运行同一实现的 CLI：

```powershell
node scripts/cli.mjs mc_launch
node scripts/cli.mjs mc_status
node scripts/cli.mjs mc_screenshot
node scripts/cli.mjs mc_stop
node scripts/cli.mjs mc_shutdown
```

有参数时建议写 JSON 文件，例如 `look.json` 为 `{"yaw":0,"pitch":0}`，执行 `node scripts/cli.mjs mc_look '@C:\path\look.json'`。这样不受 PowerShell 引号转换影响。

场景示例：

```json
{
  "name": "background-walk",
  "steps": [
    {"assert":{"path":"hidden","equals":true}},
    {"assert":{"path":"focused","equals":false}},
    {"tool":"mc_camera","args":{"mode":"THIRD_PERSON_FRONT"}},
    {"tool":"mc_input","args":{"keys":["forward"],"durationMs":800}},
    {"tool":"mc_wait","args":{"path":"inputRemainingMs","equals":0,"timeoutMs":3000}},
    {"assert":{"path":"player.onGround","equals":true}},
    {"tool":"mc_screenshot"}
  ]
}
```

传给 `mc_run_scenario` 或保存为 JSON 后通过 CLI 调用。报告位于 runtime/reports，截图位于 runtime/client/screenshots。场景中的等待（固定的 `waitMs` 加上 `mc_wait` 的超时）累计至多 45 秒，长测试分段进行。断言除 `equals`、`min`、`max` 外还支持 `contains`（包含）和 `matches`（正则）。

## 存储管理

服务继续写入自己的 `runtimeDir`。同一项目的所有服务、玩家、运行目录和磁盘共享 **30 GiB**，包含已登记文件和未结算预留。服务只用于查询明细和限定清理范围。管理器在 `~/.minecraft-dev-bridge/storage/` 共享索引、策略、预留和清理记录。可用 `MCBRIDGE_STORAGE_DIR` 隔离测试索引。日常移动、交互和状态读取不访问存储索引。

### 指定项目

- 同一项目的配置可填写相同的 `"projectId": "Sample"`，也可以把 `Sample` 作为 `setup.mjs` 的第五个参数。独立的 `serviceId` 和 `runtimeDir` 保持不变。跨仓库、临时目录和 CI 推荐显式指定。
- 新服务会复用已有绑定。没有绑定时，先匹配本机策略中的 `projectRoots`，再从运行目录、服务端目录或配置文件所在位置寻找 Git 仓库。同一仓库的工作树共用一个项目。未识别的服务先共享 `unassigned` 额度。
- 初次升级时本机索引在事务内升级到版本 2。已有索引中的记录、保留标记和预留继续计入所属项目。升级前备份索引，所有共用该索引的宿主都要加载新版插件。超额只限制新增写入，历史文件留在原处。
- 如需重分组，先查 `mc_storage_status`，再用 `node scripts/storage-cli.mjs assign-project Sample serviceA serviceB` 一次调整指定服务及其全部目录的归属。把配置中已填写的 `projectId` 同步为新值。该命令只调整登记信息。

### 查询与接入历史目录

```powershell
node scripts/cli.mjs mc_storage_status
node scripts/storage-cli.mjs discover 'D:\projects'
node scripts/storage-cli.mjs observe 'D:\projects\sample\runtime'
node scripts/storage-cli.mjs register 'D:\projects\sample\bridge-config.json'
```

查询不要求配置游戏或启动客户端。首次使用时若没有登记记录，清单为空。后三条是独立操作，示例路径按实际情况替换。指定父目录的 `discover` 只发现旧环境，`observe` 把选定的运行目录加入只读盘点，`register` 按指定配置登记服务。旧版采集不会被转为临时结果。

- `mc_storage_status` 默认查询索引。传 `{"refresh":true}` 按需清点文件，返回 `inventory` 及各目录统计。清点大型目录需要时间。 `totals` 统计受管新增结果，`inventory` 包括运行目录中的历史文件和其他实际文件，二者有重叠。 `expiredBytes` 仍需校验客户端与文件状态，实际可回收量以计划为准。
- 用 `{"projectId":"Sample"}` 查询项目，或按 `serviceId`、`rootId`、`environment`、`volume` 筛选目录，用 `player`、`runId`、`kind` 筛选受管结果。传 `{"details":true,"limit":50,"offset":0}` 分页。`projects` 提供项目上限与余额，明细筛选不会放宽额度。余额为负值表示超额。
- `node scripts/storage-cli.mjs summary` 输出不含路径的本机受管用量摘要。`node scripts/storage-cli.mjs merge a.json b.json` 汇总用户已保存的摘要。同节点只取最新一份，超过 24 小时或不完整的摘要单列。共享磁盘应由一台设备负责，跨设备额度独立执行。

### 临时画面与清理

`mc_screenshot` 和 `mc_capture_start` 默认使用 `retention: "keep"`。仅对可丢弃的调试结果显式传 `{"retention":"temp"}`。场景内禁止临时采集。截图用返回的 `captureId`，连续帧用 `id`，等待采集完成后调用 `mc_capture_retain`。多人操作传相同的 `player`。

| 操作 | 参数示例 | 效果 |
| --- | --- | --- |
| `mc_capture_retain` | `{"id":"<采集 ID>","action":"keep"}` | 保护批次，适合长期报告引用 |
| `mc_capture_retain` | `{"id":"<采集 ID>","action":"release"}` | 提前释放临时结果，默认缓冲 15 分钟，不能撤销保护 |
| `mc_storage_plan` | `{"projectId":"Sample","category":"temporary"}` | 仅预览该项目已到期、已退出客户端的可清理批次，可加 `serviceId` 缩小范围 |
| `mc_storage_plan` | `{"rootId":"<目录 ID>","category":"rebuildable"}` | 预览可重建的原生库、已处理模组和下载缓存，清理后可能需要重新下载 |
| `mc_storage_clean` | `{"planId":"<计划 ID>"}` | 确认计划内容后执行永久删除，变化或被保护的项跳过，计划一次有效 |

默认只预览。未释放的临时批次默认保留 24 小时。计划默认有效 10 分钟，支持 `targetBytes` 和 `limit`。清理工具不能从场景调用。命令行可以将参数存成 JSON 后运行 `node scripts/cli.mjs mc_storage_plan '@plan.json'`。

### 调整额度

内置上限为每用户每台机器 100 GiB、每卷 80 GiB、每项目 30 GiB，磁盘保留 1 GiB。达到任一上限的 80% 或磁盘剩余低于 5 GiB 时预警。新截图和录像按批预留，空间不足时拒绝新请求，已完成的文件继续保留。

如需自定义，把[策略示例](docs/storage-policy.example.json)按需保存到 `mc_storage_status` 返回的 `policyPath`。旧的 `limits.serviceMiB` 兼容读取为 `limits.projectMiB`，两者同时存在时优先使用后者。示例额外将包含 `environment: "ci"` 的整个项目限制到 2 GiB。若多个独立仓库属于同一项目，可在本机策略顶层加入 `"projectRoots": {"Sample": ["D:/work/sample", "C:/build/sample"]}`，用于新登记和首次升级时识别项目。

如需自动回收，在策略中设置 `"cleanupMode":"auto"` 和 `"automaticCleanup":{"trustedProviders":["capture"]}`。仅检查当前运行目录中已退出客户端明确标为临时的批次。原始资源、存档、报告、备份和历史截图均不自动清理。详见[管理规则与范围](docs/storage-management.md)。

## 发送聊天消息

`mc_chat` 以测试玩家身份发送一条普通聊天消息，效果等同在聊天框输入后按回车。服务端插件收到的是正常的玩家聊天事件（如 Paper 的 `AsyncChatEvent`），可用于测试聊天监听、聊天格式、靠聊天输入的交互菜单等。

| 参数 | 示例 | 说明 |
| --- | --- | --- |
| `message` | `"hello"` | 去掉首尾空白后 1–256 个字符 |

以 `/` 开头的内容会被拒绝，命令请用 `mc_client_command`（它走命令事件，不触发聊天事件）。`§` 和控制字符同样会被拒绝，因为服务端会因非法聊天字符踢出玩家。发送成功只表示消息已发出，服务端是否收到、插件如何处理，请用 `mc_events`（客户端收到的回显和回复）、`mc_logs`（`target: "server"`）或截图确认。`mc_chat` 也可放进 `mc_run_scenario`。

## 玩家动作与容器点击

`mc_interact` 做一次玩家动作，`mc_input` 按住一段时间。两者都是把按键状态交给原版的按键处理代码，所以服务端看到的与真实玩家相同：

| `mc_interact` 的 `action` | 等同于 |
| --- | --- |
| `attack` / `use` | 左键 / 右键点一下 |
| `drop` / `drop_stack` | Q 丢一个 / Ctrl+Q 丢整组 |
| `swap_hands` | F 交换主副手 |
| `pick` | 中键选取准星指向的方块或实体 |
| `inventory` | E 打开背包；骑乘时打开坐骑的背包 |
| `close_screen` | Esc。界面执行自己的关闭逻辑（告示牌提交文字、对话框执行取消动作）；Esc 关不掉的界面会报错 |
| `force_close_screen` | 直接丢弃当前界面，不执行其关闭逻辑。仅用于测试收尾 |

- 按住 `attack` 挖方块时，服务端依次收到开始和完成；中途松手才会收到中止。旧版本每次都会多发一个中止包。
- `mc_input` 同时给出 `sneak` 和 `use`/`attack` 时，点击会晚一个 tick 发出，保证服务端先知道潜行状态。
- 有界面打开时，世界内的动作会被拒绝（真实玩家也做不了）。

`mc_click_slot` 覆盖原版的全部槽位点击方式，返回当前鼠标上拿着的物品（`carried`）：

| `mode` | `button` | 等同于 |
| --- | --- | --- |
| `PICKUP` | 0 / 1 | 左键 / 右键。`slot` 为 `-999` 表示点窗口外，丢出鼠标上的物品（0 全部，1 一个） |
| `QUICK_MOVE` | 0 / 1 | Shift + 左键 / 右键 |
| `SWAP` | 0–8 或 40 | 鼠标停在该槽位时按数字键 1–9；40 为副手键 |
| `THROW` | 0 / 1 | 鼠标停在该槽位时按 Q / Ctrl+Q |
| `CLONE` | 2 | 中键（创造模式复制） |
| `PICKUP_ALL` | 0 | 双击，把同类物品收集到鼠标上 |

`mc_drag_slots` 把鼠标上的物品拖过若干槽位：`button` 0 为左键拖拽（平分），1 为右键拖拽（每格一个），2 为中键拖拽（创造模式）。`mc_container_button` 按下不属于槽位也不是控件的菜单按钮：附魔台选项 0–2、切石机配方序号、织布机图案序号、讲台翻页和取书。创造模式物品栏是纯客户端菜单，槽位操作会被拒绝。

## 按键、文字与鼠标

这三个工具把输入送进游戏处理真实窗口事件的同一入口，因此界面、控件和按键绑定的反应与真人操作一致。

- **`mc_key`**：`key` 可以是按键绑定名（`key.drop`、`key.swapOffhand`、`key.playerlist`、`key.chat`、`key.command`、`key.advancements`、`key.hotbar.1` 等）或键名（`escape`、`enter`、`tab`、`backspace`、方向键、字母数字、`f1`–`f12` 等）。`modifiers` 可带 `shift`、`ctrl`、`alt`。`holdMs` 保持按下（最多 5000 ms），调用立即返回并自动松开，`mc_status.keysRemainingMs` 为 0 表示已松开。例如 `{"key":"key.playerlist","holdMs":3000}` 后截图即可看到玩家列表。移动、攻击、使用仍由 `mc_input`/`mc_interact` 负责；全屏键和旁白热键（Ctrl+B）被禁用。
- **`mc_type`**：向当前界面的焦点输入框逐字符输入，换行等同按回车。`replace: true` 先全选再输入，用于替换已有内容。适用于铁砧改名、告示牌、书与笔、聊天框、对话框输入框。返回焦点控件及其当前文本。
- **`mc_mouse`**：在已打开的界面内用 GUI 坐标操作鼠标。`action` 为 `move`（悬停，提示框会出现在截图里）、`click`（`count: 2` 为双击）、`down`/`up`（跨调用按住以拖拽）、`scroll`。坐标来自 `mc_status`：`widgets` 里每个控件有 `x`、`y`、`width`、`height`，容器界面的每个槽位有中心点 `x`、`y`，`gui` 给出界面尺寸和当前鼠标位置。

`mc_ui_click` 仍按 `index` 点击顶层控件；嵌套在列表或滚动区域里的控件 `index` 为 `null`，用 `mc_mouse` 按坐标点击。

## 客户端设置

`mc_options` 不带参数时返回全部可调设置；`set` 像设置界面那样修改并保存到测试客户端自己的 `options.txt`，服务端可见的项会立即发给服务端（Paper 触发 `PlayerClientOptionsChangeEvent`）；`reset: true` 先恢复默认值。

| 设置 | 取值 | 说明 |
| --- | --- | --- |
| `language` | `en_us`、`zh_cn` 等 | 会重新加载资源；用 `mc_wait` 等 `loading` 变回 false |
| `viewDistance`、`simulationDistance` | 整数 | |
| `chatVisibility` | `FULL`、`SYSTEM`、`HIDDEN` | 设为 `HIDDEN` 后服务端会拒绝该玩家的聊天和命令 |
| `chatColors`、`allowServerListing` | 布尔 | |
| `mainHand` | `LEFT`、`RIGHT` | |
| `skinParts` | `{cape, jacket, leftSleeve, rightSleeve, leftPantsLeg, rightPantsLeg, hat}` | 可只给要改的部件 |
| `particles` | `ALL`、`DECREASED`、`MINIMAL` | |
| `guiScale` | 0 为自动 | 默认固定为 2；设为 0 后界面会随截图分辨率放大，高分辨率截图里的文字更易读 |
| `fov`、`gamma` | 30–110、0–1 | |
| `autoJump`、`bobView` | 布尔 | |
| `hideGui`、`debugOverlay`、`advancedItemTooltips` | 布尔 | 对应 F1、F3、F3+H |

超出范围或当前窗口无法显示的值会报错，不会被悄悄改成别的值。全屏、音量、旁白、帧率上限等可能影响隐藏窗口、发出声音或干扰采集的设置不开放。

## 读回与等待

- **`mc_status`** 除连接、位置和界面外，还包含：
  - `player`：血量、饱食度、氧气、护甲、经验、药水效果、游戏模式、所在维度、是否飞行/滑翔/游泳/死亡、坐骑、主副手物品。
  - `target`：准星指向的方块（类型、坐标、朝向面）或实体（类型、id、名称、距离）。
  - `hud`：当前显示的动作栏、标题、副标题、Boss 栏，以及 HUD 和调试界面是否显示。
  - `carried`：鼠标上拿着的物品。
  - 可选的 `include`：`tooltips`（每个物品的完整提示框文字）、`scoreboard`（侧边栏标题和各行）、`tablist`（列表头尾和玩家）、`entities`（24 格内的实体）。
- **`mc_events`** 按顺序返回客户端收到的内容：`chat`（玩家消息）、`system`（服务端消息）、`client`（客户端反馈）、`actionbar`、`title`、`subtitle`。每条有序号，传 `since` 只取更新的；带点击动作的文字会列出 `clicks`（动作、值、悬停文字）。缓冲区保留最近 500 条。
- **`mc_chat_click`** 点击某条消息里的可点击文字：执行其命令、发送自定义点击动作或打开对话框。打开链接、文件和写剪贴板不会真的执行，只返回其内容。
- **`mc_tab_complete`** 像聊天框那样请求命令补全，包括服务端插件提供的补全。
- **`mc_wait`** 等到条件成立再返回，取代固定时长的等待：状态条件（`path` 加 `equals`/`min`/`max`/`contains`/`matches`）或消息条件（`event`: `{types, contains, matches}`，默认只看调用之后到达的消息）。默认超时 5 秒，最长 30 秒；超时会报错并给出最后看到的值。

例如等一条服务端回复：`{"event":{"types":["system"],"contains":"传送成功"},"timeoutMs":5000}`；等界面打开：`{"path":"screen","contains":"ContainerScreen"}`。

## 多个测试玩家

所有操作客户端的工具都有可选参数 `player`：不填就是配置里的默认玩家（`username`），填别的名字就是另一个独立的测试客户端。

```json
{"player":"ProbeTwo"}
```

先对新名字调用一次 `mc_launch`（如上），等 `mc_status`（同样带 `player`）报告 `connected` 为 true，之后 `mc_input`、`mc_chat`、`mc_click_slot`、`mc_events`、`mc_wait`、`mc_screenshot` 等都用同一个 `player` 指定由谁来做。

- 每个额外玩家有自己的游戏目录 `runtimeDir/players/<名字>/client`（设置、截图、日志都在里面），端口在启动时自动分配。名字只能用字母、数字和下划线，最多 16 个字符，不能和默认玩家只差大小写。
- `mc_players` 列出所有测试玩家，以及各自是否在运行、是否已进服。
- `mc_stop` 不带 `player` 时停止所有正在运行的客户端；`mc_shutdown` 带 `all: true` 关闭全部客户端。
- `mc_run_scenario` 可以给整个场景一个默认 `player`，每一步也可以单独指定 `player`，断言读取的是该玩家的状态。场景结束时会释放它用到的每个玩家的输入，报告里记录每一步是谁做的。
- 每个客户端约占 2 GB 内存和一份显卡渲染，同时运行的数量默认最多 4 个，可在配置文件里用 `maxPlayers` 修改。服务端需要允许这些名字进入（白名单、人数上限）。

## 断线与重连

`mc_connection` 的 `disconnect` 等同暂停菜单的“断开连接”，服务端收到正常退出；`connect` 重新加入配置的本地测试服，被踢出或连接失败后同样可用，调用后立即返回，用 `mc_wait` 等 `connected` 为 true。被踢时断开界面上的理由可从 `mc_status.widgets` 读到。`resourcePacks` 决定加入前如何回应服务端资源包：`prompt` 重新弹出确认窗（可再次测试接受或拒绝），`enabled` 自动接受，`disabled` 自动拒绝。

## 平滑转动视角

`mc_look` 把视角瞬间设到指定角度；`mc_turn` 在给定时长内平滑转过去，调用后立即返回。

| 参数 | 示例 | 说明 |
| --- | --- | --- |
| `yaw`、`pitch` | `90`、`-20` | 目标角度；水平方向自动走较短的一侧 |
| `durationMs` | `800` | 转动时长，1–10000 ms |
| `relative` | `true` | 可选。为 true 时 `yaw`/`pitch` 是相对当前视角的偏移量，`yaw` 可超过 360 度连续转圈 |
| `easing` | `"linear"` | 可选。默认 `smooth`（先加速后减速）；`linear` 为匀速 |

例如 `{"yaw":90,"pitch":-20,"durationMs":800}` 用 0.8 秒转向东偏上，`{"yaw":360,"pitch":0,"durationMs":3000,"relative":true,"easing":"linear"}` 用 3 秒匀速向右转一圈。返回本次实际要转的 `deltaYaw`、`deltaPitch`。

隐藏窗口收不到真实鼠标事件，所以每帧由桥接模组算出鼠标位移，写入原版 `MouseHandler` 并调用它自己的转向代码。因此灵敏度曲线、望远镜减速、反转鼠标、俯仰 ±90 度限位、骑乘时带动坐骑的行为都与原版一致，画面按帧连续变化而不是按 tick 跳变。位移量按当前灵敏度反算，请求多少度就转多少度，终点误差在浮点精度内（约 0.001 度以下）。

`mc_status.turnRemainingMs` 为 0 表示已转完。转动在以下情况提前结束：再次调用 `mc_turn`（改为新的转动）、`mc_look`、`mc_stop`、打开任何界面、断开连接。转动期间可以同时使用 `mc_input` 移动，也可以放进 `mc_run_scenario` 和连续帧采集里。

## 高分辨率截图与连续帧

`mc_screenshot` 不传参数时输出 1920×1080；传 `{"width":3840,"height":2160}` 输出 4K。直接调整独立隐藏客户端的实际渲染尺寸，等待新尺寸稳定后读取帧缓冲区，保存无损 PNG，再恢复原尺寸和帧率限制。返回 `path`、`width`、`height`、`capturedAt`、`frame`、`tick`、`manifestPath` 和 `restored`。分辨率越高，细节检查越清楚，但采集开销也越高。

连续采集使用以下四个工具；开始后仍能正常发送动作与视角命令：

| 工具 | 参数示例 | 作用 |
| --- | --- | --- |
| `mc_capture_start` | `{"width":1920,"height":1080,"fps":10,"durationMs":3000}` | 异步启动，返回本次 `id` |
| `mc_capture_status` | `{"id":"返回的 UUID"}` | 等待 `state=recording` 后执行动作；等待 `terminal=true` 后检查结果 |
| `mc_capture_frame` | `{"id":"返回的 UUID","index":5}` | 读取已保存列表中的第 6 帧，直接返回 MCP 图像 |
| `mc_capture_stop` | `{"id":"返回的 UUID"}` | 提前停止，保留已有帧；继续查询直到恢复完成 |

不传采集参数时为 1080p、10 FPS、2 秒。允许宽 640–3840、高 360–2160、1–30 FPS、100–10000 ms；同时限制为最多 120 帧、累计 2.5 亿像素。例如 1080p/10 FPS/3 秒、720p/30 FPS/2 秒、4K/5 FPS/2 秒均在预算内。超限会在动作开始前拒绝，不自动降低用户指定的画质。

每次采集保存在 `runtime/client/screenshots/captures/<id>/`。`manifest.json` 包含计划帧数、实际帧数、实际采样间隔、漏采数量和每帧的渲染序号、tick、玩家位置/朝向/持物状态。完成后的 `mc_capture_status` 返回 `viewerPath`；打开 `index.html` 可按真实间隔回放、拖动时间轴、逐帧切换、查看原始像素和打开原图。保存的是 PNG 序列，可在测试客户端退出后继续读取。

一次只能有一个截图或采集任务。PNG 在后台线程编码，最多保留两帧待处理；显卡、游戏或写盘跟不上时会跳过采样点并如实记录，不复制或补出不存在的帧。设定 FPS 是采样目标，判断动画应结合实际间隔与漏帧数据；采集本身会增加负载，不能直接充当无开销的性能基准。

`mc_run_scenario` 可包含 `mc_capture_start`，结束或失败时会停止该场景启动的采集、恢复渲染设置，并把记录加入 `captures`。独立启动的采集到时自动结束；`mc_stop` 只释放输入/取消场景，提前结束独立采集请调用 `mc_capture_stop`。

## 安装

同一个仓库同时是 **Codex 插件**和 **Claude Code 插件**（各自也是一个插件市场），两边加载同一套 MCP 工具和 `minecraft-validation` 技能。

### 前置要求

- Windows、Node.js 22.13+（内置 `node:sqlite`）、JDK 25、可用的显卡和图形会话。
- 已安装且依赖完整的 Fabric 启动配置，Minecraft **26.3**（Fabric Loader ≥0.19.5）或 **26.4**（Fabric Loader ≥0.20.1）。启动器 `versions/<名称>/<名称>.json` 必须是已解析的完整配置，不支持 `inheritsFrom`；PCL 安装的版本即是如此。Minecraft 版本取自该文件的 `clientVersion`（PCL 会写入），其他启动器可在配置里加 `"minecraftVersion": "26.4"`。
- 本机测试服：`server.properties` 中 `online-mode=false`；需要 `mc_server_command` 时还要开启 `enable-rcon` 并设置 `rcon.password`。

仓库自带已构建的 `dist/minecraft-dev-bridge-26.3.jar` 和 `dist/minecraft-dev-bridge-26.4.jar`，启动时按启动配置的版本自动选用，普通使用无需构建。测试服的版本要与客户端一致。

### Claude Code

```powershell
claude plugin marketplace add HappyWithMin/Minecraft-Dev-Bridge
claude plugin install minecraft-dev-bridge@minecraft-dev-bridge
```

也可以在会话中执行 `/plugin install minecraft-dev-bridge --marketplace HappyWithMin/Minecraft-Dev-Bridge`。安装后开新会话；工具全名形如 `mcp__plugin_minecraft-dev-bridge_minecraft_dev_bridge__mc_status`，技能为 `minecraft-dev-bridge:minecraft-validation`。更新：`claude plugin marketplace update minecraft-dev-bridge` 后 `claude plugin update minecraft-dev-bridge@minecraft-dev-bridge`。

### Codex

```powershell
codex plugin marketplace add HappyWithMin/Minecraft-Dev-Bridge
codex plugin add minecraft-dev-bridge@minecraft-dev-bridge
```

安装后开新聊天。市场定义在 `.agents/plugins/marketplace.json`，MCP 定义在 `.mcp.json`（以插件根目录为工作目录运行 `node ./scripts/mcp.mjs`）。更新：`codex plugin marketplace upgrade` 后重新安装。

### 首次配置

配置保存在 `%USERPROFILE%\.minecraft-dev-bridge\config.json`（`MCBRIDGE_CONFIG` 可指定其他文件），与插件安装位置无关，两个宿主共用。未配置时，任一工具都会返回 `Run setup first`，并给出插件内 `setup.mjs` 的完整命令；技能会引导 agent 向你询问路径后执行。也可以在任意一份仓库副本中手动运行（参数换成本机路径）：

```powershell
node scripts/setup.mjs 'D:\Minecraft\.minecraft' '26.4-Fabric 0.20.1' 'D:\test-server' 'C:\Program Files\Java\jdk-25'
```

setup 不覆盖现有配置。新建配置在配置文件旁生成独立的 `runtime-<UUID>` 目录，并写入 `runtimeDir`。旧配置继续使用原路径。默认测试角色为 `CodexProbe`。换版本时更新 `version`，不同测试服使用各自的配置和运行目录。启动时只借用 Fabric 配置的游戏和依赖，原游戏目录不受影响。

## 从源码构建与本地开发

```powershell
node scripts/build.mjs 'Fabulously Optimized 26.3' '26.4-Fabric 0.20.1'
node --test tests/*.test.mjs
```

`build.mjs` 接受一个或多个启动配置名称（不给则用配置里的 `version`），按各自的 Minecraft 版本分别编译，输出 `dist/minecraft-dev-bridge-<版本>.jar`。26.x 已去除混淆，直接用启动配置里的游戏、Fabric 和 Mixin 依赖编译，无需映射和 Gradle。

源码分两层：`src/main` 是所有版本共用的代码；`src/v26_3`、`src/v26_4` 各有一个 `Compat` 类，收纳两个版本之间的 API 差异（按键事件构造、控件可见性、富文本遍历、命令补全）。只在某个版本存在的注入点放在该版本目录的 `mixin` 下，构建时自动加入该版本的 mixin 列表，例如 26.4 新增的“启动后显示窗口”调用由 `v26_4` 里的 `ShowWindowMixin` 拦截。支持新版本时：在 `scripts/paths.mjs` 的 `supportedVersions` 登记，新建 `src/v<版本>`，编译并跑实机测试。

### 实机测试

`tests/live` 在真实客户端和服务端检查操作、菜单、连接、存储和多人行为。存储检查可单独在下方运行命令末尾加 `storage`。

```powershell
node tests/live/setup-server.mjs 26.4 '26.4-Fabric 0.20.1'
node tests/live/run.mjs "$env:USERPROFILE\.minecraft-dev-bridge\selftest\paper-26.4\bridge-config.json"
```

`setup-server.mjs` 下载该版本最新的 Paper 构建并校验 SHA-256，放在 `%USERPROFILE%\.minecraft-dev-bridge\selftest\paper-<版本>`，编译一个只记录事件的探针插件（`tests/live/probe`，切勿装到真实服务器），并在同一目录写一份独立的桥接配置。`run.mjs` 启动这个测试服、跑完所有检查、再关闭客户端和测试服，约 2 分钟；可在末尾指定只跑 `actions`、`screens`、`session`、`multiplayer` 中的某几组。它不读写主配置，也不碰其他服务器。

本地克隆可直接作为市场安装：`claude plugin marketplace add <克隆目录>` 或 `codex plugin marketplace add <克隆目录>`，安装命令同上。Claude Code 对本地目录市场直接读取该目录（`claude plugin list` 显示 `Read from`），Codex 会复制到自己的缓存；修改后把 `.claude-plugin/plugin.json` 与 `.codex-plugin/plugin.json` 的 `version` 一起加一，再执行各自的更新命令。从 GitHub 安装时两边都使用缓存副本。Claude Code 也可用 `claude --plugin-dir <克隆目录>` 临时试用。在仓库中打开 Claude Code 时，`.claude/settings.json` 会屏蔽根目录 `.mcp.json` 的项目级加载，避免与已安装插件重复。

`scripts/install-local.mjs` 是旧的 Codex 个人安装方式：复制到 `%USERPROFILE%\plugins\minecraft-dev-bridge` 并生成绝对路径 MCP 配置，配合 `~/.agents/plugins/marketplace.json` 个人市场使用；`scripts/verify-live.mjs` 依赖该安装位置。`evidence/` 是已完成测试的历史样例，其中 JSON 路径属于执行测试的机器。

## 边界与恢复

- 客户端支持 **Java 版 26.3 和 26.4**（Fabric，JDK 25）。26.4 默认用 Vulkan 渲染，隐藏窗口和截图在 Vulkan 下均已实测；26.3 用 OpenGL。更早的版本是混淆过的，需要映射和另一套适配；Forge/NeoForge 未支持。
- 启动器使用独立离线测试身份，只连接本机已配置的 offline-mode 测试服；不会修改服务器认证设置。正版服需要另外接入合法账号启动流程。
- 隐藏客户端仍需显卡和图形会话，不是无 GPU 的纯服务端机器人。默认 960×600、30 FPS、2 GiB 最大堆内存，仍会消耗 GPU/RAM。
- 控制端仅监听 127.0.0.1，使用每次启动生成的随机令牌。普通安装该 mod 但未启用 dedicated JVM 参数时不会启用接口或隐藏窗口。
- 尚未覆盖：插件消息通道（plugin channel）的收发、创造模式物品栏的槽位操作、旁观者菜单、配方书点击。鞘翅起飞、创造模式双击跳跃飞行只能靠场景里的短按时序触发，未专门支持。
- 一次输入或转动最多 10 秒，`mc_key` 按住最多 5 秒；游戏线程恢复执行时也会检查真实时间并释放过期输入。失去连接、菜单打开和场景结束都会释放输入并结束转动。
- 首次连接看到资源包确认窗口时，先看 `mc_status.widgets`，再以当前 screen 类名和索引调用 `mc_ui_click`。
- JAR 暂存不代表已加载；不做危险的插件热卸载或通用 `/reload`。现有服务器生命周期由项目原有启动流程管理。
- 启动失败查看 `mc_logs` 的 `launcher`；已有进程尚在启动/退出时会拒绝重复启动。普通退出使用 `mc_shutdown`，无需操作桌面。
- 首次 MCP 工具加载需要新会话；当前会话可以使用同一实现的 CLI（`node <插件根目录>/scripts/cli.mjs`）。

## 技术依据

- [Fabric 26.3 版本说明](https://www.fabricmc.net/2026/09/15/263.html)
- [Fabric 26.4 版本说明](https://fabricmc.net/2026/12/08/264.html)
- [MCP stdio 传输规范](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports)
- [Codex 插件打包说明](https://developers.openai.com/plugins/build/plugins)
- [Claude Code 插件说明](https://code.claude.com/docs/en/plugins/manifest-reference)

实际客户端 API 以各版本 jar 的 `javap` 结果和真实运行验证为准。

## 许可证

[MIT](LICENSE)
