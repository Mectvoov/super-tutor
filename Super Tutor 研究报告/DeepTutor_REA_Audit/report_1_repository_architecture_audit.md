# Report 1 — Repository Architecture Audit (HKUDS/DeepTutor)

> **Audit Target**: `/Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor`  
> **Verified Baseline**: Version `1.7.5` ([`deeptutor/__version__.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/__version__.py#L9)), branch `main`, commit `a3bbcc70b34bd19d603fd1c702cc40c5936105a7` (`chore: reconcile cherry-picked main CI commits into dev`), clean working tree.  
> **License**: Apache License 2.0 ([`LICENSE`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/LICENSE#L1-L202), [`pyproject.toml`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/pyproject.toml#L18)).  
> **Audit Boundary**: Strictly read-only static & REA inspection. No code modified, no dependencies installed, no tests or scripts executed, no live credentials read.

---

## 1. REA Tool Verification & Audit Methodology

### 1.1 Verified REA Capabilities (Observation — High Confidence)
- **Live MCP Server**: Verified via `rea:binary_session({"detail": "summary"})`. Running `rea-agents` **v7.0.0** (`274` MCP tools, `217` CLI commands, skill `reverse-engineer-anything` v63).
- **Available Providers on Host**: `native-macos`, `rea-artifact-graph`, `rea-dotnet-static`, plus REA's built-in static & semantic JavaScript/TypeScript/Electron application analyzer (`analyze_javascript_application`, `inspect_analysis_view`). Native binary decompilers (`ghidra`, `hopper`, `ida`, `kuna`) are unconfigured, which has zero impact because DeepTutor is a full source repository with no opaque native binaries.
- **Explicit Scope Boundary from REA Skill** ([`SKILL.md`](file:///Users/mectvoov/.gemini/config/skills/reverse-engineer-anything/SKILL.md#L11-L15)): REA is designed for shipped artifacts, Electron/JavaScript graphs, and runtime observations; for complete source repositories (specifically DeepTutor's Python backend), REA directs combining REA's Evidence/Unknown discipline with standard read-only source inspection tools.

### 1.2 Direct REA Executions Performed
| Target | REA Operation & Scope | Evidence ID(s) | Key Verified Facts |
| :--- | :--- | :--- | :--- |
| `apps/desktop` (Electron Shell) | `analyze_javascript_application` (full inventory `structure-only` + `complete` semantic analysis on `src/{main.mjs,preload.cjs,supervisor.mjs,runtime.mjs,renderer.js}`) + `inspect_analysis_view(javascript-fact-groups, ipc-channel)` | `ev_857591a3de0a1f02be4a63a8b8f540e13cf771f00d6f4b67dacfd7c4bff7194e`, `ev_71eadccf36ffa6c23d861237ff8a7c42e911b55b648c1e133ff8d011bbdfc8db`, `ev_d0e6923fc2179d0e25531e544b35b2618d9f568c7cd3260f92df98baf6c9f3a6` | 57 parsed JS files (36,165 AST nodes, 0 parse failures); 2 `BrowserWindow`s; 1 `contextBridge` API with 7 exposed members; 5 literal IPC channels (`desktop:logs`, `desktop:popupMenu`, `desktop:restart`, `desktop:status`, `desktop:status-sync`) + 1 dynamic `handle`; 2 sender-validation observations; 8 `child-process` relations; 4,445 data-flow & 676 call-flow relations. |
| `packages/chat-engine` (TS Agent Runtime) | `analyze_javascript_application` (full inventory `structure-only` + `complete` semantic analysis on `src/{core/run-loop.ts,native/session.ts,providers/chat-completions.ts,tools/dispatcher.ts,transport/stdio.ts}`) | `ev_cd545b12d2fb20938b32624c58139846e5035cf478e0811c5fb54071e45a8b29`, `ev_ef400620f33c411676ad38763f836107cbf2e09a2b699bbc7ff30436785c4a35` | 31 parsed TS files (28,630 AST nodes, 0 parse failures); 2,267 data-flow, 385 object-flow, 124 call-flow, 109 promise-ownership, 15 boundary relations; **0 `child-process` spawns** (confirms `@deeptutor/chat-engine` is a pure in-process stdio worker). |

All Python backend and Next.js conclusions below were cross-verified directly against local source files, following imports, registrations, callers, schemas, and tests. Throughout all 7 reports, **Observations (Source Facts)**, **Inferences**, **Recommendations**, and **Unverified Areas** are explicitly separated.

---

## 2. Repository Structure & Top-Level Architecture

DeepTutor v1.7.5 is a **polyglot monorepo** comprising four primary runtime surfaces (Python FastAPI backend + CLI, Next.js 16 frontend, experimental Node 22 TypeScript chat engine, and Electron 45 desktop wrapper) plus a least-privileged Docker sandbox runner sidecar.

```mermaid
flowchart TD
    subgraph Clients["Client Surfaces"]
        Desktop["apps/desktop (Electron 45 Shell)<br/>preload.cjs + WebContentsView"]
        Web["web/ (Next.js 16 + React 19)<br/>App Router + Proxy"]
        CLI["deeptutor_cli/ (Typer CLI)"]
        Partners["16 IM Channels<br/>(Telegram, Slack, Discord, Feishu, Matrix...)"]
    end

    subgraph Backend["Python Backend (deeptutor/)"]
        API["deeptutor/api/ (FastAPI)<br/>50 Routers via 25 Module Manifests"]
        App["deeptutor/app/<br/>ApplicationContainer + TurnApplicationService"]
        Runtime["deeptutor/runtime/<br/>ChatOrchestrator + TurnEngine + StreamBus"]
        Coord["Coordination Layer<br/>MemoryCoordinator / RedisCoordinator"]
        Caps["deeptutor/capabilities/ & agents/<br/>Chat, Mastery, Solve, Research, Reading, Book, Obsidian"]
        Domain["Domain Services<br/>learning/, services/{llm,memory,rag,parsing,practice,calendar,sandbox}"]
    end

    subgraph Sidecars["Subprocesses & Optional Sidecars"]
        TSEngine["packages/chat-engine (Node >=22)<br/>Stdio JSON-lines Worker"]
        Runner["Dockerfile.runner (:8900)<br/>Stdlib Python Sandbox HTTP Server"]
        Redis["Redis 7.4 (Multi-worker)"]
        PB["PocketBase (:8090, Optional Single-User)"]
    end

    subgraph Storage["Local Persistence"]
        SQLite["SQLite WAL DBs<br/>chat_history.db, mastery.db, reading, calendar, task_board"]
        Files["File Stores<br/>Memory L1-L3 MD/JSONL, Co-Writer JSON, Settings JSON"]
        Vector["RAG Versioned Stores<br/>FAISS + BM25s / LightRAG / GraphRAG / PageIndex"]
    end

    Desktop -->|"forks supervisor.mjs"| Web
    Desktop -->|"spawns deeptutor serve"| API
    Web -->|"HTTP/SSE + WS /ws"| API
    CLI --> App
    Partners --> App
    API --> App
    App --> Runtime
    App --> Coord
    Coord -.-> Redis
    Runtime --> Caps
    Caps --> Domain
    Caps -.->|"stdio IPC (ts-native)"| TSEngine
    Domain -.->|"POST /exec"| Runner
    Domain --> SQLite
    Domain --> Files
    Domain --> Vector
    App -.-> PB
```

### 2.1 Top-Level Directory Inventory (Observation — High Confidence)
| Path | Language / Runtime | Role & Scale |
| :--- | :--- | :--- |
| [`deeptutor/`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor) | Python `>=3.11,<3.15` | Core backend package: 27 subpackages (`agents`, `api`, `app`, `book`, `capabilities`, `co_writer`, `config`, `core`, `events`, `i18n`, `knowledge`, `learning`, `logging`, `modules`, `multi_user`, `notes`, `partners`, `plugins`, `reading`, `runtime`, `services` [60 subdirs], `skills`, `textbook_struct`, `tools` [32 files], `utils`, `video_learning`, `visualizers`). |
| [`deeptutor_cli/`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor_cli) | Python (Typer + Rich) | 24 `.py` modules; entrypoint `deeptutor = "deeptutor_cli.main:main"` ([`pyproject.toml`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/pyproject.toml#L51)). |
| [`deeptutor_web/`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor_web/__init__.py) | Python packaging shim | Empty placeholder in source checkout; release wheels bundle Next.js standalone build here. |
| [`web/`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/web) | TypeScript / Next.js 16.4.5 / React 19 | Full SPA/SSR web workspace (`app/`, `components/`, `context/`, `contracts/`, `features/`, `hooks/`, `i18n/`, `lib/`, `locales/`, `shared/`, `tests/` [513 test files], `vendor/thinking-orbs/`). |
| [`packages/chat-engine/`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/packages/chat-engine) | TypeScript / Node `>=22` (0 prod deps) | `@deeptutor/chat-engine` v0.1.0; experimental native agent loop & OpenAI-compat SSE client running over stdio IPC (24 src files, 7 test files). |
| [`apps/desktop/`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/apps/desktop) | JS (ESM/CJS) / Electron 45.1.0 | `open-deeptutor` native macOS/Windows/Linux wrapper with signed runtime bundle updater (`assets/runtime-public.pem`), process supervisor, and sandboxed `WebContentsView` (17 src files, 17 tests). |
| [`plugins/`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/plugins) | Markdown Skill Pack | Agent-skill pack (`deeptutor-cli`, `deeptutor-knowledge-bases`, `deeptutor-setup`) indexed by `.agents/plugins/marketplace.json`. |
| [`packaging/deeptutor-cli/`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/packaging/deeptutor-cli/pyproject.toml) | Python packaging | Metadata-only compatibility wheel aliasing core `deeptutor`. |
| [`requirements/`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/requirements) | Pip specs | 13 profile files (`core.txt`, `server.txt`, `full.txt`, etc.) + 25 manifest-generated `requirements/modules/*.txt`. |
| [`scripts/`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/scripts) | Python / Node / Shell | 24 build, contract-export, architecture-check, hygiene, and launch scripts. |
| [`tests/`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/tests) + `deeptutor/learning/tests/` | Pytest | **1,118** Python test files under `tests/` + **34** under `deeptutor/learning/tests/`. |

---

## 3. Modular Plugin & Packaging Architecture (`deeptutor/modules/`)

One of DeepTutor's strongest engineering patterns is its **25-manifest declarative module system** under `deeptutor/modules/manifests/*.json` (`core`, `server`, `web`, `knowledge`, `mastery`, `memory`, `questions`, `solve`, `books`, `reading`, `research`, `co-writer`, `notebook`, `calendar`, `partners`, `providers`, `parsing`, `parser-{docling,liteparse,markitdown,pymupdf4llm}`, `audio-overview`, `video-lesson`, `visualize`, `renderer-manim`).

- **Manifest Catalog & Validation** ([`deeptutor/modules/catalog.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/modules/catalog.py#L24-L264)):
  - Validates `schema_version == 1`, non-cyclic `requires` DAG, disjoint ownership across `capabilities`, `loops`, `tools`, and `paths`, and route `auth` policy in `{"public", "authenticated", "learning", "admin"}`.
  - Distinguishes `source_checkout()` (all modules report installed; only enable/disable toggled in `<data_root>/system/modules.json`) from wheel installs (checks `importlib.metadata.distribution` with **exact `== __version__` pin**, lines 145–146).
  - Computes `ready` status by checking both Python `requirements` and system `executables` (e.g., `ffmpeg`/`latex` for `renderer-manim`, `node`/`npm` for `video-lesson`) topologically.
- **Transactional Wheel Lifecycle** ([`deeptutor/modules/lifecycle.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/modules/lifecycle.py#L35-L252)):
  - Acquires cross-platform OS file locks (`fcntl.flock` / `LockFileEx`) via `environment_lease()`.
  - Runs `pip install --dry-run --report plan.json`, rejects any version replacement of already-installed dependencies (L199–210), pre-builds hashed wheels, installs `--no-deps --no-index`, and rolls back newly added distributions on failure.
- **Single-Manifest Multi-Surface Wiring**:
  1. **Wheel slicing**: [`build_support.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/build_support.py#L36-L49) (`CoreBuildPy`) strips non-`core` paths out of the base wheel; [`build_metadata.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/build_metadata.py#L25-L65) expands dynamic optional dependencies.
  2. **FastAPI mounting**: [`deeptutor/api/module_routes.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/api/module_routes.py#L9-L42) mounts enabled routers in manifest `order` with auth dependencies and strips disabled `http_paths`.
  3. **Background services**: [`deeptutor/modules/services.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/modules/services.py#L9-L26) wires `start`/`stop` callbacks (`cron`, `github_sync`, `web_source_sync`, `partners`) into `BackgroundLeaderSupervisor`.
  4. **CLI & Plugins**: [`deeptutor_cli/main.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor_cli/main.py#L61-L68) mounts enabled Typer subgroups; [`deeptutor/plugins/entry_points.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/plugins/entry_points.py#L27-L80) gates official plugin entry points on `module_enabled()`.

---

## 4. Application Entry Points & API Surface

### 4.1 Backend Entry Points & Lifespan
- **FastAPI App** ([`deeptutor/api/main.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/api/main.py#L108-L557)):
  - `lifespan` initializes `ApplicationContainer`, runs startup migrations (legacy chat, workspace prefs, book sessions, v1 memory, `reconcile_linked_assessments`), launches `EventBus` and `BackgroundLeaderSupervisor` (+ `CodexCatalogRefreshScheduler`), and pings PocketBase.
  - Middleware chain (inner → outer): `WorkspaceActivityMiddleware` → `json_error_boundary` → optional `fastapi-guard` → `selective_access_log` → `CORSMiddleware`.
  - Lazy router loading ([`router_loader.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/api/router_loader.py#L26-L129)): In `typescript-native` mode, defers router imports via precomputed [`router_index.json`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/api/router_index.json), expanding on first request or `app.openapi()`.
- **Programmatic SDK** ([`deeptutor/app/facade.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/app/facade.py#L57-L289)): `DeepTutorApp` wraps `TurnApplicationService` (`start_turn`, `stream_turn`, `cancel_turn`, `submit_user_reply`, `regenerate_last_turn`).
- **CLI** ([`deeptutor_cli/main.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor_cli/main.py)): Commands `run`, `start`, `stop`, `serve`, `doctor`, `init`, `module`, plus subgroups `chat`, `skill`, `plugin`, `config`, `session`, `provider`, `workspace`, and module-registered `book`, `kb`, `memory`, `notebook`, `partner`.

### 4.2 API Surface Summary (50 Router Files in `deeptutor/api/routers/`)
- **HTTP REST**: ~575+ endpoints across 48 HTTP routers. Largest routers: `knowledge.py` (87), `settings.py` (84), `partners.py` (52), `reading.py` (51), `book.py` (41), `mastery_path.py` (35), `auth.py` (31), `co_writer.py` (28), `memory.py` (27), `video_learning.py` (26), `workspace.py` (24), `partner_groups.py` (21), `sessions.py` (20), `multi_user.py` (19).
- **WebSockets (8 endpoints)**:
  - `/ws` ([`unified_ws.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/api/routers/unified_ws.py#L44)): Unified bidirectional chat/turn protocol (v2.0).
  - `/ws/questions/judge` ([`quiz_judge.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/api/routers/quiz_judge.py)): Streaming multimodal AI quiz grader.
  - `/ws/mastery-paths` (`mastery_path.py`), `/ws/books` (`book.py`), `/ws/knowledge-bases/{kb_name}/progress` (`knowledge.py`), `/ws/questions/{mimic,generate}` (`question.py`), `/ws/partners/{partner_id}` (`partners.py`), `/ws/partner-groups/{group_id}` (`partner_groups.py`).
- **SSE & Streaming HTTP**: Used for auxiliary live updates (`memory`, `knowledge`, `co_writer`, `notebook`, `task_board`, `calendar`, `settings`, `partners`), NDJSON (`subagents.py:283`), and media/audio streaming (`voice.py:48`, `video_learning.py:559`).
- **Anomaly**: `deeptutor/api/routers/question.py:router` is mounted at `/api/question` by `questions.json` yet registers **0 HTTP routes** (only `ws_router` has routes).
- **Typed Frontend Contracts**: [`scripts/export_frontend_contracts.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/scripts/export_frontend_contracts.py) + [`deeptutor/api/contracts/export.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/api/contracts/export.py#L62-L91) export deterministic `openapi.json` (asserting unique `operationId`s) and `turn-protocol.json`; [`web/scripts/generate-contracts.mjs`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/web/scripts/generate-contracts.mjs#L15-L89) generates immutable TypeScript types (`web/contracts/generated/{api,turn-protocol}.ts`) enforced by CI (`npm run contracts:check`).

### 4.3 Electron Desktop Wrapper (`apps/desktop/src/`) — Verified by REA & Source
- [`main.mjs`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/apps/desktop/src/main.mjs) creates a sandboxed shell `BrowserWindow` (`contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`, `webSecurity: true`), verifies signed runtime updates via `assets/runtime-public.pem` with atomic `transaction.json` rollback (`recoverInterruptedUpgrade`, L681–692), forks [`supervisor.mjs`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/apps/desktop/src/supervisor.mjs) → [`runtime.mjs`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/apps/desktop/src/runtime.mjs) (`SourceRuntime`) to spawn FastAPI (`:18801+`) and Next.js (`:18802+`), and mounts the web app inside a hidden `WebContentsView` (`partition: 'persist:deeptutor'`) once `/chat` loads.
- All 5 literal IPC channels (`desktop:status-sync`, `desktop:status`, `desktop:restart`, `desktop:logs`, `desktop:popupMenu`) verified by REA (`ev_71eadccf...`) are gated by `trustedShell(event)` (`main.mjs:630-633`).

---

## 5. UI & Interaction Architecture (`web/`)

### 5.1 Next.js 16 App Router & Proxy Architecture
- **Proxy** ([`web/proxy.ts`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/web/proxy.ts), [`web/lib/proxy-policy.ts`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/web/lib/proxy-policy.ts)): Rewrites `/auth/callback` → `/api/auth/openai-codex/callback`, proxies `/api/*`, `/ws*`, `/files/*` to `DEEPTUTOR_API_BASE_URL`, bypasses proxy for multipart KB uploads (handled by streaming Next.js Route Handlers), enforces `dt_token` JWT gate when auth is enabled, and returns 404 for retired `/partners/groups`.
- **Route Groups**:
  - `(workspace)`: `/chat/[[sessionId]]`, `/co-writer/[[docId]]` (BlockNote 0.56.0), `/calendar`, `/kanban`, `/whisper`, `/learning/{,new,practice,books/**,mastery/**,reading/**,watching/**}`, `/partners/**`.
  - `(utility)`: `/agents`, `/knowledge-bases/[[kbName]]`, `/memory/{,l1,l2/[surface],l3/[slot],graph,resolve}`, `/notebooks/[[notebookId]]`, `/personalization`, `/profile`, `/session-handoff`, `/settings/progress` *(misplaced outside `(settings)`)*, `/space/{,chat-history,cli-apps,journal,mcp,personas,questions,skills}`, `/avatar-preview` *(temporary dev harness left in production builds)*.
  - `(settings)`: `/settings/[section]` across 6 groups / 26 sections ([`settings-pages.ts`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/web/features/settings/navigation/settings-pages.ts#L12-L31)).
  - `(auth)` (`/login`, `/register`), `(admin)` (`/admin/users`), standalone `/handoff`.

### 5.2 State Management & Component Boundaries
- **Zero external state libraries** (no Redux/Zustand/TanStack Query):
  - **Context + `useReducer` monoliths**: `ChatStateAdapterProvider` ([`ChatStateAdapter.tsx`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/web/features/chat/ChatStateAdapter.tsx), **4,467 lines**) and `SettingsProvider` ([`SettingsStore.tsx`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/web/features/settings/store/SettingsStore.tsx), **2,717 lines**), alongside `AppShellContext` (14 locales), `ReadingProvider` (hot scroll viewport kept in module cell to avoid PDF re-renders), and `CapabilityAccessContext`.
  - **External stores via `useSyncExternalStore`** (19 modules): `calendar-store.ts`, `task-board-store.ts`, `useRuntimeStatus.ts`, `session-unread.ts`, `useChatWorkspaces.ts`, `usePartnerRoster.ts`, etc.
- **Architectural Enforcement**:
  - Backend: [`.importlinter`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/.importlinter) + [`scripts/check_architecture.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/scripts/check_architecture.py) (Tarjan SCC forbids cross-layer cycles across `core` / `domain_runtime` / `application` / `adapter`).
  - Frontend: `.dependency-cruiser.cjs` (6 error rules: no cycles, `contracts/` leaves, `shared/`/`lib/`/`features/*/model|store|transport` cannot import UI) + [`web/tests/architecture-contracts.test.ts`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/web/tests/architecture-contracts.test.ts) (restricts `localStorage` and raw `fetch`).

---

## 6. Build, Deployment, Dependencies, Licensing & Test Architecture

- **Containers**:
  - [`Dockerfile`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/Dockerfile) (623 lines, multi-stage Node 22.23.4 + Python 3.11 + LibreOffice + FFmpeg + Supervisord dropping to UID 1000).
  - [`Dockerfile.runner`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/Dockerfile.runner) (109 lines, least-privileged sandbox sidecar on `:8900`, stdlib Python + office/data libs + Node without npm).
  - [`compose.yaml`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/compose.yaml) (rootless Podman Compose: Redis 7.4 + optional PocketBase + DeepTutor, loopback-only binds, read-only rootfs).
- **Licensing & Third-Party Notices** ([`LICENSE`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/LICENSE), [`THIRD_PARTY_NOTICES.md`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/THIRD_PARTY_NOTICES.md)):
  - Core project: **Apache-2.0** (HKU Data Intelligence Lab). Compatible with Super Tutor's **MIT** license for conceptual reuse and clean-room reimplementation; direct code copying from Apache-2.0 into an MIT repo requires retaining Apache-2.0 notices/license headers and patent clauses (see Report 5).
  - Documented MIT inspirations/vendoring: `SuperJJ007/CSSwitch` (Codex OAuth concepts), `NousResearch/hermes-agent` (Feishu/WeCom QR flows), `thinking-orbs` (vendored in `web/vendor/thinking-orbs/`).
  - *Note*: Optional Python extras pull heavy dependencies (e.g., `PyMuPDF` [AGPL-3.0 unless commercial license!], `manim` [MIT], `docling` [MIT], `lightrag-hku` [MIT], `faiss-cpu` [MIT]). **PyMuPDF's AGPL-3.0 license is a critical compliance caution if ever bundled.**
- **Test & CI Maturity** (Static count verified; runtime execution intentionally skipped per read-only rule):
  - **1,689 test files** across 4 suites: 1,118 Python (`tests/`) + 34 Learning (`deeptutor/learning/tests/`) + 513 Web (Node + Vitest + Playwright 6 projects) + 17 Desktop (`node:test`) + 7 Chat Engine (`node:test`).
  - **11 GitHub Actions workflows** covering multi-worker E2E, wheel lifecycle, memory evaluation, route JS bundle budgets (`route_budgets.mjs`), i18n parity (`en`/`zh`), router-index freshness, and Codex catalog checks.
