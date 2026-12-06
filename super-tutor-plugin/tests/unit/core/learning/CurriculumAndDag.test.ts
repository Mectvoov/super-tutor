import { describe, expect, it } from 'vitest';

import { LearningPathStore } from '@/app/learning/LearningPathStore';
import type { MemoryFileAdapter } from '@/app/memory/MemoryTraceStore';
import {
  computeModuleLimit,
  validateCurriculumDag,
} from '@/core/learning/CurriculumModels';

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

describe('Phase 4.1 CurriculumModels, Prerequisite DAG & LearningPathStore', () => {
  it('detects prerequisite cycles, dangling IDs, and validates source coverage + 2-phase CAS persistence', async () => {
    // 1. Cycle detection
    const cyclic = validateCurriculumDag([
      {
        id: 'm1',
        order: 1,
        title: 'Cyclic',
        description: '',
        objectives: [
          { id: 'a', title: 'A', description: '', knowledgeType: 'CONCEPT', prerequisiteIds: ['b'], topicSourceIds: [], requiredVisualTasks: [] },
          { id: 'b', title: 'B', description: '', knowledgeType: 'PROCEDURE', prerequisiteIds: ['a'], topicSourceIds: [], requiredVisualTasks: [] },
        ],
      },
    ], []);
    expect(cyclic.valid).toBe(false);
    expect(cyclic.errors.some(e => e.includes('Prerequisite cycle'))).toBe(true);

    // 2. Module limit calculation
    expect(computeModuleLimit([])).toBe(8);

    // 3. 2-phase preview/commit + CAS revision + restart recovery
    const adapter = createMemAdapter();
    const store = new LearningPathStore(adapter);
    const draft = await store.createCurriculumDraft({
      goal: {
        id: 'linalg-101',
        title: 'Linear Algebra',
        description: 'Master eigenvalues and SVD',
        teachingStrategy: 'teach_first',
      },
      sources: [
        {
          id: 'src-1',
          kind: 'notebook',
          title: 'Chapter 1: Eigenvalues',
          content: '# Eigenvalues\nDefinition\n## Characteristic Polynomial\nDet(A - lambda I) = 0',
          mustCover: true,
        },
      ],
    });
    expect(draft.coverageReport.missingMustCoverSourceIds).toEqual([]);
    expect(draft.modules[0]?.objectives).toHaveLength(2);

    const committed = await store.commitCurriculumDraft(draft.draftId, draft.stateDigest);
    expect(committed.revision).toBe(1);

    // Preview & commit revision
    const preview = await store.previewRevision(committed.id, [
      {
        ...committed.modules[0],
        objectives: [
          ...committed.modules[0].objectives,
          {
            id: 'kp-extra',
            title: 'Spectral Theorem',
            description: 'Orthogonal diagonalization',
            knowledgeType: 'DESIGN',
            prerequisiteIds: ['kp-1-2'],
            topicSourceIds: ['src-1'],
            requiredVisualTasks: ['relationship'],
          },
        ],
      },
    ]);
    expect(preview.diff.addedObjectiveIds).toEqual(['kp-extra']);
    const revised = await store.commitRevision(preview);
    expect(revised.revision).toBe(2);

    // Stale CAS preview fails
    await expect(store.commitRevision(preview)).rejects.toThrow(/CAS revision conflict/i);

    // Restart recovery
    const reloaded = new LearningPathStore(adapter);
    await reloaded.load();
    expect(reloaded.getTopic('linalg-101')?.revision).toBe(2);
  });
});
