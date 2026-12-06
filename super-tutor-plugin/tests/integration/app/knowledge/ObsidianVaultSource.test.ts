import { describe, expect, it } from 'vitest';

import {
  type ObsidianVaultPort,
  ObsidianVaultSource,
} from '@/app/knowledge/ObsidianVaultSource';

function createFakeVault(initial: Record<string, string>): ObsidianVaultPort & {
  files: Map<string, { content: string; mtime: number }>;
} {
  const files = new Map<string, { content: string; mtime: number }>();
  let clock = 1000;
  for (const [k, v] of Object.entries(initial)) {
    files.set(k, { content: v, mtime: clock++ });
  }
  return {
    files,
    listMarkdownFiles: () => [...files.entries()].map(([p, rec]) => ({
      path: p,
      basename: p.split('/').pop()?.replace(/\.md$/i, '') ?? p,
      mtime: rec.mtime,
      size: rec.content.length,
    })),
    readFile: async (p) => {
      const rec = files.get(p);
      if (!rec) throw new Error(`ENOENT: ${p}`);
      return rec.content;
    },
    exists: async (p) => files.has(p),
    createFile: async (p, content) => {
      files.set(p, { content, mtime: clock++ });
    },
    modifyFile: async (p, content) => {
      files.set(p, { content, mtime: clock++ });
    },
  };
}

describe('Phase 3.3 ObsidianVaultSource (native Obsidian knowledge integration)', () => {
  it('indexes notes incrementally, tolerates malformed YAML, computes links/backlinks/tags/properties, verifies digests, and gates writes', async () => {
    const vault = createFakeVault({
      'Math/Eigenvalues.md': '---\ntags: [linear-algebra, math]\nstatus: active\n---\n# Eigenvalues\nSee [[Spectral Theorem]] and #exam/core.\n',
      'Math/Spectral Theorem.md': '---\nmalformed_line_without_colon\ntags: [linear-algebra]\n---\nBuilds on [[Eigenvalues]] and [[Unresolved Link]].\n',
      'Private/Diary.md': 'Personal note #private',
      '.obsidian/config.md': 'Ignored system file',
    });

    const source = new ObsidianVaultSource(vault, {
      includeFolders: ['Math'],
      allowWrites: false,
    });
    const syncRes = await source.syncAll();
    expect(syncRes.indexed).toBe(3); // excludes .obsidian automatically

    // Scope filtering excludes Private/Diary.md
    expect(source.listNotes().map(n => n.path)).toEqual([
      'Math/Eigenvalues.md',
      'Math/Spectral Theorem.md',
    ]);

    // Malformed YAML tolerated without crashing
    const spectral = await source.readNote('Spectral Theorem');
    expect(spectral?.hasMalformedFrontmatter).toBe(true);
    expect(spectral?.tags).toContain('linear-algebra');

    // Links, backlinks, tags, properties, search
    expect(source.getLinks('Math/Eigenvalues.md')).toEqual(['Spectral Theorem']);
    expect(source.getBacklinks('Math/Eigenvalues.md')).toEqual(['Math/Spectral Theorem.md']);
    expect(source.listTags()['linear-algebra']).toBe(2);
    expect(source.listTags()['exam/core']).toBe(1);
    expect(source.getProperties('Math/Eigenvalues.md')?.status).toBe('active');

    const hits = source.searchNotes('Spectral Theorem');
    expect(hits[0]?.path).toBe('Math/Spectral Theorem.md');

    // Source verification detects valid, stale, and deleted notes
    const validCheck = await source.verifyNoteSource('Math/Eigenvalues.md', spectral ? undefined : undefined);
    expect(validCheck.status).toBe('valid');
    const staleCheck = await source.verifyNoteSource('Math/Eigenvalues.md', 'wrong-digest');
    expect(staleCheck.status).toBe('stale');

    // Writes are denied by default and without explicit authorization
    await expect(
      source.createNote('Math/NewNote.md', '# New', { authorized: true }),
    ).rejects.toThrow(/read-only/i);

    source.setScope({ includeFolders: ['Math'], allowWrites: true });
    await expect(
      source.createNote('Math/NewNote.md', '# New', { authorized: false }),
    ).rejects.toThrow(/authorization/i);

    // Authorized additive create, append, and setProperty succeed and update index
    await source.createNote('Math/SVD.md', '# SVD\nLinks to [[Eigenvalues]]', { authorized: true });
    await expect(
      source.createNote('Math/SVD.md', 'overwrite', { authorized: true }),
    ).rejects.toThrow(/overwrite/i);
    await source.appendToNote('Math/SVD.md', 'Appended proof step.', { authorized: true });
    await source.setNoteProperty('Math/SVD.md', 'difficulty', 'hard', { authorized: true });

    expect(source.getBacklinks('Math/Eigenvalues.md')).toEqual(['Math/SVD.md', 'Math/Spectral Theorem.md']);
    expect(source.getProperties('Math/SVD.md')?.difficulty).toBe('hard');

    // Incremental delete removes note & cleans up backlinks
    vault.files.delete('Math/SVD.md');
    const deletedCheck = await source.verifyNoteSource('Math/SVD.md');
    expect(deletedCheck.status).toBe('deleted');
    expect(source.getBacklinks('Math/Eigenvalues.md')).toEqual(['Math/Spectral Theorem.md']);
  });
});
