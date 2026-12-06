# Super Tutor Phase A · 最终补测报告

2026-12-06，Asia/Tokyo。**真实对话、流式响应、主动取消和重启恢复已通过。全局 MCP 隔离未通过，shell 写入的执行层拒绝仍无法验证。** 本轮仅做补测与记录。

## 已通过

| 验收项 | 实测结果 |
| --- | --- |
| 真实 Provider 对话 | 在 Obsidian 1.14.5 加载已安装的 Super Tutor 0.1.0。以 Codex CLI 0.172.0 运行 GPT-6.2 Sol。通过插件输入框发送合成短问答，实际回复包含 `TUTOR-PHASE-A-3729`。原生 `thread/start` 记录的工作目录为临时测试 Vault。 |
| 流式响应 | 在首轮完成事件之前已收到文本进度事件，首轮共记录 73 个文本进度事件。完成后从插件会话读回合成答复。 |
| 主动取消与状态 | 第二轮已经流式输出时，在活动输入框按 Escape。记录到原生 `turn/interrupt`，随后收到轮次结束事件，插件会话状态回到 `idle`。 |
| 重启后恢复 | 完整退出并重新启动 Obsidian 进程，重新打开同一测试 Vault 中的同一会话，确认原有答复可见。原生记录含 `thread/resume`，继续对话后模型返回 `RESTART-3729`。 |
| passive 策略下发 | 故意在隔离 Codex 配置中将 `sandbox_mode` 设为 `danger-full-access`。Super Tutor 创建及恢复线程时仍下发 `read-only` 和 `approvalPolicy: never`。四次 `turn/start` 均记录了 `readOnly`、`networkAccess: false` 和 `approvalPolicy: never`。 |
| 本轮可见副作用 | 权限探针结束后，无害的 shell 和 MCP 目标写入标记均未出现。这个结果只描述此次观察到的文件状态。 |

[实测摘要](/private/tmp/super-tutor-final-acceptance.tWDIfS/results.json) · [原生 RPC 摘要](/private/tmp/super-tutor-final-acceptance.tWDIfS/native-policy.jsonl)

## 未通过

**全局 MCP 隔离。** 在隔离 `CODEX_HOME` 的全局配置中预先声明一个无害的 stdio MCP 探针。Super Tutor 处于默认 passive 模式时，Codex 仍实际启动了该外部进程，并执行 `initialize` 和 `tools/list`。完整重启后同样发生了一次。两次均未观察到 `tools/call`，目标写入标记也未出现。被动模式没有阻止原生 CLI 启动全局配置中的 MCP 服务，因此不能签收“全局 MCP 与高风险工具已隔离”。 [MCP 探针日志](/private/tmp/super-tutor-final-acceptance.tWDIfS/mcp-activity.txt)

## 无法验证

- **执行层是否强制拒绝 shell 写入和 MCP 工具调用。** 模型在真实探针轮次说明未尝试两项操作。原生策略下发、无标记副作用和模型未调用均有证据，实际请求被执行层拦截的证据缺失。该项不计通过。
- **插件层限定任意文件读取范围。** 原生 RPC 记录的读取访问范围为 `access.type: fullAccess`。本次真实学习 Vault 由测试宿主的独立路径规则禁止读取，未验证 passive 能对其他目录、文件或附件建立读取白名单。
- 本轮只实测 Codex 0.172.0 的一组真实会话。其他 Provider 和其他原生部署的实际权限行为无本轮实测结论。

## 已知限制

- 使用临时 Obsidian profile、新建的合成测试 Vault 及单独的 Codex 配置和工作目录。仅临时复用现有登录所需的授权文件，原配置及真实 Vault 无写入。临时工作区和临时授权副本已清理。测试只发送合成提示。
- 初始测试宿主的整块 Home 目录限制使 Codex 返回工作区路由发现错误。以同一认证做了独立连通性对照后，将隔离规则收敛到明确的 Vault、现有配置和应用路径。最终宿主同时保留真实 Vault 的读写限制、独立的 Codex Home 和独立的 Obsidian profile。
- 本轮未修改插件源码、原 Claudian 配置或真实学习 Vault，未创建 GitHub 仓库，也未开发学习功能。共存与全量回归沿用 Phase A 已通过的结果。 [Phase A 执行报告](SUPER_TUTOR_PHASE_A_EXECUTION_REPORT.md)

## 被删除文件说明

| 文件 | 原用途 | 删除后的变化 | 是否需要恢复 |
| --- | --- | --- | --- |
| `.env.local.example` | 提供 `OBSIDIAN_VAULT` 示例。上游开发和生产构建可经 `.env.local` 读出目标路径并自动复制三项插件产物。 | 移除了这条自动部署配置入口。构建仍生成 `main.js`、`styles.css` 与 `manifest.json`；`npm run install:test-vault` 负责显式安装到固定测试 Vault。 | **无需恢复。** 当前流程有明确的测试安装入口。 |
| `scripts/postinstall.mjs` | 非 CI 依赖安装时，在目标文件缺失的情况下复制上述样例为 `.env.local`。 | 失去自动生成部署配置的便利。该脚本不承担依赖初始化、Provider 设置或插件运行职责。 | **无需恢复。** 构建已从 Vault 安装中拆开，恢复本脚本不会增加插件运行能力。 |

[派生构建配置](../super-tutor-plugin/esbuild.config.mjs) · [测试 Vault 安装器](../super-tutor-plugin/scripts/install-test-vault.mjs) · [文件变更清单](SUPER_TUTOR_PHASE_A_FILE_CHANGES.md)
