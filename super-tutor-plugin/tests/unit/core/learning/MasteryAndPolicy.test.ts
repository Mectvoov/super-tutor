import { describe, expect, it, vi } from 'vitest';

import { AdaptiveTutorService } from '@/app/learning/AdaptiveTutorService';
import type { LearningTopic } from '@/core/learning/CurriculumModels';
import {
  computeMasteryScore,
  evaluateObjectiveMastery,
  type MasteryAttemptSample,
  QUANTITATIVE_MASTERY_GATE,
} from '@/core/learning/MasteryEngine';
import {
  computeNextObjective,
  type LearningProgressState,
  recordTeachingPreference,
} from '@/core/learning/TutorPolicy';

function sample(
  id: string,
  kpId: string,
  isCorrect: boolean,
  overrides: Partial<MasteryAttemptSample> = {},
): MasteryAttemptSample {
  return {
    attemptId: id,
    kpId,
    isCorrect,
    result: isCorrect ? 'correct' : 'incorrect',
    independent: true,
    hintsUsed: 0,
    timestampMs: Date.now(),
    ...overrides,
  };
}

describe('Phase 4.2 MasteryEngine & Phase 4.3 TutorPolicy', () => {
  it('reproduces exact DeepTutor recency weights, low-sample caps, visual/qualitative gates, and learner override provenance', () => {
    // 1 correct -> 0.5, 2 -> 0.8, 3 -> 1.0
    expect(computeMasteryScore([sample('1', 'kp1', true)]).score).toBe(0.5);
    expect(computeMasteryScore([sample('1', 'kp1', true), sample('2', 'kp1', true)]).score).toBe(0.8);
    expect(computeMasteryScore([
      sample('1', 'kp1', true),
      sample('2', 'kp1', true),
      sample('3', 'kp1', true),
    ]).score).toBe(1.0);

    // 1 early miss + 4 corrects = (0.7 + 0.85 + 0.95 + 1.0) / 4.0 = 0.875 < 0.9
    const missThenFour = computeMasteryScore([
      sample('1', 'kp1', false),
      sample('2', 'kp1', true),
      sample('3', 'kp1', true),
      sample('4', 'kp1', true),
      sample('5', 'kp1', true),
    ]);
    expect(missThenFour.score).toBe(0.875);
    expect(missThenFour.score < QUANTITATIVE_MASTERY_GATE).toBe(true);

    // 5th correct evicts the early miss -> 1.0 >= 0.9
    const evicted = computeMasteryScore([
      sample('1', 'kp1', false),
      sample('2', 'kp1', true),
      sample('3', 'kp1', true),
      sample('4', 'kp1', true),
      sample('5', 'kp1', true),
      sample('6', 'kp1', true),
    ]);
    expect(evicted.score).toBe(1.0);

    // Visual gate requires verified visual attempt with hintsUsed === 0
    const visualObj = {
      id: 'kp-v',
      title: 'Graph Reading',
      description: '',
      knowledgeType: 'PROCEDURE' as const,
      prerequisiteIds: [],
      topicSourceIds: [],
      requiredVisualTasks: ['table_graph' as const],
    };
    const withoutVisual = evaluateObjectiveMastery({
      objective: visualObj,
      attempts: [sample('1', 'kp-v', true), sample('2', 'kp-v', true), sample('3', 'kp-v', true)],
    });
    expect(withoutVisual.mastered).toBe(false);
    expect(withoutVisual.missingVisualTasks).toEqual(['table_graph']);

    const withVisual = evaluateObjectiveMastery({
      objective: visualObj,
      attempts: [
        sample('1', 'kp-v', true),
        sample('2', 'kp-v', true),
        sample('3', 'kp-v', true, { visualTaskType: 'table_graph', keyStatus: 'verified' }),
      ],
    });
    expect(withVisual.mastered).toBe(true);
    expect(withVisual.masterySource).toBe('system');

    // Learner override tracks provenance separately
    const overridden = evaluateObjectiveMastery({
      objective: visualObj,
      attempts: [],
      learnerOverride: true,
    });
    expect(overridden.mastered).toBe(true);
    expect(overridden.masterySource).toBe('learner');
  });

  it('computes gate-based nextObjective priority order, validates literal-quote preferences, and executes adaptive AI turns', async () => {
    const topic: LearningTopic = {
      id: 't1',
      revision: 1,
      goal: { id: 't1', title: 'Calculus', description: 'Derivatives', teachingStrategy: 'probe_first' },
      sources: [],
      modules: [
        {
          id: 'm1',
          order: 1,
          title: 'Limits',
          description: '',
          objectives: [
            { id: 'kp1', title: 'Epsilon-Delta', description: 'Formal limit', knowledgeType: 'CONCEPT', prerequisiteIds: [], topicSourceIds: [], requiredVisualTasks: [] },
            { id: 'kp2', title: 'Power Rule', description: 'd/dx x^n', knowledgeType: 'PROCEDURE', prerequisiteIds: ['kp1'], topicSourceIds: [], requiredVisualTasks: [] },
          ],
        },
      ],
      coverageReport: { totalSources: 0, coveredSources: 0, missingMustCoverSourceIds: [], items: [] },
      createdAt: '2026-12-06T00:00:00Z',
      updatedAt: '2026-12-06T00:00:00Z',
    };

    const baseProgress: LearningProgressState = {
      topicId: 't1',
      teachingStrategy: 'probe_first',
      masteryLevels: {},
      qualitativeMastery: {},
      learnerMasteryOverrides: [],
      deferredKpIds: [],
      visitedKpIds: [],
      reviewCandidates: [],
      attempts: [],
      teachingPreferences: { preferences: [], observations: [] },
    };

    // 1. New objective under probe_first -> probe
    expect(computeNextObjective(topic, baseProgress, 1000).action).toBe('probe');

    // 2. Pending question overrides everything
    expect(computeNextObjective(topic, {
      ...baseProgress,
      pendingQuestion: { interactionId: 'q1', kpId: 'kp1', questionText: 'Explain limits', createdAtMs: 900 },
    }, 1000).action).toBe('answer_pending');

    // 3. Mastered due review beats unmastered new KP
    const withDueReview: LearningProgressState = {
      ...baseProgress,
      qualitativeMastery: { kp1: true },
      reviewCandidates: [{ kpId: 'kp1', nextReviewAtMs: 500, forgettingRisk: 0.72, priority: 2 }],
    };
    const reviewDec = computeNextObjective(topic, withDueReview, 1000);
    expect(reviewDec.action).toBe('review');
    expect(reviewDec.objective?.id).toBe('kp1');

    // 4. Teaching preference requires literal quote for learner_report
    expect(() => recordTeachingPreference(baseProgress.teachingPreferences, {
      kind: 'preference',
      text: 'Use analogies',
      source: 'learner_report',
      quote: 'not in message',
      currentLearnerMessage: 'Please explain step by step.',
    })).toThrow(/literal substring quote/i);

    const validPrefs = recordTeachingPreference(baseProgress.teachingPreferences, {
      kind: 'preference',
      text: 'Prefers step-by-step explanations',
      source: 'learner_report',
      quote: 'step by step',
      currentLearnerMessage: 'Please explain step by step.',
    });
    expect(validPrefs.preferences).toHaveLength(1);

    // 5. AdaptiveTutorService invokes configured model executor
    const mockExec = vi.fn(async ({ systemPrompt }) => `Tutor response based on: ${systemPrompt.slice(0, 40)}`);
    const tutor = new AdaptiveTutorService(mockExec);
    const turn = await tutor.executePolicyTurn({
      topic,
      progress: { ...baseProgress, teachingPreferences: validPrefs },
      nowMs: 1000,
    });
    expect(turn.decision.action).toBe('probe');
    expect(mockExec).toHaveBeenCalledTimes(1);
    expect(turn.promptUsed).toContain('Prefers step-by-step explanations');
  });
});
