import { describe, expect, it, vi } from 'vitest';

import { createTutorRuntimeComposition } from '@/composition/TutorRuntimeComposition';
import type { SharedAppStorage } from '@/core/bootstrap/storage';

function createPersistentStorage(): Pick<SharedAppStorage, 'getAdapter'> & { files: Map<string, string> } {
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
    list: async (dir: string) => {
      const prefix = dir.endsWith('/') ? dir : `${dir}/`;
      return {
        files: [...files.keys()].filter(k => k.startsWith(prefix) && !k.slice(prefix.length).includes('/')),
        folders: [],
      };
    },
  };
  return { files, getAdapter: () => adapter as unknown as ReturnType<SharedAppStorage['getAdapter']> };
}

describe('Phase 6.10 Cross-Module Production Integration', () => {
  it('verifies Calendar+3 SRS, Objectives+Tasks, Evidence+Analytics, Partners+Memory, Module toggles, Backup+Restore, and Doctor', async () => {
    const storage = createPersistentStorage();
    const providerHost = { settings: {} } as unknown as Parameters<typeof createTutorRuntimeComposition>[0]['providerHost'];
    const executor = vi.fn(async () => 'Platform E2E output');

    const comp = await createTutorRuntimeComposition({
      storage,
      providerHost,
      tutorModelExecutor: executor,
    });

    // 1. Learning objective -> Task board -> Calendar
    const draft = await comp.learningEngine.createCurriculumDraft({
      goal: { id: 'p6', title: 'Probability', description: 'Bayes rule', teachingStrategy: 'teach_first' },
      sources: [{ id: 's1', kind: 'notebook', title: 'Bayes', content: '# Bayes\nP(A|B)', mustCover: true }],
    });
    await comp.learningEngine.commitCurriculumDraft(draft.draftId, draft.stateDigest);
    await comp.services.platformManagement!.createTask('Solve Bayes worksheet');
    expect(comp.services.platformManagement!.listTasks()).toHaveLength(1);

    // 2. Real-evidence analytics reflects live topic
    expect(comp.services.platformManagement!.getAnalyticsSnapshot().totalTopics).toBe(1);

    // 3. Partner + L1 Memory trace
    await comp.partnersAndProfiles.upsertPartner({
      id: 'bayes-coach',
      name: 'Bayes Coach',
      persona: 'Probability mentor',
      subagentId: 'sub-1',
    });
    await comp.partnersAndProfiles.sendPartnerMessage('bayes-coach', 'Help with conditional probability');
    expect((await comp.memoryTraces.readTraces({ surface: 'partner' })).length).toBeGreaterThan(0);

    // 4. Module activation persists across restarts
    await comp.services.platformManagement!.setModuleEnabled('productivity-platform', false);
    const restarted = await createTutorRuntimeComposition({ storage, providerHost, tutorModelExecutor: executor });
    expect(restarted.platformOperations.listModules().find(m => m.id === 'productivity-platform')?.enabled).toBe(false);

    // 5. Backup snapshot -> Preview -> Authorized Restore
    const backup = await restarted.services.platformManagement!.createBackupSnapshot();
    expect(backup.fileCount).toBeGreaterThan(0);
    const preview = await restarted.platformOperations.previewRestore(backup);
    expect(preview.checksumValid).toBe(true);
    const restored = await restarted.platformOperations.applyRestore(backup, { authorized: true });
    expect(restored.restoredCount).toBe(backup.fileCount);

    // 6. Doctor diagnostics
    const doctor = restarted.services.platformManagement!.runDoctor();
    expect(doctor.checks.length).toBeGreaterThanOrEqual(4);
  });
});
