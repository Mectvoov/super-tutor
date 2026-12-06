# Report 7 — Super Tutor Architecture Proposal

> **Foundation**: Built directly on Super Tutor's verified Phase A codebase ([`super-tutor-plugin/`](file:///Users/mectvoov/Desktop/me/obsidian/ST/super-tutor-plugin), MIT, Claudian `2.3.52` fork with 7 native TS AI providers, `.super-tutor/` storage, and `11,500+` tests) and target Vault constraints ([`VAULT_KNOWLEDGE_ANALYSIS.md`](file:///Users/mectvoov/Desktop/me/obsidian/ST/Super%20Tutor%20%E7%A9%B6%E6%8A%A5%E5%91%8A/VAULT_KNOWLEDGE_ANALYSIS.md)).

---

## 1. Phase E — Comparative Architecture: DeepTutor vs. Super Tutor

| Dimension | DeepTutor v1.7.5 (Observed) | Intended Super Tutor (Obsidian-Native) | Key Opportunity for Super Tutor |
| :--- | :--- | :--- | :--- |
| **1. Agent Runtime** | Dual Python loops (`agents/loop/` + `runtime/agentic/loop.py`) + optional Node stdio `@deeptutor/chat-engine`; FastAPI WS `/ws`. | Single TS runtime inside Obsidian (`core/execution/` + `features/chat/`), extending `ChatExecutionCoordinator` with `TutorBrain` hooks. | Avoid dual-language RPC & duplicate loop maintenance; adopt DeepTutor's pre-LLM card grading & forced-turn-end quiz cards natively in TS. |
| **2. Provider Abstraction** | 8 Python `LLMProvider`s + 12 CLI subagents + KeyPool + failover (`failover.py`) + Codex OAuth PKCE. | 7 TS providers already built (`claude`, native `codex`, `opencode`, `grok`, `pi`, `deepseek`, `antigravity`, `acp`). | Keep Super Tutor's existing TS providers; borrow DeepTutor's **partial-response failover guard** & **prefix-cache-first prompt blocks**. |
| **3. Memory** | File-backed L1 JSONL/snapshots + L2/L3 ULID-footnote Markdown; manual consolidation; zero decay; on-demand `read_memory`/`write_memory`. | File-backed L1–L3 Markdown under `.super-tutor/memory/`, linked via `EvidenceRef` to Vault notes, toggleable/exportable/clearable, decoupled from provider transcripts. | Adopt DeepTutor's brilliant zero-vector ULID-footnote Markdown design, **and add** recency/salience decay, semi-auto consolidation prompts, and Vault-note provenance. |
| **4. Knowledge Management** | Separate Co-Writer (BlockNote JSON), Notebooks (JSON), Indexed KBs, and external Obsidian FS pointer. | **Obsidian Vault IS the knowledge base** (`Vault` + `MetadataCache` + YAML + `[[wikilinks]]` + `TaskNotes`). Original notes read-only in Phases A–C. | Eliminate DeepTutor's 3-way note fragmentation; handle real-vault edge cases (4,493 unresolved wikilinks, missing/malformed YAML, duplicate basenames). |
| **5. Learning Engine** | Mature `MasteryLoopPipeline` + gate-computed `next_objective`, 4 `KnowledgeType`s, mixed-source curriculum generator; **unwired `prerequisite_ids`**. | `TutorBrain` over explicit Vault scopes & learning goals, wiring **prerequisite DAG gating** into `next_objective` from day one. | Combine DeepTutor's clean gate-computed cursor with real topological prerequisite gating and Obsidian note-anchored objectives. |
| **6. Mastery Assessment** | 5-attempt recency-weighted formula + `{1:0.5, 2:0.8}` cap + hard quant/qual/visual gates + exact `Fraction` grader + `FINAL_CONFIDENCE=0.8` semantic judge + 24h clarification chain. | Adopt the exact same tiered grading pipeline (Deterministic `Fraction`/Choice → Bounded Semantic Judge `>=0.8` → Clarification Chain) + Question Repair replay. | Directly port DeepTutor's best-in-class anti-hallucination assessment loop into ~500 lines of pure, testable TypeScript. |
| **7. Review Scheduling** | **3 disconnected SRS engines** (Mastery Adaptive Exponential, Practice SM-2, Notes binary doubling) + Calendar bug. | **Single Unified Adaptive Exponential SRS Engine** (`UnifiedSrsScheduler`) driving Mastery KPs, mistakes, flashcards, and Vault custom schedules (`8x8`, `90x4`, `365x3` once user confirms). | Solve DeepTutor's #1 pedagogical flaw: every review surface writes to ONE idempotent `AssessmentLedger` and ONE SRS state machine. |
| **8. RAG** | Heavy Python stack: 9 pipelines (FAISS+BM25s RRF, LightRAG, GraphRAG, PageIndex), 7 parsers, CrossEncoder subprocess; orphans vectors on delete. | Local-first TS lexical engine (BM25 + ZH/EN tokenizer + structure-aware chunking + 1-hop `MetadataCache` wikilink boost) + lazy `pdfjs-dist` physical-page extraction; optional external sidecar only if needed. | Zero Python startup/RAM tax; instant incremental index updates via Obsidian `vault.on('modify'|'delete'|'rename')` — no stale vectors! |
| **9. Obsidian Integration** | External live-FS pointer (`ObsidianCapability`, 9 tools, O(N) `rglob` scans, no plugin, no UI browser). | **Native Obsidian desktop plugin** (`ItemView`, `Vault`, `MetadataCache`, clickable exact-paragraph & PDF physical-page jumps). | Night-and-day UX & performance advantage (O(1) cached graph, native editor navigation, zero duplicate editor). |
| **10. UI** | Standalone Next.js 16 + React 19 SPA + Electron 45 wrapper; monolithic `ChatStateAdapter` (4,467L). | Native Obsidian side pane / tab views (`super-tutor-view`), lightweight pre-send preview modal, inline interactive quiz/review cards, focused Learning Dashboard view. | Keep UI lean, fast (respecting Obsidian's ~50ms startup budget), and cleanly modularized. |
| **11. Session Management** | SQLite WAL + Redis Lua leases + PocketBase (single-user) + JWE cross-origin handoff. | `.super-tutor/sessions/` (already built in Phase A) + decoupled `.super-tutor/learning/` append-only JSONL/SQLite learner ledger. | Clean separation of ephemeral chat transcripts vs. durable, provider-independent learner mastery & memory state. |
| **12. Security** | Strong Electron/SSRF/private-arg stripping, but unauthenticated runner `/exec`, fail-open `exec_override`, permissive no-auth CORS. | Default-deny Vault allowlist shared by indexer, graph expansion, & send-preview gate; prompt-injection quoting for Vault prompt notes; deferred provider sandbox hardening. | Single path-authorization check + explicit pre-send excerpt approval before any Vault content leaves the local machine. |
| **13. Testing** | 1,689 test files (pytest, vitest, playwright, node:test) + AST/depcruise/i18n/bundle-budget gates. | 11,500+ Vitest tests + architecture boundary tests + Obsidian smoke harness. | Add deterministic replay tests for Mastery/SRS math and contract tests for `EvidenceRef` & send-preview authorization. |

### DeepTutor's Strongest Decisions vs. Weaknesses vs. Missing Capabilities
- **Strongest Engineering Decisions**: (1) Gate-computed `next_objective` (no brittle stage counter), (2) `FINAL_CONFIDENCE = 0.8` bounded semantic judge + 24h clarification chaining + exact `Fraction` grader, (3) zero-vector L1–L3 ULID-footnote Markdown memory with atomic undo & on-demand tool pull, (4) Adaptive Exponential SRS with 6h same-session guard & forgetting-risk ranking, (5) Prefix-cache-first `LoopPromptAssembler`, (6) `SourceRef` SHA-256 visual/quote grounding.
- **Weaknesses to Avoid**: 3 disconnected SRS engines; unwired prerequisite DAG; dead error classification; stale vectors on delete; monolithic React/SQLite files; unauthenticated runner HTTP & fail-open exec policy.
- **Missing Capabilities Super Tutor Should Pioneeringly Add**: Habit / focus / motivation loop (`TaskNotes` opt-in sync, study streaks, emotional/friction check-ins), real prerequisite-gated adaptive planning, Vault-native incremental indexing with unresolved-wikilink term awareness, and explicit pre-send privacy preview.

---

## 2. Proposed Obsidian-Native Super Tutor Architecture

Respects Super Tutor's strict existing layer rules (`AGENTS.md` + `check-architecture-boundaries.test.mjs`):
- **`src/core/`**: Pure TypeScript domain models, math, protocols, and interfaces (ZERO imports of `obsidian`, `app/`, `features/`, or concrete `providers/`).
- **`src/app/`**: Stateful application services, Vault/PDF adapters, `.super-tutor/` persistence, and authorization gates.
- **`src/features/`**: Obsidian UI views, interactive quiz cards, send-preview modals, and learning dashboard panels communicating via `FeatureHost`.
- **`src/providers/`**: Existing 7 AI providers untouched (extended only via core prompt/tool ports).

```mermaid
flowchart TD
    subgraph Obsidian["Obsidian Host (Read-Only Vault in Phases B-C)"]
        Vault["app.vault + app.metadataCache<br/>MD / YAML / Wikilinks / PDFs / TaskNotes"]
        Views["Obsidian Workspace<br/>super-tutor-view + Learning Dashboard + Preview Modal"]
    end

    subgraph Features["src/features/ (UI & Interaction)"]
        ChatUI["features/chat/ (Existing Phase A)<br/>+ Inline Quiz/Review Cards + Citation Jump"]
        PreviewUI["features/privacy/SendPreviewModal<br/>Explicit Excerpt & Media Approval"]
        DashUI["features/tutor/LearningDashboardView<br/>Paths, Mastery Tree, Due Reviews, Streaks"]
    end

    subgraph App["src/app/ (Orchestration & Persistence in .super-tutor/)"]
        AuthScope["app/knowledge/ScopePolicy<br/>Single Default-Deny Path Gate"]
        VaultIdx["app/knowledge/VaultIndexService<br/>Incremental BM25 + ZH/EN + 1-Hop Link Boost + Lazy PDF.js"]
        TutorApp["app/tutor/TutorSessionCoordinator<br/>Pre-LLM Card Grading + Turn Hooks"]
        AssessApp["app/learning/AssessmentLedger<br/>Idempotent Evidence Log + Replay"]
        MemApp["app/memory/LearnerMemoryStore<br/>L1 JSONL + L2/L3 ULID-Footnote MD + Undo"]
    end

    subgraph Core["src/core/ (Pure TS — Zero Obsidian/Provider Deps)"]
        Brain["core/tutor/TutorBrain & Policy<br/>Prerequisite-Gated nextObjective()"]
        Mastery["core/learning/MasteryEngine<br/>Recency-Weighted + Hard Gates"]
        SRS["core/learning/UnifiedSrsScheduler<br/>Adaptive Exponential + Custom Presets"]
        Grader["core/assessment/GradingEngine<br/>Exact Fraction + Bounded Verdict >=0.8"]
        Prompt["core/prompt/CacheStablePromptBuilder<br/>Stable Prefix + Volatile Snapshots"]
    end

    subgraph Providers["src/providers/ (Existing Phase A)"]
        LLM["7 Built-in Providers<br/>(Claude, Codex, OpenCode, Grok, Pi, DeepSeek, Antigravity)"]
    end

    Vault --> AuthScope --> VaultIdx
    Views --> ChatUI & PreviewUI & DashUI
    ChatUI --> TutorApp
    DashUI --> AssessApp & Brain
    TutorApp --> PreviewUI --> LLM
    TutorApp --> VaultIdx & Brain & Grader & AssessApp & MemApp & Prompt
    AssessApp --> Mastery & SRS
    Brain --> Mastery & SRS
    Prompt --> LLM
```

---

## 3. Core Module Boundaries & TypeScript Interfaces

### 3.1 Vault Knowledge & Verifiable Evidence (`src/core/knowledge/` & `src/app/knowledge/`)
```ts
export interface EvidenceRef {
  readonly refId: string;            // Turn-local "S1", "S2"
  readonly vaultId: string;
  readonly relativePath: string;     // Full Vault-relative path (handles duplicate basenames)
  readonly contentDigest: string;    // SHA-256 of file/page for stale detection
  readonly locator:
    | { kind: 'markdown'; headingPath: string[]; blockId?: string; lineRange: [number, number] }
    | { kind: 'pdf'; physicalPage: number; printedLabel?: string; ocrStatus: 'text' | 'ocr-needed'; crop?: [number, number, number, number] };
  readonly quote: string;            // Verbatim excerpt (prompt-quoted, never executable)
  readonly materialRole?: 'plan' | 'note' | 'past-paper' | 'vocab' | 'memory-palace' | 'workflow-template';
}

export interface ScopePolicy {
  isPathAuthorized(relativePath: string): boolean; // Single source of truth for indexing, 1-hop links, embeds, and send-preview
}

export interface EvidenceRetriever {
  retrieve(query: string, scopeId: string, opts: { topK: number; expand1HopLinks?: boolean; signal?: AbortSignal }): Promise<EvidenceRef[]>;
  verifyRef(ref: EvidenceRef): Promise<'valid' | 'stale' | 'revoked'>;
}
```
- **Edge-Case Guarantees**: Tolerates malformed/missing YAML; indexes unresolved `[[wikilink]]` text tokens as search terms without erroring; 1-hop resolved link boost **never** bypasses `ScopePolicy`; `pdfjs-dist` extracts pages lazily on demand.

### 3.2 Tiered Assessment & Deterministic Replay (`src/core/assessment/`)
```ts
export const FINAL_CONFIDENCE = 0.8;

export interface Verdict {
  result: 'correct' | 'partial' | 'incorrect' | 'ungraded';
  confidence: number;        // 0..1; < 0.8 downgrades to ungraded + needsClarification
  final: boolean;
  needsClarification: boolean;
  feedback: string;
  referenceAnswer?: string;
  missing?: string;          // Single most important gap to probe next
  errorCategory?: 'structural' | 'deviation' | 'application' | 'metacognitive';
}

export interface LearningEvidence {
  attemptId: string;         // Deterministic SHA-1 idempotency key
  knowledgePointId: string;
  pathId: string;
  timestampMs: number;
  source: 'tutor_chat' | 'note_flashcard' | 'practice_drill' | 'pdf_reading' | 'import';
  assessmentType: 'quiz' | 'qualitative' | 'review' | 'recall';
  result: 'correct' | 'partial' | 'incorrect' | 'ungraded' | 'voided';
  quality: number;           // 0..1
  hintsUsed: number;
  independent: boolean;
  evidenceRefs: EvidenceRef[];
}
```

### 3.3 Unified Mastery, Prerequisite-Gated Policy & Single SRS (`src/core/learning/`)
```ts
export type KnowledgeType = 'memory' | 'concept' | 'procedure' | 'design';

export interface KnowledgePoint {
  id: string;
  name: string;
  type: KnowledgeType;
  prerequisiteIds: string[];           // Enforced acyclic DAG AND gated in nextObjective()!
  sourcePaths: string[];               // Vault-relative paths
  requiredVisualTasks?: Array<'identification' | 'relationship' | 'table_graph' | 'comparison'>;
}

export interface RepetitionState {
  stabilityDays: number;
  difficulty: number;                  // [0.05, 0.95]
  retrievability: number;              // [0, 1]
  desiredRetention: number;            // [0.70, 0.99], default 0.90
  reviewCount: number;
  lapseCount: number;
  consecutiveCorrect: number;
  consecutiveWrong: number;
  lastReviewAtMs: number | null;
  nextReviewAtMs: number;
  scheduledAfterFailure: boolean;
}

export interface UnifiedSrsScheduler {
  scheduleReview(state: RepetitionState, type: KnowledgeType, evidence: LearningEvidence, nowMs: number): RepetitionState;
  replay(initial: RepetitionState, type: KnowledgeType, history: LearningEvidence[]): RepetitionState;
  forgettingRisk(state: RepetitionState, hasActiveError: boolean, nowMs: number): number;
}
```
- **Fixes over DeepTutor**:
  1. **Single SRS**: `UnifiedSrsScheduler` owns Mastery KPs, mistake drills, and note flashcards (zero SM-2/binary-doubling fragmentation). Supports custom user strategies (e.g., mapping `8x8` / `90x4` / `365x3` once clarified).
  2. **Prerequisite-Gated `nextObjective()`**: Unmastered KPs whose `prerequisiteIds` are not yet mastered are skipped until prerequisites pass (with explicit learner override option).
  3. **Full Bidirectional Evidence**: Completing a review in any surface writes one `LearningEvidence` record to `.super-tutor/learning/evidence.jsonl` and replays BOTH mastery & SRS deterministically (supporting `void`/`correct` question repair).

### 3.4 Decoupled L1–L3 Learner Memory & Habit Layer (`src/app/memory/` & `src/app/habits/`)
- Stored strictly in `.super-tutor/memory/`:
  - `L1/events/YYYY-MM-DD.jsonl` (session summaries, quiz/review outcomes, friction/focus logs).
  - `L2/<domain>.md` & `L3/{recent,profile,scope,preferences}.md` using DeepTutor's pure idempotent ULID-footnote Markdown schema (`<!--m_ULID-->` + `[^1]: vault:path#heading` or `learning:attemptId`), inspectable and editable by the user, with atomic undo checkpoints.
  - Accessed **on-demand** via session tools (`read_memory`, `write_memory` → `preferences.md` only) + **recency/salience decay metadata** in `.meta.json`.
- **Habit / Focus / Motivation (`src/app/habits/`, Phase D/E)**: Local study streak & session-friction log inside `.super-tutor/habits.json`, with optional opt-in read/write adapter for the Vault's existing `TaskNotes/` (`status`, `scheduled`, `recurrence`).

### 3.5 Optional Local Sidecar Boundary (Deferred / Opt-In Only)
- Core plugin remains **100% TypeScript / zero Python**.
- Define an optional `ExternalSemanticProvider` HTTP interface (localhost + bearer token!) only if Phase B/C lexical recall proves insufficient on large PDFs/notes and the user opts into local embeddings or OCR.

---

## 4. Prioritized Development Roadmap (Aligned with Super Tutor Phases)

| Phase | Goal | Key Deliverables | Core DeepTutor Patterns Applied |
| :--- | :--- | :--- | :--- |
| **Phase B** *(Next)* | **Local Vault Retrieval & Verifiable Citations** | `ScopePolicy` (default-deny), incremental TS lexical indexer (BM25 + ZH/EN + structure-aware chunking + 1-hop `MetadataCache` link boost), lazy `pdfjs-dist` physical-page extractor, `EvidenceRef` verifier & clickable jump. | `SourceRef` SHA-256 verification, incremental hash tracking, non-stale deletes via Vault events. |
| **Phase C** | **Grounded Tutor Chat, Send-Preview & Tiered Assessment** | Pre-send preview & excerpt approval modal, `CacheStablePromptBuilder`, `GradingEngine` (exact `Fraction` + `FINAL_CONFIDENCE=0.8` semantic judge + 24h clarification chain), inline quiz cards with pre-LLM grading & forced turn end. | `LoopPromptAssembler`, `grading.py`, `core/assessment.py`, `learning_adapter.py`, `_end_turn_on_card`. |
| **Phase D** | **Unified Learning Engine, Single SRS & L1–L3 Memory** | `AssessmentLedger` (`.super-tutor/learning/`), `MasteryEngine` (recency-weighted + gates), prerequisite-gated `TutorBrain.nextObjective()`, `UnifiedSrsScheduler` (Adaptive Exponential + custom presets), `LearnerMemoryStore` (L1–L3 ULID-footnote MD + undo), Learning Dashboard UI. | `mastery.py`, `scheduler.py`, `policy.py`, `objective_relations.py` (wired!), `services/memory/document.py`, question repair replay. |
| **Phase E** | **Habits, Focus, Opt-In Vault Actions & Hardening** | Study streaks & focus/friction journal, opt-in `TaskNotes/` sync, optional provider sandbox re-hardening (Codex/Claude scoped read-only), optional local embedding/OCR sidecar if lexical recall metrics justify it. | `teaching.py` quote-grounded observations, private-arg stripping, fail-closed policy checks. |

---

## 5. Dependencies & Packaging Impact

- **Recommended Additions to `super-tutor-plugin/package.json`** (all MIT/Apache-2.0, pure JS/TS):
  - `minisearch` (MIT) or lightweight custom BM25 + Intl.Segmenter (`zh`/`en` built into Electron's V8/ICU — **zero extra dictionary weight**!).
  - `pdfjs-dist` (Apache-2.0) — lazy-loaded worker for on-demand physical-page text extraction (strictly avoiding AGPL-3.0 `PyMuPDF`).
  - `ulid` (MIT, or ~25 lines pure TS Crockford base32 ULID) for L2/L3 memory entry anchors.
- **No Native Binaries, No Python Required, No Docker Required**: Preserves Obsidian plugin portability, MIT license purity, and sub-50ms startup target (heavy index/PDF work deferred lazily after `onLayoutReady`).
