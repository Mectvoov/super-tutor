import { describe, expect, it, vi } from 'vitest';

import type { ObsidianVaultPort } from '@/app/knowledge/ObsidianVaultSource';
import { createTutorRuntimeComposition } from '@/composition/TutorRuntimeComposition';
import type { SharedAppStorage } from '@/core/bootstrap/storage';
import { invokeSessionTool } from '@/core/session-tools/invokeSessionTool';
import { TOOL_CLAUDIAN_SEARCH_KNOWLEDGE } from '@/core/tools/toolNames';

function createStorage(): Pick<SharedAppStorage, 'getAdapter'> {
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
  return { getAdapter: () => adapter as unknown as ReturnType<SharedAppStorage['getAdapter']> };
}

describe('Phase 7.1 Memory & Knowledge Closure (AI Consolidation, claudian_search_knowledge, Module Enforcement)', () => {
  it('synthesizes L3 profile via AI consolidator, serves claudian_search_knowledge under passive policy, and enforces module deactivation', async () => {
    const vaultFiles = new Map<string, { content: string; mtime: number }>([
      ['Math/SVD.md', { content: '# SVD\n\nSingular value decomposition factors any matrix A = U Sigma V^T.', mtime: 100 }],
    ]);
    const vaultPort: ObsidianVaultPort = {
      listMarkdownFiles: () => [...vaultFiles.entries()].map(([path, r]) => ({
        path,
        basename: path.split('/').pop()!.replace(/\.md$/, ''),
        mtime: r.mtime,
        size: r.content.length,
      })),
      readFile: async (p) => vaultFiles.get(p)?.content ?? '',
      exists: async (p) => vaultFiles.has(p),
      createFile: async (p, c) => { vaultFiles.set(p, { content: c, mtime: Date.now() }); },
      modifyFile: async (p, c) => { vaultFiles.set(p, { content: c, mtime: Date.now() }); },
    };

    const providerHost = { settings: {} } as unknown as Parameters<typeof createTutorRuntimeComposition>[0]['providerHost'];
    const executor = vi.fn(async () => '- Actively studying matrix factorizations and SVD proofs.');
    const comp = await createTutorRuntimeComposition({
      storage: createStorage(),
      providerHost,
      vaultPort,
      tutorModelExecutor: executor,
    });

    // 1. AI-based L3 learner profile consolidation
    await comp.memoryTraces.appendTrace({
      surface: 'chat',
      kind: 'chat:query',
      entityId: 'c1',
      summary: 'Worked through SVD singular values derivation',
    });
    const run = await comp.memoryConsolidator.startRun('update', { surfaces: ['chat'] });
    expect(run.status).toBe('completed');
    const profile = await comp.learnerMemory.readL3('profile');
    expect(profile.entries.some(e => e.text.includes('matrix factorizations'))).toBe(true);

    // 2. Chat-callable claudian_search_knowledge under passive policy
    await comp.services.knowledgeManagement!.syncVaultIndex();
    const port = {
      list: vi.fn(),
      send: vi.fn(),
      read: vi.fn(),
      searchKnowledge: (args: Parameters<NonNullable<typeof comp.services.searchKnowledge>>[0], signal: AbortSignal) =>
        comp.services.searchKnowledge!(args, signal),
    };
    const res = await invokeSessionTool(
      TOOL_CLAUDIAN_SEARCH_KNOWLEDGE,
      { query: 'Singular value decomposition' },
      { port, toolPolicy: { kind: 'passive' }, signal: new AbortController().signal },
    );
    expect(res.isError).toBe(false);
    const parsed = JSON.parse(res.text) as { hits: Array<{ evidenceId: string; obsidianLinkText: string }> };
    expect(parsed.hits).toHaveLength(1);
    expect(parsed.hits[0].obsidianLinkText).toBe('Math/SVD.md#SVD');

    // 3. Module deactivation enforces runtime gating (G-14)
    await comp.platformOperations.setModuleEnabled('hybrid-rag', false);
    const disabledRes = await invokeSessionTool(
      TOOL_CLAUDIAN_SEARCH_KNOWLEDGE,
      { query: 'SVD' },
      { port, toolPolicy: { kind: 'passive' }, signal: new AbortController().signal },
    );
    expect(JSON.parse(disabledRes.text).warning).toMatch(/disabled/i);
  });
});
