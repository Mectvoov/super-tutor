# 统一学习工作空间 · Phase 1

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
