# Phase 7 — Consolidated Functional Gap & Carryover Register (Phases 2 – 6)

> **Purpose**: Single authoritative tracking register of every remaining functional parity gap, simplified implementation, external sidecar dependency, desktop GUI verification item, and pre-existing regression across Phases 2–6 so nothing is silently marked complete before declaring the Phase 8 Functional Baseline.

---

## 1. Functional Parity & Deep Integration Gaps

| ID | Domain / Phase | Gap Description | Current State | Target Closure |
| :--- | :--- | :--- | :--- | :--- |
| **G-01** | Phase 3.5 RAG | **Full LightRAG, GraphRAG & PageIndex parity** | Local 1-hop graph boost & local heading-tree navigator implemented; full entity/community GraphML/Parquet & upstream PageIndex API parity require opt-in sidecars | Phase 7 / Optional Sidecar Suite |
| **G-02** | Phase 3.4 & 3.5 | **Real external parser & RAG endpoint compatibility** (`mineru`, `docling`, `markitdown`, `pymupdf4llm`, `liteparse`, `tika`, `lightrag_server`, `ima`, `weknora`, `kiwix`) | HTTP contracts & error reporting implemented and verified via mocked fetch; live external server verification pending | Phase 7 Live Sidecar Harness |
| **G-03** | Phase 3.1 & 3.3 | **Automatic Vault-event → RAG re-chunking & chat-initiated `claudian_search_knowledge` tool** | `ObsidianVaultSource` incremental listeners are wired in `main.ts`, and `KnowledgeBaseManager.onDocumentRemoved` cleans up RAG chunks; automatic Vault-modify → RAG re-index & dedicated LLM-callable `claudian_search_knowledge` session tool remain | Phase 7.1 |
| **G-04** | Phase 3.2 Memory | **AI-summarized memory consolidation** | Deterministic L1→L2→L3 consolidation, audit, dedup, merge, undo checkpoints & provenance graph are verified; optional LLM-summarized consolidation mode remains | Phase 7.1 |
| **G-05** | Phase 4.9 Learning UI | **Complete interactive tutoring UI inside chat pane** | `TutorLearningModal` provides dashboard, curriculum preview/commit, active question card submission, mastery overrides, and all 3 review queues; inline interactive question cards embedded directly inside the Claudian chat message stream remain | Phase 7.2 |
| **G-06** | Phase 5.1 Reading & Watching | **Dedicated split-pane PDF/EPUB/Video workspace view** | `ReadingAndBooksService` + `TutorSurfacesModal` implement progress, highlights, transcript search, explanations, quizzes & analytics; dedicated Obsidian `ItemView` split-pane PDF/video player remains | Phase 7.2 |
| **G-07** | Phase 5.2 Interactive Books | **Interactive UI renderers for all 19 Book `BlockType`s** | All 19 `BlockType`s are registered in `SurfaceModels.ts` with Markdown export & editable-block guards; dedicated rich UI renderers for all 19 interactive block widgets (timeline, concept_graph, diagnostic, module_test, etc.) remain | Phase 7.2 |
| **G-08** | Phase 5.3 & 5.5 | **Dedicated Notebook/Co-Writer & Question/Mimic interactive views** | Core services, explicit write-auth Co-Writer, all 6 question types & exam mimic are wired; rich split-pane Notebook & interactive multi-question quiz runner UI remain | Phase 7.2 |
| **G-09** | Phase 5.9 Visualizers | **Dedicated visual renderers for all 8 visualizers** | Payload validators + sandboxed HTML `<iframe>` preview are live; dedicated Chart.js canvas, Mermaid/Mindmap SVG, and GeoGebra embed components remain | Phase 7.2 |
| **G-10** | Phase 5.10 – 5.12 Media | **Live Manim, Remotion & TTS rendering, playback & export** | Native planning/code/storyboard/script + authenticated HTTP sidecar contracts are verified with simulated fetch; real media rendering requires external user-run sidecars | External Sidecar / Phase 7 |
| **G-11** | Phase 6.5 Channels | **Live external IM channel bridges (16 channels)** | All 16 channels registered and authorization-gated; live bot connections require external authenticated bridges & user credentials | External Bridge / User-Configured |

---

## 2. Verification, Credential & Regression Items

| ID | Category | Item | Current Status |
| :--- | :--- | :--- | :--- |
| **V-01** | Desktop GUI | Interactive macOS Obsidian desktop smoke for `TutorAgentsModal`, `TutorMemoryModal`, `TutorKnowledgeModal`, `TutorLearningModal`, `TutorSurfacesModal`, `TutorPlatformModal`, Settings Fallback & OpenAI-Compat panels, and `obsidian://super-tutor` URI launch | **UNVERIFIED** (headless environment) |
| **V-02** | Live AI Providers | Live network tests for OpenAI-compat 429 key rotation, Codex↔Claude failover, and real LLM Semantic Judge / Curriculum Generation | **SIMULATED ONLY** (requires live credentials) |
| **V-03** | Security / Credentials | Encrypt or move OpenAI-compat / sidecar API keys into OS keychain / Obsidian SecretStorage (currently persisted in plugin settings with masked UI) | **TRACKED** |
| **V-04** | Pre-Existing Regressions | 10 pre-existing Phase A / Node 26 / macOS-vs-WSL test failures in full 756-file Vitest suite (`inlineLineDiff`, `Documentation`, `locales`, `GrokRuntimeEnvironment`, and 6 Node 26 read-only `fs/promises` WSL fixture tests) — unrelated to Phases 2–6 | **TRACKED** |
