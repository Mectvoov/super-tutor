# Report 6 — Technical Risks and Limitations (HKUDS/DeepTutor)

> **Methodology**: Every finding below is classified by evidence type (**Verified Source Fact** vs. **Architectural Inference** vs. **Unverified**), with exact source paths, symbols, and line numbers.

---

## 1. Verified Runtime Bugs & Behavioral Defects (High Confidence)

| # | Defect | Exact Source Location | Root Cause & Impact |
|---:|---|---|---|
| 1 | **Anti-restatement guard broken during review sessions** | [`deeptutor/learning/semantic_assessment.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/learning/semantic_assessment.py#L366-L367) | Checks `if progress.current_stage != "review": _refuse_restatement(...)`. However, `progress.current_stage` is a legacy field never updated to `"review"` (review mode lives on session metadata `mastery_session_mode`), so legitimate review questions can be mistakenly rejected as restatements. |
| 2 | **Calendar Mastery review counts disagree with Mastery Path** | [`deeptutor/services/calendar/layers.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/services/calendar/layers.py#L54-L57) | (a) Instantiates default `SpacedRepetitionScheduler()` instead of `scheduler_for_progress(progress)` (ignoring user's custom review strategy/desired retention); (b) counts all tasks in `build_review_queue(progress)` instead of `policy.reviewable_tasks(progress)`, inflating calendar counts with unmastered failed-attempt retries. |
| 3 | **Practice SM-2 reviews never sync back to Mastery Path** | [`deeptutor/services/practice/storage.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/services/practice/storage.py#L219-L316), [`routers/practice.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/api/routers/practice.py#L166-L184) | Mastery attempts flow one-way into `notebook_entries` → `practice_review_state`, but completing a review in `/learning/practice` updates SM-2 only and never calls `record_assessment()` or updates Mastery Path SRS. |
| 4 | **Document deletion leaves orphaned RAG vectors** | [`deeptutor/knowledge/add_documents.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/knowledge/add_documents.py#L136-L195) | `remove_raw_document()` deletes the raw file, parse cache, figures, and `metadata.json` hash, but explicitly skips vector/index removal in LlamaIndex, LightRAG, and GraphRAG (stale chunks continue appearing in RAG retrieval until a full re-index). |
| 5 | **AI Quiz Judge verdicts do not update Mastery linked retention** | [`deeptutor/api/routers/quiz_judge.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/api/routers/quiz_judge.py) | Client persists `ai_verdict_json` to `notebook_entries` (triggering `practice_release_judged`), but linked Mastery Path `RepetitionState` is not updated. |
| 6 | **Cross-surface evidence never updates Mastery score** | [`deeptutor/learning/assessment.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/learning/assessment.py#L301-L388) | `_apply_linked_retention` updates `learning_evidence`, `repetition_states`, and `review_queue` only; it does not append to `quiz_attempts` or recompute `mastery_levels` / `qualitative_mastery`. |

---

## 2. Dead Code, Unused Abstractions & Partial Implementations

| Item | Location | Verified Status |
| :--- | :--- | :--- |
| **`deeptutor/textbook_struct/`** | `chapter_rebuild.py`, `page_headers.py`, `column_blacklist.py` | **100% dead at runtime** — zero callers outside `tests/textbook_struct/`. |
| **`SmartRetriever` / `RAGService.smart_retrieve()`** | `deeptutor/services/rag/smart_retriever.py` | **Dead in production** — zero production callers. |
| **`tenacity>=8.0.0` dependency** | [`pyproject.toml`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/pyproject.toml#L29), `modules/manifests/core.json:202` | **Unused core dependency** — 0 imports anywhere in `deeptutor/`; all retries are custom. |
| **Empty HTTP router `question.py:router`** | `deeptutor/api/routers/question.py`, `modules/manifests/questions.json` | Mounted at `/api/question` with **0 HTTP routes** (only `ws_router` has endpoints). |
| **Unmounted `CoWriterWorkspace.tsx`** | `web/features/co-writer/` (7 files) | Replaced by `web/features/notes/components/NoteWorkspace.tsx`; still referenced only by 2 unit tests. |
| **Temporary dev route `/avatar-preview`** | `web/app/(utility)/avatar-preview/page.tsx:3` | Marked `// TEMPORARY harness... Delete once signed off`, yet shipped in production builds. |
| **Unwired Prerequisite DAG** | `learning/objective_relations.py:3-4`, `learning/policy.py:341-384` | Validated acyclic on save and editable in UI, but **completely ignored** by `next_objective`. |
| **Dead Learning Model Fields & Error Types** | `learning/models.py:38-39, 51-79, 104, 115-120, 800-803`, `learning/grading.py:377-387` | `DiagnosticResult`, `LearningStage` (`current_stage`), `LearningModule.pass_threshold=0.7`, `feynman_retries`, `stage_failure_counts`, `KNOWLEDGE_STRUCTURAL`, `UNDERSTANDING_DEVIATION`, `ErrorRecord.ai_confirmation`, and legacy stage-machine prompts in `learning/prompts.py:120-131` are dead/unpopulated. |
| **Offline-only Memory Evaluation** | `services/memory/evaluation.py`, `evaluation_rag.py` | Research/benchmark harness only; never invoked in production. |
| **Legacy Memory Guards/Shims** | `services/memory/guards.py`, `_shims.py` | Bypassed by the active `update`/`audit`/`dedup`/`merge` pipeline. |
| **Partial Query Rewriting & Reranking** | `services/rag/query_rewrite.py:8-10`, `llamaindex/rerank.py` | `multi_query` deferred; no API reranker; no KB Knowledge Graph UI for LightRAG/GraphRAG. |
| **Misleading UI Labels/Locations** | `/memory/resolve`, `/settings/progress` | `/memory/resolve` is only a ULID link redirector (not conflict resolution); `/settings/progress` lives in `(utility)` and displays Reading progress only. |

---

## 3. Architectural Duplication & Fragmentation

1. **Three Siloed SRS Engines**:
   - Mastery Path Adaptive Exponential (`learning/scheduler.py`)
   - Practice SM-2 (`services/practice/scheduler.py`)
   - Co-Writer Notes binary-doubling (`notes/review.py`) — invisible even to Calendar!
   - Plus Book `FlashCardsBlock` which has **zero** SRS at all.
2. **Two Parallel Python Agent Loop Stacks**:
   - `deeptutor/agents/loop/` (`AgentLoop` + `AgenticLoopPipeline`) for Chat/Mastery/Solve/Reading/Visualize.
   - `deeptutor/runtime/agentic/loop.py` (`run_agentic_loop` with `THINK`/`TOOL`/`FINISH` labels) for Research/Questions/PageIndex.
3. **Python vs. TypeScript Runtime Mirroring**:
   - `python_scheduler.py` duplicates `packages/chat-engine/src/core/run-loop.ts`; `context_builder.py` & `prompt_blocks.py` partially mirror `packages/chat-engine/src/context/{conversation,history}.ts`. Keeping both in parity is an ongoing maintenance tax.
4. **Three Independent Note/Knowledge Systems**:
   - Co-Writer (BlockNote JSON, URL-substring backlinks), Notebooks (JSON records), and Obsidian Capability (external FS `.md` files) share no unified note model.
5. **Dual Provider Pooling & Dual Session Backends**:
   - Separate LRU client pools in `provider_factory.py` and `runtime/agentic/client.py`; `PocketBaseSessionStore` coexists alongside `SQLiteSessionStore` despite being single-user-only.

---

## 4. Verified Security Risks & Trust Boundary Gaps

| Risk Level | Issue | Location | Concrete Exploit / Failure Mode |
| :---: | :--- | :--- | :--- |
| **High** | **Unauthenticated Sandbox Runner `/exec`** | [`deeptutor/services/sandbox/runner/server.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/services/sandbox/runner/server.py#L325-L363), [`Dockerfile.runner`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/Dockerfile.runner#L12) | Zero authentication on `POST /exec` bound to `0.0.0.0:8900`. Any host/network peer able to reach port 8900 gains arbitrary command execution as UID 1000 (`runner`). |
| **High** | **Fail-Open Per-User Exec Policy** | [`deeptutor/services/sandbox/service.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/services/sandbox/service.py#L117-L123) | Any exception inside `exec_override()` logs a warning and **allows** sandbox execution to proceed instead of denying it. |
| **Medium** | **Permissive Default CORS When Auth Disabled** | [`deeptutor/api/main.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/api/main.py#L99-L105) | `allow_origin_regex=r"https?://.*"` + `allow_credentials=True` when `auth.enabled=false` exposes localhost APIs to malicious browser tabs via CSRF/cross-origin fetches. |
| **Medium** | **Raw Internal Exceptions Exposed on HTTP 500** | [`deeptutor/api/main.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/api/main.py#L430-L436) | Leaks internal exception class names, messages, and potentially paths/SQLite details to clients. |
| **Medium** | **DNS Rebinding TOCTOU in `web_fetch.py`** | [`deeptutor/tools/web_fetch.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/tools/web_fetch.py#L114-L160) | Validates `socket.getaddrinfo()` before issuing `httpx` request (which resolves DNS again); mitigated for static private IPs, vulnerable to fast-TTL DNS rebinding. |
| **Low-Med** | **`fastapi-guard` Blind Spots & WS Query Tokens** | [`security_guard.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/api/security_guard.py#L33-L91), [`auth.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/api/routers/auth.py#L597-L632) | Opt-in only; process-local rate limits (Redis disabled); skips request bodies, SSRF rules, and WebSockets; WS accepts `?token=` in URL query string. |
| **Compliance** | **AGPL-3.0 Dependency (`PyMuPDF`)** | `requirements/modules/parsing.txt`, `source_pages.py` | Optional/parsing dependency carries AGPL-3.0 licensing constraints if bundled into MIT or commercial distributions. |

---

## 5. Technical Debt, Monoliths & Scalability Bottlenecks

- **Oversized Monolithic Files**:
  - `deeptutor/services/session/sqlite_store.py` (**~4,960 lines**) — handles sessions, messages, turns, events, submissions, notebook entries, and assessment attempts in one class.
  - `web/features/chat/ChatStateAdapter.tsx` (**4,467 lines**) & `web/features/settings/store/SettingsStore.tsx` (**2,717 lines**) — monolithic React Context providers prone to re-render fan-out and maintenance friction.
  - `deeptutor/learning/service.py` (**~3,500 lines**) & `deeptutor/api/routers/knowledge.py` (**~3,500+ lines**, 87 endpoints).
- **Obsidian O(N) Full-Disk Scans**: `capabilities/obsidian/vault.py:47-52` reads every `.md` file from disk on every search/backlink/tag call — breaks down on large vaults (1,000–10,000+ notes).
- **Manual-Only Memory Consolidation**: Without scheduled or event-driven consolidation triggers (or decay), L2/L3 memory grows stale unless users remember to open `/memory` and trigger runs manually.
- **Non-Durable In-Process `EventBus`**: `deeptutor/events/event_bus.py` drops events on restart and cannot cross worker boundaries.

---

## 6. Testing Gaps & Unverified Areas

### 6.1 Identified Testing Gaps (Static Inspection)
- **End-to-End Cross-Surface SRS Loop**: Tests verify Mastery SRS, Practice SM-2, and Notes review independently, allowing the Practice → Mastery feedback break and Calendar mismatch to ship undetected.
- **Prerequisite DAG Progression**: Tests validate DAG cycle detection (`objective_relations.py`), but no test asserts prerequisite-ordered progression in `next_objective` (because it is unimplemented).
- **Security Negative Tests**: Fail-open `exec_override` and unauthenticated runner `/exec` represent missing fail-closed security regression tests.

### 6.2 Explicitly Unverified Areas (Out of Read-Only Scope)
- **Live Test Execution**: Per strict read-only rules, `pytest`, `vitest`, `playwright`, `node --test`, and `npm run build` were **not executed**; runtime pass/fail status is marked **Unverified**.
- **Runtime Performance & Memory Profiling**: Actual cold-start latency, SQLite lock contention under concurrent multi-worker load, and FAISS/CrossEncoder RAM footprint were **not measured**.
- **Deep Internals Outside Primary Scope**: Full line-by-line audit of all 16 IM partner channel webhook verifiers (`deeptutor/partners/channels/*`), MCP OAuth flows (`services/mcp/oauth.py`), and Remotion/Manim render pipelines were **not exhaustively audited**.
