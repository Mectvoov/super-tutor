# 统一学习工作空间 · Phase 1

2026-12-13 更新。材料、证据、评分、组件恢复与隔离的最新状态见 [Slice 3 研发报告与验收矩阵](SLICE_3_CORE_INTERACTION.md)。下文保留 Slice 1、2 的阶段结果。

基线 main 24b132b，2026-12-13。Slice 1 是代码审计，未把静态调用关系计为实机通过。

## 四区和数据流

```mermaid
flowchart LR
  Vault[(Vault)] --> A[材料与路径 A]
  A -->|显式发送摘录| B[导师 B · ClaudianView]
  B --> Chat[原会话与 Provider]
  Chat --> Runtime[InteractiveSurfaceRuntime]
  Runtime --> C[组件 C]
  C -->|提交| Engine[LearningEngineCoordinator]
  Engine --> Ledger[AssessmentLedger]
  Ledger --> D[学习上下文 D]
  Engine --> D
  D -->|策略目标| A
  C -->|Continue with AI| B
  RAG[HybridRetrievalService] -.-> Evidence[SourceGroundingService]
  Evidence -.-> D
```

实线是目标接线，虚线是 Slice 3 的引用接口。视图保存布局，内容随活动学习者和会话切换，禁止把正文、答案、草稿写入工作区快照。

## 代码审计与责任

| 所有者 | 已核对的入口 | 处理 |
| --- | --- | --- |
| ClaudianView | onOpenImpl、getState、setState、onClose | 改造外壳，内层继续持有聊天及 TabWorkspaceLifecycle |
| DualPaneLayout | initialize、startObserving、dispose | 直接复用，只测量 B。600px 触发宽屏会话预览，外壳不得另管标签 |
| TutorLearningModal | 路径预览确认、策略、lessonRequest | 保留完整管理入口，A、D 复用学习端口 |
| TutorSurfacesModal | 阅读、研究、制卡等工具页 | 保留工具，标题拼接的示例摘录不能作原文引用 |
| InteractiveSurfaceRuntime | acquire、mount、persist、expand | 接入 C，按 profile/session/id 复用状态，保留原独立视图 |
| TutorRuntimeComposition | learningManagement、知识端口 | 只通过现有端口投影，禁止从视图构造服务 |
| LearningEngineCoordinator | getNextObjective、evaluateTopicMastery、submitSurfaceQuestionAnswer | 直接复用，D 不算分 |
| AssessmentLedger | listErrors、listEvidence、recordAttempt | 只读投影，避免二次写入 |
| HybridRetrievalService | 索引同步、重排、查询 | 保留检索链，材料选择不触发自动建索引 |
| SourceGroundingService | registerHit、registerPdfEvidence、verifyEvidence | 引用须由该服务验证，文件路径仅供定位 |

## 实施与验收矩阵

| 切片 | 行为 | 验收依据 |
| --- | --- | --- |
| 1 | 审计、图、职责和计划 | 对照上述十处源码及文档差异检查 |
| 2A | 四区外壳与布局快照 | 宽窄切换、键盘折叠和调宽，重启恢复 |
| 2B | 路径、材料、导师 | 指定库选择笔记，核对摘录，主动发给已有会话 |
| 2C | 模拟、题卡 | 原地展开，参数变化，提示与评分，折叠保留编辑 |
| 2D | 上下文与隔离 | 核对策略、错误、掌握度，切换会话，退出重启 |
| 3 | 来源、自动教学与事件联动 | 仅预留接口，后续验证引用、跨目标推进、复杂组件与长期记忆 |

验证顺序为类型、lint、架构、聚焦单元与跨模块测试、构建、宿主冒烟、指定库实测。保留既有改动，测试用合成资料。

## Slice 2 实施与验收记录

Slice 1 提交 f49edf8，已通过 git diff --check。Slice 2 以 LearningShell 包裹原 ClaudianView，保留 DualPaneLayout、会话和执行所有权。LearningWorkspace 通过学习管理端口、只读评估和记忆投影更新上下文。组件从聊天移入练习区时复用原 DOM 和 Runtime，仍可返回或独立打开。仅用户选择并确认的摘录进入原对话。布局与当前学习者、会话、路径引用进入原生视图快照，正文与答案不写入该快照。

| 验收项 | 结果 | 证据与范围 |
| --- | --- | --- |
| A 导航与材料 | DESKTOP VERIFIED | 打开已有 Power rule Dec12 (test)，选择合成笔记 ST-Workspace-Verification.md，核对 140 字符摘录并确认发送 |
| B 真实导师 | DESKTOP VERIFIED | 指定库原聊天收到真实 Codex 的 Lab 413 讲解及两种组件。原路径已完成，系统拒绝新增路径题，后续使用独立 Power rule lab 413 路径 |
| C 交互练习 | DESKTOP VERIFIED | 练习区修改 a 从 1 到 2，曲线末值 36 到 72。展开题卡，提示后提交 0，七次幂求导判错，Continue with AI 解释变量与常量的区别并追问 |
| D 学习上下文 | DESKTOP VERIFIED | 错误 application、提示 1、证据 1、近期记忆、复习时间同步显示，策略转为 assess。使用提示，独立掌握度仍为 0% |
| 会话隔离 | DESKTOP VERIFIED | 新标签无原路径、摘录、练习表单，回原会话恢复路径。未实测多 Profile 同时切换 |
| 布局 | DESKTOP VERIFIED | 实际侧栏 312px 单区切换。在真实 Obsidian 内临时设容器宽 1280px，四区宽 214/496/332/220，860px 双区 522/332。键盘调宽 332 到 348，随后恢复原尺寸。非独立宽屏设备验证 |
| 完整退出与启动 | DESKTOP VERIFIED | 确认进程退出后再启动，恢复上下文标签、学习路径、历史对话、四个组件、滑块 2 和错题。首次丢失路径，修复启动中提前保存空选择后复测通过 |
| 自动化 | UNIT TESTED | 官方 Node 24.16.0，typecheck、lint、架构 35 项、14 文件 110 项聚焦测试、生产 build、独立桌面 smoke 通过。未跑全量套件。性能命令成功，冷评估 58.3ms 超过 50ms 提示值 |

### Slice 3 接口及剩余工作

材料选择仅预览笔记前 1200 字符，可手工编辑。PDF 可定位打开并手工摘录，尚无自动页码追踪或逐题证据绑定。来源栏列出路径来源，后续需通过 SourceGroundingService 复核。题卡生成仍使用路径目标，本次没有证明逐题使用摘录。尚未实现自动跨目标教学、专用编程练习和思维导图。会话恢复不保留未发送摘录，组件恢复在时间线中，展开位置需重新选择。测试笔记、会话和学习路径留在指定库，未提交个人材料。

### 安装校验

生产产物和指定库安装文件逐字节一致，SHA-256 如下。

| 文件 | 摘要 |
| --- | --- |
| main.js | d77facebc6ff2c74c94af84e16603f969517e17f47caa82fe19a2ff5fea39d00 |
| manifest.json | 87f8966d3d086341ac42bdb3b018c739ec72b235b6a07ace571c27271808a3bf |
| styles.css | 782484a63179e337981bfe7f5cac22f72ca8b30aa84ade4f951b44bd1a66ffa3 |

## Slice 4 · Interactive Books

Slice 2 交付为 18d0aeb，Slice 3 从该提交开始并交付于 f23beef。上表是历史记录。Slice 4 的构建哈希与逐项范围见[教材研发报告](../../super-tutor-plugin/docs/InteractiveBooks.md)。

已实测 PDF → Codex 讲解 → 章内模拟 → 提示后错误作答 → 学习证据 → 针对性反馈 → 切换会话 → 完整重启。后续仍属于 Slice 4 的待验收范围包括上游复杂载荷兼容、独立诊断与模块考试、知识库目录、三套复习策略、跨 Profile 和完整长篇教材实测。未启动 Slice 5。
