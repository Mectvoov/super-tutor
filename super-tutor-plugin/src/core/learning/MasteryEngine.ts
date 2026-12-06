import {
  isQualitativeKnowledgeType,
  isQuantitativeKnowledgeType,
  type LearningObjective,
  type VisualTaskType,
} from './CurriculumModels';

/** Exact DeepTutor mastery constants (verified from deeptutor/learning/mastery.py & policy.py). */
export const MASTERY_WINDOW_SIZE = 5;
export const MASTERY_RECENCY_WEIGHTS = [0.5, 0.7, 0.85, 0.95, 1.0] as const;
export const QUANTITATIVE_MASTERY_GATE = 0.9;
export const QUALITATIVE_FAIL_MASTERY_CAP = 0.4;

export type MasterySource = 'system' | 'learner' | 'none';
export type ObjectiveLearningStatus = 'new' | 'learning' | 'mastered';

export interface MasteryAttemptSample {
  readonly attemptId: string;
  readonly kpId: string;
  readonly isCorrect: boolean;
  readonly result?: 'correct' | 'partial' | 'incorrect' | 'ungraded';
  readonly independent: boolean;
  readonly hintsUsed: number;
  readonly voided?: boolean;
  readonly visualTaskType?: VisualTaskType;
  readonly keyStatus?: 'verified' | 'unverified';
  readonly timestampMs: number;
}

export interface MasteryEvaluation {
  readonly kpId: string;
  readonly score: number;
  readonly eligibleAttempts: number;
  readonly quantitativePassed: boolean;
  readonly qualitativePassed: boolean;
  readonly visualPassed: boolean;
  readonly missingVisualTasks: readonly VisualTaskType[];
  readonly mastered: boolean;
  readonly masterySource: MasterySource;
  readonly status: ObjectiveLearningStatus;
}

export function lowSampleConfidenceCap(sampleCount: number): number {
  if (sampleCount <= 0) return 0;
  if (sampleCount === 1) return 0.5;
  if (sampleCount === 2) return 0.8;
  return 1.0;
}

/**
 * Exact DeepTutor recency-weighted mastery score:
 * - Eligible: `!voided && independent && hintsUsed === 0 && result !== 'ungraded'`
 * - Values: `partial -> 0.5`, `correct -> 1.0`, `incorrect -> 0.0`
 * - Sliding window of last 5 eligible attempts paired with trailing weights `(0.5, 0.7, 0.85, 0.95, 1.0)`
 * - Capped by `{1: 0.5, 2: 0.8, >=3: 1.0}`
 */
export function computeMasteryScore(attempts: readonly MasteryAttemptSample[]): {
  readonly score: number;
  readonly eligibleAttempts: number;
} {
  const eligible = attempts.filter(
    a => !a.voided && a.independent && a.hintsUsed === 0 && a.result !== 'ungraded',
  );
  const n = Math.min(eligible.length, MASTERY_WINDOW_SIZE);
  if (n === 0) {
    return { score: 0, eligibleAttempts: 0 };
  }

  const windowSlice = eligible.slice(eligible.length - n);
  const weightSlice = MASTERY_RECENCY_WEIGHTS.slice(MASTERY_RECENCY_WEIGHTS.length - n);

  let weightedSum = 0;
  let weightTotal = 0;
  for (let i = 0; i < n; i += 1) {
    const attempt = windowSlice[i];
    const c = attempt.result === 'partial'
      ? 0.5
      : attempt.isCorrect
        ? 1.0
        : 0.0;
    const clamped = Math.min(1, Math.max(0, c));
    weightedSum += weightSlice[i] * clamped;
    weightTotal += weightSlice[i];
  }

  const raw = weightTotal > 0 ? weightedSum / weightTotal : 0;
  const capped = Math.min(raw, lowSampleConfidenceCap(n));
  return {
    score: Math.round(capped * 1_000_000) / 1_000_000,
    eligibleAttempts: eligible.length,
  };
}

/**
 * Evaluates all DeepTutor mastery gates (quantitative, qualitative, visual, and learner override)
 * with explicit provenance (`system` vs `learner` vs `none`).
 */
export function evaluateObjectiveMastery(input: {
  readonly objective: LearningObjective;
  readonly attempts: readonly MasteryAttemptSample[];
  readonly qualitativePassed?: boolean;
  readonly storedMasteryLevel?: number;
  readonly learnerOverride?: boolean;
  readonly hasAnyActivity?: boolean;
}): MasteryEvaluation {
  const { objective, attempts } = input;
  const kpAttempts = attempts.filter(a => a.kpId === objective.id && !a.voided);
  const { score: computedScore, eligibleAttempts } = computeMasteryScore(kpAttempts);

  let effectiveScore = computedScore;
  if (isQualitativeKnowledgeType(objective.knowledgeType)) {
    if (input.qualitativePassed) {
      effectiveScore = Math.max(input.storedMasteryLevel ?? computedScore, 1.0);
    } else if (input.qualitativePassed === false) {
      effectiveScore = Math.min(input.storedMasteryLevel ?? computedScore, QUALITATIVE_FAIL_MASTERY_CAP);
    }
  }

  const achievedVisual = new Set<VisualTaskType>();
  for (const a of kpAttempts) {
    if (
      a.visualTaskType
      && a.result === 'correct'
      && a.keyStatus === 'verified'
      && a.hintsUsed === 0
    ) {
      achievedVisual.add(a.visualTaskType);
    }
  }
  const missingVisualTasks = objective.requiredVisualTasks.filter(t => !achievedVisual.has(t));
  const visualPassed = missingVisualTasks.length === 0;

  const quantitativePassed = isQuantitativeKnowledgeType(objective.knowledgeType)
    ? effectiveScore >= QUANTITATIVE_MASTERY_GATE
    : true;
  const qualitativePassed = isQualitativeKnowledgeType(objective.knowledgeType)
    ? Boolean(input.qualitativePassed)
    : true;

  const systemMastered = visualPassed && quantitativePassed && qualitativePassed;
  const learnerMastered = Boolean(input.learnerOverride);
  const mastered = systemMastered || learnerMastered;
  const masterySource: MasterySource = systemMastered
    ? 'system'
    : learnerMastered
      ? 'learner'
      : 'none';

  const hasActivity = Boolean(input.hasAnyActivity)
    || kpAttempts.length > 0
    || input.qualitativePassed !== undefined;

  const status: ObjectiveLearningStatus = mastered
    ? 'mastered'
    : hasActivity
      ? 'learning'
      : 'new';

  return {
    kpId: objective.id,
    score: effectiveScore,
    eligibleAttempts,
    quantitativePassed,
    qualitativePassed,
    visualPassed,
    missingVisualTasks,
    mastered,
    masterySource,
    status,
  };
}
