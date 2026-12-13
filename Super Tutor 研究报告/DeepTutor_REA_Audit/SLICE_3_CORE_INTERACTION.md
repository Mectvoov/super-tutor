# Slice 3 · 统一学习上下文与材料证据

2026-12-13，基线 18d0aeb。已核对并将 f49edf8、18d0aeb 从 24b132b 快进推送至 main。旧候选报告的本地变更保留在工作区。

## 数据流与责任

学习面板使用 Profile、会话和路径选择作为边界。StudyContext 复用 InteractiveSurfaceRuntime 的受管文件适配器，按学习者和持久会话分区，另外以随机题卡组件 ID 标识每次明确发送的材料。草稿、当前选择与已发送的来源快照分开。切换材料不改变路径。修改摘录后，原文件不再为编辑后的内容背书。

原生 PDF 适配器提供打开页面和选区。PDF.js 提取文本层并核对选区，未打开的 PDF 从第一页开始。Markdown 读取当前选区或开头，记录标题和行定位。两者的教学摘录上限为 1200 字符。SourceGroundingService 登记带内容摘要的 EvidenceRef。点击引用重新检查文件并打开原文。源文件更新后需重新选择。移动或删除统一显示原路径失效，不猜测新位置。无可提取文本的扫描件无自动 OCR。

原聊天发送教学请求。路径题根据目标和已发送材料生成，只有匹配组件、路径及原文引句才获得绑定。题目合约包含来源，评分时 AssessmentLedger 保存题目 ID、知识点、引用 ID 和证据快照。未提供或无法核实引句的题目不显示已验证绑定。旧题卡和旧流水按原字段读取，不补造历史引用。阅读工具页移除了用标题拼接的示例摘录。

Continue with AI 读取同学习者、同会话、同一教学消息中仍挂载的模拟结果、白板结构及已评分题目。未提交答案不进入该反馈。延续原有事件 ID、版本和取消保护。跨消息组件不自动合并。MasteryEngine 与 TutorPolicy 继续计算独立掌握度和下一步，学习者决定何时继续。

## 功能与实测矩阵

| 项目 | 状态 | 验证结果 |
| --- | --- | --- |
| A 笔记 | DESKTOP VERIFIED | 指定 Vault 的 ST-Workspace-Verification.md，核对 140 字符原文，另测第 2 行选区及标题 |
| B PDF | DESKTOP VERIFIED | 实际两页 ST-Lab-Delta-527.pdf，第 2 页与文本层选区均核对，切换材料保留路径 |
| C 讲解、模拟和题卡 | DESKTOP VERIFIED | 真实 Codex 生成组件，幂函数题及运动题均带已核验引用 |
| D 引用 | DESKTOP VERIFIED | 点击题卡打开原笔记和 PDF 第 2 页。独立探针验证原文有效、修改、移动、移除 |
| E 实验和评分 | DESKTOP VERIFIED | 系数 1 到 2，曲线末值 36 到 72。提示后回答 0 判错，识别 application，未提高独立掌握度 |
| F 反馈 | DESKTOP VERIFIED | 真实 Codex 区分 72 和 54 两个高度与切线斜率，针对错误解释并追问 |
| G 下一目标 | DESKTOP VERIFIED | 无提示回答 6 m/s 乘 4 s 得 24 m，确定性评分正确。Compute distance 达到 100%，下一目标 Recover speed 为 0%，策略 teach。没有强制跳转 |
| H 隔离 | DESKTOP VERIFIED | 新标签无旧摘录、路径或表单。两个现有 Profile 往返，目标证据条数 1 → 0 → 1，展开表单 1 → 0 → 1 |
| I 重启 | DESKTOP VERIFIED | 确认宿主进程退出后重启，恢复对话、路径、未发送摘录、页码 2、展开题卡、参数与下一目标 |
| 历史引用快照 | UNIT TESTED / INTEGRATED | 跨模块测试验证题目与评分证据关联。实机答题后追加的历史快照字段由自动化覆盖 |

桌面验证使用 super tutor protype 中的合成学习材料及真实模型调用。自动化的受控模型与真实对话分别计证。实机发现 Profile 切换时路径选项先于存储刷新，已修复通知顺序、空档案账本清理及回切重新挂载，复测通过。个人库、测试材料与会话均未进入提交。

## 检查与限制

Node 24.16.0。TypeScript、ESLint、35 项架构测试、21 个文件的 122 项相关测试、生产构建、隔离 Obsidian 冒烟与文件核对通过。冷评估 59.1 ms，高于 50 ms 提示值。未重新运行整个历史套件。上轮多 Provider 超时及 MainTurnExecution 的五项基线失败仍需单独处理。未验证白板笔迹的真实模型解读、开放题语义判分和并发多窗口操作。

| 生产文件 | SHA-256 |
| --- | --- |
| main.js | b44e2745bd620e57d56de4e7d8253af666bbc096c00e467cdcc562a4da81175c |
| manifest.json | 87f8966d3d086341ac42bdb3b018c739ec72b235b6a07ace571c27271808a3bf |
| styles.css | 2b29971bd58374ed5f2dd67230d09caab1cd91ff424cfde1d69691c0b3655529 |
