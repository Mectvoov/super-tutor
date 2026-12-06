import { describe, expect, it } from 'vitest';

import type { MemoryFileAdapter } from '@/app/memory/MemoryTraceStore';
import { PracticeBankService } from '@/app/review/PracticeBankService';
import {
  buildAdaptiveReviewQueue,
  BUILT_IN_REVIEW_STRATEGIES,
  createInitialAdaptiveSrsState,
  replayAdaptiveSrs,
  updateAdaptiveSrsState,
} from '@/core/review/AdaptiveExponentialSrs';
import {
  createNoteFlashcard,
  exportFlashcardsToAnkiTsv,
  scheduleNoteFlashcardReview,
} from '@/core/review/NoteFlashcardSrs';
import {
  createInitialSm2State,
  scheduleSm2Review,
} from '@/core/review/Sm2Scheduler';

const DAY_MS = 86_400_000;

function createMemAdapter(): MemoryFileAdapter {
  const files = new Map<string, string>();
  return {
    exists: async (p) => files.has(p),
    read: async (p) => {
      const val = files.get(p);
      if (val === undefined) throw new Error(`ENOENT: ${p}`);
      return val;
    },
    write: async (p, content) => { files.set(p, content); },
    mkdir: async () => undefined,
  };
}

describe('Phase 4.6-4.8 All Three Separate DeepTutor SRS Engines', () => {
  it('Engine A (Adaptive Exponential SRS): presets, same-session guard, lapse/success growth, forgetting-risk queue, and deterministic replay', () => {
    expect(BUILT_IN_REVIEW_STRATEGIES).toHaveLength(4);
    const t0 = 1_700_000_000_000;
    const init = createInitialAdaptiveSrsState('kp-1', 'PROCEDURE', t0);
    expect(init.difficulty).toBe(0.5);

    // Same-session guard (<= 6h): success does not inflate stability
    const sameSession = updateAdaptiveSrsState(init, { quality: 1.0, timestampMs: t0 + 1000 });
    expect(sameSession.stabilityDays).toBe(init.stabilityDays);
    expect(sameSession.nextReviewAtMs).toBe(init.nextReviewAtMs);

    // Spaced success grows stability
    const afterTwoDays = updateAdaptiveSrsState(init, { quality: 1.0, timestampMs: t0 + 2 * DAY_MS });
    expect(afterTwoDays.stabilityDays).toBeGreaterThan(init.stabilityDays);

    // Lapse shrinks stability and increments lapses
    const lapsed = updateAdaptiveSrsState(afterTwoDays, { quality: 0.2, timestampMs: t0 + 5 * DAY_MS });
    expect(lapsed.lapses).toBe(1);
    expect(lapsed.stabilityDays).toBeLessThan(afterTwoDays.stabilityDays);
    expect(lapsed.activeError).toBe(true);

    // Deterministic replay handles out-of-order timestamps identically
    const r1 = replayAdaptiveSrs('kp-1', 'CONCEPT', [
      { quality: 0.9, timestampMs: t0 + 3 * DAY_MS },
      { quality: 1.0, timestampMs: t0 + 1 * DAY_MS },
    ]);
    const r2 = replayAdaptiveSrs('kp-1', 'CONCEPT', [
      { quality: 1.0, timestampMs: t0 + 1 * DAY_MS },
      { quality: 0.9, timestampMs: t0 + 3 * DAY_MS },
    ]);
    expect(r1?.stabilityDays).toBeCloseTo(r2?.stabilityDays ?? 0, 8);

    // Queue sorts by highest forgettingRisk first
    const queue = buildAdaptiveReviewQueue([afterTwoDays, lapsed], t0 + 10 * DAY_MS);
    expect(queue[0]?.kpId).toBe(lapsed.kpId);
  });

  it('Engine B (Practice SM-2): ratings, objective wrong-answer guard, wrong-answer capture, release, and analytics', async () => {
    const t0 = 1_700_000_000_000;
    const s0 = createInitialSm2State('q1', t0);

    // Objective wrong answer rejects non-"again" rating unless selfReport=true
    expect(() => scheduleSm2Review(s0, { rating: 'good', nowMs: t0 + DAY_MS, objectiveCorrect: false })).toThrow(/again/i);
    const good1 = scheduleSm2Review(s0, { rating: 'good', nowMs: t0 + DAY_MS, objectiveCorrect: true });
    expect(good1.intervalDays).toBe(3);
    const easy2 = scheduleSm2Review(good1, { rating: 'easy', nowMs: t0 + 4 * DAY_MS });
    expect(easy2.easeFactor).toBe(2.65);

    const bank = new PracticeBankService(createMemAdapter());
    await bank.captureWrongAnswer({ questionId: 'q-wrong', prompt: 'P', referenceAnswer: 'A', nowMs: t0 });
    expect(bank.getDueQueue(t0 + DAY_MS + 1)).toHaveLength(1);
    await bank.reviewQuestion({ questionId: 'q-wrong', rating: 'good', nowMs: t0 + DAY_MS + 1 });
    expect(bank.getAnalytics(t0 + DAY_MS + 1).totalReviews).toBe(1);

    await bank.captureWrongAnswer({ questionId: 'q-flip', prompt: 'P2', referenceAnswer: 'A2', nowMs: t0 });
    expect(await bank.releaseIfUnreviewed('q-flip')).toBe(true);
  });

  it('Engine C (Notes Flashcard SRS): exact 1->3->7->15->31->63->127->180 binary doubling, forgotten reset, and Anki TSV export', () => {
    const t0 = 1_700_000_000_000;
    let card = createNoteFlashcard({
      cardId: 'c1',
      notePath: 'Math/Eigenvalues.md',
      front: 'Define eigenvalue',
      back: 'Scalar lambda with Av = lambda v',
      tags: ['math'],
      nowMs: t0,
    });

    const expectedSequence = [1, 3, 7, 15, 31, 63, 127, 180, 180];
    for (const expectedDays of expectedSequence) {
      const next = scheduleNoteFlashcardReview(card, true, t0);
      expect(next.card.intervalDays).toBe(expectedDays);
      card = next.card;
    }

    const forgotten = scheduleNoteFlashcardReview(card, false, t0);
    expect(forgotten.card.intervalDays).toBe(0);
    expect(forgotten.card.nextReviewAtMs).toBe(t0 + 10 * 60 * 1000);

    const tsv = exportFlashcardsToAnkiTsv([card]);
    expect(tsv).toContain('#separator:tab');
    expect(tsv).toContain('Define eigenvalue\tScalar lambda with Av = lambda v\tmath super-tutor');
  });
});
