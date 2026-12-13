# Interactive Books
4.1 starts at f23beef. Its parent 18d0aeb was the starting point of Slice 3. GitHub, local main and the installed hashes matched the Slice 3 report.

[Python contract](https://github.com/HKUDS/DeepTutor/blob/1961fbe95a16f03c9e0b79834c4b9344454e42a0/deeptutor/book/models.py) has 19 entries. The local DeepTutor web BlockRenderer switches on 13. Body changes apply to text and callout. User notes are separately editable. Preserve those three permissions. Never execute imported code or write to original materials.

| Existing authority | Reuse | Gap and sequence |
|---|---|---|
| SurfaceModels, ReadingAndBooksService | book → chapter → page → block, edits and export | 4.1 normalize payload into data, preserve IDs, reject unknown types |
| Unified workspace, StudyContext, SourceGroundingService | profile, conversation, citation verification | 4.2 navigate headings and pages in interactive pane |
| SurfaceProtocol, InteractiveSurfaceRuntime | validated descriptions and sandbox | 4.3 replace placeholder prose in reader with controllers |
| Chat execution, memory, HybridRetrievalService | active chat and selected evidence | 4.4 explicit selection, no automatic library disclosure |
| LearningEngineCoordinator, AssessmentLedger, MasteryEngine, TutorPolicy | graded evidence → policy → context | 4.5 bind questions to objectives, never count reading |
| TutorRuntimeComposition, NotebookAndFlashcardsService | managed storage and existing notebooks | 4.6 scoped state, avoid duplicating SRS or ecosystem records |

BookRegistry maps each type to a controller. Six guided types lack matching cases in the inspected web renderer. 21 contract checks passed including 19 type cases. These do not establish runtime behavior.

4.2 adds a native reader for stored books and Markdown headings, with search, bookmarks and notes. Registry and shell regressions passed (23). Direct reader checks pending.

4.3 adds 19 disclosure and controller routes. 40 registry and DOM cases passed. Surface mounts are spies in DOM tests. Only validated SurfaceProtocol payloads execute. Video and image paths are vault-local.

4.4 adds range verification, nine tutor intents and append-only approval. 42 regression cases passed. Generated content is personal and the original remains unchanged.

4.5 links path and chapter, scopes surface identifiers and validates source before mounting quizzes. 44 related tests including Phase7 and TypeScript passed. This does not establish full rubric or SRS coverage.

## 4.6 Integration and acceptance, 2026-12-13

The source tree is super-tutor-plugin. The installed target was /Users/mectvoov/Desktop/me/obsidian/ST/super tutor protype/.obsidian/plugins/super-tutor. No vault files are in the delivery. The pre-install backup is /private/tmp/st-s4.xG1r6B.

### Controller matrix

BookRegistry recognizes the 19 Python names. BookContent consumes local BookBlock records. These are adapter contracts, not a lossless DeepTutor file importer. Personal text edits and AI additions never write through to source files. All blocks have persisted disclosure. All 19 were tested for dispatch and permissions, with test doubles for surface mounting. Desktop proof below covers a subset.

| Block | Input and interaction | Scope or limitation |
|---|---|---|
| text | content, personal edit, undo/redo | original protected, undo history in memory |
| callout | content as aside, personal edit | local override |
| user_note | learner text, save and undo | separate from chapter annotation |
| figure | local image or validated Mermaid/chart surface | no raw SVG execution |
| interactive | validated simulation and board surfaces | arbitrary upstream HTML refused |
| animation | local mp4, webm, ogv playback | pause position, no remote fetching |
| code | literal source and copy | no execution |
| timeline | events, select and advance | selected item |
| flash_cards | cards, reveal and hide | no independent recall credit |
| section | subsections and intro | no nested chapter compilation |
| deep_dive | content, answer disclosure | no automatic enrichment |
| concept_graph | nodes and descriptions | node selection only, no edge traversal |
| quiz | scoped question generation and grading | real fill-in tested |
| diagnostic | quiz route | placement logic pending |
| pretest | quiz route | independent baseline semantics pending |
| retrieval_practice | quiz route | independent scheduling pending |
| error_diagnosis | ledger summary and retry | uses existing error classification |
| module_test | quiz route | aggregated exam pending |
| progress_dashboard | refresh evidence, hints, errors | detailed mastery in workspace context |

### Integration boundaries

Reader → scoped StudyContext adapter → existing InteractiveSurfaceRuntime → SurfaceQuiz → LearningEngineCoordinator → AssessmentLedger → MasteryEngine and TutorPolicy. Existing deterministic grading can escalate to SemanticJudgeService. No new SRS, provider or ecosystem writer. Reading and manipulating sliders never call the grader. Existing optional Excalidraw, Canvas, TaskNotes, Spaced Repetition and Bases integrations were left unchanged and were not individually verified here.

Markdown headings retain exact offsets. PDF.js text uses 1-based page references. No scanned OCR. EPUB is a local, bounded, unencrypted ZIP/XML text reader with spine paths and paragraph separators. EPUB EvidenceRef and desktop EPUB verification are pending. PDF and EPUB limit compressed input to 64 MiB and EPUB limits decoded text to 16 MiB. Large PDFs are eagerly read. Folder filtering searches vault paths. A dedicated indexed KB catalog is pending. Bookmarks and additions use page indices, so reordering chapters may require manual reconciliation. Range matching fails closed for ambiguous text. User input is not overwritten by AI. The reader can append a previewed answer to a personal chapter, not silently rewrite a book. The AI sees explicitly selected material, topic memory and existing committed surface feedback, not a complete representation of every block.

### Independent evidence

- Local sequence 1d0d69f, 528d7dd, 08d70dd, 7a3c950, 4da043e, followed by the integration commit containing this report.
- Node 24.16.0. npm run typecheck, npm run lint, npm run test:architecture (35/35), npm run build passed. npm run test:unit -- BookSources.dom BookRegistry BookContent.dom StudyContext Phase7CrossModuleE2E LearningShell SurfaceProtocol InteractiveSurfaceRuntime ReadingAndBooks ran 57 passing tests in 7 files. This is targeted coverage. No full-suite claim. The prior provider timeout and MainTurnExecution failures were not rechecked.
- DOM fixtures include a synthetic compressed EPUB and a malformed archive. Lint found unsafe data access. Three tests exposed cards leaking into timeline, section and graph dispatch. Fixed and rerun.
- Real Obsidian CLI, real Codex, existing ST-Lab-Delta-527.pdf page 2, topic st-motion-527. Corrected selection whitespace after DOM selection collapsed repeated spaces. Codex explained inverse speed, generated a parameterized chart and quiz. Confirmed chapter insert. Distance 12 → 24 changed the endpoint from 1.5 → 3. Codex used 24/8 and asked about 4 seconds. Generated fill-in showed verified page 2. One hint then 36 instead of 4 produced numeric mismatch, application error, evidence 1 → 2, hints 0 → 1, 0% mastery and assess Recover speed. Real AI explained 12 ÷ 3 versus 12 × 3 and linked it to 24 ÷ 8.
- Switching to ST-Workspace-Verification.md removed the simulation. Returning and locating the associated chapter restored it. Another chat showed no book or slider. Returning restored both. After an ordinary quit PID 75739 exited and PID 84036 restored the page, bookmark, 24 and attempt surface_card_e9c919cc-abcb-4f4a-94c4-bf464e913dc1. The live lesson preceded final stale-preview hardening. Restart was on the final files.
- Not verified here: complete textbook, profile switching, all question modalities and SRS engines, independent mastery advancement, every inline intent, all upstream payload variants, external plugins, long-term migration and concurrent windows. No independent agent review. This is partial Slice 4 acceptance.

### Installed SHA-256

| File | Digest |
|---|---|
| main.js | d0ba5bf8aa1821c12f58c07dc23789b137c8e438042d5655de1d63095fc940de |
| manifest.json | 87f8966d3d086341ac42bdb3b018c739ec72b235b6a07ace571c27271808a3bf |
| styles.css | 6070cb57433365a8a58118cffddedaca250c548606bf67fbbeee887b390d807a |
