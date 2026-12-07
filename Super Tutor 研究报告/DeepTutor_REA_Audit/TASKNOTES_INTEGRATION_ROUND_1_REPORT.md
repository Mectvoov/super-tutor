# Super Tutor — TaskNotes Integration Round 1 实施报告

> **执行日期**：2026-12-07  
> **执行 Agent**：Antigravity (Agy)  
> **GitHub 仓库**：`https://github.com/Mectvoov/super-tutor`（分支 `main`）  
> **起始基线**：`78b62fa`

---

## 1. 环境与公开 API 核查（`super tutor protype`）
- **TaskNotes 状态**：已安装并启用 **v5.0.5**（`minAppVersion: 1.13.1`，作者 Callum Alpass，MIT 协议）。
- **Obsidian Bases 核心插件**：已启用（`"bases": true`）。
- **官方 JavaScript Runtime API (`app.plugins.getPlugin("tasknotes").api`)**：
  - `apiVersion`: `1`
  - `hasCapability(...)` 全部 8 项均返回 `true`：`tasks.read`、`tasks.write`、`tasks.events`、`query.tasks`、`time.read`、`time.write`、`pomodoro.read`、`pomodoro.write`。
  - 未读取或暴露任何 TaskNotes API Token，未启用 HTTP API，未修改 TaskNotes 设置或内部缓存。

---

## 2. 权威边界与核心实现
- **单一权威原则**：TaskNotes 作为任务、状态、截止日期、优先级、依赖、计时与 Pomodoro 的唯一权威；Super Tutor 保留学习路径、知识点、掌握度（`MasteryEngine`）、评估证据（`AssessmentLedger`）与学习记忆。
- **核心模块**：
  - [`src/features/ecosystem/TaskNotesIntegration.ts`](file:///Users/mectvoov/Desktop/me/obsidian/ST/super-tutor-plugin/src/features/ecosystem/TaskNotesIntegration.ts)：完整实现 `detectAvailability`、`getCapabilities`、`listTasks`（`all`/`today`/`overdue`/`week` + `topicId` 筛选）、`createTask`（含目标去重与依赖 `addDependency`）、`updateTask`、`completeTask`、`linkLearningObjective`、`getTaskTime`、`startTaskTimer`、`stopTaskTimer`、`startPomodoro`、`stopPomodoro`、`getPomodoroStatus`、`openTaskNote`、`subscribeTaskEvents`（通过 `source: "super-tutor"` 与 `seenCorrelations` 防止回环与重复处理）。
  - [`src/core/session-tools/EcosystemTool.ts`](file:///Users/mectvoov/Desktop/me/obsidian/ST/super-tutor-plugin/src/core/session-tools/EcosystemTool.ts)、[`src/core/session-tools/sessionToolSpecs.ts`](file:///Users/mectvoov/Desktop/me/obsidian/ST/super-tutor-plugin/src/core/session-tools/sessionToolSpecs.ts)、[`src/features/ecosystem/EcosystemIntegration.ts`](file:///Users/mectvoov/Desktop/me/obsidian/ST/super-tutor-plugin/src/features/ecosystem/EcosystemIntegration.ts)：扩展 `super_tutor_obsidian` 工具 `target: "tasknotes"`，所有写操作与计时/Pomodoro 操作均经过 `confirmInObsidian` 显式预览与用户授权门控。
  - [`src/features/learning/TutorLearningModal.ts`](file:///Users/mectvoov/Desktop/me/obsidian/ST/super-tutor-plugin/src/features/learning/TutorLearningModal.ts) & [`src/main.ts`](file:///Users/mectvoov/Desktop/me/obsidian/ST/super-tutor-plugin/src/main.ts)：在学习仪表盘中展示关联 TaskNotes 任务进度、提供“Open task”直达入口及经授权创建关联任务按钮；按学习者 Profile 隔离持久化轻量映射 `.super-tutor/platform/tasknotes-links.json`；插件卸载时自动 `dispose()` 退订事件。
- **掌握度硬规则**：任务完成仅更新轻量学习任务映射状态，**绝不**自动增加 `MasteryEngine` 掌握度。

---

## 3. 自动化测试与构建验证
- **Vitest**（8 个测试文件，含新增 [`TaskNotesIntegration.test.ts`](file:///Users/mectvoov/Desktop/me/obsidian/ST/super-tutor-plugin/tests/integration/ecosystem/TaskNotesIntegration.test.ts)）：**8 / 8 文件通过，89 / 89 用例通过**
- **架构边界检查**：**35 / 35 通过**
- **TypeScript 严格检查（`src/` + `tests/`）**：**0 错误**
- **ESLint（`--max-warnings=0`）**：**0 错误，0 警告**
- **生产构建**：`main.js` **`3.16 MiB`**（冷加载 `55.3 ms`，预加载 `37.7 ms`），已安装至 `super tutor protype` 并核对 SHA-256 一致（`6a15ec8b7b151a4b30c0e14d325ad2e8ea494c48ac1f648590eec4e339fde787`）。

---

## 4. 真实 Obsidian 桌面端验收结果（A – H 全项通过）

| 验收项 | 结果 | 实机证据 |
| :--- | :--- | :--- |
| **A. Super Tutor 创建任务，TaskNotes 可见** | **PASS** | 创建 `ST-TN-R1-* Concept Study.md` 与 `Practice Drill.md`，`tnApi.tasks.getByPath` 立即读取可见。 |
| **B. TaskNotes 修改状态，Super Tutor 感知** | **PASS** | 外部将任务更新为 `in-progress`，Super Tutor 事件订阅实时捕获并同步 `LearningTaskLink.lastKnownStatus = "in-progress"`。 |
| **C. 学习目标拆分多任务并建立依赖关联** | **PASS** | 同一学习目标拆分为 2 个关联任务，且任务 2 通过 `addDependency` 依赖任务 1。 |
| **D. TaskNotes 完成任务更新学习任务进度且不误增掌握度** | **PASS** | 外部完成任务 1 后，`getObjectiveTaskProgress` 更新为 `1/2` 完成，同时 `evaluateTopicMastery` 结果与完成前 **100% 一致**。 |
| **E. 启动与停止任务计时** | **PASS** | `startTaskTimer` 后 `activeEntries = 1`，`stopTaskTimer` 后 `activeEntries = 0`。 |
| **F. Pomodoro 启动与停止** | **PASS** | `startPomodoro` 后 `isRunning = true`，`stopPomodoro` 后 `isRunning = false`。 |
| **G. 重载插件检查任务与关联恢复** | **PASS** | 卸载并重新启用 `super-tutor` 后，2 条学习任务关联及 `done` 状态从 `.super-tutor/platform/tasknotes-links.json` 完整恢复。 |
| **H. 禁用 TaskNotes 优雅降级并恢复** | **PASS** | 临时禁用 TaskNotes 后 `detectAvailability().available === false`，Super Tutor 学习引擎运行正常且 0 报错；随后已恢复 TaskNotes 启用状态。 |
| **Renderer 报错检查 (`dev:errors`)** | **PASS** | `No errors captured.` |
