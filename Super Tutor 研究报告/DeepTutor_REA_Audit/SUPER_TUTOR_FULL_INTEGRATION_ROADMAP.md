# Super Tutor — Full DeepTutor v1.7.5 Integration Roadmap & Feature Tracking Matrix

Phase 7 is accepted as the implementation baseline. Phase 8 release candidate work is documented in the [Phase 8 acceptance report](PHASE_8_FINAL_ACCEPTANCE_REPORT.md). Phase 9 awaits final review.

> **Strategy**: Complete functional integration of **all DeepTutor v1.7.5 capabilities** into the Obsidian desktop plugin [`super-tutor-plugin/`](file:///Users/mectvoov/Desktop/me/obsidian/ST/super-tutor-plugin) (TypeScript, MIT), preserving 100% of Super Tutor Phase A infrastructure (`core/`, `app/`, `features/`, `providers/`, 7 native AI providers, `.super-tutor/` storage) and avoiding unnecessary Python/Next.js/Electron server duplication. Heavy or non-JS capabilities use explicit, opt-in isolated sidecar/service adapters.  
> **Evidence Base**: Reports 1–7 ([`DeepTutor_REA_Audit/`](file:///Users/mectvoov/Desktop/me/obsidian/ST/Super%20Tutor%20%E7%A9%B6%E6%8A%A5%E5%91%8A/DeepTutor_REA_Audit)).  
> **Rule**: Build complete functional coverage first (Phases 1–8); consolidate and optimize afterward (Phase 9).

---

## 1. Cross-Phase Dependency Map

```mermaid
flowchart TD
    P1["Phase 1: Functional Inventory & Tracking Matrix<br/>(COMPLETE)"]

    subgraph P2["Phase 2: Agent, Provider & Runtime Capabilities"]
        M2A["ModuleRegistry & Feature Activation<br/>(core/modules/)"]
        M2B["CapabilityRegistry, LoopExtension & Private-Arg Guard<br/>(core/capabilities/)"]
        M2C["CacheStablePromptAssembler & Context Compaction<br/>(core/prompt/, app/conversations/)"]
        M2D["ProviderHealthTracker, Failover & Reasoning/Catalog<br/>(core/providers/, providers/)"]
        M2E["Subagent Delegation & Partner Group Orchestration<br/>(core/agents/, app/agents/)"]
    end

    subgraph P3["Phase 3: Memory, Knowledge & RAG"]
        M3A["ScopePolicy + VaultIndexService (BM25 + MetadataCache)<br/>(core/knowledge/, app/knowledge/)"]
        M3B["Lazy pdfjs-dist Grounding & Visual SourceRef<br/>(app/knowledge/pdf/)"]
        M3C["Hybrid Retrieval (RRF, Rewrite, Rerank, Graph Sidecar)<br/>(app/knowledge/rag/)"]
        M3D["L1-L3 ULID-Footnote Markdown Memory + Consolidator + Undo<br/>(core/memory/, app/memory/)"]
    end

    subgraph P4["Phase 4: Learning Engine, Mastery, Assessment & Review"]
        M4A["Goal/Curriculum Generator & Prerequisite DAG<br/>(core/learning/, app/learning/)"]
        M4B["Deterministic Fraction Grader & Bounded Semantic Judge >=0.8<br/>(core/assessment/, app/learning/)"]
        M4C["MasteryEngine, Gate Policy & Question Repair<br/>(core/learning/)"]
        M4D["All 3 Preserved SRS Engines + Question Bank + Practice<br/>(Adaptive Exp, SM-2, Notes Flashcards + Compatibility Bridge)"]
    end

    subgraph P5["Phase 5: All 14 Learning Surfaces"]
        M5A["Immersive Reading, Interactive Books, Notebooks, Co-Writer Bridge"]
        M5B["Flashcards, Deep Questions, Deep Solve, Mimic, Learning Journal"]
        M5C["Visualizers + Optional Sidecar Surfaces (Manim, Video Lesson, Audio Overview)"]
    end

    subgraph P6["Phase 6: Productivity, Collaboration & Platform"]
        M6A["Calendar Projections, Task Board, Plans, Progress, Habits, Focus"]
        M6B["Partner Groups, Optional IM Channel Bridge, Multi-User / Profiles, CLI/Plugin Ext"]
        M6C["Settings Panels, Migration, Backup/Recovery, Security Sandbox, Diagnostics"]
    end

    P7["Phase 7: Cross-Module Integration & E2E Verification"]
    P8["Phase 8: Functional Integration Baseline Declared"]
    P9["Phase 9: Systematic Optimization & Consolidation"]

    P1 --> M2A & M2B & M2C & M2D
    M2A & M2B & M2D --> M2E
    M2A & M2B & M2C --> M3A & M3D
    M3A --> M3B --> M3C
    M2B & M3A & M3B & M3D --> M4A & M4B
    M4A & M4B --> M4C --> M4D
    M3A & M3B & M4B & M4D --> M5A & M5B & M5C
    M2A & M4D & M5A --> M6A
    M2E & M2A --> M6B
    M2A & M3D & M4D --> M6C
    M5A & M5B & M5C & M6A & M6B & M6C --> P7 --> P8 --> P9
```

---

## 2. Implementation Method Legend

| Code | Method | Meaning |
| :--- | :--- | :--- |
| **REUSE** | Reuse existing Super Tutor | Leverage Phase A `super-tutor-plugin/` infrastructure directly. |
| **NATIVE-TS** | Native TypeScript | Clean-room TypeScript implementation inside `src/core/` or `src/app/` (MIT-clean). |
| **OBSIDIAN** | Obsidian-Native | Implemented directly over Obsidian `Vault`, `MetadataCache`, `Workspace`, `ItemView`, and `.super-tutor/`. |
| **SIDECAR** | Optional Isolated Sidecar | Opt-in local authenticated HTTP/stdio service for heavy non-JS runtimes (Manim, Remotion, Docling/MinerU, LightRAG/GraphRAG, local CrossEncoder, IM gateways). |
| **EXTERNAL** | External Service Integration | Direct HTTP/API/MCP connector to external tools (Kiwix, IMA, WeKnora, Tika, MarginNote, arXiv, Zotero, TTS APIs). |

---

## 3. Complete Feature Tracking Matrix (Domains A–I)

### Domain A — Agent and AI Runtime (Phase 2)
| DeepTutor Capability | Original Implementation | Super Tutor Target Module | Method | Dependencies | Status | Test Coverage | Known Limitations / Remaining Work |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| Agent execution loops (turn lifecycle, streaming, cancel) | `deeptutor/agents/loop/agent_loop.py`, `packages/chat-engine/src/core/run-loop.ts` | `src/core/execution/` + `src/features/chat/` | **REUSE + NATIVE-TS** | Phase A `ChatExecutionCoordinator` | `INTEGRATED` (Phase A base) | 11,500+ Phase A tests | Add bounded exploration/settlement budgets & forced-turn-end card hook |
| Multi-agent orchestration (`THINK`/`TOOL`/`FINISH` & specialized pipelines) | `deeptutor/runtime/agentic/loop.py`, `agents/{research,question,visualize}/` | `src/core/agents/MultiAgentOrchestrator.ts` | **NATIVE-TS** | `CapabilityRegistry`, `ProviderExecutionBackend` | `VERIFIED` (core loop & staged pipeline) | `MultiAgentOrchestrator.test.ts` (2/2 pass) | Wire into Phase 5 Research/Question/Visualize pipelines |
| Capability & `LoopExtension` / `KnowledgeCapability` architecture | `deeptutor/capabilities/protocol.py`, `runtime/registry/capability_registry.py` | `src/core/capabilities/CapabilityRegistry.ts` + `ChatExecutionCoordinator.ts` | **NATIVE-TS** | `ModuleRegistry` | `VERIFIED` | `CapabilityRegistry.test.ts` + `ChatExecutionRuntimeIntegration.test.ts` | Wire concrete capabilities (Memory, Vault, Mastery) in Phases 3–4 |
| Subagent delegation & direct handoff | `services/subagent/registry.py` (12 CLIs), `capabilities/{subagent,handoff}/` | `src/app/agents/SubagentDelegationService.ts` + `TutorRuntimeComposition.ts` + `claudian_consult_subagent` + `TutorAgentsModal.ts` | **REUSE + NATIVE-TS + OBSIDIAN** | `ProviderRegistry`, `ProviderHealthTracker`, `TutorRuntimeStateStore` | `VERIFIED` | `SubagentAndPartnerGroup.test.ts` + `TutorRuntimeProductionIntegration.test.ts` + `Phase2ClosureVerification.test.ts` | Authorized under `passive` policy with real parent `turnId` budget tracking; interactive management modal `super-tutor:manage-agents-and-groups` |
| Partner groups (multi-agent room + shared whiteboard) | `services/subagent/partner_group.py`, `services/partner_groups/memory.py` | `src/app/agents/PartnerGroupService.ts` + `PartnerGroupApprovalModal.ts` + `TutorAgentsModal.ts` + `TutorRuntimeStateStore.ts` | **NATIVE-TS + OBSIDIAN** | `SubagentDelegationService`, Obsidian `Modal` | `VERIFIED` | `SubagentAndPartnerGroup.test.ts` + `TutorRuntimeProductionIntegration.test.ts` + `Phase2ClosureVerification.test.ts` | Persisted across restarts + deduped approvals + full create/whiteboard/invoke/approve/reject UI via `TutorAgentsModal` & `PartnerGroupApprovalModal` |
| Tool dispatch, permissions & private-arg stripping | `agents/loop/tool_dispatch.py`, `packages/chat-engine/src/tools/dispatcher.ts` | `src/core/capabilities/CapabilityRegistry.ts` + `src/core/session-tools/` + `ProviderSessionToolPort.ts` | **REUSE + NATIVE-TS** | Existing `LoopbackSessionToolServer` | `VERIFIED` | Slice 2.1–2.4 + `Phase2ClosureVerification.test.ts` + provider session-tool suites | `isSessionToolAuthorizedForPolicy` authorizes `claudian_consult_subagent` under `passive` without enabling unrelated tools; `_`-prefix stripping enforced |
| Context management & anti-drift compaction | `services/session/context_builder.py`, `capabilities/mastery/memory.py`, `conversation.ts` | `src/core/prompt/ContextCompactor.ts` + `ChatExecutionCoordinator.ts` + `MainTurnExecution.ts` + `TutorRuntimeStateStore.ts` | **NATIVE-TS** | `ConversationService`, `.super-tutor/runtime-state.json` | `VERIFIED` | `ContextCompactor.test.ts` + `ChatExecutionRuntimeIntegration.test.ts` + `TutorRuntimeProductionIntegration.test.ts` | Persists watermarks, folded sources & snapshots across restarts; `read_source` tool wired in Phase 3 |
| Prefix-cache-first prompt block assembly | `agents/loop/prompt_blocks.py` (`LoopPromptAssembler`) | `src/core/prompt/CacheStablePromptAssembler.ts` + `ChatExecutionCoordinator.ts` | **NATIVE-TS** | `src/core/prompt/` | `VERIFIED` | `CacheStablePromptAssembler.test.ts` + `ChatExecutionRuntimeIntegration.test.ts` | Wired in production `createChatSessionRuntime` with conversation-level snapshot resets |
| Streaming, event coalescing & cancellation | `runtime/stream_bus.py`, `native/event-coalescer.ts` | `src/core/execution/ExecutionEventQueue.ts` | **REUSE** | Phase A execution queue | `VERIFIED` | Phase A tests | Add optional 16ms delta coalescing if UI profiling warrants |
| Provider failover, health cooldowns & no-splice guard | `services/llm/failover.py`, `chat-completions.ts:248` | `src/core/providers/ProviderHealthTracker.ts` + `turnFailover.ts` + `MainTurnExecution.ts` + `ClaudianSettings.ts` | **NATIVE-TS + OBSIDIAN** | `ProviderRegistry`, `ChatExecutionCoordinator` | `VERIFIED` | `ProviderHealthTracker.test.ts` + `turnFailover.test.ts` + `ChatExecutionRuntimeIntegration.test.ts` + `Phase2ClosureVerification.test.ts` | Production `MainTurnExecution` reads `tutorFallbackProviders` configured in Settings → Providers → Fallback providers |
| Session management, recovery & branching | `services/session/sqlite_store.py`, `runtime/coordination/recovery.py` | `src/app/conversations/`, `src/app/storage/` | **REUSE** | Phase A `SessionStorage` | `VERIFIED` | Phase A tests | Add cross-device export/handoff bundle in Phase 6 |

### Domain B — AI Providers (Phase 2)
| DeepTutor Capability | Original Implementation | Super Tutor Target Module | Method | Dependencies | Status | Test Coverage | Known Limitations / Remaining Work |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| Claude & Claude Code integration | `services/llm/provider_core/claude_code_provider.py`, `anthropic_provider.py` | `src/providers/claude/` | **REUSE** | `@anthropic-ai/claude-agent-sdk` | `VERIFIED` | Phase A Claude suite + `ClaudeSessionTools.test.ts` | Already native in Super Tutor |
| Codex OAuth & native Codex runtime | `services/codex_auth/`, `openai_codex_provider.py` | `src/providers/codex/` | **REUSE** | Native `~/.codex` CLI | `VERIFIED` | 1,234 Codex tests + `CodexSharedRuntime.test.ts` | Already native; native Codex CLI auth preserved untouched |
| OpenAI-compatible, local & external providers | `openai_compat_provider.py`, `azure_openai_provider.py`, `github_copilot_provider.py` | `src/providers/openai-compat/{config,registration,OpenAICompatBackend}.ts` + `src/core/providers/APIKeyPool.ts` + existing 7 providers | **REUSE + NATIVE-TS** | `ProviderModule`, `ProviderExecutionBackend`, `APIKeyPool` | `VERIFIED` | `APIKeyPool.test.ts` + `OpenAICompatBackend.test.ts` + `ProviderModuleCatalog.test.ts` + `Phase2ClosureVerification.test.ts` | Registered as 8th built-in provider (`openai-compat`) with endpoint/models/reasoning/masked multi-key Settings UI; live remote API untested in headless env |
| Model catalogs, discovery & secret masking | `services/config/model_catalog.py`, `provider_registry.py` | `src/core/providers/` + `src/app/settings/` | **REUSE + NATIVE-TS** | Phase A model catalog | `INTEGRATED` | Phase A settings tests | Add API-key pool & fallback chain config UI |
| Reasoning / thinking controls & `<think>` filter | `services/llm/reasoning_params.py`, `providers/think-filter.ts` | `src/core/prompt/ThinkFilter.ts` + `ChatExecutionCoordinator.ts` | **REUSE + NATIVE-TS** | `src/core/providers/` | `VERIFIED` (`<think>` stream filter) | `ThinkFilter.test.ts` + `ChatExecutionRuntimeIntegration.test.ts` | Add provider-specific reasoning dialect mapper for direct OpenAI-compat adapter |

### Domain C — Memory (Phase 3)
| DeepTutor Capability | Original Implementation | Super Tutor Target Module | Method | Dependencies | Status | Test Coverage | Known Limitations / Remaining Work |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| L1 raw activity traces & live workspace snapshots | `services/memory/trace.py`, `snapshot/{adapters,diff,store}.py` | `src/app/memory/MemoryTraceStore.ts` + `MainTurnExecution.ts` | **OBSIDIAN + NATIVE-TS** | `.super-tutor/memory/L1/`, Obsidian `Vault` | `VERIFIED` | `Phase3MemoryRuntime.test.ts` | Emits JSONL traces (`chat:query`, `chat:preference_stated`) & live `EntityStamp` snapshot diffs |
| L2 per-surface & L3 cross-surface ULID-footnote Markdown | `services/memory/{document,store,paths,ids}.py` | `src/core/memory/MemoryDocument.ts`, `src/app/memory/LearnerMemoryStore.ts` | **NATIVE-TS** | `.super-tutor/memory/L2/`, `L3/` | `VERIFIED` | `MemoryDocument.test.ts`, `Phase3MemoryRuntime.test.ts` | Pure idempotent `<!--m_ULID-->` + footnote schema, 2 MiB cap & isolated `preferences.md` |
| Consolidation (`update`, `audit`, `dedup`, `merge`), undo & provenance | `services/memory/consolidator/{runs,modes/*,chunker,references}.py` | `src/app/memory/MemoryConsolidator.ts` + `TutorMemoryModal.ts` | **NATIVE-TS + OBSIDIAN** | `LearnerMemoryStore`, Obsidian `Modal` | `VERIFIED` | `MemoryConsolidator.test.ts` | All 4 modes, progress/cancel, atomic undo checkpoints, provenance graph, import/export/delete, command `super-tutor:manage-memory` |
| On-demand `read_memory` / `write_memory` / `read_source` tools | `tools/builtin/__init__.py`, `packages/chat-engine/src/tools/read-memory.ts` | `src/core/session-tools/` + `TutorRuntimeComposition.ts` + `SessionMessagingService.ts` | **NATIVE-TS** | `ProviderSessionToolPort`, `ChatExecutionCoordinator` | `VERIFIED` | `Phase3MemoryRuntime.test.ts` + 4 provider session-tool suites | Authorized under `passive` policy; resolves `history:<id>` & `memory:<m_ULID>` |

### Domain D — Knowledge and RAG (Phase 3)
| DeepTutor Capability | Original Implementation | Super Tutor Target Module | Method | Dependencies | Status | Test Coverage | Known Limitations / Remaining Work |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| Obsidian Vault integration (wikilinks, aliases, backlinks, tags, headings, block refs) | `capabilities/obsidian/{vault,tools,capability}.py` | `src/core/knowledge/ScopePolicy.ts`, `src/app/knowledge/ObsidianVaultSource.ts` | **OBSIDIAN** | `app.vault`, `app.metadataCache`, `ScopePolicy` | `VERIFIED` | `ObsidianVaultSource.test.ts` | Event-driven O(1) incremental index; tolerates malformed YAML & unresolved wikilinks; read-only default + explicit-auth additive writes; source digest verification |
| Knowledge Base management & incremental ingestion | `knowledge/add_documents.py`, `kb_types.py`, `index_versioning.py` | `src/core/knowledge/KnowledgeBaseTypes.ts`, `src/app/knowledge/KnowledgeBaseManager.ts` | **OBSIDIAN + NATIVE-TS** | `ScopePolicy`, `.super-tutor/indexes/` | `VERIFIED` | `KnowledgeBaseAndParsers.test.ts` | Supports all 9 KB types, versioned indexes, admin read-only guard, and atomic delete-cleanup fixing DeepTutor's stale-vector bug |
| Document parsing (7 engines: text, PDF, Office, EPUB, etc.) | `services/parsing/engines/{text_only,mineru,docling,markitdown,pymupdf4llm,liteparse,tika}` | `src/app/knowledge/DocumentParserService.ts` | **NATIVE-TS + SIDECAR** | Content-hashed parse cache, native `text_only` + opt-in HTTP sidecar adapters (**no AGPL PyMuPDF bundled**) | `VERIFIED` | `KnowledgeBaseAndParsers.test.ts` | Explicit capability reporting for all 7 engines; never silently drops unsupported formats |
| Hybrid lexical/vector retrieval (BM25 + RRF + query rewrite + rerank) | `services/rag/pipelines/llamaindex/*`, `query_rewrite.py`, `rerank_worker.py` | `src/core/knowledge/Bm25RrfRetriever.ts`, `src/app/knowledge/HybridRetrievalService.ts` | **NATIVE-TS + SIDECAR** | `Intl.Segmenter` ZH/EN, cosine vector, RRF, scoped retrieval, opt-in embeddings/rerank | `VERIFIED` | `HybridRetrievalPipelines.test.ts` | All 9 pipelines registered (`llamaindex`, `lightrag`, `graphrag`, `pageindex`, `pageindex_oss`, `lightrag_server`, `ima`, `weknora`, `kiwix`) |
| Knowledge graphs (LightRAG / GraphRAG / PageIndex + external KBs) | `services/rag/pipelines/{lightrag,graphrag,pageindex}/*`, `ima`, `weknora`, `kiwix` | `src/core/knowledge/Bm25RrfRetriever.ts`, `src/app/knowledge/HybridRetrievalService.ts` | **OBSIDIAN + SIDECAR + EXTERNAL** | 1-hop Vault link boost, PageIndex tree navigator, opt-in HTTP connectors | `VERIFIED` | `HybridRetrievalPipelines.test.ts` | External servers explicitly configurable & never auto-activated |
| Source attribution, PDF physical-page grounding & visual `SourceRef` | `services/rag/source_{pages,visuals}.py` | `src/core/knowledge/EvidenceRef.ts`, `src/app/knowledge/SourceGroundingService.ts`, `src/features/knowledge/TutorKnowledgeModal.ts` | **OBSIDIAN + NATIVE-TS** | SHA-256 digest verification, Obsidian `openLinkText` (`#heading`, `#page=N`), normalized visual crops | `VERIFIED` | `Phase3FullIntegration.test.ts` | Detects `valid`/`stale`/`deleted` sources; wired into `claudian_read_source` & `super-tutor:manage-knowledge-and-rag` |

### Domain E — Learning Engine (Phase 4)
| DeepTutor Capability | Original Implementation | Super Tutor Target Module | Method | Dependencies | Status | Test Coverage | Known Limitations / Remaining Work |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| Learning lifecycle, goals, curriculum & topic generation | `learning/{topic_generation,outline_revision,models}.py` | `src/core/learning/CurriculumModels.ts`, `src/app/learning/LearningPathStore.ts` | **NATIVE-TS** | `ScopePolicy`, `.super-tutor/learning/` | `VERIFIED` | `CurriculumAndDag.test.ts` | 9 source kinds, 4k/24k caps, `module_limit_for`, coverage report, 2-phase preview/commit & CAS revision |
| Knowledge point taxonomy & prerequisite DAG | `learning/{models,objective_relations}.py` | `src/core/learning/CurriculumModels.ts` | **NATIVE-TS** | `CurriculumModels` | `VERIFIED` | `CurriculumAndDag.test.ts` | 4 `KnowledgeType`s (`MEMORY`/`CONCEPT`/`PROCEDURE`/`DESIGN`), DFS cycle check, dangling & source-ID validation |
| Mastery scoring, hard gates & gate-computed `next_objective` | `learning/{mastery,policy}.py` | `src/core/learning/MasteryEngine.ts`, `TutorPolicy.ts`, `src/app/learning/AdaptiveTutorService.ts` | **NATIVE-TS** | `CurriculumModels`, `HybridRetrievalService` | `VERIFIED` | `MasteryAndPolicy.test.ts` | Exact 5-attempt recency weights + `{1:0.5, 2:0.8}` cap + quant/qual/visual gates + learner override provenance + literal-quote teaching prefs |
| Diagnostic, deterministic `Fraction`, semantic `>=0.8` & visual assessment | `core/assessment.py`, `learning/{grading,semantic_assessment,visual_practice}.py`, `routers/quiz_judge.py` | `src/core/assessment/DeterministicGrader.ts`, `src/app/learning/SemanticJudgeService.ts` | **NATIVE-TS** | `EvidenceRef`, `ProviderExecutionBackend` | `VERIFIED` | `AssessmentAndLedger.test.ts` | Exact BigInt rational grader, `FINAL_CONFIDENCE=0.8`, 24h clarification chain, verbatim quote & visual SHA-256 hash verification, forced-turn-end card contract |
| Learning evidence ledger, question repair, adaptive teaching & error analysis | `learning/{assessment,service,teaching}.py` | `src/app/learning/AssessmentLedger.ts`, `src/core/learning/TutorPolicy.ts` | **NATIVE-TS** | `.super-tutor/learning/` | `VERIFIED` | `AssessmentAndLedger.test.ts`, `MasteryAndPolicy.test.ts` | Idempotent `attemptId`, `void`/`correct` repair + replay, crash-recovery `reconcileLinkedAssessments`, literal-quote prefs, all 4 error categories |
| Learning analytics & textbook structuring evaluation | `services/practice/analytics.py`, `learning/policy.py`, `deeptutor/textbook_struct/` | `src/core/learning/LearningAnalytics.ts`, `src/core/knowledge/TextbookStructurer.ts` | **NATIVE-TS** | `AssessmentLedger` | `ANALYZED` | None | Evaluate & wire heading/chapter structurer over Markdown/PDF outlines (replacing dead MinerU-only code) |

### Domain F — Review and Practice (Phase 4)
| DeepTutor Capability | Original Implementation | Super Tutor Target Module | Method | Dependencies | Status | Test Coverage | Known Limitations / Remaining Work |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| Adaptive Exponential SRS (Mastery Path + 4 presets + forgetting risk) | `learning/{scheduler,review_strategy}.py` | `src/core/review/AdaptiveExponentialSrs.ts` | **NATIVE-TS** | `CurriculumModels` | `VERIFIED` | `ThreeSrsEngines.test.ts` | Exact stability/difficulty/retrievability/6h same-session guard + 4 presets + forgetting-risk queue + deterministic replay |
| SM-2 Scheduler, Question Bank, Practice & Mistake Capture | `services/practice/{scheduler,storage,importing}.py`, `routers/question_notebook.py` | `src/core/review/Sm2Scheduler.ts`, `src/app/review/PracticeBankService.ts` | **NATIVE-TS** | `.super-tutor/learning/practice-sm2.json` | `VERIFIED` | `ThreeSrsEngines.test.ts` | Exact SM-2 ratings, objective wrong-answer guard, +24h wrong-answer capture & release, due queue, analytics |
| Notes Flashcard Review (binary doubling + Anki export) | `notes/{review,anki_export}.py` | `src/core/review/NoteFlashcardSrs.ts` | **OBSIDIAN + NATIVE-TS** | Vault note flashcards | `VERIFIED` | `ThreeSrsEngines.test.ts` | Exact `1->3->7->15->31->63->127->180d` doubling, forgotten `+10m`, and Anki TSV export |
| Unified Review Queue & Calendar Projection | `services/calendar/layers.py` | `src/app/learning/LearningEngineCoordinator.ts`, `src/features/learning/TutorLearningModal.ts` | **OBSIDIAN + NATIVE-TS** | All 3 separate SRS engines | `VERIFIED` | `Phase4FullIntegration.test.ts` | Exposes all 3 separate review queues in `super-tutor:learning-dashboard`; Calendar projection view wired in Phase 6 |

### Domain G — Learning Surfaces (Phase 5)
| DeepTutor Capability | Original Implementation | Super Tutor Target Module | Method | Dependencies | Status | Test Coverage | Known Limitations / Remaining Work |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| Immersive Reading (PDF/EPUB/MD/Video + highlights + 3-Q quiz + stars) | `deeptutor/reading/`, `video_learning/`, `web/components/reading/` | `src/core/surfaces/SurfaceModels.ts`, `src/app/surfaces/ReadingAndBooksService.ts` | **OBSIDIAN + NATIVE-TS** | `AssessmentLedger`, `MemoryTraceStore` | `VERIFIED` | `ReadingBooksNotebooksFlashcards.test.ts` | Progress/resume, highlights, video transcript search, AI explanations with citations, quiz ledger, analytics |
| Interactive Books (ideation, spine, concept graph, all 19 block types) | `deeptutor/book/` | `src/app/surfaces/ReadingAndBooksService.ts` | **OBSIDIAN + NATIVE-TS** | `TutorModelExecutor`, Mermaid, Markdown export | `VERIFIED` | `ReadingBooksNotebooksFlashcards.test.ts` | All 19 verified `BlockType`s, editable-block guard (`text`/`user_note`/`callout`), Page Chat, Markdown export |
| Notebooks & Co-Writer | `services/notebook/`, `co_writer/`, `notes/` | `src/app/surfaces/NotebookAndFlashcardsService.ts` | **OBSIDIAN** | `ObsidianVaultSource`, `InlineEditService` (Phase A) | `VERIFIED` | `ReadingBooksNotebooksFlashcards.test.ts` | Collections, Q&A, favorites, AI revision proposals with explicit write-authorization gate, Markdown export |
| Flashcards, Deep Questions, Deep Solve, Question Mimic, Learning Journal, Deep Research | `agents/{question,research}/`, `capabilities/solve/`, `services/learning_journal/` | `src/app/surfaces/{QuestionAndSolveService,JournalAndResearchService}.ts` | **NATIVE-TS + OBSIDIAN** | `MultiAgentOrchestrator`, `PracticeBankService`, `HybridRetrievalService`, `MemoryTraceStore` | `VERIFIED` | `QuestionsSolveJournalResearch.test.ts` | All 6 question types, exam mimic, progressive-hint Deep Solve, 50-record ADR journal, multi-agent Deep Research with cancellation |
| Visualization (HTML/Mermaid/Chart/GeoGebra — all 8 visualizers) | `deeptutor/visualizers/`, `agents/visualize/` | `src/app/surfaces/VisualizerAndMediaService.ts` | **OBSIDIAN + NATIVE-TS** | Sandboxed iframe, SVG `<script>` block, HTML doctype/viewport/control/reset validator | `VERIFIED` | `VisualizerAndMediaService.test.ts` | All 8 verified DeepTutor visualizers (`svg`, `mermaid`, `mindmap`, `chartjs`, `html`, `manim_video`, `manim_image`, `geogebra`) |
| Math Animation (Manim), Video Lessons (Remotion), Audio Overview (TTS) | `agents/{math_animator,video_lesson}/`, `capabilities/audio_overview/`, `services/voice/` | `src/app/surfaces/VisualizerAndMediaService.ts` | **SIDECAR + EXTERNAL** | Native planning/code/storyboard/script + opt-in authenticated HTTP sidecar contract | `VERIFIED` (contract + simulated sidecar) | `VisualizerAndMediaService.test.ts` | Reports `sidecar_not_configured` transparently when unconfigured; never bundles heavy deps |

### Domain H — Productivity and Collaboration (Phase 6)
| DeepTutor Capability | Original Implementation | Super Tutor Target Module | Method | Dependencies | Status | Test Coverage | Known Limitations / Remaining Work |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| Calendar, Task Board (Kanban), Learning Plans & Study Progress | `services/calendar/`, `services/task_board.py`, `routers/dashboard.py` | `src/core/platform/PlatformModels.ts`, `src/app/productivity/{CalendarAndTaskService,LearningAnalyticsService}.ts` | **OBSIDIAN + NATIVE-TS** | All 3 separate SRS engines, `LearningEngineCoordinator`, `ReadingAndBooksService`, `JournalAndResearchService` | `VERIFIED` | `CalendarTasksAnalytics.test.ts` | Daily/weekly/monthly views, recurring events, ICS import/export, all 3 SRS projections, Kanban history, real-evidence analytics |
| Habit & Focus Tracking (Super Tutor extension + DeepTutor gaps) | Partial (`LearningJournal`, `practice_review_state.streak`) | `src/app/habits/HabitFocusService.ts` | **NATIVE-TS** | `.super-tutor/habits.json` | `ANALYZED` | None | Global streaks, focus timers, emotional/friction check-ins |
| External Messaging Integrations (16 IM channels) & Multi-User / Profiles | `deeptutor/partners/channels/`, `deeptutor/multi_user/` | `src/app/collaboration/PartnersAndProfilesService.ts` | **SIDECAR + NATIVE-TS** | Optional authenticated bridge sidecar; local multi-profile switcher in `.super-tutor/profiles/` | `VERIFIED` (contract + simulated bridge) | `PartnersProfilesChannels.test.ts` | All 16 channels registered (`dingtalk`..`zulip`), authorization-gated; live external bots unverified without user bridges |
| CLI & Plugin Extensions | `deeptutor_cli/`, `deeptutor/plugins/`, `services/mcp/`, `services/cli_apps/` | `src/app/platform/PlatformOperationsService.ts`, `src/main.ts` (`obsidian://super-tutor`), Phase A MCP & Skills | **REUSE + OBSIDIAN** | Phase A MCP + Agent Skills + `ModuleRegistry` | `VERIFIED` | `PlatformOperations.test.ts`, `Phase6FullIntegration.test.ts` | External CLI app registry, Obsidian command palette, `obsidian://super-tutor` protocol handler, module activation/persistence, backup/restore & Doctor |

### Domain I — Platform and Operations (Phases 2, 6 & 7)
| DeepTutor Capability | Original Implementation | Super Tutor Target Module | Method | Dependencies | Status | Test Coverage | Known Limitations / Remaining Work |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| Settings, Module Registry & Production Activation Enforcement | `deeptutor/modules/{catalog,lifecycle}.py`, `routers/settings.py` | `src/core/modules/ModuleRegistry.ts`, `TutorRuntimeComposition.ts`, `TutorPlatformModal.ts` | **REUSE + NATIVE-TS + OBSIDIAN** | Phase A `SettingsCoordinator`, `ModuleRegistry` | `PRODUCTION INTEGRATED` / `SIMULATED VERIFIED` | `Phase6FullIntegration.test.ts`, `Phase7CrossModuleE2E.test.ts` | Production `isModuleReady` enforcement with DAG cascade blocking (`G-14`) |
| Storage management, Isolated Profiles, Backup & Recovery | `services/session/legacy_migration.py`, `services/memory/paths.py` | `src/app/platform/PlatformOperationsService.ts`, `TutorRuntimeComposition.ts`, `TutorPlatformModal.ts` | **REUSE + NATIVE-TS + OBSIDIAN** | `createProfileScopedAdapter`, SHA-256 checksums, `redactCredentials` | `PRODUCTION INTEGRATED` / `SIMULATED VERIFIED` | `Phase7CrossModuleE2E.test.ts` | Full `.super-tutor/` recursive backup, secret redaction, path validation, restore preview & isolated learner profiles (`G-12`, `G-13`) |
| Security boundaries, Strict CSP Sandbox, Channel Health & Diagnostics | `services/sandbox/`, `deeptutor_cli/doctor.py` | `VisualizationRenderer.ts`, `PartnersAndProfilesService.ts`, `PlatformOperationsService.ts` | **NATIVE-TS + OBSIDIAN** | `ScopePolicy`, strict CSP iframe, active `/health` probe, `runDoctor` | `PRODUCTION INTEGRATED` / `SIMULATED VERIFIED` | `Phase7VisualsAndExternalHealth.test.ts`, `Phase6FullIntegration.test.ts` | Strict CSP HTML sandbox (`G-09`), active `/health` channel probing (`G-16`), fail-closed Vault scope; interactive desktop GUI smoke remains `BLOCKED` (`V-01`) |

---

## 4. Phase 7 Closure Status (Ready for Phase 8 Review)

- **Phase 7.1 (`ec72fb7`)**: Closed `G-03` (`claudian_search_knowledge` + auto Vault→RAG re-chunking) and `G-04` (AI L3 `profile.md` consolidation).
- **Phase 7.2 & 7.3 (`fbdfc8b`)**: Closed `G-05` (AI-generated quote-validated question cards, forced turn-end, grading & repair) and `G-06`–`G-08` (all 19 Interactive Book block renderers, inline edit, Page Chat, Reading/Video, Notebooks/Co-Writer auth, Flashcards, Exam Mimic, Deep Solve hints/follow-ups).
- **Phase 7.4 & 7.6 (`510341e`)**: Closed `G-09` (all 8 visualizer renderers + strict CSP HTML sandbox), `G-10` (media sidecar progress/cancel/health), and `G-16` (real `/health` channel connectivity reporting).
- **Phase 7.5 & 7.7 (`1d00b54`)**: Closed `G-12` (isolated learner profiles), `G-13` (complete secret-redacted backup/restore), `G-14` (production module activation enforcement), `G-15` (full Platform modal workflows), and cross-module E2E verification (`Phase7CrossModuleE2E.test.ts`).
- **Ecosystem Integration Rounds (`0c0c14c`, `78b62fa`, TaskNotes Round 1)**:
  - **Excalidraw & Canvas (`0c0c14c`)**: Typed `EcosystemIntegration` boundary, `ExcalidrawIntegration`, `CanvasIntegration`, explicit confirmation modal, `SurfaceProtocol` nested HTML simulation markup compatibility, and Obsidian desktop verification.
  - **PDF / PDF++ Round 1 (`78b62fa`)**: Native PDF viewer + optional `pdf-plus` capability detection (`PdfIntegration`), read-only PDF guarantee, deduplicated `SourceGroundingService` PDF citations & deleted/moved PDF checks, authorized Markdown study note annotations, and untrusted PDF prompt framing.
  - **TaskNotes Round 1 (`de0e544`)**: Optional `TaskNotesIntegration` adapter over official TaskNotes v5.0.5 JS Runtime API (`apiVersion: 1`, all 8 capabilities + Obsidian Bases verified), single-authority task/time/Pomodoro integration, `source`/`correlationId` loop-safe event sync, `TutorLearningModal` linked task progress + direct open entry points, strict mastery-evidence isolation, and 8/8 real Obsidian desktop tests (A–H) passed.
  - **Spaced Repetition Round 1 (`d5be19d`)**: Pure Markdown interop (`SpacedRepetitionMarkdown.ts`: `::`, `:::`, multiline `?`/`??`, cloze `==...==`, read-only `<!--SR:...-->` parser) + optional `SpacedRepetitionIntegration` adapter preserving all 3 built-in SRS engines, single-scheduler authority, deduplicated authorized deck creation, `LearningDeckLink` persistence, self-reported recall trace isolation (never mutating `MasteryEngine`), and desktop verification in `super tutor protype` (external `obsidian-spaced-repetition` absent, honest fallback & built-in SRS independence verified).
- **Slice 4.7 — Interactive Learning Behaviors (`a79fb5a`, `442b273`)**:
  - **Part 1 (`a79fb5a`)**: Independent review + full closure of `GuidedAssessment.ts`, `SurfaceQuiz.ts`, and `LearningEngineCoordinator.ts` (`diagnostic` cross-module prerequisite DFS backtracking & anchor return, `pretest` baseline-only non-polluting grading, `retrieval_practice` 2-in-a-row independent recall, `module_test` no-hint deferred-feedback exam with per-KP breakdown, and strict guard preventing assisted answers from inflating qualitative mastery or SRS). Verified live in `super tutor protype` with real AI Provider (`openai-codex/gpt-6.2-sol`).
  - **Part 2 (`442b273`)**: Pure pedagogical controller module `BookBlockBehaviors.ts` + full interactive UI & live `BookReader.ts` wiring for all remaining Interactive Book Blocks (`error_diagnosis`, `concept_graph`, `flash_cards`, `deep_dive`, `interactive`, `timeline`, `progress_dashboard`, `callout`, `code`, `figure`, `animation`, `section`, `user_note`, `text`), preserving strict flashcard-mastery isolation, 3 separate SRS engines (`adaptiveDue` accurately filtered by `nextReviewAtMs <= Date.now()`), and `SurfaceProtocol` sandbox security. Independently reviewed (`tokless-reviewer` PASS) and verified live in `super tutor protype`.
- **Slice 4.7.1 — Interactive Learning UX Acceptance & Hardening**:
  - Live Obsidian `BookReader` UI acceptance across all **19/19 Interactive Book Blocks** (0 invalid blocks, cross-chapter state persistence restored, `dev:errors` clean).
  - Complete live learning-loop acceptance with real Vault note (`项目管理.md`) and real AI Provider (`openai-codex/gpt-6.2-sol`), verifying curriculum → question card → wrong/assisted/independent grading → L1 Memory ULID traces (`2026-12-13.jsonl`) → Mastery & Next-Objective adaptation (`teach -> complete`).
  - Hardened Dark/Light theme CSS (`learning-shell.css`, `interactive-surfaces.css`), flex action bars, active ARIA/focus states, `progress_dashboard` live auto-refresh on `st-assessed`, and `createCurriculumDraft` null-content guard. Independent review (`tokless-reviewer`) PASS (0 blockers). See `SLICE_4_7_1_UX_ACCEPTANCE_REPORT.md`.
- **Slice 5 — Knowledge Graph & Interactive Mind Maps**:
  - Unified `KnowledgeGraphModels.ts` engine (4 node kinds, 6 relation types, prerequisite DAG acyclicity vs cycle-allowed general relations, duplicate detection/merge, optimistic-concurrency collaborative AI patch engine preserving user edits, undo/redo, Canvas/Excalidraw op projection).
  - Profile-scoped `KnowledgeGraphService.ts` (AI draft preview/approval, `ai_inferred` provenance enforcement, collaborative AI branch expansion/gap-filling, read-only live `MasteryEngine` overlay, `reloadProfileScopedStores()` isolation) + interactive SVG `KnowledgeGraphModal.ts` (zoom/pan/drag/keyboard, relation filters, prerequisite tracing, Canvas & Excalidraw export with authority/revision tracking).
  - Section 9 SRS consistency audit: explicitly labeled book-local flashcard self-check separately from the 3 formal SRS engines.
  - Independent review (`tokless-reviewer`) PASS, 20/20 Vitest + TypeScript + ESLint + 35/35 Architecture Boundaries + live Obsidian desktop acceptance (A–J) verified. See `SLICE_5_KNOWLEDGE_GRAPH_ACCEPTANCE_REPORT.md`.
- **Slice 5.7 — Knowledge Graph Functional Closure & Interactive Learning Integration**:
  - Embedded unified graph workspace inside `LearningShell` C region with Expand/Restore, Pop-out `KnowledgeGraphModal`, `BookReader` `← Back to chapter` roundtrip, and `locate-in-knowledge-graph` command.
  - Multi-source AI graph generator (`KnowledgeGraphGenerator.ts`) supporting Markdown, PDF (page-range single read), EPUB (ZIP bounds-checked), Interactive Books, folders, KBs, `HybridRetrievalService`, conversation excerpt, and learning paths with `EvidenceRef` binding, citation verification, explicit `fallbackReason`, serialized `persist()`, and strict `ai_inferred` provenance enforcement.
  - 4-tab node learning panel (`Understand` / `Practice` / `Diagnose` / `Manage`) with `kpId`-pinned `SurfaceQuiz`, read-only `getKpDiagnostics`, `addObjectiveToTopic`, `NoteFlashcardSrs` scheduling, full edge editing/reversal/deletion, `computePatchDiff` preview with user-edit protection, `KnowledgeGraphEcosystem.ts` Canvas/Excalidraw incremental patch & conflict detection (`linkedElementMap`), and JSON-escaped `conversationId`-scoped `buildTeachingContextBlock`.
  - `tokless-reviewer` independent review findings (2 `BLOCKING`, 7 `MAJOR`, key `MINOR`) all resolved; ESLint 0/0, Architecture 35/35, Slice 5.7 Vitest 37/37, production build + SHA-256 verified in `super tutor protype`, live Codex extraction (`aiGenerated: true`), Canvas conflict+patch, and full Obsidian quit/cold-restart recovery (`AFTER_QUIT_PIDS=NONE`) PASS. See `SLICE_5_7_KNOWLEDGE_GRAPH_CLOSURE_REPORT.md`.
- **Next Gate**: Pause after Slice 5.7; await user decision before assigning next agent or starting Slice 6.
