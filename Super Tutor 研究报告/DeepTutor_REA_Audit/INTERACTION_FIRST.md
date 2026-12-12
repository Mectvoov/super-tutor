# 交互优先 · 架构审计、差距矩阵及研发路线图

2026-12-12 · 基线 d5be19d。DeepTutor 本地源码根许可证为 Apache 2.0，Claudian 派生部分保留 MIT。AskSia 仅作产品体验参考。

## UI 架构

实线为现有调用或数据流，虚线为尚缺少端到端验收的连接。

```mermaid
flowchart TD
  Note[用户粘贴摘录] --> Dashboard[TutorLearningModal]
  Dashboard --> Policy[LearningEngineCoordinator / TutorPolicy]
  Dashboard --> Chat[SessionMessagingService / ChatExecutionCoordinator]
  Chat --> AI[Provider]
  AI --> Protocol[SurfaceProtocol 闭合代码块]
  Protocol --> Runtime[InteractiveSurfaceRuntime]
  Runtime --> Inline[聊天内组件]
  Runtime --> Expanded[独立学习视图]
  Runtime --> Store[按学习者与会话持久化]
  Inline --> Sim[SurfaceSimulation]
  Inline --> Quiz[SurfaceQuiz]
  Expanded --> Quiz
  Sim --> Context[同消息实验参数和答题证据]
  Quiz --> Grade[确定性或语义判分]
  Grade --> Ledger[AssessmentLedger]
  Ledger --> Mastery[MasteryEngine / SRS]
  Ledger --> Memory[MemoryTraceStore]
  Mastery --> Policy
  Policy --> Context
  Context --> Chat
  Hub[TutorSurfacesModal] --> Services[阅读 / 笔记 / 解题 / 研究 / 可视化]
  Services -.-> Dashboard
  RAG[HybridRetrievalService] --> Adaptive[AdaptiveTutorService]
  Adaptive -.-> Inline
  Eco[EcosystemIntegration] -.-> Dashboard
  Memory -.-> Adaptive
```

## UI 功能差距矩阵

IMPLEMENTED 表示有实现，INTEGRATED 表示已接线，UNIT TESTED 代表对应自动化用例通过。DESKTOP VERIFIED 仅覆盖下文实测动作。BLOCKED 表示验收受阻。依据为插件 src 下对应类、组合根、端口和测试，未复验的界面不计实测。

| 组件 | 能力与证据 | 缺口 |
| --- | --- | --- |
| TutorSurfacesModal | INTEGRATED，标签页和输出区 | 解释入口传入标题拼接摘录，不能证明原文接入 |
| InteractiveSurfaceRuntime | INTEGRATED，内嵌、展开、取消、事件版本、恢复 | 多窗口和晚到更新待验 |
| SurfaceProtocol | UNIT TESTED，围栏解析、白板、图表、模拟、题卡、Mermaid、梯度下降 | 非逐字段流式渲染，Mermaid 偏展示，缺专用编程题与思维导图 |
| ChatExecutionCoordinator | INTEGRATED，聊天执行，组件由 Runtime 管理 | 跨会话取消及恢复待验 |
| LearningEngineCoordinator | INTEGRATED，面板、路径题、临时题 | 临时题需确认加入路径 |
| AssessmentEngine 对应职责 | INTEGRATED，DeterministicGrader、语义判分、AssessmentLedger 分担 | 开放题判分质量待验 |
| MasteryEngine | UNIT TESTED，按知识点读取证据 | 实时投影不保留每次展示快照 |
| AdaptiveTutorService | INTEGRATED，策略教学回合 | 与聊天仍有独立入口 |
| Memory | INTEGRATED，答题写 L1 trace，LearnerMemoryStore 与 MemoryConsolidator | 跨课回忆待验 |
| Hybrid RAG | INTEGRATED，HybridRetrievalService | 摘录直传不能证明召回精度 |
| VisualizerAndMediaService | IMPLEMENTED，图形与媒体服务 | 外部音视频 BLOCKED |
| ReadingAndBooksService | INTEGRATED，阅读、高亮、解释、书页对话 | PDF 到题卡的引用链待验 |
| NotebookAndFlashcardsService | INTEGRATED，来源卡片与笔记 | 与错题调度去重待验 |
| QuestionAndSolveService | INTEGRATED，出题解题服务 | 与路径题共享证据待验 |
| JournalAndResearchService | IMPLEMENTED，研究与日志 | 回流下一目标待验 |
| TutorLearningModal | INTEGRATED，路径确认、策略、掌握度和摘录送入聊天 | 缺四区统一布局 |
| EcosystemIntegration | INTEGRATED，Excalidraw、Canvas、PDF、TaskNotes、SR | 外部 SR 实测 BLOCKED |

## 操作与边界

建立聊天后打开学习面板，创建并确认路径。选择路径，粘贴最多 1200 字笔记，确认发送。AI 根据目标讲解并生成模拟与题卡。调参、生成题目、逐步提示、提交。评分时锁定答题控件。已有引擎管理流水、掌握度、复习与记忆。Continue with AI 携带已提交答案、提示次数、评分反馈、策略目标及同学习者同会话同消息仍挂载的最多四个实验参数组。草稿和参考答案字段不加入反馈对象。

摘录用于教学聊天，独立出题按路径目标生成，逐题绑定原文仍有缺口。模型负责解释，学习引擎持有分数与调度权。外部文档、任务、白板与牌组由原系统管理。

## 研发路线图

1. 本轮验证摘录、策略目标、对话组件与评分反馈。
2. 完成题目引用、误因分类、分层提示及重启后证据一致性验证。
3. 统一导师、材料、组件和上下文四区，支持多会话、历史版本与冲突选择。
4. 扩充编程练习、可编辑思维导图、数学模拟，验证键盘、取消、离线与恢复。
5. 验证语音、同步白板、长期记忆与主动反馈，测量延迟、正确率和误触发。
6. 按学习需求接入外部数据，暂缓独立 Full Calendar 融合，Dataview 和 Bases 优先只读投影。
7. 完成桌面流程、备份恢复、权限与性能回归后评估发布。尚无超越 DeepTutor 的对照实验。

## 2026-12-12 验收记录

- DESKTOP VERIFIED · 用户指定的 super tutor protype，最终生产包。新对话 Power rule Dec12 (test) 使用手工合成摘录。真实 Codex 生成讲解、模拟和已选择路径的题卡，系数调至 2 后终值为 8。负三次幂题提示后答 0 判错，明确提示不计独立掌握度。Continue with AI 解释降幂错误并追问。下一题生成停滞，取消重试后对七次幂题独立答 7x^6，记录一次有效作答，掌握度 100%，策略 complete。该单目标结果不代表跨目标迁移能力。
- DESKTOP VERIFIED · 旧隔离库中实测双提示、错误分析、学习流水、记忆 JSONL 与复习时间，最终包插件重载后恢复系数 2、终值 12、答案与掌握度。只触发 input 会预览，change 才提交。未完整重启 Obsidian。旧测试目录按用户指示移至废纸篓。
- 修复了有聊天标签但 API 无焦点会话时无法发起课程的问题。复用单一可识别会话，绑定学习者与原会话。修复使用提示仍显示掌握度已更新的问题。保留核心引擎及适配器。
- UNIT TESTED · 10 个文件 25 项聚焦测试通过，含跨模块测试。测试中的受控模型仅用于自动化。typecheck、lint、生产构建、性能命令及独立 Obsidian smoke 通过。冷评估 64 ms，高于 50 ms 提示值。使用 Node 24.24.0，仓库指定 24.16.0。
- BLOCKED · 全量测试在中间版本运行时多组失败及超时，超过三分钟无输出后中断。基线副本复现 MainTurnExecution 的 5 项失败，其余尚未归因。最终版未通过全量验收。完整宿主重启、多会话冲突、逐题引用和真实语义判分仍待验证。

生产包 SHA-256

| 文件 | 摘要 |
| --- | --- |
| main.js | 66b27e50c50d05720f10eebb2e8d54faa44be9825f5dce8671e9208b2de342d2 |
| manifest.json | 87f8966d3d086341ac42bdb3b018c739ec72b235b6a07ace571c27271808a3bf |
| styles.css | 70302fe370f0d6a6e72d96421cc5dbb44230d13ad3383c56cb2c3ed99f6c5c0a |
