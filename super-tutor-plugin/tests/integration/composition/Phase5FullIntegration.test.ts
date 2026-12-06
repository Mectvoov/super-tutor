import { describe, expect, it, vi } from 'vitest';

import { createTutorRuntimeComposition } from '@/composition/TutorRuntimeComposition';
import type { SharedAppStorage } from '@/core/bootstrap/storage';

function createPersistentStorage(): Pick<SharedAppStorage, 'getAdapter'> {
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

describe('Phase 5.13 Production Learning Surfaces Integration & Restart Persistence', () => {
  it('wires all 14 surfaces into TutorRuntimeComposition and restores persisted surface state across restarts', async () => {
    const storage = createPersistentStorage();
    const providerHost = { settings: {} } as unknown as Parameters<typeof createTutorRuntimeComposition>[0]['providerHost'];
    const executor = vi.fn(async () => 'Surface generated output.');

    const comp = await createTutorRuntimeComposition({
      storage,
      providerHost,
      tutorModelExecutor: executor,
    });

    expect(comp.moduleRegistry.validateDependencyGraph()).toContain('learning-surfaces');
    expect(comp.services.surfacesManagement).toBeDefined();

    await comp.readingAndBooks.upsertReadingSession({
      id: 'pdf-1',
      title: 'Strang Linear Algebra',
      mediaKind: 'pdf',
      sourcePath: 'Books/Strang.pdf',
      progressPercent: 60,
      lastLocation: 'page:42',
      addedMinutes: 25,
    });
    const book = await comp.services.surfacesManagement!.generateBook({
      id: 'b-1',
      title: 'Matrix Calculus',
      goal: 'Gradients of matrix expressions',
    });
    expect(comp.services.surfacesManagement!.exportBookMarkdown(book.id)).toContain('# Matrix Calculus');

    await comp.services.surfacesManagement!.recordJournalEntry('Day 5', 'Connected book chapters with practice.');
    const research = await comp.services.surfacesManagement!.runDeepResearch('Low-Rank Matrix Approximation');
    expect(research.status).toBe('completed');

    const vis = await comp.services.surfacesManagement!.createVisualization(
      'mermaid',
      'Flow',
      'graph LR\n  A --> B',
    );
    expect(vis.validationPassed).toBe(true);

    // Restart recovery
    const restarted = await createTutorRuntimeComposition({
      storage,
      providerHost,
      tutorModelExecutor: executor,
    });
    expect(restarted.readingAndBooks.listReadingSessions()).toHaveLength(1);
    expect(restarted.readingAndBooks.listBooks()).toHaveLength(1);
    expect(restarted.journalAndResearch.listJournalEntries()).toHaveLength(1);
    expect(restarted.journalAndResearch.listResearchRuns()).toHaveLength(1);
  });
});
