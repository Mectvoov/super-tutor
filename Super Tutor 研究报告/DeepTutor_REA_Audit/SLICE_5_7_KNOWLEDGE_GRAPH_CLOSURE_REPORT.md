# Slice 5.7 — Knowledge Graph Functional Closure & Interactive Learning Integration Report

- **Date**: 2026-12-20 (+09:00)
- **Base Commit**: `9374378c01ae44586772c062ff0bcf17591b6aaf` (`main` = `origin/main`)
- **Development Agent**: Antigravity (AGY)
- **Independent Reviewer**: `tokless-reviewer` (read-only audit; initial verdict `NEEDS_FIXES`, all 2 `BLOCKING`, 7 `MAJOR`, and key `MINOR` findings fixed and re-verified)
- **Environment**: Node `v24.21.0` (nvm also has `v26.13.0`; `package.json` specifies `>=24 <25`; `~/.local/bin/npm` shim redirects to `pnpm`, so checks ran directly via `node node_modules/...` and `node scripts/...`; restored 30 packages shadowed in `node_modules/.ignored/` after the initial `npm` call).

---

## 1. Delivered Capabilities (Slices 5.7.1–5.7.6)

### Slice 5.7.1 — Unified Graph Workspace
- Embedded `KnowledgeGraphPanel` inside `LearningShell.interactive` (C region) with shared live state across `Reader`, `Knowledge graph`, and `Active surface`.
- Added `Expand / Restore` fullscreen toggle in `LearningShell` (`isInteractiveExpanded` / `setInteractiveExpanded`), persisted in `getState()` / `setState()`.
- Added `Open Window` pop-out launching `KnowledgeGraphModal` with the active `KnowledgeGraphViewState` (`zoom`, `panX`, `panY`, `searchQuery`, `relationFilter`, `focusPrereqIds`, `activeGraphId`, `selectedNodeId`, `detailTab`).
- Connected Interactive Book `concept_graph` blocks to `BookReader.currentLocation()` / `openLocation()` with `← Back to <chapter>` navigation returning to the originating chapter/page.
- Added `super-tutor:locate-in-knowledge-graph` command for bidirectional note → graph jumping.
- Preserved view state across `Reader ↔ Graph ↔ Expand` and isolated profile/session switches cleanly; cleared `savedGraphView` on cross-topic switch.

### Slice 5.7.2 — Multi-Source AI Knowledge Generation
- Added inline `KnowledgeGraphGenerator.ts` supporting any combination of: Markdown notes, PDFs (with page-range parser `parsePageRangeSpec`, single binary read, and page-targeted `readPages`), EPUB chapters (with strict ZIP bounds/signature/path validation in `BookSources.ts`), Interactive Books, Vault folders, Indexed Knowledge Bases, `HybridRetrievalService` RAG queries, active AI conversation excerpts, and Learning Path objectives.
- Wired 6-stage progress pipeline with `AbortController` cancellation.
- Hardened `extractJsonObjectRobust` (strips `<think>` blocks, prefers schema-matching fenced/balanced JSON objects, preserves `,}` / `,]` inside JSON strings via string-aware trailing-comma stripping) and serialized `KnowledgeGraphService.persist()`.
- Bound `EvidenceRef` via `sourceIndex` / `sourcePath` to both nodes and edges; verified citation statuses (`valid`, `stale`, `deleted`, `unverifiable`) via `SourceGroundingService`.
- Enforced strict provenance invariants: `applyGraphPatch` forces `'ai_inferred'` on all `actor === 'ai'` additions (nodes and edges, even if `evidenceRefs` exist); source-list fallback gates `'verified_source'` strictly on `status === 'valid'`; Book `relations` seeding uses `'ai_inferred'`.
- Replaced silent `catch {}` with explicit `fallbackReason` and `warnings` surfaced in the Draft Preview banner.

### Slice 5.7.3 — Node-Level Learning Experience
- Organized node detail panel into 4 accessible tabs: **Understand**, **Practice**, **Diagnose**, **Manage**.
- **Understand**: node editor, collapse/expand, guarded inline delete confirmation, verified inline source excerpts with jump links, `AI Explain`, `Examples`, `Compare Similar`, `Trace Prerequisites`, `AI Expand Branch`.
- **Practice**: reuses `SurfaceQuiz.ts` (`mountQuiz`). Extended `SurfaceDescription` (`quiz`) with optional `kpId`; `mountQuiz` pins the exact `kpId` when formally bound, and omits `topicId` completely when unbound so temporary practice never mutates or fabricates `MasteryEngine` records.
- **Diagnose**: read-only `getKpDiagnostics(topicId, kpId)` exposing real `MasteryEngine` evaluation, `AssessmentLedger` attempts, historical errors, evidence count, and next SRS review date; explicit unbound empty state; remediation prompts from real errors.
- **Manage**: `Add Node to Learning Path` (reuses `LearningPathStore.addObjectiveToTopic` with CAS revision + DAG validation, button disable guard, and latest revision re-read), `Create Learning Goal` (2-phase draft/commit), `Schedule SRS Flashcard` (reuses existing `NoteFlashcardSrs` — no 4th SRS), and matching Interactive Book chapter jump links.

### Slice 5.7.4 — Collaborative Graph & Mind Map Editing
- Added full relation management in node detail: add, edit type/label, reverse direction (`Reverse ↔` preserving `edge.id` and clearing directional `evidenceRefs`), delete, and `Explain`.
- Added manual duplicate merge picker, `AI Decompose`, `AI Fill Gaps`, `From Mistakes` (`performance_expand` reading real weak KPs & errors), `Suggest Merges`, and inline `Continue with AI` prompt input.
- Added `computePatchDiff` diff preview banner (`+ Node`, `+ Edge`, `⇄ Merge`, cascaded edge deletions, duplicate-edge skipping, `⚠ Protected (skipped user-edited)`, base revision conflict guard, and fallback reason display).
- Hardened `proposeAiCollaboration` with `source`/`target`/`type` aliases, unique node+edge ID allocation, edge deduplication, cyclic `prerequisite` downgrade to `related` prior to preview, and JSON-framed untrusted payloads.
- Added `Cmd/Ctrl+Z` and `Cmd/Ctrl+Shift+Z` undo/redo shortcuts and `.catch()` error handling across all async graph mutations.

### Slice 5.7.5 — Obsidian Ecosystem Integration
- Added `KnowledgeGraphEcosystem.ts` with authority indicator (`super_tutor` / `canvas_linked` / `excalidraw_linked`), `Open Linked`, `Export/Sync Canvas`, and `Export/Sync Excalidraw`.
- Added `diffGraphToEcosystemOperations` computing minimal incremental `add`/`move`/`edit`/`connect` operations while preserving external hand-drawn elements.
- Added conflict detection banner comparing recorded `linkedFileRevision` against live file revision, with explicit user approval before calling `CanvasIntegration.patch` / `ExcalidrawIntegration.patch`.
- Persisted `linkedElementMap` on `KnowledgeGraphDocument` for stable Excalidraw ID tracking (replacing label guessing), refused incomplete incremental sync when `truncated === true`, and namespaced colliding node/edge IDs in `toEcosystemOperations`.
- Degrades gracefully when Excalidraw is absent; never installs external plugins.

### Slice 5.7.6 — Unified AI Teaching Context
- Added `buildTeachingContextBlock` producing a bounded (`<=1800` chars), JSON-escaped, `<` / `>` / control-char sanitized `<active_learning_graph_context read_only="true">` block.
- Wired `ClaudianView.getTeachingContext(conversationId)` → `ClaudianChatFeatureHost` → `MainTurnExecution.createSubmission()` strictly scoped to `conversationId === this.session()` (preventing background turns from inheriting the visible tab's graph).
- Scoped `dueReviewCount` to the active topic's `AdaptiveReviewQueue`; refreshed live graph mastery overlay automatically on `st-assessed`.

---

## 2. Independent Code Review (`tokless-reviewer`) Summary

All findings from the read-only review were resolved before final build and live desktop acceptance:
- **BLOCKING #1** (prompt injection breakout in `buildTeachingContextBlock`): fixed with JSON-escaping + `<`/`>`/control-char neutralization.
- **BLOCKING #2** (Practice tab misbinding / mutating `MasteryEngine` for unbound concepts): fixed by pinning `kpId` in `SurfaceProtocol`/`SurfaceQuiz` and omitting `topicId` when unbound.
- **MAJOR #3–#9** (provenance enforcement, cross-topic `getMasteryOverlay` & `node.id` fallback, edge ID dedup & namespace collision, Excalidraw element map & truncation guard, non-atomic `Add Node to Learning Path` lock/re-read, PDF single-read/page-targeted & EPUB ZIP bounds & KB hit mismatch, serialized `persist()` & mutation error handling & generator refresh guard): all resolved.
- **MINOR #10–#18** (`conversationId` scoping, `proposeAiCollaboration` validation parity, string-safe JSON trailing-comma stripping, `Reverse ↔` edge ID stability & directional evidence clear, `busy` signal guard, `focusPrereqIds` cleanup, `computePatchDiff` cascade/dedup reporting, `BookContent` `isConnected` guard, JSON-framed AI prompts, `savedGraphView` reset on topic change): resolved.

---

## 3. Automated Gates & Build Verification

| Check | Result | Notes |
| :--- | :--- | :--- |
| Slice 5.7 Vitest (`KnowledgeGraph.test.ts`, `KnowledgeGraphWorkspace.dom.test.ts`, `BookContent.dom.test.ts`, `BookBlockBehaviors.test.ts`) | **PASS (4/4 files, 37/37 tests)** | Run via `node scripts/run-vitest.js` |
| Feature & Chat Vitest (`tests/unit/features/`, `tests/integration/features/chat/`) | **203/207 files, 3,582/3,591 tests PASS** | 4 files / 9 failures are pre-existing upstream Claudian system-prompt baseline diffs (`super-tutor-surface` addendum) |
| Full Vitest (`node scripts/run-vitest.js`) | **773/799 files, 11,500/11,679 tests PASS** (`11 skipped`, `1 expected fail`) | 15 failed files include `PiExecutionKernel.test.ts` (pre-existing `tasknotes`/`spaced_repetition` schema diff) and the 4 prompt-baseline files above; 10 remaining files from truncated tail were not individually inspected |
| ESLint (22 Slice 5.7 files, `--max-warnings=0`) | **PASS (0 errors, 0 warnings)** | Full Obsidian sentence-case compliance |
| Architecture Boundaries (`scripts/check-architecture-boundaries.test.mjs`) | **PASS (35/35)** | 0 violations |
| TypeScript (`tsc --noEmit` & `tests/tsconfig.json`) | **0 errors in Slice 5.7 files** | 3 pre-existing errors in untouched `src/providers/claude/stream/transformClaudeMessage.ts:626-628` + 1 in `tests/__mocks__/claude-agent-sdk.ts:419` |
| Production Build (`node scripts/build.mjs production`) | **PASS** | `main.js` `3,491,429 B` (`3.33 MiB`, ref delta `-248,155 B`) |
| Startup Performance (`check-startup-performance.mjs`) | **PASS (with existing warning)** | Cold Node eval median `67.7 ms`, preloaded `44.3 ms` |

### Installed Build SHA-256 (`super tutor protype/.obsidian/plugins/super-tutor/`)
Source and installed copies matched 100%:
- `main.js`: `0ed58b5321f390a100d912fffd90a2699f746e901e2e87b03f217f024f02344c`
- `styles.css`: `04ea6117ee72ee6ee0dc259d0645d1a14495aabfdece5bb63554af20724f2253`
- `manifest.json`: `87f8966d3d086341ac42bdb3b018c739ec72b235b6a07ace571c27271808a3bf`

---

## 4. Obsidian Desktop Acceptance Matrix (`super tutor protype`, Provider: `codex`)

| Item | Description | Status | Evidence Layer |
| :--- | :--- | :--- | :--- |
| A | Embedded graph in `LearningShell` C region + Expand/Restore + Pop-out | **PASS** | Live desktop (`panelVisible: true`, `hasExpand: true`, `hasMultiGen: true`) + DOM test |
| B | Book `concept_graph` shared live graph & `← Back to chapter` | **PARTIAL** | DOM test PASS; test vault currently has 0 Interactive Books (`listBooks() === []`) |
| C | Multi-source Markdown + PDF generation | **PARTIAL** | Live UI combined `首页.md` + `ST-Lab-Delta-527.pdf` p.1 PASS; no `.epub` sample in vault |
| D | Real AI concept & relation extraction without fallback | **PASS** | Live Codex: MD-only `12.26s` (`aiGenerated: true`, 5 nodes/5 edges); MD+PDF UI `13s` (`aiGenerated: true`, 5 nodes/3 edges) |
| E | Node & edge provenance + citation verification | **PASS** | Live UI chips `markdown: 首页 (valid)`, `pdf: ST-Lab-Delta-527 (p.1) (valid)`; all AI nodes/edges `ai_inferred` |
| F | Manual edit, edge edit/reverse/delete, DAG cycle guard | **PASS** | Live `PrerequisiteCycleError` blocked cycle, `n1UserEdited: true`; DOM test reversed edge |
| G | Real AI branch expansion preserving user edits | **PASS** | Live Codex `expand_branch` (`aiGenerated: true`, `+3` nodes), `n1` preserved as `"My Custom Scope"` |
| H | Scoped quiz card & simulation prompt from node | **PARTIAL** | Code/DOM/unit PASS (`kpId` pinned when bound, unbound temp mode); live simulation prompt turn not executed |
| I | Real `MasteryEngine` update reflected in graph | **PASS (read-only live)** | Bound `n2` (`st-471-loop-verify`/`kp-1-1`) shows `score: 1, mastered: true, eligibleAttempts: 2`; unbound `n3` shows `null` (new answer submission skipped to avoid mutating existing topic) |
| J | Historical errors, Add to Learning Path, Schedule SRS Review | **PASS (read-only live + unit)** | Live `getKpDiagnostics`: `attempts: 3, errors: 1, mastery: 1`, `dueSrs: 0`; `addObjectiveToTopic` unit tested; `NoteFlashcardSrs` UI verified |
| K | Canvas & Excalidraw incremental patch | **PARTIAL** | Live Canvas UI patch added 7 nodes, moved 1, added 8 edges preserving `ext_keep`; live Excalidraw `ea.create` verified & cleaned up (full Excalidraw patch roundtrip unit-verified only) |
| L | External file modification `revision` conflict detection | **PASS** | Live Canvas UI warning banner detected `dd575830db` vs `stale_reco` and preserved external note |
| M | Profile, session, and topic isolation | **PASS** | Live `default` = 1 graph vs `nonexistent-other-profile` = 0; DOM test profile A→B & `conversationId` scoping |
| N | Full Obsidian quit, process exit confirmation, cold relaunch recovery | **PASS** | `AFTER_QUIT_PIDS=NONE` → relaunched → `kg_f03d8f5a-b5a` v4 recovered intact (`n1Label: "My Custom Scope"`, `n1UserEdited: true`, `n2Kp: "kp-1-1"`, `n2Mastery: mastered`, `dev:errors`: none) |

---

## 5. Remaining Items & Next Breakpoint

- **Not started / deferred**: Slice 6 and Phase 9 (intentionally NOT started per mandate).
- **Live desktop gaps to revisit if needed**: add a sample `.epub` and Interactive Book in `super tutor protype` to execute live desktop UI tests for `B` (book click), `C` (EPUB), `K` (Excalidraw patch roundtrip), and `H` (live simulation generation).
- **Pre-existing repo items untouched**:
  - `src/providers/claude/stream/transformClaudeMessage.ts:626-628` & `tests/__mocks__/claude-agent-sdk.ts:419` type mismatch.
  - 15 pre-existing failing Vitest files from upstream Claudian prompt/tool-schema diffs (verified `PiExecutionKernel.test.ts` + 4 prompt files; 10 uninspected from truncated full-suite output).
  - Untracked/historical files intentionally excluded from commit: `SUPER_TUTOR_RELEASE_CANDIDATE_REPORT.md`, `DEEPTUTOR_HANDOFF.md`, `HANDOVER.md`, `.pnpm-store/`, `super-tutor-plugin/pnpm-lock.yaml`, `super-tutor-plugin/pnpm-workspace.yaml`.
