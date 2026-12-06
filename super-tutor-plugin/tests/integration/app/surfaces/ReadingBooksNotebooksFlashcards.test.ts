import { describe, expect, it, vi } from 'vitest';

import { ObsidianVaultSource } from '@/app/knowledge/ObsidianVaultSource';
import type { MemoryFileAdapter } from '@/app/memory/MemoryTraceStore';
import { NotebookAndFlashcardsService } from '@/app/surfaces/NotebookAndFlashcardsService';
import { ReadingAndBooksService } from '@/app/surfaces/ReadingAndBooksService';
import { createTutorRuntimeComposition } from '@/composition/TutorRuntimeComposition';
import type { SharedAppStorage } from '@/core/bootstrap/storage';
import { BOOK_BLOCK_TYPES } from '@/core/surfaces/SurfaceModels';

function createMemAdapter(): MemoryFileAdapter & Pick<SharedAppStorage, 'getAdapter'> {
  const files = new Map<string, string>();
  const adapter: MemoryFileAdapter = {
    exists: async (p) => files.has(p),
    read: async (p) => {
      const v = files.get(p);
      if (v === undefined) throw new Error(`ENOENT: ${p}`);
      return v;
    },
    write: async (p, c) => { files.set(p, c); },
    mkdir: async () => undefined,
    remove: async (p) => { files.delete(p); },
    list: async () => ({ files: [], folders: [] }),
  };
  return {
    ...adapter,
    getAdapter: () => adapter as unknown as ReturnType<SharedAppStorage['getAdapter']>,
  };
}

describe('Phase 5.1-5.4 Reading, Interactive Books, Notebooks/Co-Writer, and Flashcards', () => {
  it('runs immersive reading/video transcript, 19-block interactive books, authorized Co-Writer, and AI flashcards', async () => {
    const storage = createMemAdapter();
    const providerHost = { settings: {} } as unknown as Parameters<typeof createTutorRuntimeComposition>[0]['providerHost'];
    const executor = vi.fn(async ({ systemPrompt }) => {
      if (systemPrompt.includes('flashcards')) {
        return JSON.stringify([
          { front: 'What is orthogonality?', back: 'Inner product equals zero.' },
        ]);
      }
      return 'Generated contextual explanation.';
    });

    const comp = await createTutorRuntimeComposition({
      storage,
      providerHost,
      tutorModelExecutor: executor,
    });

    // 5.1 Reading & Video transcript learning
    const readBooks = new ReadingAndBooksService(storage, executor, comp.learningEngine.ledger, comp.memoryTraces);
    await readBooks.upsertReadingSession({
      id: 'vid-1',
      title: 'MIT 18.06 Lecture 21',
      mediaKind: 'video',
      sourcePath: 'Videos/18.06-L21.mp4',
      progressPercent: 45,
      lastLocation: 'time:12:30',
      addedMinutes: 15,
      transcript: [
        { startSec: 0, endSec: 60, text: 'Introduction to eigenvalues and eigenvectors.' },
        { startSec: 61, endSec: 120, text: 'Determinant of A minus lambda I.' },
      ],
    });
    await readBooks.addHighlight('vid-1', { quote: 'Av = lambda v', location: 'time:00:45' });
    expect(readBooks.searchVideoTranscript('vid-1', 'determinant')).toHaveLength(1);
    expect(readBooks.getReadingAnalytics().totalHighlights).toBe(1);

    // 5.2 Interactive Books (all 19 BlockTypes)
    expect(readBooks.listSupportedBlockTypes()).toEqual(BOOK_BLOCK_TYPES);
    expect(BOOK_BLOCK_TYPES).toHaveLength(19);
    const book = await readBooks.generateInteractiveBook({
      id: 'book-linalg',
      title: 'Visual Linear Algebra',
      goal: 'Intuitive mastery of matrices',
    });
    expect(book.chapters).toHaveLength(2);
    // Editable block succeeds; non-editable quiz block rejects direct edit
    await readBooks.editBookBlock('book-linalg', 'b_1_txt', 'Edited explanation.');
    await expect(readBooks.editBookBlock('book-linalg', 'b_1_qz', 'Hacked')).rejects.toThrow(/not directly editable/i);
    expect(readBooks.exportBookToMarkdown('book-linalg')).toContain('```mermaid');

    // 5.3 Notebooks & Co-Writer (explicit authorization gate)
    const vaultFiles = new Map<string, string>([['Notes/Draft.md', '# Draft\n']]);
    const vault = new ObsidianVaultSource({
      listMarkdownFiles: () => [{ path: 'Notes/Draft.md', basename: 'Draft', mtime: 1, size: 8 }],
      readFile: async (p) => vaultFiles.get(p) ?? '',
      exists: async (p) => vaultFiles.has(p),
      createFile: async (p, c) => { vaultFiles.set(p, c); },
      modifyFile: async (p, c) => { vaultFiles.set(p, c); },
    }, { allowWrites: true });

    const nbSvc = new NotebookAndFlashcardsService(storage, executor, comp.learningEngine, vault, comp.memoryTraces);
    const entry = await nbSvc.saveNotebookEntry('nb-1', {
      title: 'Eigenvalue intuition',
      question: 'Why do eigenvectors matter?',
      content: 'They decouple matrix powers.',
      favorite: false,
      tags: ['math'],
    });
    expect(await nbSvc.toggleFavorite('nb-1', entry.id)).toBe(true);
    expect(nbSvc.exportNotebookMarkdown('nb-1')).toContain('★ Eigenvalue intuition');

    const proposal = await nbSvc.proposeCoWriterEdit({
      targetNotePath: 'Notes/Draft.md',
      mode: 'append',
      instruction: 'Add summary section',
    });
    await expect(nbSvc.applyCoWriterProposal(proposal.proposalId, { authorized: false })).rejects.toThrow(/authorization/i);
    const applied = await nbSvc.applyCoWriterProposal(proposal.proposalId, { authorized: true });
    expect(applied.status).toBe('applied');
    expect(vaultFiles.get('Notes/Draft.md')).toContain('Generated contextual explanation.');

    // 5.4 AI Flashcards -> Notes Flashcard SRS + Anki export
    const cards = await nbSvc.generateFlashcardsFromSource({
      notePath: 'Notes/Draft.md',
      sourceContent: 'Orthogonal vectors have dot product 0.',
      count: 1,
    });
    expect(cards).toHaveLength(1);
    expect(comp.learningEngine.exportFlashcardsAnkiTsv()).toContain('What is orthogonality?');
  });
});
