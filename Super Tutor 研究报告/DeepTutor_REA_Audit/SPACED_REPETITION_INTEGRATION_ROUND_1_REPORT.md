# Super Tutor — Spaced Repetition Integration Round 1 实施与验收报告

> **执行日期**：2026-12-07  
> **执行 Agent**：Antigravity (Agy)  
> **GitHub 仓库**：`https://github.com/Mectvoov/super-tutor`（分支 `main`）  
> **起始基线**：`de0e544`

---

## 1. 环境与源码/格式审计（`super tutor protype`）
- **外部插件状态**：`obsidian-spaced-repetition`（`st3v3nmw/obsidian-spaced-repetition`，MIT 协议）在测试 Vault 中 **未安装、未启用**（`installed: false`, `enabled: false`, `srCommands: []`）。按要求未自动安装或启用该插件。
- **公开接口与数据格式核实**：
  - 该插件不提供稳定的第三方 JS Runtime API（`publicApiAvailable: false`），其权威数据存储为纯 Markdown 卡片语法与行尾隐藏注释：
    - 单行：`Question::Answer`、单行双向：`Question:::Answer`
    - 多行：`Question\n?\nAnswer`（及双向 `??`）
    - Cloze 完形：`==cloze==`
    - 调度注释：`<!--SR:!YYYY-MM-DD,interval,ease-->`（双向/多空卡片支持多个 `!date,interval,ease` 元组）
  - 公开命令通过 Obsidian Command Palette 注册（如 `obsidian-spaced-repetition:srs-flashcards-open`）。

---

## 2. 单一权威调度器与核心实现
- **完整保留 Super Tutor 现有三套 SRS 引擎**：`AdaptiveExponentialSrs`（Mastery Path）、`Sm2Scheduler` + `PracticeBankService`、`NoteFlashcardSrs`（含 Anki TSV 导出）全部保留且独立运行。
- **单一权威调度器规则**：
  - 写入 SR Markdown 牌组（`#flashcards/<deck>`）的卡片由 `obsidian-spaced-repetition` 独占调度权（`schedulerAuthority: 'obsidian-spaced-repetition'`）；Super Tutor **绝不**生成或修改 `<!--SR:...-->` 注释，也不对这些卡片运行内置 SRS。
  - 读取 `<!--SR:...-->` 仅用于只读统计（已复习数/到期数）并向 `MemoryTraceStore` 记录主观回忆轨迹（`surface: 'quiz'`, `kind: 'sr:self_reported_recall'`），**绝不**自动修改 `MasteryEngine` 掌握度。
- **核心代码文件**：
  - [`src/core/review/SpacedRepetitionMarkdown.ts`](file:///Users/mectvoov/Desktop/me/obsidian/ST/super-tutor-plugin/src/core/review/SpacedRepetitionMarkdown.ts)：4 种卡片格式解析/格式化、只读 `<!--SR:...-->` 解析、去除尾随引用后的重复卡检测与牌组统计。
  - [`src/features/ecosystem/SpacedRepetitionIntegration.ts`](file:///Users/mectvoov/Desktop/me/obsidian/ST/super-tutor-plugin/src/features/ecosystem/SpacedRepetitionIntegration.ts)：插件可用性检测、公开命令安全调用、保留原 Markdown 内容的增量去重写入、`LearningDeckLink` 持久化与只读复习统计同步。
  - [`src/core/session-tools/EcosystemTool.ts`](file:///Users/mectvoov/Desktop/me/obsidian/ST/super-tutor-plugin/src/core/session-tools/EcosystemTool.ts)、[`src/core/session-tools/sessionToolSpecs.ts`](file:///Users/mectvoov/Desktop/me/obsidian/ST/super-tutor-plugin/src/core/session-tools/sessionToolSpecs.ts)、[`src/features/ecosystem/EcosystemIntegration.ts`](file:///Users/mectvoov/Desktop/me/obsidian/ST/super-tutor-plugin/src/features/ecosystem/EcosystemIntegration.ts)：在 `super_tutor_obsidian` 中接入 `target: "spaced_repetition"`，卡片批量创建须经 `confirmInObsidian` 预览与显式授权。
  - [`src/features/learning/TutorLearningModal.ts`](file:///Users/mectvoov/Desktop/me/obsidian/ST/super-tutor-plugin/src/features/learning/TutorLearningModal.ts) & [`src/main.ts`](file:///Users/mectvoov/Desktop/me/obsidian/ST/super-tutor-plugin/src/main.ts)：在学习仪表盘展示关联牌组卡片/复习/到期统计、提供“Open deck note”与条件显示“Open spaced repetition review”入口，并按 Profile 隔离持久化 `.super-tutor/platform/sr-deck-links.json`。

---

## 3. 自动化测试与构建验证
- **Vitest**（10 个文件，含 [`SpacedRepetitionIntegration.test.ts`](file:///Users/mectvoov/Desktop/me/obsidian/ST/super-tutor-plugin/tests/integration/ecosystem/SpacedRepetitionIntegration.test.ts)）：**10 / 10 文件通过，93 / 93 用例通过**
- **架构边界检查**：**35 / 35 通过**
- **TypeScript 严格检查（`src/` + `tests/`）**：**0 错误**
- **ESLint（`--max-warnings=0`）**：**0 错误，0 警告**
- **生产构建与测试 Vault 安装**：`main.js` **`3.17 MiB`**（冷加载 `60.2 ms`，预加载 `42.9 ms`），SHA-256 与 `super tutor protype` 完全一致（`b80ffcdf17ddfdd0e5fc19a3a8f4e28636a1ea04c78fcf428c1814ef7a28d091`）。

---

## 4. 真实 Obsidian 桌面端验收结果（测试 Vault：`super tutor protype`）

| 验收项 | 状态 | 实机证据 / 诚实说明 |
| :--- | :--- | :--- |
| **A. 从真实学习资料生成 SR 闪卡（4 种格式 + 来源引用 + 去重）** | **通过** | 在测试 Vault 创建 `ST-SR-R1-Deck.md`（`#flashcards/ansys-fea`，关联真实 Ansys PDF `#page=3`），成功写入 4 张不同格式闪卡（`::`、`:::`、多行 `?`、Cloze `==...==`），重复提交跳过 `1` 张，且未生成任何 `<!--SR:...-->` 注释。 |
| **B. 在原插件中识别并打开牌组** | **未验证（BLOCKED）** | 测试 Vault 未安装 `obsidian-spaced-repetition` 插件（未擅自安装）。 |
| **C. 在原插件中完成实际复习** | **未验证（BLOCKED）** | 测试 Vault 未安装 `obsidian-spaced-repetition` 插件。 |
| **D. 验证原插件写入调度信息持久化** | **未验证（BLOCKED）** | 测试 Vault 未安装 `obsidian-spaced-repetition` 插件。 |
| **E. 检查 Super Tutor 识别复习结果** | **单测通过 / 实机未验证（BLOCKED）** | 只读 `<!--SR:!YYYY-MM-DD,interval,ease-->` 解析与 `sr:self_reported_recall` 轨迹写入已在 `SpacedRepetitionIntegration.test.ts` 中通过；实机联调需在用户安装并启用 SR 插件后复验。 |
| **F. LearningEngine 与 MasteryEngine 未被错误覆盖** | **通过** | 创建与读取牌组前后 `evaluateTopicMastery(topicId)` 结果 **100% 一致**。 |
| **G. 重载插件检查卡片和关联恢复** | **通过** | 禁用并重新启用 `super-tutor` 后，牌组文件与 `.super-tutor/platform/sr-deck-links.json` 关联（`#flashcards/ansys-fea`）完整恢复。 |
| **H. 外部插件不存在/禁用时原有三套 SRS 独立运行** | **通过** | `detectAvailability()` 诚实返回 `installed: false, available: false`；Super Tutor 内置 Adaptive Exponential、SM-2、Note Flashcards 与 Anki TSV 导出全部正常运行，`dev:errors` 0 报错。 |
