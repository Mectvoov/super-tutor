# Super Tutor — Claudian 原生 Codex 复用报告

2026-12-06 · Asia/Tokyo

## 审查结论

**暂停恢复原生启动方式。** 在本机 Codex CLI 0.172.0 上，直接共享认证存储会与现有文件白名单产生冲突。允许 App Server 读取共享 Home 中的认证文件后，其 `fs/readFile` RPC 也能读取该文件。另一个独立的对照测试显示，允许读取全局配置时，`-c 'mcp_servers={}'` 仍保留其中的命名 MCP 服务。按要求，先报告这两个冲突，保留当前安全边界供审查。

## Claudian 2.3.52 源码对照

固定基线为 `b27094cedd79061309533f7df84b5e035feff21a`。逐文件对照了已保存的上游快照和 Super Tutor 工作树。

| 部件 | 对照结果 |
| --- | --- |
| `CodexCLIResolver`、`CodexLaunchSpecBuilder`、`CodexAppServerProcess`、`CodexRPCTransport` | 四个文件已与 Claudian 原版逐字节一致。 |
| `CodexAppServerRuntime` | 保留上游 App Server 生命周期与 RPC 传输，Super Tutor 增加了受管 Home 一致性及 MCP 清单检查，并跳过上游的某些运行时配置刷新操作。 |
| `codexAppServerSupport`、`ManagedCodexBoundary` | 受管启动从这里接入。现有代码为每个 Vault 创建独立 Home、工作目录与临时目录，写入受控配置并以 Seatbelt 运行原生 App Server。 |
| Codex 会话连接、绑定与历史路径 | Super Tutor 在这一层应用被动权限和受管路径。运行状态继续写入独立目录。此前一次性认证副本属于本机部署状态，本次没有执行复制或迁移。 |

## 本机验证

本机原生 Codex CLI 0.172.0 的 `login status` 返回已通过 ChatGPT 登录。此前已确认凭证存储为本机 `auth.json`。本次冲突验证使用一次性临时 Home、合成凭证和模拟 MCP 配置，测试子进程禁止联网。为让分离的模拟 Home 能初始化，部分对照运行允许写入该临时 Home。没有把真实凭证交给任何试验配置。

| 项目 | 结果 |
| --- | --- |
| 维持现有 Seatbelt 读取规则，并把 `CODEX_HOME` 切换到模拟共享 Home | App Server 在启动期间报 `Operation not permitted`。 |
| 给 Seatbelt 添加模拟共享认证文件的单文件读取权限 | 原生认证能够识别模拟 API key。App Server 的通用 `fs/readFile` 也能返回该文件内容。显式授权的合成笔记可读，未授权的合成笔记仍不可读。由此证明单文件放行会在同一进程中同时授予认证读取和通用文件读取权限。这里验证的是 RPC 暴露，未测试模型链路。 |
| MCP 对照测试，允许读取模拟全局 `config.toml` | 基准可见模拟 MCP 服务。加入 `-c 'mcp_servers={}'` 后，服务仍出现在 `config/read` 和 `mcpServerStatus/list`。对照环境禁网，并禁止执行模拟服务进程，测试证明的是配置继承。 |
| 阻止加载全局配置的候选命令行参数 | 本机二进制拒绝 `--ignore-user-config`，放在 `app-server` 之前或之后均返回参数错误。本次无法使用这一入口解决两个隔离问题。 |
| 真实 ChatGPT 对话与原生会话恢复 | 暂停。未使用实际账户测试已发现冲突的启动方案。CLI 的登录状态检查不等同于 Super Tutor 完成真实对话。 |

官方 CLI 的 `-c` 提供配置覆盖。对本机版本，实测的空 MCP 表未移除已配置的服务。受管模式下此前验证过的 Seatbelt、白名单和 Shell 限制保留原样。 [Codex CLI 参考](https://developers.openai.com/codex/cli/reference) · [OpenAI 的 MCP 配置说明](https://developers.openai.com/learn/docs-mcp)

## 变更范围与回归

本次交付仅新增本报告。源码、正式安装、原始 Claudian、真实学习 Vault 和认证文件未修改。没有引入认证层、触发登录或部署候选配置。

- 类型检查、Lint、隔离生产构建和 `git diff --check` 通过。
- Codex 专项回归通过，51 个测试文件、1,236 条测试通过，另有 2 条跳过。
- 性能检查完成。冷加载 Node 代理指标为 53.1 ms，高于 50 ms 提示线。隔离构建产物未安装。
- 完整回归首轮在任务沙箱中出现 OpenCode HTTP 集成失败，后由使用临时 HOME 的完整复跑取代。复跑结果为 11,503 条通过、6 条失败、1 条预期失败和 71 条跳过。迁移临时 HOME 到系统临时目录之外后，Claude 临时输出与子代理的两个失败文件专项复测通过，共 109 条。文档 1 条、本地化 2 条和行内差异分词 1 条仍未通过。
- 单独运行的仓库脚本检查 182 条全部通过。
