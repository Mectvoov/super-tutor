# Claudian 架构分析

研究日期 2026-12-06。分析对象为工作区内独立的 [Claudian 源码快照](../claudian-upstream/README.md)。其 [manifest](../claudian-upstream/manifest.json) 标识为 `realclaudian`，版本 **2.3.52**，最低 Obsidian **1.13.0**，仅桌面端。快照没有 Git 元数据，版本号可核对，提交和发布来源仍待追溯。本文依据 TypeScript、配置、仓库说明和测试源码做静态分析。研究阶段未安装依赖、启动外部 CLI、执行构建或运行插件。

**架构结论**。Super Tutor 可以延续 Claudian 的 Obsidian 插件生命周期、Provider 注册与执行契约、会话管理和流式聊天 UI。Claudian 的主聊天面向在工作目录内操作的编码 Agent，默认上下文、工具、权限和历史来源都需要在 Tutor 入口重新配置。复用执行框架带来的主要价值是处理不同原生 Runtime 的生命周期和交互差异。

## 1. 插件架构与生命周期

| 层 | 现有职责 | 关键证据 |
| --- | --- | --- |
| 插件入口 | `main.ts` 是唯一组装根。先加载应用域，再组装 Provider、Feature、Chat host，注册 ItemView、Ribbon、命令、设置页与 Vault 事件。Provider 工作区服务按需初始化。 | [main.ts](../claudian-upstream/src/main.ts) |
| 应用域 | `app/` 拥有设置存储和提交、会话目录与持久化、项目和启动装配。会话数据访问依赖核心契约。 | [ConversationRepository](../claudian-upstream/src/app/conversations/ConversationRepository.ts) · [上游架构约束](../claudian-upstream/AGENTS.md) |
| 依赖装配 | `composition/` 向 Provider 和 Feature 提供分别受限的 host。Chat host 额外拥有会话、聊天模型、项目与 Zen 能力。 | [Provider Host](../claudian-upstream/src/composition/ClaudianProviderHost.ts) · [Feature Hosts](../claudian-upstream/src/composition/ClaudianFeatureHosts.ts) |
| 核心 | `core/` 定义执行请求、会话与事件、Provider 注册与选择、交互端口、路径、存储、进程与提示词等通用能力。 | [Provider 契约](../claudian-upstream/src/core/providers/types.ts) · [执行后端](../claudian-upstream/src/core/execution/ProviderExecutionBackend.ts) |
| Provider | 各 Provider 拥有原生执行、启动环境、历史、模型和命令发现，以及各自的 UI 配置。ACP 共享层处理协议机制，具体启动策略和扩展保留在各适配器。 | [Provider 注册入口](../claudian-upstream/src/providers/index.ts) · [ACP 公共层](../claudian-upstream/src/providers/acp/index.ts) |
| 功能与界面 | `features/` 承载聊天、侧聊、内联编辑、技能与设置，依赖 host/registry。共享 UI、样式和文本位于 `shared/`、`style/`、`i18n/`。 | [ClaudianView](../claudian-upstream/src/features/chat/ClaudianView.ts) · [上游架构约束](../claudian-upstream/AGENTS.md) |

卸载由插件入口先 abort 并停止接收新工作，再清理视图、会话运行时、归档和 Provider 资源。应用退出另外有 `pagehide` 与 workspace `quit` 的进程清理路径。Tutor 的索引和请求队列应遵循同一个生命周期，避免视图销毁同时销毁仍由会话池管理的状态。 [生命周期实现](../claudian-upstream/src/main.ts)

## 2. AI Provider 与 Agent Runtime

该快照注册七个 Provider。注册描述将执行后端、模型和 UI 策略、原生历史以及按需工作区服务分配给各 Provider。启用某个适配器仍需满足它的本地 CLI、身份和配置条件。 [注册入口](../claudian-upstream/src/providers/index.ts) · [支持说明](../claudian-upstream/README.md)

| Provider | 原生机制 | Super Tutor 需要特别关注的行为 |
| --- | --- | --- |
| Claude | Claude Code / Claude Agent SDK，适配 SDK 的流式消息和原生历史 | SDK query 可跨轮次复用。工具、系统提示和配置来源变化可能要求重启，工具策略经过请求编码和 `canUseTool`。 [版本约束](../claudian-upstream/src/providers/claude/AGENTS.md) · [请求编码](../claudian-upstream/src/providers/claude/execution/ClaudeExecutionRequestEncoder.ts) |
| Codex | 共享 Codex app-server，通过 JSON-RPC 管理 thread 与 turn，结合原生 JSONL 历史 | 单会话取消和共享进程生命周期分离。首次 turn 被原生端接受后才发布 thread 绑定。配置变化可切换 app-server 代际。 [运行时](../claudian-upstream/src/providers/codex/runtime/CodexAppServerRuntime.ts) · [约束](../claudian-upstream/src/providers/codex/AGENTS.md) |
| OpenCode | 共享 `opencode serve`，由 HTTP 会话适配器封装执行 | 原生历史绑定数据库，读取、恢复、分支都遵循数据库信任边界。插件工具桥存在需用原生服务验证的接口。 [运行时](../claudian-upstream/src/providers/opencode/runtime/OpencodeSharedRuntime.ts) · [约束](../claudian-upstream/src/providers/opencode/AGENTS.md) |
| Pi | Pi CLI 的 `--mode rpc`，原生 JSONL 与分支恢复 | 会话工具通过专用扩展与输入通道携带调用者身份，与模型和元数据探针隔离。 [启动参数](../claudian-upstream/src/providers/pi/runtime/PiLaunchSpecBuilder.ts) · [约束](../claudian-upstream/src/providers/pi/AGENTS.md) |
| Antigravity | Antigravity CLI 的 ACP 会话和 Provider 专用扩展 | 主聊天在原生默认 Agent 上执行，辅助任务使用可限制工具的自定义 Agent。已创建的原生会话可能冻结 Agent 提示词与工具。 [执行会话](../claudian-upstream/src/providers/antigravity/execution/AntigravityExecutionSession.ts) · [约束](../claudian-upstream/src/providers/antigravity/AGENTS.md) |
| Grok | Grok Build 的 ACP 会话与原生历史 | 权限变化使用 Grok 扩展元数据。部分放宽会延续至进程替换，原生模式更新和 UI 投影需要保持一致。 [执行会话](../claudian-upstream/src/providers/grok/execution/GrokExecutionSession.ts) · [约束](../claudian-upstream/src/providers/grok/AGENTS.md) |
| DeepSeek | DeepSeek Harness 原生 Remote 适配，兼容原生 Web/Desktop profile 和预设 | 原生配置、模型凭据、MCP 配置由用户选用的 profile 管理。兼容插件处理提示词和工具，权限预设由适配器映射。 [权限映射](../claudian-upstream/src/providers/deepseek/execution/DeepSeekPermissions.ts) · [约束](../claudian-upstream/src/providers/deepseek/AGENTS.md) |

执行路径从聊天输入和上下文装配开始。聊天功能把 Provider、模型、推理参数、权限、输入块和取消信号装配成 `ProviderExecutionRequest`。后端通过 `createSession` 接收工作目录、交互端口、可选原生恢复种子和会话工具端口，再交给原生适配器。一个插件会话可对应一个原生 query/thread/session。共享 Runtime 属于 Provider，可能同时服务多个插件会话。 [请求契约](../claudian-upstream/src/core/execution/ProviderExecutionRequest.ts) · [后端契约](../claudian-upstream/src/core/execution/ProviderExecutionBackend.ts) · [聊天配置](../claudian-upstream/src/features/chat/execution/chatExecutionConfiguration.ts)

适配器把响应归一为具有作用域的执行事件，覆盖文字、工具、交互、用量、会话状态、取消、完成和错误，后台事件有单独作用域。会话接口和单轮运行接口分开管理。会话生命周期注册器协调执行资源的占用、失效和退出。UI 的 Stop、导航和后台执行需要遵守各自的所有权。 [执行事件](../claudian-upstream/src/core/execution/ProviderExecutionEvent.ts) · [执行会话](../claudian-upstream/src/core/execution/ProviderExecutionSession.ts) · [生命周期注册器](../claudian-upstream/src/core/execution/ProviderExecutionLifecycleRegistry.ts)

## 3. Obsidian UI 与上下文入口

- `ClaudianView` 是 Obsidian `ItemView`。聊天标签、Composer、渲染层、工具交互、会话历史、侧聊和 Zen 功能在各自目录维护。工作区视图恢复和会话 attach/detach 有各自生命周期。 [主视图](../claudian-upstream/src/features/chat/ClaudianView.ts) · [视图装配](../claudian-upstream/src/composition/ClaudianViews.ts)
- 文件菜单、当前笔记、文件选择、Composer 的显式上下文和 Linked Content 提供将 Vault 内容带入对话的入口。Tutor 可复用选择与呈现交互，并把自动选材、允许范围和证据引用交给知识层。 [FileContextManager](../claudian-upstream/src/features/chat/composer/FileContextManager.ts) · [Linked Content](../claudian-upstream/src/features/chat/linked-content/LinkedContentController.ts)
- 复用 Composer、消息流、取消和设置骨架，可沿用 Obsidian 主题、键盘与工作区行为。Tutor 专用入口需明确显示已选学习范围、可进入上下文的资料及引用。内联编辑、代码回滚和跨会话代理行动是上游的独立功能，可在 Tutor 产品入口保持关闭。 [入口注册](../claudian-upstream/src/main.ts) · [Chat UI 指南](../claudian-upstream/src/features/chat/AGENTS.md)

## 4. 会话身份、保存与恢复

| 对象 | 归属与行为 |
| --- | --- |
| 标签和布局 | Obsidian 工作区状态与 View 管理显示位置和激活状态。展示可以重新附着到会话运行时。 |
| Claudian 会话 | ConversationRepository 持有会话记录与 Provider 绑定，SessionStorage 管理 `.meta.json`。设备级记录具备优先读取逻辑，并兼容较早的非设备作用域记录。 |
| 运行中的会话 | SessionRuntimePool 按会话管理挂载和回收，入口配置保留最近 3 个已分离闲置会话的历史。失效以原生历史修订标记为依据。保存未成功时保留待保存状态。 |
| 原生对话记录 | 各 Provider 的历史服务负责恢复、回放、模型恢复及分支能力。原生身份、路径和能力有差异，项目与工作目录变化可能影响恢复。 |
| 会话 API | 插件 API 可在插件内打开和操作对话，跨会话服务管理排队、steer、interrupt、读取与新建。Provider 工具和插件 API 仍各自有启用入口。 |

[主入口及会话池配置](../claudian-upstream/src/main.ts) · [会话池](../claudian-upstream/src/features/chat/sessions/SessionRuntimePool.ts) · [元数据存储](../claudian-upstream/src/app/storage/SessionStorage.ts) · [会话仓库](../claudian-upstream/src/app/conversations/ConversationRepository.ts) · [插件 API](../claudian-upstream/docs/plugin-api.md)

因此 Tutor 应拥有独立会话标识和存储命名空间。未来的学习状态可以关联 Tutor 会话，持久化时需能独立于原生 Provider transcript 的存在、迁移和删除。

## 5. 工具调用、权限与 MCP

**工具和交互。** Provider 执行原生工具，适配器将工具调用、结果、进度、审批和用户提问收敛到事件及交互端口。工具可能读取和写入工作目录、执行命令或调用其他服务。Core 区分 `passive`、`read-only`、`provider-default`；Provider 仍负责将意图翻译为原生能力。聊天的权限选择按 Provider 显示。 [工具策略契约](../claudian-upstream/src/core/execution/ProviderExecutionRequest.ts) · [交互端口](../claudian-upstream/src/core/execution/ProviderInteractionPort.ts) · [权限控件](../claudian-upstream/src/features/chat/composer/toolbar/PermissionToggle.ts)

**权限差异。** Claude 编码逻辑在被动策略下构造空工具允许集，并通过工具门控处理限制。Codex 对 `passive` 和 `read-only` 使用原生只读沙箱策略及 `never` 审批策略。ACP 适配有共享权限应答逻辑，Grok 和 Antigravity 各有不同的原生设置与能力。DeepSeek 权限预设还包含工作区写入和完整访问。上述映射能证明代码会请求哪些模式。它们无法单独证明某个安装、版本或原生配置下，进程只能访问 Tutor 挑选的 Vault 路径。 [Claude 编码](../claudian-upstream/src/providers/claude/execution/ClaudeExecutionRequestEncoder.ts) · [Codex 策略](../claudian-upstream/src/providers/codex/execution/codexTurnConfig.ts) · [ACP 审批](../claudian-upstream/src/providers/acp/ACPPermissionAdapter.ts) · [DeepSeek 预设](../claudian-upstream/src/providers/deepseek/execution/DeepSeekPermissions.ts)

**MCP 的两条路径。** 外部 MCP 主要由各 coding agent 自身的 CLI 管理。Claudian 另外定义插件内会话工具端口，提供列出目的地、发消息与读取其他会话的 `claudian_list_destinations`、`claudian_send_message`、`claudian_read_session`。Claude 在 SDK query 中注册进程内 SDK MCP，Grok 可使用本地 loopback MCP 的 HTTP 路径或 WSL 中继。Codex 使用 dynamic tools，Pi 使用原生执行扩展。 [Claude SDK 装配](../claudian-upstream/src/providers/claude/execution/ClaudeExecutionStrategies.ts)端口在主聊天会话配置中可选择是否提供。此边界适合未来新增权限明确的 Tutor 检索工具，但首阶段的资料检索无需 MCP。 [MCP 桥](../claudian-upstream/src/core/session-tools/sessionToolMCP.ts) · [Loopback 服务](../claudian-upstream/src/core/session-tools/LoopbackSessionToolServer.ts) · [跨会话协议与行为](../claudian-upstream/docs/cross-session-messaging.md) · [Codex 工具说明](../claudian-upstream/src/providers/codex/AGENTS.md)

## 6. 测试、构建与可复用的验证方法

| 环节 | 快照中的设计 | Tutor 应保留的验证能力 |
| --- | --- | --- |
| 单测与集成 | 静态计数为 250 个单元测试文件和 492 个集成测试文件。目录对应 core、app、Provider、功能和组合层。Vitest 默认 Node，普通测试使用 VM threads，特定进程相关测试使用 forks。另有 Node 脚本测试。 | 保留 Provider 事件与取消契约、会话保存和恢复、核心依赖边界。 |
| UI 与运行时 | 集成包含 Obsidian mock 和 DOM 测试，并有测试 harness、原生协议 fixtures、loopback 测试、真实宿主烟测脚本。 | 引用 UI、键盘操作与工作区恢复用 DOM 和宿主分别验证，真实 Provider 配置、进程和恢复做独立实测。 |
| CI 与发行 | 有 lockfile、类型、lint、选择性和跨平台测试、构建与计划验证。计划验证有全量分片、重排和 open handles 检查。Node 要求 `>=24 <25`，使用 esbuild 与独立 CSS 构建。 | 保留依赖与模块边界检查、独立构建输出，以及启动退出的资源检查。 |
| 验证上限 | jsdom 能验证可观测 DOM 状态。原生工具注册、真实运行环境边界以及布局细节需要宿主证据。上游构建会读取 `.env.local`，可向配置的 Vault 复制产物。 | 开发时把构建目标显式放在隔离测试 Vault，并核对配置来源。 |

[package.json](../claudian-upstream/package.json) · [Vitest 配置](../claudian-upstream/vitest.config.mts) · [测试规范](../claudian-upstream/tests/AGENTS.md) · [CI](../claudian-upstream/.github/workflows/ci.yml) · [计划验证](../claudian-upstream/.github/workflows/nightly.yml) · [构建约束](../claudian-upstream/AGENTS.md)

## 7. 继承决策

采用独立插件身份和保留 MIT 许可声明的源码派生路径。优先沿用运行框架与对话骨架，在 Tutor 入口把工作目录、系统提示、上下文和工具能力定义为独立策略。知识索引、引用校验和学习状态在 Tutor 模块实现，Provider 原生适配器继续处理各自协议。计划细化见 [Super Tutor 基础整合方案](SUPER_TUTOR_FOUNDATION_PLAN.md)。 [MIT 许可](../claudian-upstream/LICENSE)
