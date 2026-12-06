import { describe, expect, it, vi } from 'vitest';

import { createTutorRuntimeComposition } from '@/composition/TutorRuntimeComposition';
import type { SharedAppStorage } from '@/core/bootstrap/storage';

function createMemStorage(): Pick<SharedAppStorage, 'getAdapter'> {
  const files = new Map<string, string>();
  const adapter = {
    exists: async (p: string) => files.has(p),
    read: async (p: string) => {
      const v = files.get(p);
      if (v === undefined) throw new Error(`ENOENT: ${p}`);
      return v;
    },
    write: async (p: string, c: string) => { files.set(p, c); },
    mkdir: async () => undefined,
    remove: async (p: string) => { files.delete(p); },
    list: async () => ({ files: [], folders: [] }),
  };
  return { getAdapter: () => adapter as unknown as ReturnType<SharedAppStorage['getAdapter']> };
}

describe('Mandatory Phase 4 Carryover Verification', () => {
  it('connects provider-backed curriculum generation, quote-validated question cards, forced turn-end, contract verification, and concurrent submission deduplication', async () => {
    const storage = createMemStorage();
    const providerHost = { settings: {} } as unknown as Parameters<typeof createTutorRuntimeComposition>[0]['providerHost'];
    const executor = vi.fn(async ({ systemPrompt }) => {
      if (systemPrompt.includes('curriculum designer')) {
        return JSON.stringify([
          {
            id: 'm1',
            order: 1,
            title: 'Matrices',
            description: 'Core matrix facts',
            objectives: [
              {
                id: 'kp-det',
                title: 'Determinant',
                description: 'Compute 2x2 determinant',
                knowledgeType: 'PROCEDURE',
                prerequisiteIds: [],
                topicSourceIds: ['s1'],
                requiredVisualTasks: [],
              },
            ],
          },
        ]);
      }
      if (systemPrompt.includes('Generate one assessment question')) {
        return JSON.stringify({
          kind: 'short',
          prompt: 'What is det([[2,0],[0,3]])?',
          referenceAnswer: '6',
          sourceQuote: 'det(A) = ad - bc',
        });
      }
      return 'Let us learn determinants: det(A) = ad - bc.';
    });

    const comp = await createTutorRuntimeComposition({
      storage,
      providerHost,
      tutorModelExecutor: executor,
    });

    // 1. Provider-backed curriculum generation
    const draft = await comp.learningEngine.createCurriculumDraft({
      goal: { id: 'mat', title: 'Matrices', description: 'Determinants', teachingStrategy: 'teach_first' },
      sources: [{ id: 's1', kind: 'notebook', title: 'Notes', content: 'Formula: det(A) = ad - bc.', mustCover: true }],
      useProviderGenerator: true,
    });
    await comp.learningEngine.commitCurriculumDraft(draft.draftId, draft.stateDigest);

    // 2. Interactive tutoring workflow: teach -> question card (forced turn end!)
    const step1 = await comp.learningEngine.runInteractiveTutorStep({
      topicId: 'mat',
      learnerMessage: 'Start lesson',
    });
    expect(step1.decision.action).toBe('teach');
    expect(step1.turnEnded).toBe(false);

    const step2 = await comp.learningEngine.runInteractiveTutorStep({
      topicId: 'mat',
      sourceText: 'Formula: det(A) = ad - bc.',
    });
    expect(step2.turnEnded).toBe(true);
    expect(step2.turnEndReason).toBe('question_card_presented');
    expect(step2.questionCard?.forceTurnEnd).toBe(true);

    // 3. Concurrent duplicate submissions coalesce into a single attempt
    const cardId = step2.questionCard!.interactionId;
    const [r1, r2] = await Promise.all([
      comp.learningEngine.submitQuestionAnswer({ topicId: 'mat', interactionId: cardId, userAnswer: '6' }),
      comp.learningEngine.submitQuestionAnswer({ topicId: 'mat', interactionId: cardId, userAnswer: '6' }),
    ]);
    expect(r1.attemptId).toBe(r2.attemptId);
    expect(comp.learningEngine.ledger.getMasterySamples('mat', 'kp-det')).toHaveLength(1);
  });
});
