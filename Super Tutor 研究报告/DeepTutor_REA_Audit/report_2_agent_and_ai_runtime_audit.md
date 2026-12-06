# Report 2 — Agent and AI Runtime Audit (HKUDS/DeepTutor)

> **Scope**: Phases B-A (AI Agent Architecture), B-B (AI Provider Architecture), B-H (Session & Data Architecture), B-I (Security & Permissions), plus Phase C implementation verification.  
> **REA Evidence Cited**: `ev_cd545b12...` / `ev_ef400620...` (`packages/chat-engine`), `ev_857591a3...` / `ev_d0e6923f...` (`apps/desktop`).

---

## 1. End-to-End Turn Execution Path (Verified Source Trace)

```mermaid
sequenceDiagram
    participant UI as Web UI (UnifiedTurnClient)
    participant WS as FastAPI /ws (unified_ws.py)
    participant App as TurnApplicationService
    participant Exec as TurnExecutor + ContextBuilder
    participant Orch as ChatOrchestrator + StreamBus
    participant Loop as AgentLoop / TS NativeSession
    participant LLM as LLMProvider / ChainClient
    participant DB as SQLiteSessionStore + Coordinator

    UI->>WS: StartTurnCommand (protocol v2.0)
    WS->>App: start_turn(payload) [ContextVar auth + workspace]
    App->>DB: reserve_submission + acquire turn lease (fencing_token)
    App->>Exec: TurnRuntimeManager._run_turn()
    Exec->>Exec: ContextBuilder.build() + (if Mastery card answer: immediate MasteryGradeTool)
    Exec->>Orch: TurnEngine.execute() -> ChatOrchestrator.handle()
    alt answer_by set
        Orch->>Loop: HandoffCapability (Partner / Subagent)
    else capability lookup
        Orch->>Loop: CapabilityRegistry[active_capability or "chat"]
    end
    alt DEEPTUTOR_CHAT_ENGINE == "typescript-native" & compatible
        Loop->>Loop: EngineClient.run_native() -> Node stdio NativeSession
        Loop->>LLM: Direct Node HTTP/SSE (chat-completions.ts) + EventCoalescer
    else python or typescript scheduler fallback
        Loop->>LLM: Python LLMProvider / ChainClient -> Provider API
    end
    Loop-->>Orch: StreamEvent (content / thinking / tool_call / tool_result)
    Orch-->>DB: TurnEventJournal -> turn_events + Redis/Memory Coordinator
    DB-->>WS: Replayable events (after_seq)
    WS-->>UI: Streaming WS frames
```

### 1.1 Three Chat Execution Runtimes (`DEEPTUTOR_CHAT_ENGINE`)
Controlled in [`deeptutor/agents/loop/pipeline.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/agents/loop/pipeline.py#L454-L493) and [`deeptutor/runtime/ts_engine/config.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/runtime/ts_engine/config.py#L11-L49):

| Mode | Loop Owner | LLM & Tool Execution | Admission / Fallback Rule |
| :--- | :--- | :--- | :--- |
| **`python`** *(default)* | Python `python_scheduler.py` driving `AgentLoopHost` ([`loop_host.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/agents/loop/loop_host.py#L26-L525)) | 100% Python | Always eligible. |
| **`typescript`** | Node `packages/chat-engine/src/core/run-loop.ts` over stdio JSON-lines (`v: 1`, 48 MiB frame cap, max 128 runs, 30s idle close) | Python RPC callbacks (`call_round`, `dispatch_tools`, `check_finish`) | Used when `typescript` selected or when `typescript-native` fails preflight. |
| **`typescript-native`** | Node `NativeSession` ([`session.ts`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/packages/chat-engine/src/native/session.ts#L26-L428)) | Direct Node HTTP/SSE (`chat-completions.ts`), `ThinkFilter`, `Conversation` budgeting, `EventCoalescer` (16ms / 8192 chars), and native tools (`workspace_*`, `read_skill`, `read_source`, `read_memory`, `partner_read`, `ask_user`, `reason`, `brainstorm`) | Preflighted **before any turn effects** (`_native_compatibility_reason()`). Rejects OAuth/SDK providers, Anthropic native, Responses API, KeyPool, Azure, custom proxy/CA, `disable_ssl_verify` — falling back cleanly to `python-effects`. |

- **REA Semantic Confirmation** (`ev_ef400620...`): Confirmed `packages/chat-engine` core files have **0 `child-process` relations** (never spawns sub-shells) and **15 boundary / 2,267 data-flow relations** routing only explicit ports (`event` restricted to 5 `StreamEventType`s, `checkpoint`, `legacy_tool`, `policy`, `after_tools`, `wait_for_reply`, `publish_*`) back across `NativeAdapter.invoke` ([`native_adapter.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/agents/loop/native_adapter.py#L24-L161)).

---

## 2. Dual Agent Loops, Extensions & Multi-Agent Collaboration

DeepTutor maintains **two separate agent loop architectures** (an important structural duplication):

1. **Loop Stack 1 — `AgenticLoopPipeline` + `AgentLoop` (`deeptutor/agents/loop/`)**:
   - Drives standard Chat, `MasteryLoopPipeline`, `DeepSolve`, `Reading`, `Watching`, `AskQuestions`, and `Visualize`.
   - Features bounded `explorationBudget` + `settlementBudget` + `emptyRecoveryBudget`, truncated/reasoning-budget recovery, finish-redirect guard, `ask_user` turn pausing (`waiting_input`), mid-turn `TurnInbox` steering, and **DSML text-tool-call fallback** (`dsml_tool_calls.py`, rescuing DeepSeek/local models emitting `<｜DSML｜invoke>` in plain text).
   - **Extension Protocol** ([`deeptutor/capabilities/protocol.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/capabilities/protocol.py#L46-L231)):
     - `LoopExtension` hooks: `system_block`, `runtime_snapshot`, `pre_loop` (e.g., `ExploreContextCapability` pre-briefing), `pre_loop_seed`, `augment_kwargs`, `rebinding_tools` (run serially before parallel tools), `on_user_pause`/`on_user_resume`, `finish_instruction`, `settlement_recovery`, `final_text_override`.
     - `KnowledgeCapability` (`exclusive_tools=True`): swaps default chat tools for `owned_tools` + `ask_user` + `coexisting_tools` (`ObsidianCapability`, `SubagentCapability`, `MarginNoteCapability`).
2. **Loop Stack 2 — `run_agentic_loop` ([`deeptutor/runtime/agentic/loop.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/runtime/agentic/loop.py#L178-L402))**:
   - Label-protocol driven (`THINK` / `TOOL` / `FINISH` via `labeled_step.py`).
   - Drives `ResearchPipeline` (rephrase → outline → dynamic subtopic block queue → report + citation manager), `QuestionPipeline` (explore → plan → per-question quiz + repair), and `PageIndex` reasoning.
3. **Specialized Multi-Agent Pipelines (`BaseAgent` subclasses)**:
   - `math_animator` (5 agents: `ConceptAnalysis` → `ConceptDesign` → `CodeGenerator` → `VisualReview` + `Summary`), `visualize` (3 agents), `video_lesson`, `notebook`, and `BookEngine` (5 authoring agents + 13 concurrent block generators).
4. **External Subagents & Partner Groups**:
   - **12 CLI/Subagent Backends** ([`deeptutor/services/subagent/registry.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/services/subagent/registry.py#L30-L46)): `claude_code`, `codex`, `grok`, `antigravity`, `kimi`, `opencode`, `mimo`, `hermes`, `hermes_remote`, `openclaw`, `deepseek_harness`, `acp`. Invoked via `SubagentCapability` (`consult_subagent` with cross-turn backend session IDs) or direct `HandoffCapability` (`answer_by`).
   - **Partner Groups** ([`partner_group.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/services/subagent/partner_group.py#L13-L118)): Multi-partner rooms with approval-gated peer invocations, shared JSONL `WhiteboardMemory`, and cascading cancellation.

---

## 3. Prompt-Caching Context Management & Streaming

### 3.1 Prefix-Cache-First Prompt Assembly (`LoopPromptAssembler`)
- [`deeptutor/agents/loop/prompt_blocks.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/agents/loop/prompt_blocks.py#L70-L384) cleanly separates:
  - **Byte-stable system prefix**: `general`, `runtime_context`, `runtime_policy`, `loop`, `tool_call_policy`, capability playbooks, `workspace_instructions`, `learner_profile`, `learning_journal`, `active_skills`.
  - **Append-only `[Runtime context: <name>]` user-role snapshots**: Volatile metadata (sidebar selection, personas, on-demand skill/source/notebook manifests). Only re-emitted on change; removals emit `retractedSnapshot()`.
  - **Stable tool schema ordering**: Sorts `tools[]` in the prior turn's admitted order (`pipeline.py:512-518`) and defers optional tools via `DeferredToolLoader` / `load_tools` to avoid invalidating KV caches.
  - **Anti-drift cross-turn compaction** ([`context_builder.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/services/session/context_builder.py#L693-L920)): Branch-aware `compressed_summary` + `summary_up_to_msg_id` watermark (discards summary if watermark is not an ancestor of `leaf_message_id`); re-summarizes from raw prefix transcript while under `_rebuild_source_budget`, only folding recursively beyond it.
  - **In-turn projection** ([`conversation.ts`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/packages/chat-engine/src/context/conversation.ts#L143-L232)): Reserves `floor(contextWindow * 0.9) - outputTokens - toolTokens`, deduplicates repeated `image_url` blocks, keeps retrieved tool images transient (max 2/batch), snips older `role: "tool"` bodies first (`SNIPPED`), and writes synthetic `[Tool result unavailable...]` checkpoints if a tool batch is interrupted.

### 3.2 Streaming, Coalescing, Cancellation & Partial-Response Safety
- **No Spliced Failover**: Once any output chunk has been observed (`observed == true`), failures set `partial_response=True` (`chat-completions.ts:248-257`, `failover.py:183-185`) so retries and provider failovers **never** stitch a second model's answer onto a partial stream.
- **Idle / Progress Guard**: `sse.ts:1-4,215` enforces 90s SSE idle / 300s progress timeout (`ProviderProgressPause` → non-retryable `LLMOperationPaused`).
- **Cancellation**: `cancel_turn_and_wait` cancels the orchestrator task and sends `{"kind": "cancel", "runId": ...}` to Node `AbortController` (`stdio.ts:38-43`), releasing DB lease ownership before sending `command_ack`.

---

## 4. AI Provider Architecture (Phase B-B)

### 4.1 Abstraction & Concrete Providers
- **Metadata Registry**: `ProviderSpec` ([`provider_registry.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/services/provider_registry.py#L18-L160)) centralizes `backend`, `env_key`, `default_api_base`, `is_oauth`, `is_gateway`, `is_local`, `thinking_style`, `reasoning_model_patterns`, and `supports_prompt_caching`.
- **8 Concrete `LLMProvider` Implementations** ([`provider_factory.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/services/llm/provider_factory.py#L71-L172)):
  1. `OpenAICompatProvider`: Both Chat Completions and Responses API (`openai_responses/`), KeyPool rotation, prompt cache breakpoints.
  2. `AnthropicProvider`: Native `AsyncAnthropic` Messages API; converts mid-conversation `system` turns to `[System note]` user blocks to protect cache prefix.
  3. `AzureOpenAIProvider`: `AsyncAzureOpenAI`.
  4. `OpenAICodexProvider`: Direct HTTPX SSE to `https://chatgpt.com/backend-api/codex/responses` using `CodexOAuthService` (`reasoning.encrypted_content`, `prompt_cache_key`, 401 refresh).
  5. `ClaudeCodeProvider`: Pools up to 4 `ClaudeSDKClient` sessions; disables Claude built-in tools/hooks/`CLAUDE.md` and bridges DeepTutor tools over an in-process SDK MCP server (`sdk_bridge.py`).
  6. `CodeBuddyProvider` / `CodeBuddyHTTPProvider`.
  7. `GitHubCopilotProvider`: Exchanges owner OAuth token for short-lived API key.
  8. `TypeScriptProvider`: Delegates plain text-only service calls to Node `chat-engine`.

### 4.2 Auth, Reasoning Parameters, Retries & Multi-Provider Failover
- **Codex OAuth PKCE** ([`deeptutor/services/codex_auth/oauth.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/services/codex_auth/oauth.py#L47-L267), [`storage.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/services/codex_auth/storage.py#L116-L160)): S256 PKCE, constant-time `secrets.compare_digest` state check, loopback-only (`127.0.0.1`/`::1`) callback server on ports `(1455, 1457)`, `0o700`/`0o600` owner-secret storage with symlink/reparse guards, file locking, atomic `mkstemp` + `fsync` + `os.replace`, and auto-refreshing Codex model catalog (300s fresh / 86400s stale).
- **Model Catalog Secret Redaction** ([`model_catalog.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/services/config/model_catalog.py#L37-L134)): Masks all secret keys and `extra_headers` to `"***"` on read and restores masked entries on save.
- **Reasoning Translation** ([`reasoning_params.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/services/llm/reasoning_params.py)): Translates unified reasoning controls into provider dialects (`thinking: {type}` for DeepSeek/Zhipu/Moonshot/Volcengine, `enable_thinking` for DashScope/Qwen3, `reasoning_split` + adaptive effort for MiniMax, family-specific `"none"` vs `"minimal"` off-sentinels for Gemini) plus `<think>` tag stripping in both Python and TS.
- **Resilience & Traffic Control**:
  - **KeyPool** ([`keypool.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/services/keypool.py#L9-L61)): Thread-safe round-robin; 2 consecutive HTTP 429s cool a key for 60s.
  - **Failover Chain** ([`failover.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/services/llm/failover.py#L37-L186)): Primary + up to 4 fallbacks; `ProviderHealthRegistry` keyed by `(owner_id, profile_id, model_id)` uses cooldown ladder `(60s, 300s, 900s)`, permanent disable on auth/model-missing, strips foreign `_provider_response_state` on switch.
  - **Unused dependency**: `tenacity>=8.0.0` is declared in `pyproject.toml:29` and `core.json:202` with **0 imports** across `deeptutor/`; retries are hand-rolled (`(1, 2, 4)`s in Python; `[500, 1500]`ms + HTTP 400 feature downgrade in TS).
  - **Provider-Agnostic Core**: `ChatOrchestrator`, `AgentLoop`, `runLoop`, `LoopPromptAssembler`, `ContextBuilder`, `ToolDispatcher`, `StreamBus`, `TurnEventJournal`, `ProviderHealthRegistry`, `TrafficController`, `KeyPool`, `LLMProvider` ABC.

---

## 5. Session & Data Architecture (Phase B-H)

- **Primary Persistence — Multi-DB SQLite WAL**:
  - **Chat & Turns** ([`sqlite_store.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/services/session/sqlite_store.py#L249-L481)): Per-workspace `chat_history.db` (`WAL`, `0o700`/`0o600`, file-locked idempotent `PRAGMA table_info` migrations). Key tables: `sessions` (with `compressed_summary`, `summary_up_to_msg_id`), `messages` (edit-branching tree via `parent_message_id`), `turns` (`owner_id`, `fencing_token`, `state_version`, `failure_code`), `turn_submissions` (idempotent + `superseded_by`), `turn_events` (`UNIQUE(turn_id, seq)` replay log), plus `notebook_entries`, `assessment_attempts`, `practice_*`, `reading_quiz_*`.
  - **10+ Domain SQLite DBs**: `learning/storage.py` (`mastery.db`), `reading/{store,catalog_store}.py`, `calendar/store.py`, `cron/repository.py`, `llm/usage_ledger.py`, `storage/file_library.py`, `task_board.py`, `web_source/repository.py`, `workspace/catalog.py`, `marginnote4/store.py`, `multi_user/session_handoff.py` (`WAL` + `synchronous=FULL`).
  - **Optional PocketBase**: `PocketBaseSessionStore` exists but is **single-user only** (`multi_user/__init__.py:13`).
- **Multi-Worker Coordination & Recovery**:
  - [`RedisCoordinator`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/runtime/coordination/redis.py#L185-L559) (or in-process `MemoryCoordinator`) uses atomic Lua scripts for fenced turn leases (`fencing_token` + ZSET expiry), sequenced Redis Streams event publishing, command dedup, and background leader election.
  - [`TurnRecoveryService`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/runtime/coordination/recovery.py#L16-L112) detects expired leases/dead owners, flushes remaining events to SQLite, and CAS-transitions stuck turns to `failed` (`failure_code="worker_lost"`, `retryable=True`).
- **Multi-User Isolation & Handoff**:
  - `ContextVar`-scoped `CurrentUser` + `workspace_context` (`async def require_auth` preserves ContextVar across request task). Per-user data dirs (`data/users/<uid>/`), system secrets isolated in `data/system/user-secrets/<owner_id>/`, per-user grants (`tool_access.py`: MCP & CLI apps deny-by-default for non-admins).
  - Cross-origin handoff ([`session_handoff.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/multi_user/session_handoff.py#L183-L462)) uses SQLite + JWE (`dir`/`A256GCM`) + one-time tickets + DB rate limits.
  - **Limitation**: Global [`EventBus`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/events/event_bus.py#L61-L209) is an in-process non-durable `asyncio.Queue` with only 3 event types.

---

## 6. Security & Permissions (Phase B-I)

### 6.1 Verified Security Strengths
1. **Private Arg Stripping**: Both TS (`dispatcher.ts:59-61`) and Python (`native_adapter.py:139`, `tool_dispatch.py:571-596`) strip `_`-prefixed tool args so LLM output cannot spoof `_workspace_dir` or `_vault_path`.
2. **File Containment**: TS `workspace.ts` rejects absolute paths, drive letters, NUL bytes, `..`, `.deeptutor`, and symlinks; `read-memory.ts` uses `O_NOFOLLOW` + 2 MiB cap; `read-source.ts` has zero FS access; Node worker inherits stripped env (`PATH`/`SYSTEMROOT`/`WINDIR` only) and receives credentials solely over stdin pipe.
3. **SSRF Protection**: [`web_fetch.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/tools/web_fetch.py#L114-L160) blocks private/loopback/link-local/reserved IPs on both literals and resolved DNS (fail-closed) before and after redirects (max 5, 4 MiB cap); TS `http.ts:29-53` blocks all 3xx redirects so bearer tokens cannot leak.
4. **Electron Hardening** (REA-verified): `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`, `webSecurity: true`, strict `trustedShell(event)` IPC sender verification, same-origin navigation lock, signed runtime bundles.

### 6.2 Verified Security Gaps (High Confidence — Direct Source Verification)
| Severity | Finding | Exact Source Location | Impact |
| :--- | :--- | :--- | :--- |
| **High** | **Unauthenticated Sandbox Runner HTTP `/exec`** | [`deeptutor/services/sandbox/runner/server.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/services/sandbox/runner/server.py#L325-L363) | Binds `0.0.0.0:$RUNNER_PORT` with zero shared-secret/header auth; relies solely on Docker network isolation (`Dockerfile.runner:12` even documents `-p 8900:8900`, which would expose unauthenticated RCE on host). |
| **High** | **Fail-Open Per-User Exec Policy Backstop** | [`deeptutor/services/sandbox/service.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/services/sandbox/service.py#L117-L123) | `SandboxService.run()` catches `Exception` around `exec_override()` and logs `"continuing"` instead of denying execution. |
| **Medium** | **Permissive Default CORS When Auth Disabled** | [`deeptutor/api/main.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/api/main.py#L99-L105) | Sets `allow_origin_regex=r"https?://.*"` with `allow_credentials=True` whenever `auth.enabled=false` (local browser sites could make credentialed cross-origin requests to localhost DeepTutor). |
| **Medium** | **Raw Exception Leakage in 500 Boundary** | [`deeptutor/api/main.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/api/main.py#L430-L436) | `json_error_boundary` returns `f"{type(exc).__name__}: {exc}"` directly to clients. |
| **Low-Med** | **Optional `fastapi-guard` Gaps & WS Query Tokens** | [`security_guard.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/api/security_guard.py#L33-L91), [`auth.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/api/routers/auth.py#L597-L632) | `fastapi-guard` is opt-in, process-local (Redis disabled), skips bodies/SSRF/WebSockets; WS accepts `?token=` query params (proxy log exposure risk). |

---

## 7. Phase C Implementation Verification Summary

| Capability | Defined & Wired? | Storage | UI Wired? | Tests Present? | Duplication / Dead / Gap |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Unified WS Turn Runtime + Recovery | Yes (`app/service.py`, `unified_ws.py`, `recovery.py`) | SQLite WAL + Memory/Redis Coordinator | Yes (`UnifiedTurnClient.ts`) | Yes | PocketBase store is single-user legacy alternative |
| Dual Chat Engines (`python` / `ts` / `ts-native`) | Yes (`agents/loop/`, `packages/chat-engine/`) | SQLite `messages.metadata_json` | Yes | Yes (incl. 7 TS suites) | Intentional duplication between `python_scheduler.py` & TS `run-loop.ts`, plus `context_builder.py` & TS `conversation.ts`/`history.ts` |
| Labeled Agentic Loop (`runtime/agentic/loop.py`) | Yes (`ResearchPipeline`, `QuestionPipeline`, `PageIndex`) | Session artifacts | Yes | Yes | Second independent agent loop stack alongside `agents/loop/` |
| Provider Layer + KeyPool + Failover | Yes (`provider_factory.py`, `failover.py`, `chain_client.py`) | `model_catalog.json`, `usage_ledger` DB | Yes (`FallbackChainEditor.tsx`) | Yes (~18 files) | `tenacity` declared in deps with **0 imports**; dual LRU pools (`_provider_pool` & `_agentic_client_pool`) |
| Codex OAuth PKCE | Yes (`services/codex_auth/`) | `data/system/user-secrets/...` | Yes (`CodexOAuthCard.tsx`) | Yes (5+ files) | Fully hardened |
| 3-Tier Sandbox (`Runner`/`Bwrap`/`Subprocess`) | Yes (`services/sandbox/`) | Ephemeral workdir | Policy-gated | Yes | Fail-open `exec_override()` catch; unauthenticated runner HTTP |
