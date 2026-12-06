import { describe, expect, it, vi } from 'vitest';

import { createTutorRuntimeComposition } from '@/composition/TutorRuntimeComposition';
import type { SharedAppStorage } from '@/core/bootstrap/storage';
import { invokeSessionTool } from '@/core/session-tools/invokeSessionTool';
import {
  TOOL_CLAUDIAN_LIST_DESTINATIONS,
  TOOL_CLAUDIAN_READ_MEMORY,
  TOOL_CLAUDIAN_READ_SOURCE,
  TOOL_CLAUDIAN_WRITE_MEMORY,
} from '@/core/tools/toolNames';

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
    write: async (p: string, content: string) => {
      files.set(p, content);
    },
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

describe('Phase 3.1 L1–L3 Memory System & Passive Session Tools', () => {
  it('records L1 traces & live snapshots, isolates preferences.md, and resolves read/write/source tools under passive policy', async () => {
    const storage = createInMemoryStorage();
    const providerHost = { settings: {} } as unknown as Parameters<typeof createTutorRuntimeComposition>[0]['providerHost'];
    const composition = await createTutorRuntimeComposition({ storage, providerHost });

    // 1. L1 live snapshot diffing
    const diff1 = await composition.memoryTraces.recordAndDiffSnapshot('vault', [
      {
        surface: 'vault',
        entityId: 'notes/linear-algebra.md',
        fingerprint: 'fp-1',
        title: 'Linear Algebra',
        excerpt: 'Eigenvalues and eigenvectors',
        updatedAt: '2026-12-06T00:00:00.000Z',
      },
    ]);
    expect(diff1.added).toHaveLength(1);
    const diff2 = await composition.memoryTraces.recordAndDiffSnapshot('vault', [
      {
        surface: 'vault',
        entityId: 'notes/linear-algebra.md',
        fingerprint: 'fp-2',
        title: 'Linear Algebra',
        excerpt: 'SVD decomposition added',
        updatedAt: '2026-12-06T01:00:00.000Z',
      },
    ]);
    expect(diff2.updated).toHaveLength(1);

    // 2. preferences.md is strictly excluded from writeL3Auto
    await expect(
      composition.learnerMemory.writeL3Auto('preferences' as unknown as 'profile', { entries: [] }),
    ).rejects.toThrow(/excluded from automatic consolidation/i);

    // 3. Seed folded conversation history separately from learner memory
    await composition.stateStore.updateConversationContext('conv-1', {
      foldedHistorySources: [
        {
          sourceId: 'history:turn-1-3',
          messageId: 'msg-1',
          role: 'assistant',
          content: 'Earlier discussion about Jordan canonical form.',
          timestamp: 1000,
        },
      ],
    });

    // 4. Invoke session tools under passive policy (restrictNativeTools=true)
    const port = {
      list: vi.fn(),
      send: vi.fn(),
      read: vi.fn(),
      readMemory: (args: Parameters<NonNullable<typeof composition.services.readMemory>>[0], signal: AbortSignal) =>
        composition.services.readMemory!(args, signal),
      writeMemory: (args: Parameters<NonNullable<typeof composition.services.writeMemory>>[0], signal: AbortSignal) =>
        composition.services.writeMemory!(args, signal),
      readSource: (args: Parameters<NonNullable<typeof composition.services.readSource>>[1], signal: AbortSignal) =>
        composition.services.readSource!('conv-1', args, signal),
    };
    const passiveCtx = {
      port,
      toolPolicy: { kind: 'passive' as const },
      signal: new AbortController().signal,
    };

    // Unrelated session tool remains denied under passive policy
    const deniedList = await invokeSessionTool(TOOL_CLAUDIAN_LIST_DESTINATIONS, {}, passiveCtx);
    expect(deniedList.isError).toBe(true);
    expect(port.list).not.toHaveBeenCalled();

    // write_memory saves preference with ULID anchor, deduplicates, and emits L1 trace
    const writeRes = await invokeSessionTool(
      TOOL_CLAUDIAN_WRITE_MEMORY,
      { text: 'Always show worked numerical examples before proofs.' },
      passiveCtx,
    );
    expect(writeRes.isError).toBe(false);
    const parsedWrite = JSON.parse(writeRes.text) as { status: string; entryId: string };
    expect(parsedWrite.status).toBe('written');
    expect(parsedWrite.entryId).toMatch(/^m_/);

    const dupRes = await invokeSessionTool(
      TOOL_CLAUDIAN_WRITE_MEMORY,
      { text: '  always   show worked numerical examples before proofs. ' },
      passiveCtx,
    );
    expect(JSON.parse(dupRes.text)).toMatchObject({ status: 'duplicate', entryId: parsedWrite.entryId });

    // L1 trace recorded chat:preference_stated
    const traces = await composition.memoryTraces.readTraces({ surface: 'chat' });
    expect(traces.some(t => t.kind === 'chat:preference_stated' && t.entityId === parsedWrite.entryId)).toBe(true);

    // read_memory retrieves L3 concat and query search
    const readConcat = await invokeSessionTool(TOOL_CLAUDIAN_READ_MEMORY, {}, passiveCtx);
    expect(readConcat.isError).toBe(false);
    expect(JSON.parse(readConcat.text).content).toContain('worked numerical examples');

    const searchRes = await invokeSessionTool(TOOL_CLAUDIAN_READ_MEMORY, { query: 'numerical examples' }, passiveCtx);
    expect(JSON.parse(searchRes.text).hits).toHaveLength(1);

    // read_source resolves both folded conversation history and memory ULID anchors
    const histRes = await invokeSessionTool(TOOL_CLAUDIAN_READ_SOURCE, { sourceId: 'history:turn-1-3' }, passiveCtx);
    expect(JSON.parse(histRes.text)).toMatchObject({
      found: true,
      kind: 'history',
      content: 'Earlier discussion about Jordan canonical form.',
    });

    const memRes = await invokeSessionTool(
      TOOL_CLAUDIAN_READ_SOURCE,
      { sourceId: `memory:${parsedWrite.entryId}` },
      passiveCtx,
    );
    expect(JSON.parse(memRes.text)).toMatchObject({
      found: true,
      kind: 'memory',
      content: 'Always show worked numerical examples before proofs.',
    });
  });
});
