# Super Tutor · 交接

更新于 2026-12-06（Asia/Tokyo）。Phase A 已完成 Claudian 框架派生、隔离测试、Codex 安全加固、独立图标和产品文案统一。实际个人 Vault 已迁移到 `ST` 并重新打开。本交接的当前路径优先于早期报告里的历史路径。

## 当前目录

工作区根目录为 `/Users/mectvoov/Desktop/me/obsidian/ST`。

| 内容 | 位置 |
| --- | --- |
| 独立插件源码、构建与本地 Git | [super-tutor-plugin](../super-tutor-plugin/) |
| 正式 Obsidian Vault、个人学习资料 | [super tutor protype](../super%20tutor%20protype/) |
| 正式 Vault 的插件安装位置 | [super-tutor](../super%20tutor%20protype/.obsidian/plugins/super-tutor/) |
| Claudian 2.3.52 原始快照 | [claudian-upstream](../claudian-upstream/) |
| 测试 Vault 父目录 | [_test-vaults](../_test-vaults/)；旧 `Super Tutor Phase A` 测试 Vault 已移入系统废纸篓。 |

已在 Obsidian 中确认新路径是 `ST/super tutor protype`，Super Tutor 与原 Claudian 均成功加载。它们是独立插件。Super Tutor 的插件 ID 为 `super-tutor`，自己的 Vault 数据位于 `.super-tutor/`。重新构建时在 `ST/super-tutor-plugin` 使用 Node 24.16.0；普通构建只生成产物。仓库中的测试安装命令指向 `ST/_test-vaults/Super Tutor Phase A`，启动前可先检查是否确实需要重建该测试 Vault。

## 已验证

- 原始 Claudian 快照的 1,896 个 Git 树条目与官方 2.3.52 固定提交 `b27094cedd79061309533f7df84b5e035feff21a` 完全匹配。派生版保留 MIT 许可和七个 Provider。[执行报告](SUPER_TUTOR_PHASE_A_EXECUTION_REPORT.md)
- Phase A 隔离环境中，真实 Codex 对话、流式响应、主动取消、完整重启后的会话恢复通过。[最终验收](SUPER_TUTOR_PHASE_A_FINAL_ACCEPTANCE.md)
- 加固后，macOS 本机 Codex 0.172.0 的冷启动与重启测试均得到空 MCP 清单。真实执行层允许读取白名单文件，拒绝读取未授权同目录文件和工作目录外文件，拒绝写入和启动 shell。Super Tutor Codex 后端取得真实回复，并在 Provider 进程重启后继续同一线程。
- 正式 Vault 已发现 11 个 Codex 模型，并启用 `GPT-6.2 Sol`。独立「打开的书＋引导星」图标用于左侧工具栏和聊天标签。产品界面改名后，实测聊天标签显示 `Super Tutor`，296 项相关测试通过。

## 边界与待办

- 当前托管 Codex 使用原生二进制 `/Users/mectvoov/.codex/bin/codex-0.172.0`。正式 Vault 的独立 Codex 配置已从旧路径对应的配置目录迁到 `~/.super-tutor-codex/19759ac8dad67bf050d8f8f8/home/.codex`。迁移后未重新发送真实模型请求，最新登录状态和发消息能力仍待实测。
- 加固后完整 Obsidian 界面复测曾停在隔离宿主加载阶段；这和 Provider 后端的真实对话及恢复通过是两项不同证据。Vault 迁移后的插件加载已确认，搬迁后的真实对话和完整界面恢复尚未复测。
- 默认不授权 Codex 读取 Vault 文件。需要显式允许的文件由用户写到 `~/.super-tutor-codex/19759ac8dad67bf050d8f8f8/readable-files.json`，格式是可见 Vault 相对文件路径组成的 JSON 数组。托管 Codex 当前关闭全局及账户 MCP；其他 Provider 的实际安全行为无本轮实测结论。
- 若继续开发，先复测迁移后的合成问答和重启恢复，再处理知识检索与引用。Tutor Brain 和学习功能未实现。真实学习资料和原 Claudian 快照用于参考，开发与写入测试应放在隔离 Vault。

[基础整合方案](SUPER_TUTOR_FOUNDATION_PLAN.md) · [安全加固报告](/Users/mectvoov/.codex/state/plugins/codex-security/scans/Super-Tutor-/artifacts-22d42c25e173da1676adbcd989e0693e73c28ccdb1badd8a38cdd5cbf70b61dd/hardening/SUPER_TUTOR_SECURITY_HARDENING_REPORT.md)
