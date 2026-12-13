# Super Tutor — Slice 4.7.1 Interactive Learning UX Acceptance & Hardening Report

- **Date**: 2026-12-13
- **R&D Commander**: Antigravity (Agy)
- **Independent Reviewer**: `tokless-reviewer` (read-only audit subagent)
- **Repository**: `https://github.com/Mectvoov/super-tutor`
- **Starting Baseline**: `f87a8b74d26deaf8ba0e9fe16ef02cd4b2a2b3b8` (`main`)
- **Working Branch**: `slice-4.7.1-ux-hardening` (merged to `main` after full acceptance)
- **Test Vault**: `/Users/mectvoov/Desktop/me/obsidian/ST/super tutor protype`
- **Live AI Provider**: `openai-codex/gpt-6.2-sol`

---

## 1. 19-Block Live Obsidian BookReader Acceptance Matrix

Tested directly inside the live Obsidian `super-tutor-view` `BookReader` DOM across a 2-page Interactive Book (`ST 4.7.1 19-Block Audit`) linked to an active Learning Path (`st-47-verify`), including real clicks, text input, page switching (`Page 1 -> Page 2 -> Page 1`), and state restoration.

| # | Block Type | Controller | Render | Controls & Feedback | Persistence & Chapter Switch | Learning Engine / Safety | Status |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | `diagnostic` | `diagnose` | PASS | `Start assessment` / `Open learning dashboard` mounted | Persisted via `SurfaceQuiz` | Cross-module prereq DFS + anchor return | **PASS** |
| 2 | `pretest` | `baseline` | PASS | `Start assessment` mounted | Persisted via `SurfaceQuiz` | `baselineOnly: true` — 0 Ledger/Mastery/SRS pollution | **PASS** |
| 3 | `retrieval_practice` | `recall` | PASS | `Start assessment` mounted | Persisted via `SurfaceQuiz` | 2-in-a-row independent streak; assisted excluded | **PASS** |
| 4 | `module_test` | `exam` | PASS | `Start assessment` mounted | Persisted via `SurfaceQuiz` | No hints, deferred feedback, per-KP breakdown | **PASS** |
| 5 | `quiz` | `check` | PASS | `Generate question` / `Continue with AI` mounted | Persisted via `SurfaceQuiz` | Connected to `LearningEngineCoordinator` | **PASS** |
| 6 | `error_diagnosis` | `correction` | PASS | Root-cause `<select>`, reflection `<input>`, `Save diagnosis`, `Mark resolved` / `Reopen`, `Remediate with Tutor` | Persisted in `diagnosis` flag | Reads live `port.inspect(topicId).errors` + Tutor chat | **PASS** |
| 7 | `concept_graph` | `relations` | PASS | Node pills (`aria-pressed`), prerequisite/unlock links, `Show/Hide visual diagram` (lazy Mermaid mount) | Persisted `graph_selected`, `graph_visited`, `graph_diagram` | Overlays live `evaluateTopicMastery` + `prerequisiteIds` | **PASS** |
| 8 | `flash_cards` | `cards` | PASS | Elevated card face, `Show hint`, `Reveal answer`, `Remembered (2x)`, `Forgotten (1d)`, `Review missed only`, `Prev`/`Next` | Restored `"Cards: 2 · Reviewed: 1 · Remembered: 1 · Needs review: 1"` | Binary-doubling SRS isolated from `MasteryEngine` | **PASS** |
| 9 | `deep_dive` | `disclosure` | PASS | `Reveal next step`, `Reveal all`, `Collapse`, `Mark understood`, `Socratic follow-up` | Restored `"Revealed 1/3 · Understood"` | Sends grounded Socratic prompt to Tutor chat | **PASS** |
| 10 | `interactive` | `experiment` | PASS | Parameter `<input type="range">` slider live-adjusted (`3 -> 7`), Hypothesis & Observation inputs | Persisted `hypothesis`, `observation`, slider state | Strictly validated via `SurfaceProtocol` sandbox | **PASS** |
| 11 | `timeline` | `sequence` | PASS | Step pills (`aria-current="step"`), `Previous`/`Next`, `Mark step understood`, `Quiz: what comes next?` | Restored `"Step 2/3 · Completed 1/3"` | Persisted milestone completion & order check | **PASS** |
| 12 | `progress_dashboard` | `progress` | PASS | Live summary + per-KP status rows + `Refresh learning evidence` + auto-refresh on `st-assessed` | Live projection from persisted stores | Real evidence + 3 separate SRS due counts (`adaptiveDue` filtered) | **PASS** |
| 13 | `callout` | `aside` | PASS | `[THEOREM]` variant badge + blockquote | Open/close state persisted | Read-only safe rendering | **PASS** |
| 14 | `code` | `source` | PASS | Language + line count header, `<pre><code>` scrollable block, `Copy code` (`role="status"`), `Explain code with Tutor` | Open/close state persisted | Sends code explanation prompt to Tutor chat | **PASS** |
| 15 | `figure` | `diagram` | PASS | Mermaid diagram mounted + `<figcaption>` | Open/close state persisted | Mounted via `SurfaceProtocol` | **PASS** |
| 16 | `animation` | `video` | PASS | Graceful fallback message when no local `.mp4`/`.webm` attached; rate selector & bookmark when local asset present | Timestamp/rate/bookmark persisted | Local Vault media only (no remote fetch) | **PASS** *(fallback verified; local `.mp4` playback not tested in Vault without video file)* |
| 17 | `section` | `outline` | PASS | Subsection buttons (`aria-current="page"`), `Mark section read` | Restored `"Sections read: 1/2"` | Persisted `outline_done` index set | **PASS** |
| 18 | `user_note` | `note` | PASS | Personal version `<textarea>`, `Save personal version`, `Undo`, `Redo` | Restored `"Updated personal note v2"` | Non-destructive personal overlay | **PASS** |
| 19 | `text` | `prose` | PASS | Editable prose + `Save personal version`, `Undo`, `Redo` | Persisted `body` flag | Non-destructive personal overlay | **PASS** |

- **Invalid/Broken Blocks**: `0 / 19` (`p1Invalid: []`, `p2Invalid: []`)
- **Obsidian Runtime Errors (`dev:errors`)**: `No errors captured.`

---

## 2. Live Complete Learning-Loop Test Report (Task C)

Executed end-to-end in `super tutor protype` with real Vault material and real AI Provider (`openai-codex/gpt-6.2-sol`, 76s):

| Stage | Real Input / Action | Verified Live Result | Status |
| :--- | :--- | :--- | :--- |
| 1. Read Vault Note | `01study/02大四/工程管理/项目管理.md` (read-only, 236 chars) | Extracted real Chinese project-management notes | **PASS** |
| 2. Curriculum Generation | `createCurriculumDraft` + `commitCurriculumDraft` | Created `st-471-loop-verify` with KP `kp-1-1` (`项目管理`) | **PASS** |
| 3. Initial Tutor Policy | `getNextObjective('st-471-loop-verify')` | Returned `action: "teach"`, `kpId: "kp-1-1"` | **PASS** |
| 4. Interactive Question Card | `generateSurfaceQuestion` (real AI) | Generated real Chinese multi-select scenario question on scope change management (`kind: "choice"`, `hasRef: true`) | **PASS** |
| 5. Wrong Attempt | Submitted unrelated wrong answer (`hintsUsed: 0`) | Graded `incorrect`; `mastered: false`, `score: 0`, `eligible: 1` | **PASS** |
| 6. Assisted Correct Attempt | Submitted correct answer with `hintsUsed: 1` | Graded `correct`; `mastered: false`, `score: 0`, `eligible: 1` (zero mastery inflation) | **PASS** |
| 7. Independent Correct Attempt | Submitted correct answer with `hintsUsed: 0` | Graded `correct`; `mastered: true`, `score: 1`, `eligible: 2` | **PASS** |
| 8. L1 Memory Persistence | Inspected `.super-tutor/memory/L1/trace/quiz/2026-12-13.jsonl` | 3 ULID-anchored L1 traces written on disk (`m_01M9Q0VTVN...`, `m_01M9Q0W7AB...`, `m_01M9Q0WTRR...`) | **PASS** |
| 9. Next-Objective Adaptation | `getNextObjective('st-471-loop-verify')` | Automatically adapted from `teach (kp-1-1)` → `complete` (`adapted: true`) | **PASS** |
| 10. Simulation Parameter Adjustment | Live DOM slider in `Velocity Simulation` (`3 -> 7`) + Hypothesis persisted | Real slider input & persisted hypothesis verified | **PASS** |

### Honest Gaps / Notes Observed
- `runInteractiveTutorStep` ran without error in the live loop, while `createCurriculumDraft` exposed an unguarded `source.content.slice(...)` crash when a caller omits `content` on `TopicSource` — **fixed in Task D** (`LearningEngineCoordinator.ts:195`, `CurriculumModels.ts:150`).
- Local `.mp4` playback in `animation` block was verified only in its graceful no-file fallback state because no `.mp4` asset exists in `super tutor protype`.

---

## 3. UI/UX Issues Identified & Hardened (Task D)

| # | Issue Found in Live Audit | Fix Applied | Live Verification Evidence |
| :--- | :--- | :--- | :--- |
| 1 | `.st-reader details button { display: block }` forced every interactive block toolbar button onto its own vertical row (bloating narrow-pane heights to 550–750px). | Scoped selector to `.st-reader details:not(.st-book-block) button`; added `.st-book-actions { display: flex; flex-wrap: wrap; gap: 6px; }` and `inline-flex` pill buttons in `src/style/features/learning-shell.css`. | Live Obsidian computed style: `actionsDisplay: "flex"`, `actionsWrap: "wrap"`. |
| 2 | `.st-book-block*` had zero card styling, borders, or visual hierarchy. | Added complete Obsidian-variable-driven `.st-book-block`, `.st-book-flashcard-face`, `.st-book-progress-row`, `.st-book-error-item`, `.st-book-deep-dive-layer`, `.st-book-concept-detail`, `.st-book-lab-log`, and scrollable `<pre>` code styles. | Light: `blockBg: rgb(246, 246, 246)`, `blockColor: rgb(34, 34, 34)`. Dark: `blockBg: rgb(40, 40, 40)`, `blockColor: rgb(218, 218, 218)`. |
| 3 | `.super-tutor-surface-simulation` hardcoded `background: white;` breaking Dark Theme contrast. | Replaced with `background: var(--background-primary); color: var(--text-normal);` in `src/style/features/interactive-surfaces.css`. | Verified CSS variable theme parity in Dark & Light modes. |
| 4 | Active Concept Graph nodes, Timeline steps, and Section tabs lacked active visual highlight and ARIA states; no `:focus-visible` outlines. | Added `.is-active`, `aria-pressed`, `aria-current="step"/"page"`, `role="status"` live regions, and `2px solid var(--interactive-accent)` `:focus-visible` rings in `BookContent.ts` + `learning-shell.css`. | Live Obsidian DOM: `hasActiveCgAriaPressed: true`, `hasActiveTlAriaCurrent: true`, `hasFlashcardFace: true`, active pill `rgb(152, 115, 247)` (Light) / `rgb(138, 92, 245)` (Dark). |
| 5 | `progress_dashboard` required manual refresh after completing a quiz on the same page. | Wired `st-book-progress-refresh` event dispatch from `BookReader.ts` `st-assessed` listener directly to `details.st-book-block-progress`. | Live Obsidian DOM: `progressAutoRefreshedOnAssessed: true`. |
| 6 | Interactive Book quizzes showed redundant `'未绑定来源'` even when bound to an active `topicId`. | Narrowed outer label in `BookReader.ts` to `scoped.kind === 'quiz' && !topicId` without weakening underlying source-grounding gates. | Verified by independent reviewer (`tokless-reviewer`). |
| 7 | `createCurriculumDraft` threw `TypeError` if `TopicSource.content` was undefined. | Null-guarded `(s.content ?? '').slice(...)` in `LearningEngineCoordinator.ts` and `CurriculumModels.ts`. | Regression tests & live build pass. |

---

## 4. Automated Regression & Independent Review (Task E)

| Verification Gate | Result |
| :--- | :--- |
| Vitest (`BookBlockBehaviors`, `GuidedAssessment`, `SurfaceProtocol`, `tests/unit/core/learning/`, `Phase4FullIntegration`, `Phase7CrossModuleE2E`) | **PASS** — 7/7 files, 28/28 tests |
| TypeScript (`tsc --noEmit` on `src` + `tests`) | **PASS** — 0 errors |
| ESLint (`--max-warnings=0` on all modified TS files) | **PASS** — 0 errors, 0 warnings |
| Architecture Boundaries (`scripts/check-architecture-boundaries.test.mjs`) | **PASS** — 35/35 checks |
| Production Build + Startup Performance (`build.mjs production` + `check-startup-performance.mjs`) | **PASS** |
| Independent Read-Only Review (`tokless-reviewer`) | **PASS** — 0 CRITICAL, 0 HIGH, 0 MEDIUM |
| Obsidian Runtime Errors (`dev:errors`) | **PASS** — `No errors captured.` |

### Installed Production Build SHA-256 (`super tutor protype/.obsidian/plugins/super-tutor/`)
- `main.js`: `b11722977244601553b7040659f39f91ba299ca3efdb8b5ade62dbef930e1d16` (source == installed)
- `manifest.json`: `87f8966d3d086341ac42bdb3b018c739ec72b235b6a07ace571c27271808a3bf` (source == installed)
- `styles.css`: `d2bbd1689e3786042567c5bcddb62537ed4e0693ae19f18a482b4d6b12f8ca13` (source == installed)
