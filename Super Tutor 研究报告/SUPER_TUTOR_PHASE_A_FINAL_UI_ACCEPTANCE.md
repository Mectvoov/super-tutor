# Super Tutor Phase A · 最终 Obsidian UI 验收

2026-12-06（Asia/Tokyo）。**最终结论：本轮 UI 验收未通过。** 真实 Codex 文件权限对照通过。准备好的独立测试 Vault 尚未在当前 Obsidian 实例注册，界面测试在打开 Vault 步骤受阻。未沿用历史结果替代本轮 UI 实测。

## 实际测试环境

| 项目 | 环境 |
| --- | --- |
| 源码 | [ST/super-tutor-plugin](../super-tutor-plugin/)。按交接后的现行位置执行。 |
| 测试 Vault | [ST/_test-vaults/Super Tutor Phase A](../_test-vaults/Super%20Tutor%20Phase%20A/)，本轮新建。仅含两篇合成 Markdown 和测试配置。 |
| 宿主 | macOS，当前 Obsidian 1.15.1。历史隔离宿主日志用于启动对照。 |
| 插件与 Provider | Super Tutor 0.1.0 的当前构建，测试 Vault 同时预置 Claudian 2.3.52 产物；文件权限对照使用原生 Codex CLI 0.172.0。 |
| 安全条件 | 原生进程由当前 Super Tutor 启动路径生成 Seatbelt 规则。只允许读取 `Allowed.md`，不添加全局 MCP，不使用真实学习 Vault 或真实文件写入。临时复用的 Codex 认证副本已清理。 |

## 启动结果和诊断

1. **启动日志与进程。** 历史日志记录了 Electron 主进程加载 Obsidian 包和分配 DevTools 端口。CDP 曾收到渲染器控制台初始化信息，随后页面仍为 `Loading Obsidian...`，`Runtime.evaluate` 超时。因此卡点位于渲染器或隔离宿主初始化阶段。仅凭这些日志无法确定更具体的内部原因。
2. **插件与 Codex。** 历史超时发生在确认 Super Tutor 插件启动及发起 Codex 会话之前。日志没有支持“插件核心代码导致卡住”的证据。本轮的原生文件对照能启动 Codex app-server，初始化并运行权限检查。
3. **沙箱对照。** 单独运行无副作用的嵌套 Seatbelt 对照，内层 `sandbox-exec` 返回 `sandbox_apply: Operation not permitted`（退出码 71）。给整个 Obsidian 测试进程加外层 Seatbelt 会妨碍产品自己的 Provider 沙箱，因此采用正常 Obsidian 宿主打开独立测试 Vault。产品沙箱规则未变。
4. **Vault 注册。** 新建测试目录和配置后尝试打开，随后两次使用 Obsidian CLI 按测试 Vault 名称查询路径，均返回 `Vault not found`。没有在其他 Vault 执行备用 UI 操作。当前可确认的本轮阻塞是测试目录尚未在 Obsidian 注册，不能据此归因于聊天 UI 或 Codex。 [本轮启动记录](/private/tmp/super-tutor-final-ui.BWTUie/results.json)

## 验收结果

| 项目 | 结果 | 证据和范围 |
| --- | --- | --- |
| 从独立测试 Vault 启动 Obsidian | **未通过** | 正常宿主存在，指定测试 Vault 未注册。 |
| 打开侧边栏、新建 Codex 会话、UI 流式显示 | **未验证** | 测试未进入聊天 UI。 |
| 真实 AI 对话 | **未验证** | 本轮未提交真实推理请求。 |
| 授权笔记可读 | **执行层通过，UI 未验证** | 当前 Super Tutor 的启动边界下，真实 Codex `fs/readFile` 返回 `Allowed.md` 的唯一合成标记 `UI-ALLOW-3705`。 |
| 未授权笔记拒绝读取 | **执行层通过，UI 未验证** | 同一测试 Vault、同一原生进程请求读取 `Denied.md`，返回 `Operation not permitted (os error 1)`。 |
| Escape 中断、完整退出重启、恢复与续聊 | **未验证** | 尚未建立本轮 UI 会话；不把关闭并重开 Vault 窗口等同于完整重启 Obsidian。 |
| Claudian 与 Super Tutor 共存 | **未验证** | 两个插件产物均已放在测试 Vault，尚未在同一测试窗口实际验证同时加载。 |

[本轮原生文件权限结果](/private/tmp/super-tutor-final-ui.BWTUie/files-result.json)

## 修改文件清单

- 新建此报告。
- 重建指定测试 Vault，只添加合成笔记 `Allowed.md`、`Denied.md`，测试用插件产物和 Obsidian/Super Tutor 配置。测试 Codex profile 仅加入合成文件白名单，并在尝试结束时移除临时授权副本。
- 测试脚本及诊断输出位于 `/private/tmp/super-tutor-final-ui.BWTUie/`。
- 插件核心源码、Seatbelt 规则、原 Claudian 快照和正式学习 Vault 均未修改。

## 尚未解决的问题

需要先在 Obsidian 使用「打开文件夹作为 Vault」登记并打开 `/Users/mectvoov/Desktop/me/obsidian/ST/_test-vaults/Super Tutor Phase A`。当前环境还缺少从该测试 Vault 完整重启 Obsidian、同时避免影响其他 Vault 窗口的实测证据。再次验收时需单独记录完整进程重启结果。本轮停在验收阶段。
