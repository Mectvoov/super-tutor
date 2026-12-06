import {
  isQualitativeKnowledgeType,
  type LearningObjective,
  type LearningTopic,
  listAllObjectives,
  type TeachingStrategy,
} from './CurriculumModels';
import {
  evaluateObjectiveMastery,
  type MasteryAttemptSample,
  type MasteryEvaluation,
} from './MasteryEngine';

export type TutorPolicyAction =
  | 'answer_pending'
  | 'review'
  | 'teach'
  | 'probe'
  | 'practice'
  | 'assess'
  | 'deferred_fallback'
  | 'complete';

export interface PendingQuestionState {
  readonly interactionId: string;
  readonly kpId: string;
  readonly questionText: string;
  readonly createdAtMs: number;
}

export interface DueReviewCandidate {
  readonly kpId: string;
  readonly nextReviewAtMs: number;
  readonly forgettingRisk: number;
  readonly priority: number;
}

export interface TeachingPreferenceEntry {
  readonly id: string;
  readonly text: string;
  readonly source: 'learner_report' | 'system_observation';
  readonly quote?: string;
  readonly createdAt: string;
}

export interface TeachingPreferenceState {
  readonly preferences: readonly TeachingPreferenceEntry[];
  readonly observations: readonly TeachingPreferenceEntry[];
}

export interface LearningProgressState {
  readonly topicId: string;
  readonly teachingStrategy: TeachingStrategy;
  readonly masteryLevels: Readonly<Record<string, number>>;
  readonly qualitativeMastery: Readonly<Record<string, boolean>>;
  readonly learnerMasteryOverrides: readonly string[];
  readonly deferredKpIds: readonly string[];
  readonly visitedKpIds: readonly string[];
  readonly pendingQuestion?: PendingQuestionState | null;
  readonly reviewCandidates: readonly DueReviewCandidate[];
  readonly attempts: readonly MasteryAttemptSample[];
  readonly teachingPreferences: TeachingPreferenceState;
}

export interface NextObjectiveDecision {
  readonly action: TutorPolicyAction;
  readonly objective?: LearningObjective;
  readonly evaluation?: MasteryEvaluation;
  readonly pendingQuestion?: PendingQuestionState;
  readonly dueReview?: DueReviewCandidate;
  readonly reason: string;
}

export const MAX_TEACHING_PREFERENCES = 6;
export const MAX_TEACHING_OBSERVATIONS = 12;

/**
 * Pure gate-computed `nextObjective(topic, progress, nowMs)` (exact DeepTutor policy.py order):
 * 1. `answer_pending` if `progress.pendingQuestion` exists.
 * 2. `review` if any non-deferred mastered KP is due (`nextReviewAtMs <= nowMs`), highest forgettingRisk first.
 * 3. First unmastered, non-deferred KP in `(module.order, kpIndex)` order:
 *    - `new` -> `teach` (teach_first) or `probe` (probe_first)
 *    - `learning` -> `assess` (qualitative) or `practice` (quantitative)
 * 4. `deferred_fallback` if only deferred unmastered KPs remain.
 * 5. `complete` otherwise.
 */
export function computeNextObjective(
  topic: LearningTopic,
  progress: LearningProgressState,
  nowMs: number = Date.now(),
): NextObjectiveDecision {
  const objectives = listAllObjectives(topic.modules);
  const byId = new Map(objectives.map(o => [o.id, o]));
  const deferredSet = new Set(progress.deferredKpIds);
  const overrideSet = new Set(progress.learnerMasteryOverrides);
  const visitedSet = new Set(progress.visitedKpIds);

  // 1. Pending interactive question takes strict precedence
  if (progress.pendingQuestion) {
    const obj = byId.get(progress.pendingQuestion.kpId);
    return {
      action: 'answer_pending',
      objective: obj,
      pendingQuestion: progress.pendingQuestion,
      reason: `Pending question "${progress.pendingQuestion.interactionId}" must be answered first.`,
    };
  }

  // Evaluate all objectives from live gates
  const evalById = new Map<string, MasteryEvaluation>();
  for (const obj of objectives) {
    evalById.set(obj.id, evaluateObjectiveMastery({
      objective: obj,
      attempts: progress.attempts,
      qualitativePassed: Object.hasOwn(progress.qualitativeMastery, obj.id)
        ? progress.qualitativeMastery[obj.id]
        : undefined,
      storedMasteryLevel: progress.masteryLevels[obj.id],
      learnerOverride: overrideSet.has(obj.id),
      hasAnyActivity: visitedSet.has(obj.id),
    }));
  }

  // 2. Due reviews for non-deferred mastered KPs (highest forgettingRisk first)
  const dueReviews = progress.reviewCandidates
    .filter(c => {
      if (c.nextReviewAtMs > nowMs) return false;
      if (deferredSet.has(c.kpId)) return false;
      return evalById.get(c.kpId)?.mastered === true;
    })
    .sort((a, b) =>
      b.forgettingRisk - a.forgettingRisk
      || (a.nextReviewAtMs - b.nextReviewAtMs)
      || (a.priority - b.priority));

  if (dueReviews.length > 0) {
    const top = dueReviews[0];
    return {
      action: 'review',
      objective: byId.get(top.kpId),
      evaluation: evalById.get(top.kpId),
      dueReview: top,
      reason: `Mastered objective "${top.kpId}" is due for spaced review (risk=${top.forgettingRisk.toFixed(2)}).`,
    };
  }

  // 3. First unmastered, non-deferred KP in curriculum order
  const deferredUnmastered: LearningObjective[] = [];
  for (const obj of objectives) {
    const ev = evalById.get(obj.id)!;
    if (ev.mastered) continue;
    if (deferredSet.has(obj.id) || obj.deferred) {
      deferredUnmastered.push(obj);
      continue;
    }

    if (ev.status === 'new') {
      const action: TutorPolicyAction = progress.teachingStrategy === 'teach_first' ? 'teach' : 'probe';
      return {
        action,
        objective: obj,
        evaluation: ev,
        reason: `Objective "${obj.title}" is new under ${progress.teachingStrategy} strategy.`,
      };
    }

    const action: TutorPolicyAction = isQualitativeKnowledgeType(obj.knowledgeType)
      ? 'assess'
      : 'practice';
    return {
      action,
      objective: obj,
      evaluation: ev,
      reason: `Objective "${obj.title}" is in progress (${obj.knowledgeType}) and needs ${action}.`,
    };
  }

  // 4. Deferred fallback
  if (deferredUnmastered.length > 0) {
    const fallback = deferredUnmastered[0];
    return {
      action: 'deferred_fallback',
      objective: fallback,
      evaluation: evalById.get(fallback.id),
      reason: `Only deferred unmastered objectives remain; revisiting "${fallback.title}".`,
    };
  }

  // 5. Complete
  return {
    action: 'complete',
    reason: 'All learning objectives in this topic have passed mastery gates.',
  };
}

/**
 * Adds a teaching preference or observation enforcing DeepTutor's exact caps
 * (max 6 preferences, max 12 observations) and literal-quote grounding for `learner_report`.
 */
export function recordTeachingPreference(
  state: TeachingPreferenceState,
  input: {
    readonly kind: 'preference' | 'observation';
    readonly text: string;
    readonly source: 'learner_report' | 'system_observation';
    readonly quote?: string;
    readonly currentLearnerMessage?: string;
  },
): TeachingPreferenceState {
  const text = input.text.trim();
  if (!text) return state;

  if (input.source === 'learner_report') {
    const quote = input.quote?.trim() ?? '';
    const msg = input.currentLearnerMessage ?? '';
    if (!quote || !msg.includes(quote)) {
      throw new Error('learner_report teaching preference requires a literal substring quote from the learner message.');
    }
  }

  const entry: TeachingPreferenceEntry = {
    id: `tp_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    text,
    source: input.source,
    ...(input.quote ? { quote: input.quote.trim() } : {}),
    createdAt: new Date().toISOString(),
  };

  if (input.kind === 'preference') {
    const next = [...state.preferences, entry].slice(-MAX_TEACHING_PREFERENCES);
    return { ...state, preferences: next };
  }
  const next = [...state.observations, entry].slice(-MAX_TEACHING_OBSERVATIONS);
  return { ...state, observations: next };
}
