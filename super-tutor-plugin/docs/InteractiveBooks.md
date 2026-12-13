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
