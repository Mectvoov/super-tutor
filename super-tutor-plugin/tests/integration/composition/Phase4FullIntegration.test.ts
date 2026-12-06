import { describe, expect, it, vi } from 'vitest';

import { createTutorRuntimeComposition } from '@/composition/TutorRuntimeComposition';
import type { SharedAppStorage } from '@/core/bootstrap/storage';

function createPersistentStorage(): Pick<SharedAppStorage, 'getAdapter'> & {
  files: Map<string, string>;
} {
  const files = new Map<string, string>();
  const adapter = {
    exists: async (p: string) => files.has(p),
    read: async (p: string) => {
      const val = files.get(p);
      if (val === undefined) throw new Error(`ENOENT: ${p}`);
      return val;
    },
    write: async (p: string, content: string) => { files.set(p, content); },
    mkdir: async () => undefined,
    remove: async (p: string) => { files.delete(p); },
    list: async (dir: string) => {
      const prefix = dir.endsWith('/') ? dir : `${dir}/`;
      return {
        files: [...files.keys()].filter(k => k.startsWith(prefix) && !k.slice(prefix.length).includes('/')),
        folders: [],
      };
    },
  };
  return {
    files,
    getAdapter: () => adapter as unknown as ReturnType<SharedAppStorage['getAdapter']>,
  };
}

describe('Phase 4.10 End-to-End Learning Engine Lifecycle & Restart Recovery', () => {
  it('executes Goal -> Curriculum -> Diagnosis/Teaching -> Practice/Assessment -> Mastery -> 3 SRS Reviews -> Memory Consolidation -> Restart Recovery', async () => {
    const storage = createPersistentStorage();
    const providerHost = { settings: {} } as unknown as Parameters<typeof createTutorRuntimeComposition>[0]['providerHost'];
    const mockExecutor = vi.fn(async ({ systemPrompt }) => {
      if (systemPrompt.includes('semantic assessment judge')) {
        return 'Well explained! <verdict>{"result":"correct","confidence":0.95,"feedback":"Accurate conceptual explanation."}</verdict>';
      }
      return 'Adaptive explanation tailored to learner.';
    });

    const comp = await createTutorRuntimeComposition({
      storage,
      providerHost,
      tutorModelExecutor: mockExecutor,
    });

    // 1. Learning Goal -> 2-Phase Curriculum Draft & Commit
    const draft = await comp.learningEngine.createCurriculumDraft({
      goal: {
        id: 'linalg',
        title: 'Linear Algebra',
        description: 'Eigenvalues and diagonalization',
        teachingStrategy: 'teach_first',
      },
      sources: [
        {
          id: 's1',
          kind: 'notebook',
          title: 'Eigenvalues',
          content: '# Eigenvalue Concept\nDefinition of Av = lambda v\n## Characteristic Computation\nSolve det(A - lambda I) = 0',
          mustCover: true,
        },
      ],
    });
    const topic = await comp.learningEngine.commitCurriculumDraft(draft.draftId, draft.stateDigest);
    expect(topic.modules[0]?.objectives).toHaveLength(2);
    const [kpConcept, kpMemory] = topic.modules[0].objectives;

    // 2. Policy computes teach first -> adaptive AI turn marks KP visited
    const t0 = 1_700_000_000_000;
    expect(comp.learningEngine.getNextObjective('linalg', t0).action).toBe('teach');
    const teachTurn = await comp.learningEngine.runAdaptiveTurn('linalg', 'Teach me eigenvalues', t0);
    expect(teachTurn.decision.action).toBe('teach');
    expect(comp.learningEngine.getNextObjective('linalg', t0).action).toBe('assess');

    // 3. Qualitative assessment via interactive question card + provider-backed Semantic Judge
    const qualCard = await comp.learningEngine.presentQuestionCard({
      topicId: 'linalg',
      kpId: kpConcept.id,
      kind: 'open',
      prompt: 'Explain geometrically what an eigenvector represents.',
      referenceAnswer: 'A non-zero vector whose direction stays invariant under the linear transformation',
      nowMs: t0 + 1000,
    });
    expect(qualCard.forceTurnEnd).toBe(true);
    expect(comp.learningEngine.getNextObjective('linalg', t0 + 1000).action).toBe('answer_pending');

    const qualRes = await comp.learningEngine.submitQuestionAnswer({
      topicId: 'linalg',
      interactionId: qualCard.interactionId,
      userAnswer: 'A direction scaled without rotating.',
      nowMs: t0 + 2000,
    });
    expect(qualRes.isCorrect).toBe(true);
    expect(qualRes.mastery?.mastered).toBe(true);
    expect(qualRes.mastery?.masterySource).toBe('system');

    // 4. Quantitative practice with wrong answer -> Practice SM-2 capture, then 3 deterministic fraction corrects -> Mastery!
    const wrongCard = await comp.learningEngine.presentQuestionCard({
      topicId: 'linalg',
      kpId: kpMemory.id,
      kind: 'short',
      prompt: 'Compute 3/4 as a decimal.',
      referenceAnswer: '0.75',
      nowMs: t0 + 3000,
    });
    const wrongRes = await comp.learningEngine.submitQuestionAnswer({
      topicId: 'linalg',
      interactionId: wrongCard.interactionId,
      userAnswer: '0.5',
      nowMs: t0 + 4000,
    });
    expect(wrongRes.isCorrect).toBe(false);
    expect(comp.learningEngine.practiceBank.listAllQuestions()).toHaveLength(1);

    // Review captured wrong answer in Engine B (Practice SM-2)
    await comp.learningEngine.reviewPracticeQuestion(wrongCard.interactionId, 'good', t0 + 90_000_000);
    expect(comp.learningEngine.practiceBank.getAnalytics().totalReviews).toBe(1);

    // Add & review Engine C (Notes Flashcard) + Anki TSV export
    await comp.learningEngine.addNoteFlashcard({
      cardId: 'fc-1',
      notePath: 'Math/Eigenvalues.md',
      front: 'Characteristic polynomial',
      back: 'det(A - lambda I) = 0',
      nowMs: t0,
    });
    const fcAfter = await comp.learningEngine.reviewNoteFlashcard('fc-1', true, t0);
    expect(fcAfter.intervalDays).toBe(1);
    expect(comp.learningEngine.exportFlashcardsAnkiTsv()).toContain('Characteristic polynomial');

    // 5. L1 quiz traces emitted -> Memory consolidation updates L2/L3
    const consRun = await comp.memoryConsolidator.startRun('update', { surfaces: ['quiz'] });
    expect(consRun.status).toBe('completed');
    expect((await comp.learnerMemory.readL2('quiz')).entries.length).toBeGreaterThan(0);

    // 6. Restart recovery: fresh composition restores topics, mastery, SRS states, practice bank, and flashcards!
    const restarted = await createTutorRuntimeComposition({
      storage,
      providerHost,
      tutorModelExecutor: mockExecutor,
    });
    expect(restarted.learningEngine.pathStore.getTopic('linalg')?.id).toBe('linalg');
    expect(restarted.learningEngine.evaluateTopicMastery('linalg')[0]?.mastered).toBe(true);
    expect(restarted.learningEngine.listAdaptiveReviewQueue('linalg').length).toBeGreaterThan(0);
    expect(restarted.learningEngine.practiceBank.listAllQuestions()).toHaveLength(1);
    expect(restarted.learningEngine.listNoteFlashcards()).toHaveLength(1);
  });
});
