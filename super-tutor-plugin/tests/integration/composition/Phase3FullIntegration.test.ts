import { describe, expect, it } from 'vitest';

import type { ObsidianVaultPort } from '@/app/knowledge/ObsidianVaultSource';
import { createTutorRuntimeComposition } from '@/composition/TutorRuntimeComposition';
import type { SharedAppStorage } from '@/core/bootstrap/storage';
import { invokeSessionTool } from '@/core/session-tools/invokeSessionTool';
import { TOOL_CLAUDIAN_READ_SOURCE } from '@/core/tools/toolNames';

function createStorage(): Pick<SharedAppStorage, 'getAdapter'> {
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
    list: async () => ({ files: [], folders: [] }),
  };
  return { getAdapter: () => adapter as unknown as ReturnType<SharedAppStorage['getAdapter']> };
}

describe('Phase 3.6 & 3.7 Source Grounding & Full Runtime Integration', () => {
  it('grounds Vault & PDF citations with SHA-256 verification, detects stale/deleted sources, and resolves vault:/src: via claudian_read_source under passive policy', async () => {
    const vaultFiles = new Map<string, { content: string; mtime: number }>([
      ['Physics/Relativity.md', { content: '# Relativity\n\nTime dilation follows Lorentz factor gamma.', mtime: 100 }],
    ]);
    const vaultPort: ObsidianVaultPort = {
      listMarkdownFiles: () => [...vaultFiles.entries()].map(([path, r]) => ({
        path,
        basename: path.split('/').pop()!.replace(/\.md$/, ''),
        mtime: r.mtime,
        size: r.content.length,
      })),
      readFile: async (p) => {
        const rec = vaultFiles.get(p);
        if (!rec) throw new Error(`ENOENT: ${p}`);
        return rec.content;
      },
      exists: async (p) => vaultFiles.has(p),
      createFile: async (p, content) => { vaultFiles.set(p, { content, mtime: Date.now() }); },
      modifyFile: async (p, content) => { vaultFiles.set(p, { content, mtime: Date.now() }); },
    };

    const providerHost = { settings: {} } as unknown as Parameters<typeof createTutorRuntimeComposition>[0]['providerHost'];
    const comp = await createTutorRuntimeComposition({
      storage: createStorage(),
      providerHost,
      vaultPort,
    });

    // 1. Sync Vault into RAG index & verify capability snapshot reports indexed notes
    const syncStats = await comp.services.knowledgeManagement!.syncVaultIndex();
    expect(syncStats.indexed).toBe(1);
    expect(syncStats.chunks).toBeGreaterThan(0);

    // 2. Search RAG & obtain grounded EvidenceRef
    const searchRes = await comp.services.knowledgeManagement!.searchRag({
      query: 'Lorentz factor',
      pipeline: 'llamaindex',
    });
    expect(searchRes.evidence).toHaveLength(1);
    const ev = searchRes.evidence[0];
    expect(ev.obsidianLinkText).toBe('Physics/Relativity.md#Relativity');

    // 3. Verify valid -> stale -> deleted transitions
    expect((await comp.services.knowledgeManagement!.verifyEvidence(ev.evidenceId)).status).toBe('valid');

    // Invoke claudian_read_source for both src: and vault: under passive policy
    const port = {
      list: async () => ({ sessions: [] }),
      send: async () => ({ sessionId: 'x', title: 'x', provider: 'codex', status: 'queued' as const }),
      read: async () => ({
        sessionId: 'x',
        title: 'x',
        provider: 'codex',
        status: 'idle' as const,
        content: '',
        hasMore: false,
        fromTurn: 0,
        toTurn: 0,
        totalTurns: 0,
      }),
      readSource: (args: Parameters<NonNullable<typeof comp.services.readSource>>[1], signal: AbortSignal) =>
        comp.services.readSource!('conv-1', args, signal),
    };
    const passiveCtx = { port, toolPolicy: { kind: 'passive' as const }, signal: new AbortController().signal };

    const srcToolRes = await invokeSessionTool(TOOL_CLAUDIAN_READ_SOURCE, { sourceId: ev.evidenceId }, passiveCtx);
    expect(srcToolRes.isError).toBe(false);
    expect(JSON.parse(srcToolRes.text)).toMatchObject({ found: true, kind: 'vault' });

    const vaultToolRes = await invokeSessionTool(TOOL_CLAUDIAN_READ_SOURCE, { sourceId: 'vault:Physics/Relativity.md' }, passiveCtx);
    expect(vaultToolRes.isError).toBe(false);
    expect(JSON.parse(vaultToolRes.text).content).toContain('Lorentz factor');

    // Modify note -> digest verification detects stale source
    vaultFiles.set('Physics/Relativity.md', { content: '# Relativity\n\nUpdated derivation.', mtime: 200 });
    expect((await comp.services.knowledgeManagement!.verifyEvidence(ev.evidenceId)).status).toBe('stale');

    // Delete note -> digest verification detects deleted source
    vaultFiles.delete('Physics/Relativity.md');
    expect((await comp.services.knowledgeManagement!.verifyEvidence(ev.evidenceId)).status).toBe('deleted');

    // 4. Visual PDF physical-page grounding ref
    const pdfRef = comp.sourceGrounding.registerVisualEvidence({
      evidenceId: 'pdf-page-7',
      kbId: 'textbooks',
      documentKey: 'linalg.pdf',
      sourcePath: 'Books/LinearAlgebra.pdf',
      pageIndex: 7,
      crop: { x: 0.1, y: 0.2, width: 0.8, height: 0.3 },
      excerpt: 'Theorem 2.4 (Rank-Nullity)',
    });
    expect(pdfRef.obsidianLinkText).toBe('Books/LinearAlgebra.pdf#page=7');
    expect(pdfRef.kind).toBe('visual_crop');
  });
});
