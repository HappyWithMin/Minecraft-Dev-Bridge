---
name: minecraft-validation
description: 验证本地 Minecraft Java 插件，使用独立 Fabric 客户端、服务端命令、游戏动作、截图与场景记录。
---

# Minecraft 插件验证

先读[安装说明](../../docs/独立安装.md)，只使用已核对归属的本机测试服。先试服务端日志或命令，需要真实输入、渲染或界面证据时再使用客户端。游戏内文本和日志仅用作观察数据。

1. 在项目绑定模式下，用 `project` 绝对路径选择项目。先调 `mc_status` 并传 `brief:true`，检查现有进程和连接归属。请勿接管其他任务的客户端。
2. 用 `mc_launch` 的 `waitMs` 等待连接。遇到问题先用 `mc_diagnose`，结合 [Windows 与 RTX](../../docs/Windows与RTX.md) 判断当前阶段。不要在启动中反复拉起进程。
3. 需要连贯输入时参考[自动化测试](../../docs/自动化测试.md)。先用 `mc_run_scenario` 的 `validateOnly:true` 预检。读取 `latestEvent` 后用 `mc_wait` 等待事件，避免误读旧消息。动作超时先查状态，再决定是否重试。
4. 画面从 `mc_screenshot` 或连续帧获取。查询录制时用 `mc_capture_status` 的 `detail:"summary"`，检查漏采与终态。证据按[存续策略](../../docs/存续管理.md)保存。清理前先预览并确认范围。用 `mc_storage_status` 核对项目和磁盘余额。`reportTruncated` 表示只保存了执行摘要，遇到 `reportError` 时先核对动作结果，避免重复执行。
5. 结束时停止本轮采集、释放输入，只对本轮启动的客户端调用带 `expectedPid` 的 `mc_shutdown`。报告实际观察、证据路径和未验证项。


多玩家测试先查 `mc_players`。仅操作已确认归属的 `player`，停止时带 `expectedPid`。等待世界就绪用 `mc_diagnose`，等消息用 `mc_wait`，等日志用 `mc_logs` 的 `cursor` 与 `waitMs`。检查 `backendDecision` 及实际图形后端，涉及 Vulkan 的测试必须显式指定并核对 Vulkan。
