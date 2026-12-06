# Report 4 — Memory and Knowledge Audit (HKUDS/DeepTutor)

> **Scope**: Phases B-C (Memory Architecture), B-E (RAG & Knowledge Architecture), B-F (Obsidian Integration), plus Phase C implementation verification.  
> **Confidence**: **High** — Directly verified against local source under [`deeptutor/services/memory/`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/services/memory), [`deeptutor/services/rag/`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/services/rag), [`deeptutor/services/parsing/`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/services/parsing), [`deeptutor/knowledge/`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/knowledge), [`deeptutor/capabilities/obsidian/`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/capabilities/obsidian), [`deeptutor/co_writer/`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/co_writer), and [`packages/chat-engine/src/tools/`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/packages/chat-engine/src/tools).

---

## 1. Memory Architecture (Phase B-C)

### 1.1 Zero-Vector, File-Backed Three-Layer Memory Design
Contrary to typical vector-DB memory designs (e.g., Mem0/Zep), DeepTutor's long-term user memory uses **zero vector databases and zero SQLite** — it is 100% human-readable Markdown + JSONL + JSON under each user's scoped memory directory ([`deeptutor/services/memory/paths.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/services/memory/paths.py#L33-L95)):

```mermaid
flowchart LR
    subgraph L1["L1: Raw Activity (7 Surfaces)"]
        Trace["trace/<surface>/YYYY-MM-DD.jsonl<br/>(4 emitters only)"]
        Snap["Live Snapshot Adapters<br/>chat, notebook, quiz, kb, book, partner, cowriter"]
    end

    subgraph Cons["Manual Consolidation Engine (RunManager + SSE + Undo)"]
        Upd["update (id-set diff + LLM + ref validation)"]
        Aud["audit (untruncated evidence + line edits)"]
        Ded["dedup (iterative <=3 passes, replace/delete)"]
        Mrg["merge (no-LLM deterministic footnote dedup)"]
    end

    subgraph L2["L2: Per-Surface Markdown"]
        L2Doc["L2/<surface>.md + .meta.json<br/>- fact [^1] <!--m_ULID--><br/>[^1]: surface:entity_id"]
    end

    subgraph L3["L3: Cross-Surface Profile (4 Slots)"]
        L3Auto["recent.md / profile.md / scope.md<br/>(bare surface footnotes)"]
        L3Pref["preferences.md<br/>(NEVER auto-consolidated; write_memory only)"]
    end

    subgraph Runtime["Chat & Partner Runtime (On-Demand Tools)"]
        Read["read_memory / partner_read<br/>(TS native O_NOFOLLOW, 2 MiB cap)"]
        Write["write_memory<br/>(exact normalized dedup -> preferences.md)"]
    end

    Trace --> Upd
    Snap --> Upd
    Upd --> L2Doc
    L2Doc --> Aud
    L2Doc --> Ded
    L2Doc --> Mrg
    L2Doc --> Upd
    Upd --> L3Auto
    L3Auto --> Read
    L3Pref --> Read
    Write --> L3Pref
    Write -.->|"emits chat:preference_stated"| Trace
```

- **Exact Markdown Provenance Schema** ([`deeptutor/services/memory/document.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/services/memory/document.py#L1-L68)):
  - Pure idempotent parser/serializer (`serialize(parse(x)) == x`, no I/O, no LLM).
  - Bullets carry stable 26-char ULID HTML comment anchors (`<!--m_01...-->`) and integer superscript footnotes (`[^1]`) mapped at file bottom (`[^1]: notebook:abc`) so duplicate citations collapse cleanly.
  - L3 files (`recent`, `profile`, `scope`, `preferences`) cite **bare surface names** (`chat`, `notebook`), while `preferences.md` is strictly excluded from auto-consolidation (`store.py:154-155`, `update.py:377-378`) and written only via `write_memory` or manual user edits.
- **L1 Input Reality**: `TraceEvent` JSONL is emitted in only **4 sites** (`rag/service.py:247` `kb:query`, `session/turns/executor.py:983` `chat:query`, `tools/builtin/__init__.py:1487` `chat:preference_stated`, `tools/partner_memory.py:196`). Most L1 evidence is pulled lazily by **live snapshot adapters** (`snapshot/adapters.py:113-618`) diffing workspace SQLite DBs & files via `EntityStamp` fingerprints (`snapshot/diff.py`).

### 1.2 Consolidation, Undo, Decay & UI Truths
- **100% Manually Triggered**: Consolidation runs ONLY on explicit API calls (`POST /api/memory/runs/start`, [`routers/memory.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/api/routers/memory.py#L308-L350)) managed by `RunManager` (`consolidator/runs.py:118-379`) with SSE replay, cooperative cancel, and **atomic per-step undo checkpoints** (`POST /runs/{run_id}/undo`). There is **no background cron consolidation** (`schedule_memory_reclaim` in `runtime/memory_reclaim.py` is Python heap/RSS GC).
- **Zero Automated Forgetting / Decay**: No TTL, exponential decay, or salience scoring exists on L2/L3 facts. Recency exists solely as a 7-day lookback in `recall.py` and prose guidance ("last 1–4 weeks") in `update_l3.yaml`.
- **What `/memory/resolve` and `/memory/graph` Actually Do**:
  - `/memory/resolve` ([`web/app/(utility)/memory/resolve/page.tsx`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/web/app/(utility)/memory/resolve/page.tsx#L1-L105)) is **NOT conflict resolution** — it is a URL redirector mapping an `m_<ULID>` citation to `/memory/l2/<surface>?focus=<entry_id>`.
  - `/memory/graph` ([`web/lib/memory-graph.ts`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/web/lib/memory-graph.ts#L1-L762)) builds a client-side concentric SVG provenance graph (L1 → L2 → L3 `profile`/`recent`/`scope`, omitting `preferences`) from footnote links.

### 1.3 Runtime Consumption & Separate Short-Term History
- **On-Demand Tool Pull (Not Passive System-Prompt Stuffing)**:
  - `read_memory` is auto-mounted only when `user_has_memory()` is true (`agents/_shared/tool_composition.py:57, 390-409`) and returns `MemoryStore.read_l3_concat()`. In `typescript-native` mode, [`packages/chat-engine/src/tools/read-memory.ts`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/packages/chat-engine/src/tools/read-memory.ts#L15-L60) reads `<root>/L3/{recent,profile,scope,preferences}.md` natively with `O_NOFOLLOW`, realpath containment, and a 2 MiB cap.
  - `write_memory` appends/edits `L3/preferences.md` (≤240 chars, exact normalized dedup) and emits `chat:preference_stated`.
  - Partner runtime mounts `partner_read` (owner read-only L3 + partner own L3), `partner_memorize`, and `partner_search` (substring scan across partner transcripts), plus JSONL `WhiteboardMemory` for Partner Groups.
  - `recall.py` (stamps-only 7-day scan) has **only one production caller**: proactive chat starter suggestions (`services/suggestions.py:409-410`).
- **Separate Short-Term Conversation Compaction**: Handled independently in `ContextBuilder` (`services/session/context_builder.py`) and `MasteryContextBuilder` ([`capabilities/mastery/memory.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/capabilities/mastery/memory.py#L180-L431)), which folds older turns into SQLite `sessions.compressed_summary` while retaining oversized raw exchanges as `history_sources` retrievable via `read_source`.
- **Offline Eval Only**: `services/memory/evaluation.py` & `evaluation_rag.py` (`RawHistoryRAG`) have **zero production callers**.

---

## 2. RAG & Knowledge Architecture (Phase B-E)

### 2.1 Knowledge Base Taxonomy & 7 Pluggable Parsers
- **Indexed vs. 8 Connected Pointer KBs** ([`deeptutor/knowledge/kb_types.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/knowledge/kb_types.py#L103-L123)):
  - Retrievable via `rag`: default indexed KBs + pointers (`linked`, `lightrag_server`, `ima`, `weknora`, `kiwix`).
  - Excluded from `rag` (`NON_RETRIEVABLE_KB_TYPES`): `obsidian`, `subagent`, `marginnote4` (handled via dedicated `KnowledgeCapability` tools).
- **7 Document Parsers** ([`services/parsing/engines/factory.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/services/parsing/engines/factory.py#L70-L146)) backed by a shared content-hashed parse cache (`parsing/cache.py`): `text_only` (zero-dep fallback), `mineru` (best layout/LaTeX/tables + `content_list` JSON), `docling`, `markitdown`, `pymupdf4llm`, `liteparse`, and remote `tika`.

### 2.2 Nine Registered RAG Pipelines ([`services/rag/factory.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/services/rag/factory.py#L37-L61))
Every indexed KB uses flat versioned directories (`version-N/` via `index_versioning.py`) and records an immutable embedding fingerprint (`embedding_binding.py`):

1. **`llamaindex` (Default)** (`services/rag/pipelines/llamaindex/`):
   - **Chunking**: `SentenceSplitter` (`chunk_size=512`, `chunk_overlap=50`) with untimed NLTK Punkt tokenizer (avoiding NLTK 3.10.4 ReDoS); strips PDF page furniture (`header`/`footer`/`page_number`, `source_pages.py:21, 110-241`); optional VLM image captions.
   - **Vector Store**: Custom `_CosineFaissVectorStore` (`vector_store.py:114-275`, L2-normalized `IndexFlatIP` default or `IndexHNSWFlat` `m=32/efC=200/efS=64`, binary serialized; **no pickle**), falling back to JSON `SimpleVectorStore` if `faiss-cpu` is absent or dimensions vary.
   - **Hybrid Retrieval**: Default profile = `hybrid` combining dense vector (`2x top_k`) + **`bm25s`** lexical sidecar (`bm25/`) fused via **`QueryFusionRetriever` (Reciprocal Rank Fusion / RRF)**. Supports document-scoped retrieval (`retrieve_scoped_nodes`, `retrievers.py:355-436`) via temporary LRU-cached scoped FAISS index reconstruction.
2. **`lightrag`**: Local `lightrag-hku==1.5.7` (`kv_store_*.json`, `vdb_*.json`, `graph_chunk_entity_relation.graphml`), role-split LLMs (`extract`/`vlm`/`query`), modes `naive|local|global|hybrid|mix`.
3. **`graphrag`**: Local `microsoft/graphrag` Parquet entity/relation/community tables (`community_level=2`), modes `local|global|drift|basic`.
4. **`pageindex` / `pageindex-oss`**: Tree-indexed **Reasoning-as-Retrieval** — explicitly rejects `RAGService.search()` (`service.py:137-149`) and mounts agent-loop navigation tools (`pageindex_*`).
5. **External HTTP Providers**: `lightrag-server`, `ima`, `weknora`, `kiwix`.

### 2.3 Reranking, Query Rewriting, Visual Grounding & Verified Limitations
- **Local CrossEncoder Reranker Subprocess** ([`llamaindex/rerank_worker.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/services/rag/pipelines/llamaindex/rerank_worker.py#L3)): Runs `sentence-transformers` CrossEncoder in an isolated subprocess with idle auto-shutdown specifically to prevent macOS `faiss-cpu` + `torch` dual `libomp.dylib` crashes. **No external API reranker exists.**
- **Query Rewriting** (`services/rag/query_rewrite.py:1-176`): Fail-open single-query `standalone` rewrite (off by default); `multi_query` is unimplemented.
- **PDF Visual Grounding (`SourceRef`)** ([`source_pages.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/services/rag/source_pages.py), [`source_visuals.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/services/rag/source_visuals.py)): Anchors chunks to `(kb_ref, document_key, source_digest, page_index, crop)` with normalized coordinates `[0,1]` and SHA-256 verification; rendered on demand via PyMuPDF at `GET /api/knowledge-bases/{kb_name}/source-page`. *(Note: `@recogito/text-annotator` in `web/` is used only for Reading highlights, not RAG PDF crops.)*
- **Multi-User KB Isolation** (`multi_user/knowledge_access.py:92-261`): Users see only their own KBs (`user:kb:<name>`) + assigned admin KBs (`admin:kb:<name>`), which are strictly read-only (`AccessError(403)` on write).
- **Verified RAG Gaps**:
  1. **Stale Vectors on Document Delete** ([`knowledge/add_documents.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/knowledge/add_documents.py#L136-L195)): `remove_raw_document()` deletes the raw file, parse cache, visual assets, and `metadata.json` hash, **but leaves vectors/nodes orphaned in LlamaIndex, LightRAG, and GraphRAG** until a full re-index (only `PageIndexPipeline` supports per-doc deletion).
  2. **Dead `SmartRetriever`**: `services/rag/smart_retriever.py` / `RAGService.smart_retrieve()` has **zero production callers**.
  3. **No KB Knowledge Graph UI**: LightRAG and GraphRAG persist entity/relation graphs on disk, but `web/` has **no visualization UI** for KB graphs.

---

## 3. Obsidian Integration & Note Systems (Phase B-F)

### 3.1 Verified Fact: DeepTutor Has a Live Filesystem `ObsidianCapability` (Not an Obsidian Plugin)
DeepTutor ships a real, zero-index **local filesystem Obsidian Vault integration** ([`deeptutor/capabilities/obsidian/`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/capabilities/obsidian/vault.py#L1-L80), registered in `modules/manifests/knowledge.json:28-83`):
- **Registration**: Connected as a pointer KB (`type: "obsidian"`, `vault_path`) via `POST /api/knowledge-bases/connect-obsidian` (`routers/knowledge.py:2239-2273`, guarded by `assert_path_allowed`, exposed in `CreateKbModal.tsx`).
- **Turn Ownership**: `ObsidianCapability` (`capability.py:25-91`) acts as an exclusive `KnowledgeCapability` injecting server-side `_vault_path` (`augment_kwargs`, L72–87) so the LLM cannot escape the vault. Also mounts 3 read-only tools inside Deep Research (`agents/research/pipeline.py:116-124`).
- **9 Pure-FS Tools** (`capabilities/obsidian/tools.py`, `vault.py:1-341`):
  - **Read (6)**: `obsidian_search` (substring), `obsidian_read` (bare name/path + YAML frontmatter split, lossy UTF-8 `_read_text`), `obsidian_list`, `obsidian_backlinks` (`[[wikilinks]]`/`![[embeds]]`), `obsidian_links`, `obsidian_tags` (frontmatter + inline `#nested/tag`). Ignores `.obsidian`, `.trash`, `.git`.
  - **Additive-Only Write (3)**: `obsidian_create_note` (refuses overwrite), `obsidian_append` (strict UTF-8 `_read_text_exact` refusal on bad bytes so files are never corrupted with U+FFFD), `obsidian_set_property` (`yaml.safe_dump`). Never edits-in-place or deletes prose.

### 3.2 Disconnected Internal Note Systems (Co-Writer & Notebooks)
Completely separate from Obsidian, DeepTutor maintains:
1. **Co-Writer (`@blocknote/react` 0.56.0)** (`co_writer/`, `notes/`): Persists BlockNote JSON + derived Markdown in `documents/doc_<id>/manifest.json` + flashcard `review.json`; backlinks (`routers/co_writer.py:953-963`) check literal `f"/co-writer/{doc_id}"` URL substrings (not wikilinks).
2. **Notebooks** (`services/notebook/`): JSON collections of saved Q&A/favorites with Markdown export.

### 3.3 Gap Analysis vs. a Genuine Obsidian-Native Architecture
1. **External App, Not In-Obsidian**: Zero Obsidian plugin API (`Vault`, `MetadataCache`, `Workspace`, `ItemView`), zero `.obsidian` config awareness, zero file watcher (`FSEvents`/`inotify`), and **no Web UI vault browser/editor/graph** (vault is accessible only through chat/research tool calls).
2. **O(N) Full-Vault Disk Scans**: Every `obsidian_search`, `obsidian_backlinks`, `obsidian_tags`, and `resolve_note` walks `root.rglob("*.md")` and reads every file synchronously from disk (`vault.py:47-52`). No cached metadata/link index, no `aliases` frontmatter resolution, no heading/block-ref (`#heading`, `^block-id`) targeting, no `.canvas` support, and no semantic/hybrid search over vault notes.
3. **Siloed Learning & Memory State**: Co-Writer notes, Notebooks, Mastery paths, and L1–L3 Memory live in DeepTutor's own app directories and never integrate with the user's Obsidian vault structure or links.

---

## 4. Phase C Verification Matrix

| Capability | Defined & Initialized | Primary Callers | Storage | UI Wired? | Tests? | Verified Gaps / Dead Code |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Memory L1–L3 + Consolidator** | `services/memory/*`, startup v1 migration in `api/main.py:330` | `routers/memory.py`, `ReadMemoryTool`/`WriteMemoryTool`, CLI | Plain MD + JSONL + JSON | Yes (`/memory/**`) | 25+ files | Manual trigger only; zero decay; `guards.py` & `_shims.py` legacy; `/memory/resolve` is redirect shim only |
| **Native TS `read_memory`** | `packages/chat-engine/src/tools/read-memory.ts` | `ToolDispatcher` | Reads `L3/*.md` (`O_NOFOLLOW`, 2 MiB) | Indirect | Yes | Read-only; `write_memory` remains Python-side |
| **Memory `recall.py` & `evaluation*.py`** | `services/memory/{recall,evaluation*}.py` | `suggestions.py` (`recall` only); tests (`evaluation` only) | Read-only / temp dirs | Indirect / No | Yes | `evaluation*.py` is strictly offline research harness (0 prod callers) |
| **RAG Core (9 Pipelines) + 7 Parsers** | `services/rag/*`, `services/parsing/*` | `RAGTool`, `routers/knowledge.py`, `add_documents.py` | `version-N/` (FAISS+BM25s / LightRAG / GraphRAG / PageIndex) | Yes (`/knowledge-bases/**`) | 50+ files | `SmartRetriever` dead in prod; `remove_raw_document` orphans vectors; no KB graph UI; no API reranker; `multi_query` unimplemented |
| **PDF Visual Grounding (`SourceRef`)** | `services/rag/source_{pages,visuals}.py` | `routers/knowledge.py:3408`, Mastery UI | `source_pages.json`, `visual_assets/` | Yes (`KbVisualCoverage`, `MasterySourcePresentation`) | Yes | PDF-only (≤512 MiB); PyMuPDF dependency carries AGPL-3.0 caution |
| **Obsidian Live-FS Capability** | `capabilities/obsidian/*`, `modules/manifests/knowledge.json` | Chat loop (`KnowledgeCapability`), Deep Research (3 read tools) | User's vault `.md` files (no copy) | Partial (connect modal only; no browser/editor) | 4 test suites | O(N) disk scans; no index/cache; no aliases/block-refs/`.canvas`; additive-only writes; no Obsidian plugin |
| **Co-Writer / BlockNote & Notebooks** | `co_writer/*`, `notes/*`, `services/notebook/*` | `routers/{co_writer,notebook}.py` | BlockNote JSON + `review.json`; Notebook JSON | Yes (`/co-writer`, `/notebooks`) | 20+ files | Separate from Obsidian; URL-substring backlinks; siloed flashcard SRS |
