import type { HybridRetrievalService } from '@/app/knowledge/HybridRetrievalService';
import type { MemoryFileAdapter, MemoryTraceStore } from '@/app/memory/MemoryTraceStore';
import type { PracticeBankService } from '@/app/review/PracticeBankService';
import {
  type BoundedSemanticVerdict,
  type DeterministicGradeOutcome,
  gradeDeterministically,
  type InteractiveQuestionCard,
} from '@/core/assessment/DeterministicGrader';
import { computeContentDigestHex } from '@/core/knowledge/ScopePolicy';
import {
  type CurriculumDraft,
  isQualitativeKnowledgeType,
  type LearningGoal,
  type LearningTopic,
  listAllObjectives,
  type TopicSource,
} from '@/core/learning/CurriculumModels';
import {
  evaluateObjectiveMastery,
  type MasteryEvaluation,
} from '@/core/learning/MasteryEngine';
import {
  computeNextObjective,
  type LearningProgressState,
  type NextObjectiveDecision,
  recordTeachingPreference,
} from '@/core/learning/TutorPolicy';
import {
  type AdaptiveReviewQueueItem,
  type AdaptiveSrsState,
  buildAdaptiveReviewQueue,
  createInitialAdaptiveSrsState,
  DEFAULT_REVIEW_STRATEGY,
  type ReviewStrategyPreset,
  updateAdaptiveSrsState,
} from '@/core/review/AdaptiveExponentialSrs';
import {
  createNoteFlashcard,
  exportFlashcardsToAnkiTsv,
  type NoteFlashcardHistoryEntry,
  type NoteFlashcardItem,
  scheduleNoteFlashcardReview,
} from '@/core/review/NoteFlashcardSrs';
import type { Sm2Rating } from '@/core/review/Sm2Scheduler';

import {
  AdaptiveTutorService,
  type AdaptiveTutorTurnResult,
  type TutorModelExecutor,
} from './AdaptiveTutorService';
import type { AssessmentLedger } from './AssessmentLedger';
import type { LearningPathStore } from './LearningPathStore';
import { SemanticJudgeService } from './SemanticJudgeService';

interface PersistedTopicRuntime {
  readonly topicId: string;
  readonly qualitativeMastery: Readonly<Record<string, boolean>>;
  readonly learnerMasteryOverrides: readonly string[];
  readonly deferredKpIds: readonly string[];
  readonly visitedKpIds: readonly string[];
  readonly pendingCard?: InteractiveQuestionCard | null;
  readonly srsStates: Readonly<Record<string, AdaptiveSrsState>>;
  readonly strategy: ReviewStrategyPreset;
  readonly teachingPreferences: LearningProgressState['teachingPreferences'];
}

export interface AnswerSubmissionResult {
  readonly attemptId: string;
  readonly deterministic: DeterministicGradeOutcome;
  readonly semantic?: BoundedSemanticVerdict;
  readonly finalResult: 'correct' | 'partial' | 'incorrect' | 'ungraded';
  readonly isCorrect: boolean;
  readonly mastery: MasteryEvaluation | null;
  readonly nextDecision: NextObjectiveDecision;
}

const DEFAULT_LEARNING_ROOT = '.super-tutor/learning';

/**
 * Unified production Learning Engine Coordinator connecting all Phase 4.1–4.8 services
 * with restart-safe `.super-tutor/learning/` persistence, RAG grounding, and L1 memory traces.
 */
export class LearningEngineCoordinator {
  private readonly root: string;
  private readonly topicRuntime = new Map<string, PersistedTopicRuntime>();
  private readonly flashcards = new Map<string, NoteFlashcardItem>();
  private readonly flashcardHistory: NoteFlashcardHistoryEntry[] = [];
  private readonly adaptiveTutor: AdaptiveTutorService;
  private readonly semanticJudge: SemanticJudgeService;

  constructor(
    private readonly adapter: MemoryFileAdapter,
    readonly pathStore: LearningPathStore,
    readonly ledger: AssessmentLedger,
    readonly practiceBank: PracticeBankService,
    executor: TutorModelExecutor,
    private readonly ragService?: HybridRetrievalService,
    private readonly traceStore?: MemoryTraceStore,
    root: string = DEFAULT_LEARNING_ROOT,
  ) {
    this.root = root.replace(/\/+$/, '');
    this.adaptiveTutor = new AdaptiveTutorService(executor, ragService);
    this.semanticJudge = new SemanticJudgeService(executor);
  }

  async load(): Promise<void> {
    await this.pathStore.load();
    await this.ledger.load();
    await this.practiceBank.load();

    const progressPath = `${this.root}/progress.json`;
    if (await this.adapter.exists(progressPath)) {
      try {
        const parsed = JSON.parse(await this.adapter.read(progressPath)) as {
          topics?: PersistedTopicRuntime[];
        };
        this.topicRuntime.clear();
        for (const rt of parsed.topics ?? []) {
          this.topicRuntime.set(rt.topicId, rt);
        }
      } catch {
        // Keep clean state
      }
    }

    const flashPath = `${this.root}/flashcards.json`;
    if (await this.adapter.exists(flashPath)) {
      try {
        const parsed = JSON.parse(await this.adapter.read(flashPath)) as {
          cards?: NoteFlashcardItem[];
          history?: NoteFlashcardHistoryEntry[];
        };
        this.flashcards.clear();
        this.flashcardHistory.length = 0;
        for (const c of parsed.cards ?? []) this.flashcards.set(c.cardId, c);
        for (const h of parsed.history ?? []) this.flashcardHistory.push(h);
      } catch {
        // Keep clean state
      }
    }

    // Crash-recovery reconciliation of unapplied linked assessments
    await this.ledger.reconcileLinkedAssessments(async (attempt) => {
      const topic = this.pathStore.getTopic(attempt.topicId);
      if (!topic) return;
      const obj = listAllObjectives(topic.modules).find(o => o.id === attempt.kpId);
      if (!obj) return;
      const rt = this.ensureTopicRuntime(topic.id);
      const prev = rt.srsStates[attempt.kpId]
        ?? createInitialAdaptiveSrsState(attempt.kpId, obj.knowledgeType, attempt.timestampMs, rt.strategy);
      const quality = attempt.result === 'partial' ? 0.5 : attempt.isCorrect ? 1.0 : 0.0;
      const next = updateAdaptiveSrsState(prev, { quality, timestampMs: attempt.timestampMs }, rt.strategy);
      this.topicRuntime.set(topic.id, {
        ...rt,
        srsStates: { ...rt.srsStates, [attempt.kpId]: next },
      });
    });
  }

  async createCurriculumDraft(input: {
    readonly goal: LearningGoal;
    readonly sources: readonly TopicSource[];
  }): Promise<CurriculumDraft> {
    return this.pathStore.createCurriculumDraft(input);
  }

  async commitCurriculumDraft(draftId: string, expectedDigest?: string): Promise<LearningTopic> {
    const topic = await this.pathStore.commitCurriculumDraft(draftId, expectedDigest);
    this.ensureTopicRuntime(topic.id);
    await this.persistProgress();
    return topic;
  }

  getTopicProgress(topicId: string, nowMs: number = Date.now()): LearningProgressState {
    const topic = this.pathStore.getTopic(topicId);
    if (!topic) throw new Error(`Learning topic "${topicId}" not found.`);
    const rt = this.ensureTopicRuntime(topicId);
    const attempts = this.ledger.getMasterySamples(topicId);
    const objectives = listAllObjectives(topic.modules);

    const masteryLevels: Record<string, number> = {};
    for (const obj of objectives) {
      const ev = evaluateObjectiveMastery({
        objective: obj,
        attempts,
        qualitativePassed: Object.hasOwn(rt.qualitativeMastery, obj.id)
          ? rt.qualitativeMastery[obj.id]
          : undefined,
        learnerOverride: rt.learnerMasteryOverrides.includes(obj.id),
        hasAnyActivity: rt.visitedKpIds.includes(obj.id),
      });
      masteryLevels[obj.id] = ev.score;
    }

    const queue = buildAdaptiveReviewQueue(Object.values(rt.srsStates), nowMs, false);
    return {
      topicId,
      teachingStrategy: topic.goal.teachingStrategy,
      masteryLevels,
      qualitativeMastery: rt.qualitativeMastery,
      learnerMasteryOverrides: rt.learnerMasteryOverrides,
      deferredKpIds: rt.deferredKpIds,
      visitedKpIds: rt.visitedKpIds,
      pendingQuestion: rt.pendingCard
        ? {
          interactionId: rt.pendingCard.interactionId,
          kpId: rt.pendingCard.kpId,
          questionText: rt.pendingCard.prompt,
          createdAtMs: rt.pendingCard.createdAtMs,
        }
        : null,
      reviewCandidates: queue.map(q => ({
        kpId: q.kpId,
        nextReviewAtMs: q.state.nextReviewAtMs,
        forgettingRisk: q.forgettingRisk,
        priority: q.priority,
      })),
      attempts,
      teachingPreferences: rt.teachingPreferences,
    };
  }

  getNextObjective(topicId: string, nowMs: number = Date.now()): NextObjectiveDecision {
    const topic = this.pathStore.getTopic(topicId);
    if (!topic) throw new Error(`Learning topic "${topicId}" not found.`);
    return computeNextObjective(topic, this.getTopicProgress(topicId, nowMs), nowMs);
  }

  evaluateTopicMastery(topicId: string): MasteryEvaluation[] {
    const topic = this.pathStore.getTopic(topicId);
    if (!topic) return [];
    const rt = this.ensureTopicRuntime(topicId);
    const attempts = this.ledger.getMasterySamples(topicId);
    return listAllObjectives(topic.modules).map(obj => evaluateObjectiveMastery({
      objective: obj,
      attempts,
      qualitativePassed: Object.hasOwn(rt.qualitativeMastery, obj.id)
        ? rt.qualitativeMastery[obj.id]
        : undefined,
      learnerOverride: rt.learnerMasteryOverrides.includes(obj.id),
      hasAnyActivity: rt.visitedKpIds.includes(obj.id),
    }));
  }

  async runAdaptiveTurn(
    topicId: string,
    learnerMessage?: string,
    nowMs: number = Date.now(),
    signal?: AbortSignal,
  ): Promise<AdaptiveTutorTurnResult> {
    const topic = this.pathStore.getTopic(topicId);
    if (!topic) throw new Error(`Learning topic "${topicId}" not found.`);
    const progress = this.getTopicProgress(topicId, nowMs);
    const result = await this.adaptiveTutor.executePolicyTurn({
      topic,
      progress,
      learnerMessage,
      nowMs,
      signal,
    });

    if (result.decision.objective) {
      const rt = this.ensureTopicRuntime(topicId);
      if (!rt.visitedKpIds.includes(result.decision.objective.id)) {
        this.topicRuntime.set(topicId, {
          ...rt,
          visitedKpIds: [...rt.visitedKpIds, result.decision.objective.id],
        });
        await this.persistProgress();
      }
    }
    return result;
  }

  async presentQuestionCard(input: {
    readonly topicId: string;
    readonly kpId: string;
    readonly kind: InteractiveQuestionCard['kind'];
    readonly prompt: string;
    readonly options?: InteractiveQuestionCard['options'];
    readonly referenceAnswer: string;
    readonly sourceQuote?: string;
    readonly nowMs?: number;
  }): Promise<InteractiveQuestionCard> {
    const nowMs = input.nowMs ?? Date.now();
    const contractFingerprint = await computeContentDigestHex(
      JSON.stringify({ kpId: input.kpId, prompt: input.prompt, referenceAnswer: input.referenceAnswer }),
    );
    const card: InteractiveQuestionCard = {
      interactionId: `card_${nowMs}_${contractFingerprint.slice(0, 8)}`,
      topicId: input.topicId,
      kpId: input.kpId,
      kind: input.kind,
      prompt: input.prompt,
      ...(input.options ? { options: input.options } : {}),
      referenceAnswer: input.referenceAnswer,
      ...(input.sourceQuote ? { sourceQuote: input.sourceQuote } : {}),
      contractFingerprint,
      forceTurnEnd: true,
      createdAtMs: nowMs,
    };
    const rt = this.ensureTopicRuntime(input.topicId);
    this.topicRuntime.set(input.topicId, {
      ...rt,
      pendingCard: card,
      visitedKpIds: rt.visitedKpIds.includes(input.kpId)
        ? rt.visitedKpIds
        : [...rt.visitedKpIds, input.kpId],
    });
    await this.persistProgress();
    return card;
  }

  getPendingCard(topicId: string): InteractiveQuestionCard | null {
    return this.topicRuntime.get(topicId)?.pendingCard ?? null;
  }

  /**
   * Pre-LLM deterministic grading first, escalating to provider-backed SemanticJudgeService
   * when needed; atomically records Ledger, Mastery, Adaptive SRS, Practice SM-2 capture,
   * and L1 Memory trace.
   */
  async submitQuestionAnswer(input: {
    readonly topicId: string;
    readonly interactionId: string;
    readonly userAnswer: string;
    readonly hintsUsed?: number;
    readonly nowMs?: number;
    readonly signal?: AbortSignal;
  }): Promise<AnswerSubmissionResult> {
    const topic = this.pathStore.getTopic(input.topicId);
    if (!topic) throw new Error(`Learning topic "${input.topicId}" not found.`);
    const rt = this.ensureTopicRuntime(input.topicId);
    const card = rt.pendingCard;
    if (!card || card.interactionId !== input.interactionId) {
      throw new Error(`No active pending question card matching "${input.interactionId}".`);
    }

    const nowMs = input.nowMs ?? Date.now();
    const hintsUsed = input.hintsUsed ?? 0;
    const deterministic = gradeDeterministically(card, input.userAnswer);

    let semantic: BoundedSemanticVerdict | undefined;
    let finalResult = deterministic.result;
    let isCorrect = deterministic.isCorrect;
    let errorCategory = deterministic.errorCategory;

    if (deterministic.needsSemanticJudge) {
      const judged = await this.semanticJudge.judgeAnswer({
        kpId: card.kpId,
        questionPrompt: card.prompt,
        referenceAnswer: card.referenceAnswer,
        learnerAnswer: input.userAnswer,
        signal: input.signal,
      }, nowMs);
      semantic = judged.verdict;
      finalResult = judged.verdict.result;
      isCorrect = judged.verdict.isCorrect;
      errorCategory = judged.verdict.errorCategory;
    }

    const { attempt } = await this.ledger.recordAttempt({
      topicId: input.topicId,
      kpId: card.kpId,
      questionId: card.interactionId,
      questionPrompt: card.prompt,
      userAnswer: input.userAnswer,
      referenceAnswer: card.referenceAnswer,
      result: finalResult,
      isCorrect,
      hintsUsed,
      errorCategory,
      source: 'mastery_path',
      timestampMs: nowMs,
    });

    const objective = listAllObjectives(topic.modules).find(o => o.id === card.kpId);
    const nextQual = { ...rt.qualitativeMastery };
    const nextSrs = { ...rt.srsStates };

    if (objective && finalResult !== 'ungraded') {
      if (isQualitativeKnowledgeType(objective.knowledgeType)) {
        nextQual[objective.id] = isCorrect;
      }
      const prevSrs = nextSrs[objective.id]
        ?? createInitialAdaptiveSrsState(objective.id, objective.knowledgeType, nowMs, rt.strategy);
      const quality = finalResult === 'partial' ? 0.5 : isCorrect ? 1.0 : 0.0;
      nextSrs[objective.id] = updateAdaptiveSrsState(prevSrs, { quality, timestampMs: nowMs }, rt.strategy);
    }

    // One-way capture to Practice SM-2 on wrong answers
    if (finalResult === 'incorrect') {
      await this.practiceBank.captureWrongAnswer({
        questionId: card.interactionId,
        topicId: input.topicId,
        kpId: card.kpId,
        prompt: card.prompt,
        referenceAnswer: card.referenceAnswer,
        nowMs,
      });
    }

    // Emit L1 quiz trace into learner memory
    if (this.traceStore) {
      await this.traceStore.appendTrace({
        surface: 'quiz',
        kind: `quiz:${finalResult}`,
        entityId: `${input.topicId}:${card.kpId}`,
        summary: `Answered "${card.prompt.slice(0, 80)}" -> ${finalResult}`,
      });
    }

    this.topicRuntime.set(input.topicId, {
      ...rt,
      qualitativeMastery: nextQual,
      srsStates: nextSrs,
      pendingCard: finalResult === 'ungraded' ? card : null,
    });
    await this.persistProgress();

    const mastery = objective
      ? this.evaluateTopicMastery(input.topicId).find(m => m.kpId === objective.id) ?? null
      : null;

    return {
      attemptId: attempt.attemptId,
      deterministic,
      ...(semantic ? { semantic } : {}),
      finalResult,
      isCorrect,
      mastery,
      nextDecision: this.getNextObjective(input.topicId, nowMs),
    };
  }

  async setLearnerOverride(topicId: string, kpId: string, enabled: boolean): Promise<void> {
    const rt = this.ensureTopicRuntime(topicId);
    const set = new Set(rt.learnerMasteryOverrides);
    if (enabled) set.add(kpId);
    else set.delete(kpId);
    this.topicRuntime.set(topicId, { ...rt, learnerMasteryOverrides: [...set] });
    await this.persistProgress();
  }

  async addTeachingPreference(
    topicId: string,
    input: {
      readonly kind: 'preference' | 'observation';
      readonly text: string;
      readonly source: 'learner_report' | 'system_observation';
      readonly quote?: string;
      readonly currentLearnerMessage?: string;
    },
  ): Promise<void> {
    const rt = this.ensureTopicRuntime(topicId);
    const updated = recordTeachingPreference(rt.teachingPreferences, input);
    this.topicRuntime.set(topicId, { ...rt, teachingPreferences: updated });
    await this.persistProgress();
  }

  listAdaptiveReviewQueue(topicId: string, nowMs: number = Date.now(), onlyDue = false): AdaptiveReviewQueueItem[] {
    const rt = this.topicRuntime.get(topicId);
    if (!rt) return [];
    return buildAdaptiveReviewQueue(Object.values(rt.srsStates), nowMs, onlyDue);
  }

  async reviewPracticeQuestion(questionId: string, rating: Sm2Rating, nowMs?: number): Promise<void> {
    await this.practiceBank.reviewQuestion({ questionId, rating, nowMs });
  }

  async addNoteFlashcard(input: {
    readonly cardId: string;
    readonly notePath: string;
    readonly front: string;
    readonly back: string;
    readonly tags?: readonly string[];
    readonly nowMs?: number;
  }): Promise<NoteFlashcardItem> {
    const card = createNoteFlashcard(input);
    this.flashcards.set(card.cardId, card);
    await this.persistFlashcards();
    return card;
  }

  async reviewNoteFlashcard(
    cardId: string,
    remembered: boolean,
    nowMs: number = Date.now(),
  ): Promise<NoteFlashcardItem> {
    const prev = this.flashcards.get(cardId);
    if (!prev) throw new Error(`Flashcard "${cardId}" not found.`);
    const res = scheduleNoteFlashcardReview(prev, remembered, nowMs);
    this.flashcards.set(cardId, res.card);
    this.flashcardHistory.push(res.historyEntry);
    await this.persistFlashcards();
    return res.card;
  }

  listNoteFlashcards(onlyDue = false, nowMs: number = Date.now()): NoteFlashcardItem[] {
    return [...this.flashcards.values()]
      .filter(c => !onlyDue || c.nextReviewAtMs <= nowMs)
      .sort((a, b) => a.nextReviewAtMs - b.nextReviewAtMs);
  }

  exportFlashcardsAnkiTsv(): string {
    return exportFlashcardsToAnkiTsv([...this.flashcards.values()]);
  }

  private ensureTopicRuntime(topicId: string): PersistedTopicRuntime {
    let rt = this.topicRuntime.get(topicId);
    if (!rt) {
      rt = {
        topicId,
        qualitativeMastery: {},
        learnerMasteryOverrides: [],
        deferredKpIds: [],
        visitedKpIds: [],
        pendingCard: null,
        srsStates: {},
        strategy: DEFAULT_REVIEW_STRATEGY,
        teachingPreferences: { preferences: [], observations: [] },
      };
      this.topicRuntime.set(topicId, rt);
    }
    return rt;
  }

  private async persistProgress(): Promise<void> {
    const path = `${this.root}/progress.json`;
    await this.ensureParentDirs(path);
    await this.adapter.write(path, JSON.stringify({
      version: 1,
      topics: [...this.topicRuntime.values()],
    }, null, 2));
  }

  private async persistFlashcards(): Promise<void> {
    const path = `${this.root}/flashcards.json`;
    await this.ensureParentDirs(path);
    await this.adapter.write(path, JSON.stringify({
      version: 1,
      cards: [...this.flashcards.values()],
      history: this.flashcardHistory,
    }, null, 2));
  }

  private async ensureParentDirs(filePath: string): Promise<void> {
    if (!this.adapter.mkdir) return;
    const parts = filePath.split('/');
    parts.pop();
    let cur = '';
    for (const p of parts) {
      cur = cur ? `${cur}/${p}` : p;
      if (!(await this.adapter.exists(cur))) await this.adapter.mkdir(cur);
    }
  }
}
