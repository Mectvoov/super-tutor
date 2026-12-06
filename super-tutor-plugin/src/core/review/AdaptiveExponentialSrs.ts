import type { KnowledgeType } from '@/core/learning/CurriculumModels';

const MS_PER_DAY = 86_400_000;
const MIN_STABILITY_DAYS = 0.5;
const MIN_LAPSE_STABILITY_DAYS = 0.05;
const MIN_INTERVAL_DAYS = 1 / 1440; // 1 minute epsilon

export interface ReviewStrategyPreset {
  readonly id: string;
  readonly name: string;
  readonly desiredRetention: number; // [0.70, 0.99]
  readonly initialIntervalDays: number;
  readonly maxIntervalDays: number;
  readonly isCustom?: boolean;
}

export const BUILT_IN_REVIEW_STRATEGIES: readonly ReviewStrategyPreset[] = [
  {
    id: 'preset-daily-long-term',
    name: 'Daily long-term',
    desiredRetention: 0.90,
    initialIntervalDays: 1,
    maxIntervalDays: 365,
  },
  {
    id: 'preset-exam-cramming',
    name: 'Exam cramming',
    desiredRetention: 0.95,
    initialIntervalDays: 0.5,
    maxIntervalDays: 30,
  },
  {
    id: 'preset-language',
    name: 'Language mastery',
    desiredRetention: 0.90,
    initialIntervalDays: 1,
    maxIntervalDays: 180,
  },
  {
    id: 'preset-science',
    name: 'Science & engineering',
    desiredRetention: 0.85,
    initialIntervalDays: 2,
    maxIntervalDays: 365,
  },
];

export const DEFAULT_REVIEW_STRATEGY = BUILT_IN_REVIEW_STRATEGIES[0];

const TYPE_PRIORS: Record<KnowledgeType, { readonly difficulty: number; readonly priority: number }> = {
  MEMORY: { difficulty: 0.3, priority: 2 },
  CONCEPT: { difficulty: 0.4, priority: 3 },
  PROCEDURE: { difficulty: 0.5, priority: 4 },
  DESIGN: { difficulty: 0.6, priority: 5 },
};

export interface AdaptiveSrsState {
  readonly kpId: string;
  readonly knowledgeType: KnowledgeType;
  readonly stabilityDays: number;
  readonly difficulty: number;
  readonly retrievability: number;
  readonly consecutiveCorrect: number;
  readonly lapses: number;
  readonly lastReviewAtMs: number;
  readonly nextReviewAtMs: number;
  readonly activeError: boolean;
  readonly lastWasLapse: boolean;
}

export interface AdaptiveReviewEvent {
  /** Normalized review quality in [0, 1] (`< 0.5` = lapse, `>= 0.5` = success). */
  readonly quality: number;
  readonly timestampMs: number;
  readonly isQualitativeFollowup?: boolean;
}

export interface AdaptiveReviewQueueItem {
  readonly kpId: string;
  readonly state: AdaptiveSrsState;
  readonly forgettingRisk: number;
  readonly overdueSeconds: number;
  readonly priority: number;
  readonly due: boolean;
}

function clip(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function clampDesiredRetention(rStar: number): number {
  return clip(rStar, 0.70, 0.99);
}

export function computeRetrievability(elapsedDays: number, stabilityDays: number): number {
  if (stabilityDays <= 0) return 0;
  return clip(Math.exp(-Math.max(0, elapsedDays) / stabilityDays), 0, 1);
}

export function stabilityFromInterval(intervalDays: number, desiredRetention: number): number {
  const rStar = clampDesiredRetention(desiredRetention);
  return Math.max(MIN_STABILITY_DAYS, intervalDays / -Math.log(rStar));
}

export function intervalFromStability(
  stabilityDays: number,
  desiredRetention: number,
  maxIntervalDays = 365,
): number {
  const rStar = clampDesiredRetention(desiredRetention);
  return clip(stabilityDays * -Math.log(rStar), MIN_INTERVAL_DAYS, maxIntervalDays);
}

export function createInitialAdaptiveSrsState(
  kpId: string,
  knowledgeType: KnowledgeType,
  nowMs: number,
  strategy: ReviewStrategyPreset = DEFAULT_REVIEW_STRATEGY,
): AdaptiveSrsState {
  const prior = TYPE_PRIORS[knowledgeType];
  const stabilityDays = stabilityFromInterval(strategy.initialIntervalDays, strategy.desiredRetention);
  const intervalDays = intervalFromStability(stabilityDays, strategy.desiredRetention, strategy.maxIntervalDays);
  return {
    kpId,
    knowledgeType,
    stabilityDays,
    difficulty: prior.difficulty,
    retrievability: 1.0,
    consecutiveCorrect: 0,
    lapses: 0,
    lastReviewAtMs: nowMs,
    nextReviewAtMs: nowMs + Math.round(intervalDays * MS_PER_DAY),
    activeError: false,
    lastWasLapse: false,
  };
}

/**
 * Exact DeepTutor Mastery Path Adaptive Exponential SRS update (`scheduler.py:170-412`):
 * - Includes <=6h same-session guard & `#1781` non-compounding follow-up guard.
 * - Preserves exact difficulty, lapse, and success growth equations.
 */
export function updateAdaptiveSrsState(
  prev: AdaptiveSrsState,
  event: AdaptiveReviewEvent,
  strategy: ReviewStrategyPreset = DEFAULT_REVIEW_STRATEGY,
): AdaptiveSrsState {
  const q = clip(event.quality, 0, 1);
  const elapsedDays = Math.max(0, (event.timestampMs - prev.lastReviewAtMs) / MS_PER_DAY);
  const rPrev = computeRetrievability(elapsedDays, prev.stabilityDays);

  // Same-session guard: min(0.25 days [6h], 0.5 * I(S_prev, 0.9))
  const sameSessionDays = Math.min(0.25, 0.5 * intervalFromStability(prev.stabilityDays, 0.9, strategy.maxIntervalDays));
  if (elapsedDays < sameSessionDays) {
    if (q >= 0.5) {
      return {
        ...prev,
        retrievability: 1.0,
        lastReviewAtMs: event.timestampMs,
        activeError: false,
        lastWasLapse: false,
      };
    }
    // #1781: partial/qualitative follow-up after an immediate failure does not compound lapses
    if (prev.lastWasLapse || event.isQualitativeFollowup) {
      return {
        ...prev,
        retrievability: Math.max(q, 0.2),
        lastReviewAtMs: event.timestampMs,
        activeError: true,
        lastWasLapse: true,
      };
    }
  }

  // Difficulty update
  const nextDifficulty = clip(
    prev.difficulty + 0.12 * ((1 - q) - prev.difficulty) + 0.08 * (rPrev - q),
    0.05,
    0.95,
  );

  if (q < 0.5) {
    const nextStability = Math.max(
      MIN_LAPSE_STABILITY_DAYS,
      prev.stabilityDays * (0.55 - 0.25 * rPrev) * (1 - 0.25 * nextDifficulty),
    );
    const nextIntervalDays = intervalFromStability(nextStability, strategy.desiredRetention, strategy.maxIntervalDays);
    return {
      ...prev,
      stabilityDays: nextStability,
      difficulty: nextDifficulty,
      retrievability: Math.max(q, 0.2),
      consecutiveCorrect: 0,
      lapses: prev.lapses + 1,
      lastReviewAtMs: event.timestampMs,
      nextReviewAtMs: event.timestampMs + Math.round(nextIntervalDays * MS_PER_DAY),
      activeError: true,
      lastWasLapse: true,
    };
  }

  // Success update (q >= 0.5)
  const spacingRatio = Math.min(elapsedDays / Math.max(MIN_LAPSE_STABILITY_DAYS, prev.stabilityDays), 4.0);
  const nextConsecutive = prev.consecutiveCorrect + 1;
  let growth = 1
    + ((q - 0.5) / 0.5)
    * (1.35 - 0.6 * nextDifficulty)
    * (1 + 1.5 * (1 - rPrev))
    * (1 + 0.15 * spacingRatio);

  if (q >= 0.8 && nextConsecutive >= 2) {
    growth *= 1.15;
  }

  const nextStability = Math.max(MIN_STABILITY_DAYS, prev.stabilityDays * growth);
  const nextIntervalDays = intervalFromStability(nextStability, strategy.desiredRetention, strategy.maxIntervalDays);

  return {
    ...prev,
    stabilityDays: nextStability,
    difficulty: nextDifficulty,
    retrievability: 1.0,
    consecutiveCorrect: nextConsecutive,
    lastReviewAtMs: event.timestampMs,
    nextReviewAtMs: event.timestampMs + Math.round(nextIntervalDays * MS_PER_DAY),
    activeError: false,
    lastWasLapse: false,
  };
}

export function computeForgettingRisk(state: AdaptiveSrsState, nowMs: number): number {
  const elapsedDays = Math.max(0, (nowMs - state.lastReviewAtMs) / MS_PER_DAY);
  const r = computeRetrievability(elapsedDays, state.stabilityDays);
  const overdueDays = nowMs > state.nextReviewAtMs ? (nowMs - state.nextReviewAtMs) / MS_PER_DAY : 0;
  const overduePenalty = overdueDays > 0 ? Math.min(overdueDays / 7, 0.25) : 0;
  const errorPenalty = state.activeError ? 0.2 : 0;
  const lapsePenalty = Math.min(0.1 * state.lapses, 0.2);
  return clip((1 - r) + overduePenalty + errorPenalty + lapsePenalty, 0, 1);
}

/** Builds ordered review queue: `(-forgettingRisk, -overdueSeconds, priority)`. */
export function buildAdaptiveReviewQueue(
  states: readonly AdaptiveSrsState[],
  nowMs: number,
  onlyDue = false,
): AdaptiveReviewQueueItem[] {
  const items: AdaptiveReviewQueueItem[] = states.map(state => {
    const forgettingRisk = computeForgettingRisk(state, nowMs);
    const overdueSeconds = Math.max(0, Math.floor((nowMs - state.nextReviewAtMs) / 1000));
    const priority = state.activeError ? 1 : TYPE_PRIORS[state.knowledgeType].priority;
    return {
      kpId: state.kpId,
      state,
      forgettingRisk,
      overdueSeconds,
      priority,
      due: nowMs >= state.nextReviewAtMs,
    };
  });

  const filtered = onlyDue ? items.filter(i => i.due) : items;
  filtered.sort((a, b) =>
    b.forgettingRisk - a.forgettingRisk
    || b.overdueSeconds - a.overdueSeconds
    || a.priority - b.priority
    || a.kpId.localeCompare(b.kpId));
  return filtered;
}

/** Deterministic timestamp-sorted replay for out-of-order cross-surface learning events. */
export function replayAdaptiveSrs(
  kpId: string,
  knowledgeType: KnowledgeType,
  events: readonly AdaptiveReviewEvent[],
  strategy: ReviewStrategyPreset = DEFAULT_REVIEW_STRATEGY,
): AdaptiveSrsState | null {
  if (events.length === 0) return null;
  const sorted = [...events].sort((a, b) => a.timestampMs - b.timestampMs);
  let state = createInitialAdaptiveSrsState(kpId, knowledgeType, sorted[0].timestampMs, strategy);
  for (let i = 0; i < sorted.length; i += 1) {
    state = updateAdaptiveSrsState(state, sorted[i], strategy);
  }
  return state;
}
