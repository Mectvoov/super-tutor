# Super Tutor — 原生 Codex Runtime 恢复报告

2026-12-06 · Asia/Tokyo

## 交付结论

Super Tutor 已恢复 Claudian 2.3.52 的原生 Codex 启动、权限配置和会话处理。构建完成，真实对话、流式响应、Provider 重启后的会话恢复及全局 MCP 加载均通过。合成 Vault 的 Obsidian UI 验收未通过启动前置条件，尚未验证侧边栏交互。正式 Vault 中的现有安装未更新。

## 恢复范围

- Codex CLI 路径解析、启动规格、App Server 进程和 RPC 传输使用原版代码。恢复完整的 App Server Runtime、原版配置解析、权限与 Sandbox 传递，以及原版会话绑定和历史路径解析。
- 本机使用原生 CLI 0.172.0 及当前账户的默认 `~/.codex`。Super Tutor 不再为 Codex 设置专用 Home、拷贝凭证、过滤 MCP、启动 Seatbelt 包装器或注入 `super-tutor-passive` 权限。Token 刷新继续由原生 Codex 管理。
- 移除了受管运行时、该机制专用测试以及从插件根入口经 Provider Host、历史上下文到分支会话的布线。Codex 目录与 Claudian 固定提交 `b27094cedd79061309533f7df84b5e035feff21a` 对照，仅四个文件保留 Super Tutor 品牌文案差异。
- 保留 Super Tutor 的独立插件 ID、View Type、命令、品牌和 Obsidian 插件存储。原始 Claudian 与其他 Provider 实现未修改。
- 保留旧受管 Home 的原始文件。旧会话如果只存在于该目录，恢复后的原生历史解析不会自动从该目录查找其 transcript。本次没有迁移或删除旧会话、凭证文件和笔记。

## 验收

| 验收项 | 结果 |
| --- | --- |
| 复用现有账户且无需重新登录 | **通过。** Super Tutor 原生 App Server 两次均返回 ChatGPT 账户状态。没有启动浏览器登录。 |
| 真实 AI 对话 | **通过。** 在合成测试 Vault 中，两条 GPT-6.2 Sol 测试消息均完成，助手输出与预期文本匹配。 |
| 流式响应 | **通过。** 两轮分别收到 5 和 7 个文本增量。验证范围为 Super Tutor 后端事件。 |
| 会话恢复 | **通过。** 关闭原 Provider 运行时并创建新运行时后，使用同一原生会话 ID 完成下一轮。 |
| 全局 MCP | **通过清单加载。** 本机全局配置中 4 个已启用的条目，两次启动均全部出现在 App Server 的 MCP 清单中。App Server 共报告 7 项。未调用 MCP 工具或逐个验证服务端操作。 |
| Token 自动刷新 | **已恢复原生处理，未实测过期刷新。** 测试用现有登录完成，没有强制令牌过期。 |
| CLI 和桌面端 | **CLI 登录检查通过。** 测试后 CLI 仍报告已通过 ChatGPT 登录。Codex 桌面端未进行独立端到端测试。 |
| Obsidian UI | **未验收。** 已将产物放入新建的合成 Vault。常规打开和 Vault URI 后，Obsidian CLI 对该名称均返回 `Vault not found`，无法确认插件进入测试 Vault 的渲染窗口。没有切换到真实学习 Vault 验证。 |

## 回归与产物

- TypeScript 类型检查、Lint、生产构建和 `git diff --check` 通过。Codex 专项 1,234 条通过，另有 2 条跳过。仓库脚本检查 182 条全部通过。
- 完整 Vitest 回归 11,503 条通过、4 条失败、1 条预期失败、71 条跳过。4 条失败与修改前报告中剩余的失败项一致，分别涉及文档 1 条、本地化 2 条、行内差异分词 1 条。
- 性能检查运行完成。冷加载 Node 代理值为 54.0 ms，高于 50 ms 提示线。
- 构建目录为 `/Users/mectvoov/Desktop/me/obsidian/ST/super-tutor-plugin`，产物包含 `main.js`、`manifest.json` 和 `styles.css`。测试安装位于 `/Users/mectvoov/Desktop/me/obsidian/ST/_test-vaults/Super Tutor Native Runtime AHuutb/.obsidian/plugins/super-tutor`。

## 后续版本

将 Codex 环境隔离作为独立升级任务。当前版本由原生 Codex 设置授权文件访问、Sandbox、工具和 MCP。Super Tutor 先前的额外 Seatbelt 与 Vault 白名单此时不会生效。
