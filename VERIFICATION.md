# 历史验证记录

> 下文记录了[原提交及其历史版本](https://github.com/HappyWithMin/Minecraft-Dev-Bridge/tree/94374172ecd5311142920e5d0a0d237ea5bcdd8b)的测试结果。文中的多玩家接口、存储策略和[实机套件](https://github.com/HappyWithMin/Minecraft-Dev-Bridge/tree/94374172ecd5311142920e5d0a0d237ea5bcdd8b/tests/live)以当时源码为准，不代表当前检出的代码已通过这些测试。

## 0.8.0 存储管理（2026-12-15）

使用 Node.js 24.16.0、JDK 25 和两个独立的本地 Paper 测试环境。两版客户端分别用 Fabulously Optimized 26.3、26.4 启动配置提供依赖。测试使用单独的存储索引，正式游戏目录和既有项目数据不参与清理。

| 检查 | 结果 |
| --- | --- |
| `node --test tests/*.test.mjs` | 32 项通过，含跨服务项目配额、工作树归组、并发预留、索引升级、外部写入及清理范围校验 |
| 本机索引副本升级 | 63 个目录、52,732 条记录，用量、预留和引用计数不变。跨两个卷的同一项目归组后，全部 21 个目录均拒绝超过项目余额的预留 |
| 26.3 完整实机套件 | 115 项通过，0 失败 |
| 26.4 完整实机套件 | 115 项通过，0 失败 |
| 已退出客户端的清理预览和执行 | 仅删除 1 个已释放的临时采集批次，索引减少 2,118,837 字节，保留截图占用仍为 275,001 字节 |

实机套件和查询计时在项目配额改动前完成。两个服务共用测试索引时，20 次不含全盘点的进程内查询平均约 6.2 ms。该数字只覆盖这个小样本。多机汇总使用模拟快照测试，未验证真实共享卷上的多机并发写入。

## 历史验证

验证日期：2026-10-02。客户端 Minecraft Java 26.3、Fabric Loader 0.19.5、JDK 25.0.2；服务端为现有本地 Paper 26.3 / PlayerModel，测试身份 `CodexProbe`。

## 已实际完成

- Java 模组编译成功，产物 `dist/minecraft-dev-bridge-26.3.jar`。
- 九项 Node 自动化测试通过：原有六项 RCON、参数、场景、断言、JAR 暂存与 MCP 测试，以及采集预算、文件路径/HTML 转义、Java 采样计划/无损 PNG 像素往返检查。
- 安装到个人市场并启用，Codex MCP 配置中 `minecraft_dev_bridge.enabled=true`。
- 经安装配置指定的 MCP 进程完成 initialize、21 个工具枚举、真实服务端 `list`、单张和连续帧的 MCP 图片返回。
- 客户端真实进服。SDL 状态：`hidden=true`、`focused=false`；游戏状态：`mouseGrabbed=false`。正常渲染为 960×600、约 30 FPS。
- 未带令牌请求返回 401；带浏览器 Origin 的请求返回 403。
- 后台确认资源包；服务端 `pmodel status CodexProbe` 报告 `pack=loaded (client: successfully_loaded)`，第三人称截图中可见酒狐。
- 前进+疾跑+跳跃持续 1000 ms，z 从 -0.5 到约 6.50；结束后 `inputRemainingMs=0`。
- `/pmodel` 打开“模型衣橱”；通过容器槽位操作切换至“动作舞台”。
- 拉弓期间 `usingItem=true`，释放后恢复 false，保存实际持物画面。
- 故意制造断言失败后，输入被清理；报告中的 `passed=false` 是该负向测试的预期结果。
- MCP 中途停止可抢先于场景等待执行，取消其余步骤，并确认输入归零。
- 正常关闭并重新启动测试客户端成功；交付前已通过 `mc_shutdown` 关闭测试客户端。原有服务器保持运行。
- 插件 manifest 和 skill 验证器通过。

## 高分辨率与连续帧升级

- 实际渲染 3840×2160 PNG 成功，核对文件尺寸并检查画面；保存后恢复至 960×600、30 FPS。
- 1920×1080、10 FPS、3 秒：保存 30/30 帧，实际约 9.97 FPS，无漏采和写盘背压丢帧。连续帧包含拉弓、释放和改变视角，逐帧时间与渲染序号单调递增。
- 1280×720、30 FPS、2 秒：保存 60/60 帧，实际约 29.84 FPS。
- 在采集中请求另一个截图会明确拒绝；提前停止保留已有帧，并恢复渲染设置。
- 故意让含采集步骤的场景断言失败，确认其采集停止、输入归零、原渲染尺寸和 FPS 限制恢复。
- 全程仍为 `hidden=true`、`focused=false`、`mouseGrabbed=false`，没有操作全局鼠标键盘。
- 输出逐帧 PNG、manifest.json 和离线 index.html。回放页浏览器交互未实测：浏览器工具安全策略禁止打开本地 file:// 地址；截图内容、帧数据和 MCP 图片返回已实际验证。

以上帧率为本机本次测试场景结果；复杂模型、资源包和其他 GPU 负载可能造成漏采，应以每次 manifest 的时间与计数为准。

## 平滑转动（2026-11-11）

使用临时目录中的一次性本地 Paper 26.3 平坦世界测试服和独立测试身份实测 `mc_turn`，未启动或改动原有测试服；未保存证据文件。

- 新增的 `MouseHandler` 注入正常加载，客户端启动进服，全程 `hidden=true`、`focused=false`、`mouseGrabbed=false`。
- 0.8 秒从 (0, 0) 转到 (90, -20)：途中角度单调变化，终点 yaw=90、pitch=-20，`turnRemainingMs` 归零。
- 从 yaw 170 转向 -170 走较短一侧，实际转 20 度；相对转动 360 度匀速 1.5 秒，终点 359.99997；pitch 80 再向下 40 度时在 90 度停住。
- `mc_stop`、`mc_look`、打开背包均能中途结束转动；界面打开时调用 `mc_turn` 被拒绝。
- 720p/30 FPS 连续帧中，转动期间相邻帧角度无重复，同一 tick 内的两帧角度不同，确认按帧而非按 tick 转动。
- 把灵敏度改为 0.93 并同时反转 X/Y 轴后重跑以上检查，结果一致（终点 89.99999 / -20）。
- 望远镜减速分支只按 26.3 字节码核对，未实机测试。
- 十项 Node 自动化测试通过。

## 输入、读回与设置（2026-11-26）

使用临时目录中的一次性本地 Paper 26.3（build 248）平坦世界测试服、独立测试身份和一个只记录事件的探针插件实测，未启动或改动原有测试服；探针插件把收到的 Bukkit/Paper 事件写进服务端日志，每项检查都以服务端实际触发的事件为准。未保存证据文件。

- 新增和修改的全部 mixin 正常加载；全程 `hidden=true`、`focused=false`、`mouseGrabbed=false`。
- 挖掘：按住攻击挖泥土只触发 `BlockDamage` 和 `BlockBreak`，不再有多余的 `BlockDamageAbort`；挖黑曜石中途松开恰好一次中止。
- 潜行 + 使用：一次 `mc_input` 中同时给出时，对箱子是潜行放置方块而不是打开箱子，对实体的交互事件带 `sneaking=true`。
- `mc_interact`：Q 丢一个、Ctrl+Q 丢整组、F 交换主副手、E 打开背包；有界面时世界内动作被拒绝；Esc 关闭箱子时服务端收到关闭事件。
- 容器点击：数字键（`NUMBER_KEY`）、副手键（`SWAP_OFFHAND`）、Q / Ctrl+Q（`DROP` / `CONTROL_DROP`）、双击收集（`DOUBLE_CLICK`）、右键拖拽（`InventoryDragEvent SINGLE`）、左键拖拽（`EVEN`）、点窗口外丢出鼠标上的物品；无效按钮被拒绝；创造模式物品栏的槽位操作被拒绝。附魔台选项触发 `EnchantItemEvent`。
- 文字输入：聊天框输入并回车（含中文）触发 `AsyncChatEvent`；铁砧改名触发 `PrepareAnvilEvent` 并取出改名后的物品；告示牌两行文字触发 `SignChangeEvent`；书写一页、署名后触发 `PlayerEditBookEvent signing=true`；服务端对话框的嵌套输入框和复选框经坐标点击、输入后提交，`PlayerCustomClickEvent` 收到 `{agree:1b,name:"Probe Name"}`。
- 鼠标：按槽位坐标右键、Shift + 左键分别触发 `RIGHT`、`SHIFT_LEFT`；悬停后截图可见物品提示框（含 lore）。
- 按键：F1、F3 切换 HUD 与调试界面；按住 Tab 1.5 秒后自动松开，按住期间截图可见玩家列表；数字键切换快捷栏；全屏键、Ctrl+B、移动键和未知键名被拒绝。
- 设置：视距、主手、皮肤部件、粒子、聊天颜色、语言的变化都触发 `PlayerClientOptionsChangeEvent` 且数值正确；越界值和当前窗口无法显示的 GUI 缩放被拒绝而不是被改成别的值；`reset` 恢复全部默认值并再次同步给服务端。
- 读回：标题、副标题、动作栏、`tellraw` 消息（含点击命令和悬停文字）进入 `mc_events`；`mc_chat_click` 以玩家身份执行该命令；`status` 正确给出当前标题、Boss 栏进度、记分板侧边栏各行的顺序和分数、玩家列表、药水效果、准星指向的方块及朝向面、附近带自定义名称的实体、物品的完整提示框。
- `mc_tab_complete` 返回探针插件提供的补全和原版命令名。
- `mc_wait` 在事件或状态条件成立时返回（约 0.7 秒），超时时报出最后看到的值；场景中的等待步骤和 `contains`/`matches` 断言通过。
- 断线重连：`disconnect` 触发 `PlayerQuitEvent DISCONNECTED`，`connect` 不重启进程重新加入；被踢出后从断开界面读到踢出理由，再次连接成功。
- 桌面隔离：资源包界面的“打开包文件夹”被拦截并记录；视频设置里点击全屏后窗口仍隐藏、渲染尺寸不变，`options.txt` 仍为 `fullscreen:false`；客户端内复制粘贴使用私有剪贴板，粘贴读不到系统剪贴板内容。
- 回归：移动 + 疾跑 + 跳跃、`mc_stop`、拉弓射箭、攻击实体、平滑转动、切换视角、1080p 截图、连续采集与渲染设置恢复、失败场景释放输入和按住的按键，均与改动前一致。
- 十三项 Node 自动化测试通过。

## 多个测试玩家（2026-11-27）

在同一个一次性测试服上，用一个 MCP 实现同时驱动默认玩家和第二个测试玩家 `ProbeTwo`。

- 两个客户端都隐藏、无焦点并进服；第二个客户端使用自动分配的端口和独立目录；`mc_players` 正确列出两者。
- 默认玩家的玩家列表和附近实体里有 `ProbeTwo`，准星指向它；默认玩家发的聊天出现在 `ProbeTwo` 的 `mc_events` 里。
- 默认玩家攻击 `ProbeTwo`，服务端触发 `EntityDamageByEntityEvent BridgeProbe->ProbeTwo`（伤害 1，未取消）。
- 一个场景里 `ProbeTwo` 丢出物品、默认玩家前进，断言分别读取两人的状态，报告逐步记录执行者。
- 不带 `player` 的 `mc_stop` 同时释放两个客户端按住的输入；`ProbeTwo` 的截图作为 MCP 图像返回，文件在它自己的目录里，画面中可见默认玩家和收到的聊天。
- 客户端数量上限生效（设为 2 时拒绝启动第三个）；`mc_shutdown` 带 `all` 关闭全部客户端，之后查询已停止的玩家得到连接错误而不是旧状态。
- 十四项 Node 自动化测试通过。

## Minecraft 26.4 与双版本构建（2026-12-12）

客户端使用 PCL 格式安装的 `26.4-Fabric 0.20.1`（官方 26.4 客户端与 Fabric Loader 0.20.1，文件均按 Mojang/Fabric 公布的 SHA-1 校验）；服务端为一次性 Paper 26.4 build 64（ALPHA）和 Paper 26.3 build 273，均由 `tests/live/setup-server.mjs` 准备在 `%USERPROFILE%\.minecraft-dev-bridge\selftest` 下，未启动或改动原有测试服。

- 同一份源码分别构建 `minecraft-dev-bridge-26.3.jar` 和 `-26.4.jar`；两版差异只在各自的 `Compat` 类和 26.4 专用的 `ShowWindowMixin`。
- 26.4 客户端以默认的 Vulkan 后端运行（日志：`Using graphics backend Vulkan`），隐藏窗口下 1080p 截图和连续采集正常。
- 首次在 26.4 上跑时发现：26.4 启动后会调用新增的 `Window.show()`，把隐藏窗口显示到桌面上（不抢焦点）。现由 `ShowWindowMixin` 只跳过其中的显示调用；实测套件开头新增“启动时隐藏、无焦点、未抓鼠标”的检查，第二个玩家也检查。
- `tests/live` 实测套件（动作与容器、界面与读回、会话与隔离、多玩家，共 109 项）在 26.4 和 26.3 上各自全部通过，每次约 2 分钟。
- 重建套件时发现并修复：不指定 `player` 的场景中，`assert` 步骤找不到客户端而报错（0.6.0 引入），已补单元测试。
- 十四项 Node 自动化测试通过。

## 证据

- [安装后 MCP 验证与停止测试](evidence/installed-mcp-check.json)
- [移动/自动松开报告](evidence/movement.json)
- [拉弓/释放报告](evidence/bow-use.json)
- [预期失败与清理报告](evidence/expected-failure-cleanup.json)
- [隐藏客户端第三人称截图](evidence/hidden-third-person.png)
- [插件动作菜单截图](evidence/plugin-menu.png)
- [拉弓截图](evidence/bow-use.png)
- [本次 4K 截图](evidence/capture-upgrade/screenshot-4k.png)
- [本次逐帧回放](evidence/capture-upgrade/sequence/index.html)
- [高分辨率与连续帧验证报告](evidence/capture-upgrade/verification.json)

这些验证证明后台控制与截图流程可用，不代表 PlayerModel 的全部动画、多人同步、光影兼容和延迟已完成回归。未将桥接客户端模组放进用户正在玩的 1.12.2 整合包，也未重启或替换测试服现有 PlayerModel。
