# Super Tutor — Optional External Dependency & Sidecar Configuration Guide

> **Design Principle**: Super Tutor works 100% natively inside Obsidian desktop for core chat, 8 AI providers, L1–L3 Markdown memory, Obsidian Vault indexing, BM25+RRF hybrid retrieval, Learning Engine (Curriculum, Mastery, Assessment, all 3 SRS engines), Reading, Interactive Books (19 blocks), Notebooks/Co-Writer, Deep Questions/Solve, Journal, Research, all 8 visualizers, Calendar, Task Board, Analytics, Isolated Learner Profiles, Backup/Restore, and Doctor.  
> Heavy non-JS runtimes and external messaging bridges are strictly **opt-in**, never auto-installed, never auto-activated, and require explicit user configuration and authorization.

---

## 1. Document Parsing Sidecars (`DocumentParserService`)

Native `text_only` parsing (Markdown, plaintext, HTML, basic PDF text) works out of the box with zero external dependencies. No AGPL libraries (such as PyMuPDF) are bundled in Super Tutor.

| Engine ID | Mode | Purpose | Expected Endpoint Contract |
| :--- | :--- | :--- | :--- |
| `text_only` | Built-in | Markdown, TXT, HTML, basic PDF | None (native TypeScript) |
| `mineru` | Opt-in Sidecar | Complex academic PDFs, formulas, tables | `POST <endpoint>` (JSON `{ filename, contentBase64, engine }`, optional `Authorization: Bearer <key>`) |
| `docling` | Opt-in Sidecar | PDF / Office / DOCX / PPTX layout parsing | Same HTTP JSON contract |
| `markitdown` | Opt-in Sidecar | Office / HTML / EPUB to Markdown | Same HTTP JSON contract |
| `pymupdf4llm` | Opt-in Sidecar | Fast PDF-to-Markdown extraction | Same HTTP JSON contract |
| `liteparse` | Opt-in Sidecar | Lightweight document parsing | Same HTTP JSON contract |
| `tika` | Opt-in External | Apache Tika Server (`text/plain` extraction) | Same HTTP bridge contract |

---

## 2. External RAG & Knowledge Base Endpoints (`HybridRetrievalService`)

Local `llamaindex` (BM25 + RRF + optional embeddings), local `lightrag`/`graphrag` (1-hop Obsidian wikilink graph boost), and local `pageindex`/`pageindex_oss` (Markdown heading-tree navigation) work locally with zero sidecars.

| Pipeline ID | Purpose | Expected Endpoint Contract |
| :--- | :--- | :--- |
| `lightrag_server` | Full upstream LightRAG entity/community graph server | `POST <endpoint>` returning `{ hits: [{ text, score, sourcePath, title? }] }` |
| `ima` | IMA external knowledge base connector | Same HTTP JSON contract |
| `weknora` | WeKnora external knowledge base connector | Same HTTP JSON contract |
| `kiwix` | Offline Kiwix / ZIM encyclopedia server | Same HTTP JSON contract |

---

## 3. Media Rendering Sidecars (`VisualizerAndMediaService`)

Storyboards, Manim Python scene code, Remotion scene specs, and TTS spoken scripts are always generated natively via your active AI provider. Rendering final MP4/audio files requires an opt-in user-run sidecar:

| Capability | Config Key | Health Probe | Render Contract |
| :--- | :--- | :--- | :--- |
| **Manim Math Animation** | `manimEndpointUrl` | `GET <url>/health` (testable in Surfaces Hub → Visuals and media) | `POST <url>` `{ concept, pythonCode }` → `{ mediaUrl, notes? }` |
| **Remotion Video Lesson** | `remotionEndpointUrl` | `GET <url>/health` | `POST <url>` `{ title, scenes }` → `{ mediaUrl }` |
| **Audio Overview (TTS)** | `ttsEndpointUrl` | `GET <url>/health` | `POST <url>` `{ title, voice, script }` → `{ mediaUrl }` |

All sidecar requests honor `AbortSignal` cancellation, report stage progress via `onProgress`, and return structured `sidecar_not_configured` or `error` statuses when unavailable.

---

## 4. External Messaging Channel Bridges (`PartnersAndProfilesService`)

All 16 DeepTutor IM channels are supported: `dingtalk`, `discord`, `email`, `feishu`, `matrix`, `mattermost`, `mochat`, `msteams`, `napcat`, `qq`, `slack`, `telegram`, `wecom`, `weixin`, `whatsapp`, `zulip`.

- **Explicit Authorization**: A channel cannot be enabled unless `authorizedByUser: true` is explicitly set.
- **Active Health Reporting (`G-16`)**: Configuring a bridge URL leaves `connected: false` and `healthStatus: 'unknown'` until you click **Probe channel health** (in Platform Control Center → Partners and channels), which sends `GET <bridgeEndpointUrl>/health` and updates `connected` based on actual HTTP 2xx reachability.
- **Credential Hygiene**: Bridge API keys and OpenAI-compat keys are automatically redacted (`[REDACTED]`) from all backup snapshots and Doctor diagnostic outputs.
