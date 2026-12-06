import { describe, expect, it } from 'vitest';

import { createTutorRuntimeComposition } from '@/composition/TutorRuntimeComposition';
import type { SharedAppStorage } from '@/core/bootstrap/storage';
import { createMemoryAnchorId } from '@/core/memory/MemoryDocument';

function createInMemoryStorage(): Pick<SharedAppStorage, 'getAdapter'> & {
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

describe('Phase 3.2 MemoryConsolidator (update, audit, dedup, merge, undo, provenance, import/export)', () => {
  it('runs all 4 consolidation modes, protects preferences.md, supports undo checkpoints, provenance graph, and import/export', async () => {
    const storage = createInMemoryStorage();
    const providerHost = { settings: {} } as unknown as Parameters<typeof createTutorRuntimeComposition>[0]['providerHost'];
    const comp = await createTutorRuntimeComposition({ storage, providerHost });

    // Seed L1 traces, live snapshot, and user preference
    await comp.memoryTraces.appendTrace({
      surface: 'chat',
      kind: 'chat:query',
      entityId: 'conv-42',
      summary: 'Explored spectral theorem proofs',
    });
    await comp.memoryTraces.recordAndDiffSnapshot('vault', [
      {
        surface: 'vault',
        entityId: 'math/spectral.md',
        fingerprint: 'sha-1',
        title: 'Spectral Theorem',
        excerpt: 'Symmetric matrices are orthogonally diagonalizable',
        updatedAt: '2026-12-06T00:00:00.000Z',
      },
    ]);
    await comp.learnerMemory.writePreference('Prefer geometric intuition first');

    // 1. UPDATE run with progress tracking
    const stages: string[] = [];
    const updateRun = await comp.memoryConsolidator.startRun('update', {
      onProgress: ev => stages.push(ev.stage),
    });
    expect(updateRun.status).toBe('completed');
    expect(updateRun.stats.entriesAdded).toBeGreaterThanOrEqual(2);
    expect(stages.length).toBeGreaterThan(0);

    const chatL2 = await comp.learnerMemory.readL2('chat');
    expect(chatL2.entries.some(e => e.text.includes('spectral theorem'))).toBe(true);
    const l3Recent = await comp.learnerMemory.readL3('recent');
    expect(l3Recent.entries.length).toBeGreaterThan(0);
    // preferences.md untouched by update
    const prefs = await comp.learnerMemory.readL3('preferences');
    expect(prefs.entries).toHaveLength(1);

    // 2. Provenance graph (L1 -> L2 -> L3, omitting preferences)
    const graph = await comp.memoryConsolidator.buildProvenanceGraph();
    expect(graph.nodes.some(n => n.layer === 'L1')).toBe(true);
    expect(graph.nodes.some(n => n.layer === 'L2')).toBe(true);
    expect(graph.nodes.some(n => n.layer === 'L3')).toBe(true);
    expect(graph.nodes.some(n => n.group === 'preferences')).toBe(false);
    expect(graph.edges.length).toBeGreaterThan(0);

    // 3. DEDUP + AUDIT + MERGE
    await comp.learnerMemory.writeL2('chat', {
      entries: [
        { id: createMemoryAnchorId(), section: 'Facts', text: 'Duplicate fact', refs: ['chat:1'] },
        { id: createMemoryAnchorId(), section: 'Facts', text: '  duplicate   fact ', refs: ['chat:2'] },
        { id: createMemoryAnchorId(), section: 'Facts', text: 'Ungrounded orphan', refs: [] },
      ],
    });
    const dedupRun = await comp.memoryConsolidator.startRun('dedup', { surfaces: ['chat'] });
    expect(dedupRun.status).toBe('completed');
    expect(dedupRun.stats.entriesRemoved).toBe(1);
    const afterDedup = await comp.learnerMemory.readL2('chat');
    expect(afterDedup.entries.find(e => e.text === 'Duplicate fact')?.refs).toEqual(['chat:1', 'chat:2']);

    const auditRun = await comp.memoryConsolidator.startRun('audit', { surfaces: ['chat'] });
    expect(auditRun.status).toBe('completed');
    expect(auditRun.stats.entriesRemoved).toBe(1);

    const mergeRun = await comp.memoryConsolidator.startRun('merge', { surfaces: ['chat'] });
    expect(mergeRun.status).toBe('completed');

    // 4. Undo checkpoint restores pre-audit orphan
    const undone = await comp.memoryConsolidator.undoRun(auditRun.runId);
    expect(undone).toBe(true);
    const afterUndo = await comp.learnerMemory.readL2('chat');
    expect(afterUndo.entries.some(e => e.text === 'Ungrounded orphan')).toBe(true);

    // 5. Cancellation via AbortSignal
    const abortController = new AbortController();
    abortController.abort();
    const cancelledRun = await comp.memoryConsolidator.startRun('update', { signal: abortController.signal });
    expect(cancelledRun.status).toBe('cancelled');

    // 6. Export -> Delete All -> Import round-trip
    const bundle = await comp.memoryConsolidator.exportMemoryBundle();
    expect(Object.keys(bundle.l2).length).toBeGreaterThan(0);
    await comp.memoryConsolidator.deleteMemoryWithCheckpoint('all');
    expect(await comp.learnerMemory.hasMemory()).toBe(false);

    await comp.memoryConsolidator.importMemoryBundle(bundle, 'replace');
    expect(await comp.learnerMemory.hasMemory()).toBe(true);
    const restoredPrefs = await comp.learnerMemory.readL3('preferences');
    expect(restoredPrefs.entries[0]?.text).toBe('Prefer geometric intuition first');
  });
});
