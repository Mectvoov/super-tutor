# Report 3 — Learning Engine Audit (HKUDS/DeepTutor)

> **Scope**: Phase B-D (Learning Engine — Critical Area) + Phase C 9-Point Verification & Dead-Code Catalog.  
> **Confidence**: **High** — All formulas, constants, state machines, SQLite schemas, bugs, and disconnected models below were verified directly from source code under [`deeptutor/learning/`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/learning), [`deeptutor/capabilities/mastery/`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/capabilities/mastery), [`deeptutor/services/practice/`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/services/practice), [`deeptutor/notes/`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/notes), [`deeptutor/book/`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/book), [`deeptutor/reading/`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/reading), and [`deeptutor/textbook_struct/`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/textbook_struct).

---

## 1. End-to-End Learning Lifecycle (Verified Runtime Execution Path)

```mermaid
flowchart TD
    Goal["1. Goal & Sources<br/>CreateTopicWizard -> POST /topics/draft<br/>ground_topic_sources + generate_topic_draft"]
    Save["2. Commit Path<br/>LearningService.create_topic<br/>CAS write to mastery.db + DAG cycle check"]
    Turn["3. Study/Review Turn<br/>TurnExecutor acquires mastery_path_lease"]
    CardCheck{"User submitted<br/>mastery_answer?"}
    FastGrade["Pre-LLM Grading<br/>MasteryGradeTool (exact / Fraction / visual / LLM Judge)"]
    PreLoop["MasteryLoopCapability.pre_loop<br/>Deterministic MasteryStatusTool -> policy.next_objective()"]
    Policy{"next_objective(progress, now)<br/>Gate-Computed Cursor"}
    TeachProbe["teach / probe / practice / assess<br/>LLM Tutor + mastery_prepare_lesson"]
    QuizTool["mastery_quiz -> bind_questions + prepare_visual<br/>Register MasteryInteraction + FORCE TURN END"]
    QualTool["mastery_assess -> semantic.judge_answers<br/>FINAL_CONFIDENCE = 0.8 + 24h clarification chain"]
    Commit["4. Atomic Commit (LearningStore.mutate)<br/>QuizAttempt + ErrorRecord + LearningEvidence<br/>compute_mastery() + SpacedRepetitionScheduler"]
    QBSync["5. One-Way Sync to Question Bank<br/>record_assessment -> notebook_entries<br/>SQLite Trigger -> practice_review_state (SM-2)"]
    Cal["Calendar Projection<br/>calendar/layers.py (read-only)"]

    Goal --> Save --> Turn --> CardCheck
    CardCheck -->|Yes| FastGrade --> Commit
    FastGrade --> PreLoop
    CardCheck -->|No| PreLoop
    PreLoop --> Policy
    Policy -->|pending| CardCheck
    Policy -->|due mastered review / unmastered KP| TeachProbe
    TeachProbe -->|Quantitative| QuizTool
    TeachProbe -->|Qualitative| QualTool --> Commit
    Commit --> QBSync
    Commit --> Cal
    QBSync --> Cal
```

### Key Architectural Highlights of the Runtime Loop
1. **No Stage Counter — Gate-Computed Cursor** ([`deeptutor/learning/policy.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/learning/policy.py#L281-L389)): `next_objective(progress, now)` computes the next action purely from live mastery & review gates:
   1. `answer_pending` if `progress.pending_question` exists.
   2. `review` if `due_reviews(progress, now)` has a non-deferred mastered KP (ordered by highest `forgetting_risk`).
   3. First unmastered, non-deferred KP in `(module.order, kp_index)` order:
      - `status == "new"` → `teach` if `teaching_strategy == "teach_first"` else `probe` (test-out compression).
      - `status == "learning"` → `assess` if qualitative (`CONCEPT`/`DESIGN`) else `practice` (`MEMORY`/`PROCEDURE`).
   4. `deferred_fallback` if only deferred unmastered KPs remain, else `complete`.
2. **Pre-LLM Card Grading**: When a learner answers an interactive mastery card (`payload.mastery_answer`), `TurnExecutor` ([`learning_adapter.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/services/session/turns/learning_adapter.py#L164-L271)) executes `MasteryGradeTool` **before** calling the chat LLM — delivering zero-LLM-latency deterministic grading and stale-card replay rejection, then injecting the settled verdict via `pre_loop_seed`.
3. **Forced Turn End on Quiz Cards**: `mastery_quiz` calls `_end_turn_on_card()` ([`capabilities/mastery/loop.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/capabilities/mastery/loop.py#L450-L452)), preventing the tutor LLM from accidentally leaking the answer or hallucinating a learner reply in the same turn.
4. **CAS & Concurrency Integrity** ([`deeptutor/learning/storage.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/learning/storage.py#L531-L673)): `<workspace>/learning/v2/mastery.db` (SQLite WAL, 11 tables) enforces optimistic CAS on `mastery_paths.revision`, single mutating turn via `mastery_path_leases`, and a partial unique index `uq_mastery_one_active_interaction` guaranteeing at most 1 active (`registered|awaiting_input|answered`) card per path.

---

## 2. Knowledge Models, Curriculum Generation & Classification

- **4-Class Taxonomy (No Bloom's Taxonomy)** ([`deeptutor/learning/models.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/learning/models.py#L25-L35)):
  - `KnowledgeType`: `MEMORY`, `CONCEPT`, `PROCEDURE`, `DESIGN`.
  - Quantitative types (`MEMORY`, `PROCEDURE`) require numeric mastery score $\ge 0.9$; Qualitative types (`CONCEPT`, `DESIGN`) require boolean qualitative assessment pass.
  - Each `KnowledgePoint` may also declare `required_visual_tasks` (`identification` | `relationship` | `table_graph` | `comparison`), `topic_source_ids`, and `prerequisite_ids`.
- **Mixed-Source Curriculum Generator** ([`topic_generation.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/learning/topic_generation.py#L25-L589)):
  - Accepts up to 16 `TopicSource`s across 9 kinds (`goal`, `book`, `notebook`, `knowledge_base`, `file`, `chat`, `question_bank`, `cowriter`, `partner_group`), capped at 4,000 chars/source and 24,000 chars total.
  - Computes `module_limit_for(sources) = max(8, min(20, unique_source_documents))`, max 7 objectives/module, and emits a `_coverage_report` checking source document coverage (supporting `must_cover` missing-doc regeneration).
  - In-chat `mastery_build` / `mastery_revise` use a 2-phase preview/commit protocol with `state_digest` + `exact_diff` ([`outline_revision.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/learning/outline_revision.py#L12-L75)).
- **Prerequisite DAG — Verified Disconnection**:
  - [`objective_relations.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/learning/objective_relations.py#L72-L128) runs full DFS cycle detection (`Prerequisite cycle: ...`), dangling-ID checks, and source-ID validation on every write.
  - **CRITICAL GAP**: Docstring L3–4 explicitly admits *"Relations are structural metadata in this slice. They do not gate learning or retrieval yet."* `policy.next_objective` **completely ignores `prerequisite_ids`**.
- **Textbook Structuring — Dead Code**: [`deeptutor/textbook_struct/`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/textbook_struct/chapter_rebuild.py) implements a deterministic 4-layer Chinese textbook chapter extractor over MinerU `layout.json`, but has **zero runtime callers** anywhere in the repository (only unit tests).

---

## 3. Exact Mastery Evaluation Formulas & Gates

DeepTutor **does not use BKT, IRT, or ELO**. Its mastery engine is an intentionally simple, swappable recency-weighted estimator ([`deeptutor/learning/mastery.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/learning/mastery.py#L17-L37)):

### 3.1 Mastery Score Formula (Verified Exact)
- **Recency weights** (oldest → newest, sliding window of 5): $w = (0.5,\ 0.7,\ 0.85,\ 0.95,\ 1.0)$.
- **Confidence cap**: $\text{cap}(1) = 0.5$, $\text{cap}(2) = 0.8$, $\text{cap}(n \ge 3) = 1.0$.
- **Eligible inputs**: `not attempt.voided and attempt.independent`, mapping `result == "partial"` → `0.5`, `is_correct == True` → `1.0`, `False` → `0.0`.
- For the last $n = \min(|\text{correctness}|, 5)$ clamped values $c_1, \dots, c_n \in [0, 1]$ paired with the trailing $n$ weights $w_1, \dots, w_n$:

$$M = \min\!\left(\frac{\sum_{i=1}^{n} w_i \, c_i}{\sum_{i=1}^{n} w_i},\ \text{cap}(n)\right)$$

- **Behavioral consequence**: Passing the `QUANTITATIVE_GATE = 0.9` requires **at least 3 independent correct attempts** (1 → `0.5`, 2 → `0.8`, 3 → `1.0`). One early miss followed by 4 corrects yields $(0.7 + 0.85 + 0.95 + 1.0) / 4.0 = 0.875 < 0.9$, requiring a 5th correct to evict the miss from the 5-item window.

### 3.2 Hard Mastery Gates ([`policy.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/learning/policy.py#L36-L158))
1. **Visual Gate (all types)**: Every task in `kp.required_visual_tasks` must have an achieved visual attempt with `result == "correct"`, `key_status == "verified"`, and `hints_used == 0`.
2. **Quantitative Gate (`MEMORY`, `PROCEDURE`)**: `mastery_levels[kp_id] >= 0.9`.
3. **Qualitative Gate (`CONCEPT`, `DESIGN`)**: `qualitative_mastery[kp_id] == True` (`mastery_assess` pass sets `mastery_levels[kp] = max(cur, 1.0)`; fail caps at `min(cur, 0.4)`, [`service.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/learning/service.py#L2965-L2968)).
4. **Learner Override**: `kp_id in progress.learner_mastery_overrides` advances the path while tracking provenance separately (`mastery_source` returns `"system"` vs `"learner"`).

---

## 4. Assessment, Deterministic Grading & Bounded Semantic Judge

### 4.1 Deterministic Grading ([`deeptutor/learning/grading.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/learning/grading.py#L15-L375))
- `choice`: stripped lowercase exact match + option label resolution.
- `short`: exact lowercase match → exact **`Fraction` numeric equivalence** (`numeric_equivalent`: handles `.`/`,`/`'`/space grouping, fractions `a/b`, scientific `1e3`, `≈`/`~`, currencies, `%` ↔ decimal, trailing unit stripping except `_FIXED_UNITS`, multi-part labels `a) 12; b) 3,5`, half-away-from-zero rounding; flags `ambiguous=True` to escalate to LLM judge rather than guessing) → digit-sequence mismatch guard → `SequenceMatcher.ratio() >= 0.85` for strings `<= 30` chars.
- `open`: splits reference on `[,;，；。\n]+`, passes at $\ge 0.6$ keyword hit ratio.

### 4.2 Bounded Semantic Judge & Anti-Hallucination Controls
- **Confidence Gate** ([`deeptutor/core/assessment.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/core/assessment.py#L22-L55)): `FINAL_CONFIDENCE = 0.8`. Any verdict with `confidence < 0.8` or `result == "ungraded"` is downgraded to `final = False`, `result = "ungraded"`, `needs_clarification = True` with **zero mastery penalty**. Includes optional single-focus `missing` field (max 1,000 chars) so the tutor probes exactly what is missing.
- **Clarification Chaining** ([`service.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/learning/service.py#L3142-L3242)): Non-final or `partial` qualitative explanations persist for `PENDING_EXPLANATION_TTL_SECONDS = 86400` (24h) and concatenate (`pending + "\n\n" + followup`) on the next learner reply.
- **Source-Quote Binding & Visual Pixel Verification** ([`semantic_assessment.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/learning/semantic_assessment.py#L298-L521), [`visual_practice.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/learning/visual_practice.py#L92-L339)):
  - Generated questions are checked verbatim against source text/quotes before registration; `fingerprint(question_contract)` (SHA-256) prevents post-validation tampering.
  - Visual tasks enforce `inspected_image_hashes` (refuses uninspected images), re-verify SHA-256 pixels before grading, and force `hints_used >= 1` if page text leaks the answer.
- **Verified Bug in Anti-Restatement Guard** ([`semantic_assessment.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/learning/semantic_assessment.py#L366-L367)): Checks `if progress.current_stage != "review": _refuse_restatement(...)`, **but `progress.current_stage` is a dead legacy field that is never set to `"review"`** (active mode lives in session metadata `mastery_session_mode`), so restatement refusal inadvertently remains active during review sessions.
- **Standalone WS Quiz Judge** ([`routers/quiz_judge.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/api/routers/quiz_judge.py)): Streams prose in 11 languages, strips trailing `<verdict>{...}</verdict>`, reuses `FINAL_CONFIDENCE = 0.8`, supports multimodal answer images (forces `ungraded` if active LLM lacks vision).

---

## 5. Spaced Repetition & Review Scheduling (3 Disconnected Engines!)

A major architectural finding is that DeepTutor runs **three completely separate SRS engines** that do not synchronize bidirectionally:

### Engine A: Mastery Path Adaptive Exponential SRS ([`deeptutor/learning/scheduler.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/learning/scheduler.py#L170-L412))
Explicitly **NOT FSRS** (code comment L86–87: *"exponential forgetting with type-specific cold-start priors — not a calibrated FSRS fit"*).

- **Priors & Presets** (`review_strategy.py:70-114`): 4 built-in presets (`preset-daily-long-term` $R^*=0.90$, `preset-exam-cramming` $R^*=0.95$, `preset-language` $R^*=0.90$, `preset-science` $R^*=0.85$) + custom templates in `mastery_review_strategies`. Type defaults (`MEMORY` $D_0=0.3$, `CONCEPT` $0.4$, `PROCEDURE` $0.5$, `DESIGN` $0.6$; priorities `2, 3, 4, 5`).
- **Core Equations** (verified lines 178–411):
  - **Retrievability**: $R(\Delta t) = \text{clip}_{[0,1]}\!\left(\exp(-\Delta t / S)\right)$
  - **Interval ↔ Stability** (desired retention $R^* \in [0.7, 0.99]$, default $0.9$, $S_{\min} = 0.5$ days):
    $$S(I, R^*) = \max\!\left(0.5,\ \frac{I}{-\ln R^*}\right), \qquad I(S, R^*) = \max(\epsilon,\ S \cdot (-\ln R^*))$$
  - **Same-Session Guard** (L314–335): $\text{same\_session\_days} = \min(0.25,\ 0.5 \cdot I(S_{\text{prev}}, 0.9))$ (≤6h). If $\Delta t < \text{same\_session\_days}$: success ($q \ge 0.5$) resets $R=1.0$ without inflating stability or pushing `next_review_at`; partial/qualitative follow-up after a failure does not compound lapses (`#1781`).
  - **Difficulty Update** (L340–344):
    $$D' = \text{clip}_{[0.05,\ 0.95]}\!\left(D + 0.12\big((1 - q) - D\big) + 0.08(R_{\text{prev}} - q)\right)$$
  - **Lapse ($q < 0.5$, L346–361)**:
    $$S' = \max\!\left(0.05,\ S_{\text{prev}}(0.55 - 0.25\,R_{\text{prev}})(1 - 0.25\,D')\right), \qquad R' = \max(q, 0.2)$$
  - **Success ($q \ge 0.5$, L362–375)** with $\text{spacing\_ratio} = \min(\Delta t / S_{\text{prev}}, 4.0)$:
    $$\text{growth} = 1 + \left(\frac{q - 0.5}{0.5}\right)(1.35 - 0.6\,D')\big(1 + 1.5(1 - R_{\text{prev}})\big)(1 + 0.15 \cdot \text{spacing\_ratio})$$
    If $q \ge 0.8$ and `consecutive_correct >= 2`, multiply `growth` by $1.15$. Then $S' = \max(0.5,\ S_{\text{prev}} \cdot \text{growth})$, $R' = 1.0$.
  - **Forgetting Risk & Queue Priority** (L393–411, L469):
    $$\text{risk} = \text{clip}_{[0,1]}\!\left((1 - R) + \mathbb{I}_{t > \text{due}}\min\!\left(\frac{\text{overdue\_days}}{7},\ 0.25\right) + 0.2\,\mathbb{I}_{\text{active\_error}} + \min(0.1 \cdot \text{lapses},\ 0.2)\right)$$
    Sorted by `(-forgetting_risk, -overdue_seconds, priority)` (`priority = 1` if active error). Out-of-order cross-surface timestamps trigger deterministic `scheduler.replay()`.

### Engine B: Practice / Question Bank SM-2 ([`deeptutor/services/practice/scheduler.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/services/practice/scheduler.py#L30-L60))
- Operates on `notebook_entries` via SQLite triggers (`practice_capture_insert/update` auto-captures any graded wrong entry at `+24h`; `practice_release_judged` releases if AI Judge later flips it to correct before first review).
- Standard SM-2 (`interval_days=1`, `ease=2.5`, max `365d`): `again` → `10 min`, `ease -= 0.2`; `hard` → `max(1, I * 1.2)`, `ease -= 0.15`; `good` → `3d` or `I * ease`; `easy` → `(3d or I * ease) * 1.3`, `ease += 0.15`. Objective wrong answers reject any rating except `"again"` unless `self_report=True`.
- **CRITICAL DISCONNECTION**: Reviewing in Practice (`POST /practice/questions/{id}/review`) **never** calls `record_assessment()` or updates Mastery Path `SpacedRepetitionScheduler`.

### Engine C: Co-Writer Notes Flashcard SRS ([`deeptutor/notes/review.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/notes/review.py#L11-L74))
- Per-document `<doc_root>/review.json` with binary doubling: `remembered=True` → `min(180, max(1, prev * 2 + 1))` (1→3→7→15→31→63→127→180d); `remembered=False` → `0d` (`+10 min`). Supports Anki export (`anki_export.py`), but is **completely invisible** to Calendar, Practice, and Mastery Path.

---

## 6. Cross-Surface Evidence, Error Analysis & Analytics

- **Unified Assessment Adapter** ([`deeptutor/learning/assessment.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/learning/assessment.py#L301-L540)):
  - Atomically writes `notebook_entries` + idempotent `assessment_attempts` (SHA-1 `attempt_id`).
  - If `source != "mastery_path"` and `(mastery_path_id, kp_id)` passes `_is_trusted_linkage`, appends `LearningEvidence` and updates Mastery Path `repetition_states` / `review_queue` — **NOTE: retention/review ONLY; does NOT update `quiz_attempts` or `mastery_levels`**.
  - Startup `reconcile_linked_assessments()` (`api/main.py:197-200`) provides crash-safe replay for `linked_applied = 0` rows.
- **Error Analysis — Mostly Unimplemented Taxonomy** ([`grading.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/learning/grading.py#L377-L387)):
  - Enum defines 4 types (`structural`, `deviation`, `application`, `metacognitive`), but runtime `classify_error` **only ever emits `METACOGNITIVE` (blank answer) or `APPLICATION_ERROR` (non-blank wrong)**. `KNOWLEDGE_STRUCTURAL`, `UNDERSTANDING_DEVIATION`, `ErrorRecord.ai_confirmation`, and `status="review"` are dead.
- **Question Repair & Recompute**: `MasteryRepairQuestionTool` (`service.py:2394-2704`) lets tutors `void` or `correct` flawed questions and deterministically replays mastery & SRS via `_recompute_objective_state`.
- **Adaptive Teaching Preferences** ([`teaching.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/learning/teaching.py#L31-L206)): Max 6 preferences + 12 observations per path; `learner_report` entries require a literal substring quote from the learner's current message.
- **Analytics & Calendar Bugs**:
  - [`calendar/layers.py`](file:///Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor/deeptutor/services/calendar/layers.py#L54-L57) uses default `SpacedRepetitionScheduler()` instead of `scheduler_for_progress(progress)` AND counts unmastered retry items from `build_review_queue` instead of `policy.reviewable_tasks` (inflating calendar counts relative to Mastery Path).
  - `/settings/progress` displays **Reading progress only** (`reading_progress` & `reading_activities`), omitting Mastery & Practice.
  - **Absent**: No global study streak, no habit/focus/motivation tracker, no unified cross-surface analytics dashboard.

---

## 7. Phase C — 9-Point Verification & Dead-Code Catalog

| Subsystem | Defined & Initialized | Primary Callers | State Storage | UI Connected | Tests | Dead Code / Gaps |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Mastery Path Core** | `learning/{service,storage,scheduler,policy,mastery,grading,semantic_assessment}.py`, `capabilities/mastery/` | `TurnExecutor`, `MasteryLoopPipeline`, `routers/mastery_path.py` (35 routes) | `<ws>/learning/v2/mastery.db` (11 tables) | Yes (`/learning/mastery/**`) | 54+ test files | `prerequisite_ids` unused in routing; dead fields (`DiagnosticResult`, `LearningStage`, `pass_threshold=0.7`, `feynman_retries`, `stage_failure_*`); `current_stage != "review"` bug (`semantic_assessment.py:366`) |
| **Practice SM-2** | `services/practice/{storage,scheduler,analytics,importing}.py` | `routers/practice.py`, `calendar/layers.py` | Session SQLite (`practice_*` + 4 triggers) | Yes (`/learning/practice`, `/space/questions`) | Yes (3+ files) | **One-way bridge**: Practice reviews never feed back to Mastery Path SRS |
| **AI Quiz Judge** | `routers/quiz_judge.py` | `QuizViewer.tsx` (`web/lib/quiz-judge.ts`) | Stateless WS; client persists `ai_verdict_json` | Yes | Yes (2 files) | Does not propagate verdict to Mastery linked retention |
| **Deep Question & Mimic** | `agents/question/{pipeline,capability,mimic_source}.py` | Unified turn runtime, `routers/question.py` WS | Session / `notebook_entries` | Yes | Yes | No IRT calibration (prompt `easy|medium|hard` only); empty HTTP router |
| **Deep Solve** | `capabilities/solve/` (`_SESSIONS` LRU 256) | Unified turn runtime | Ephemeral in-memory only | Yes | Yes | Zero mastery / evidence / error recording |
| **Interactive Books** | `deeptutor/book/` (`BookEngine`, 13 block gens) | `routers/book.py`, `dashboard.py` | Per-book JSON + overlay JSON | Yes (`/learning/books/**`) | 20+ files | Book `FlashCardsBlock` has no SRS; `ConceptGraph` disconnected from Mastery DAG |
| **Immersive Reading** | `deeptutor/reading/`, `capabilities/reading/` | `routers/reading*.py`, `mastery_path.py` | Reading store + `mastery.db` + session SQLite | Yes (`/learning/reading/**`, `/settings/progress`) | 30+ files | Ad-hoc quizzes rarely carry Mastery KP linkage |
| **Notes Flashcards SRS** | `deeptutor/notes/review.py`, `anki_export.py` | `routers/co_writer.py` | `<doc_root>/review.json` | Yes (`NoteReview.tsx`) | Yes (2 files) | Siloed 3rd SRS engine; invisible to Calendar/Practice/Mastery |
| **Learning Journal** | `services/learning_journal/` | Chat prompt + `learning_status/update` tools | Workspace atomic JSON (cap 50) | Yes (`/space/journal`) | Yes (3 files) | Free-text only; unlinked to Mastery objectives |
| **Textbook Structuring** | `deeptutor/textbook_struct/` | **NONE (zero runtime callers)** | None | **No** | Yes (2 files) | **100% dead code at runtime** |
