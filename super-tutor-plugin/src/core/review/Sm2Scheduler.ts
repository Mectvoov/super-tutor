/**
 * Engine B: DeepTutor Practice / Question Bank SM-2 Scheduler (`services/practice/scheduler.py`).
 * Kept separate from Mastery Path Adaptive Exponential SRS and Notes Flashcards.
 */

export type Sm2Rating = 'again' | 'hard' | 'good' | 'easy';

export interface Sm2ReviewState {
  readonly questionId: string;
  readonly intervalDays: number;
  readonly easeFactor: number;
  readonly repetitions: number;
  readonly lapses: number;
  readonly lastReviewAtMs: number;
  readonly nextReviewAtMs: number;
}

export interface Sm2ScheduleInput {
  readonly rating: Sm2Rating;
  readonly nowMs: number;
  /** Objective wrong answers reject any rating except `'again'` unless `selfReport === true`. */
  readonly objectiveCorrect?: boolean;
  readonly selfReport?: boolean;
}

const MS_PER_DAY = 86_400_000;
const TEN_MINUTES_DAYS = 10 / 1440;
const MAX_SM2_INTERVAL_DAYS = 365;
const MIN_EASE_FACTOR = 1.3;

export function createInitialSm2State(questionId: string, nowMs: number): Sm2ReviewState {
  return {
    questionId,
    intervalDays: 1,
    easeFactor: 2.5,
    repetitions: 0,
    lapses: 0,
    lastReviewAtMs: nowMs,
    // Auto-captured wrong entries start due at +24h per DeepTutor practice trigger
    nextReviewAtMs: nowMs + MS_PER_DAY,
  };
}

export function scheduleSm2Review(
  prev: Sm2ReviewState,
  input: Sm2ScheduleInput,
): Sm2ReviewState {
  if (input.objectiveCorrect === false && !input.selfReport && input.rating !== 'again') {
    throw new Error(`Objective wrong answer must be rated "again" unless selfReport is true (received "${input.rating}").`);
  }

  let intervalDays: number;
  let easeFactor = prev.easeFactor;
  let repetitions = prev.repetitions;
  let lapses = prev.lapses;

  if (input.rating === 'again') {
    intervalDays = TEN_MINUTES_DAYS;
    easeFactor = Math.max(MIN_EASE_FACTOR, easeFactor - 0.2);
    repetitions = 0;
    lapses += 1;
  } else if (input.rating === 'hard') {
    intervalDays = Math.min(MAX_SM2_INTERVAL_DAYS, Math.max(1, prev.intervalDays * 1.2));
    easeFactor = Math.max(MIN_EASE_FACTOR, easeFactor - 0.15);
    repetitions += 1;
  } else if (input.rating === 'good') {
    intervalDays = Math.min(
      MAX_SM2_INTERVAL_DAYS,
      prev.repetitions === 0 ? 3 : prev.intervalDays * prev.easeFactor,
    );
    repetitions += 1;
  } else {
    // easy
    const base = prev.repetitions === 0 ? 3 : prev.intervalDays * prev.easeFactor;
    intervalDays = Math.min(MAX_SM2_INTERVAL_DAYS, base * 1.3);
    easeFactor = easeFactor + 0.15;
    repetitions += 1;
  }

  return {
    questionId: prev.questionId,
    intervalDays,
    easeFactor: Math.round(easeFactor * 1000) / 1000,
    repetitions,
    lapses,
    lastReviewAtMs: input.nowMs,
    nextReviewAtMs: input.nowMs + Math.round(intervalDays * MS_PER_DAY),
  };
}
