import type { TutorModelExecutor } from '@/app/learning/AdaptiveTutorService';
import type { AssessmentLedger } from '@/app/learning/AssessmentLedger';
import type { MemoryFileAdapter, MemoryTraceStore } from '@/app/memory/MemoryTraceStore';
import {
  BOOK_BLOCK_TYPES,
  type BookBlock,
  type BookBlockType,
  type BookChapter,
  EDITABLE_BOOK_BLOCK_TYPES,
  type InteractiveBookRecord,
  type ReadingAnalyticsSummary,
  type ReadingHighlight,
  type ReadingMediaKind,
  type ReadingSessionRecord,
  type VideoTranscriptSegment,
} from '@/core/surfaces/SurfaceModels';

const DEFAULT_SURFACE_ROOT = '.super-tutor/surfaces';

/**
 * Phase 5.1 (Immersive Reading & Watching) + Phase 5.2 (Interactive Books — all 19 BlockTypes).
 */
export class ReadingAndBooksService {
  private readonly root: string;
  private readonly readingSessions = new Map<string, ReadingSessionRecord>();
  private readonly books = new Map<string, InteractiveBookRecord>();

  constructor(
    private readonly adapter: MemoryFileAdapter,
    private readonly executor: TutorModelExecutor,
    private readonly ledger?: AssessmentLedger,
    private readonly traceStore?: MemoryTraceStore,
    root: string = DEFAULT_SURFACE_ROOT,
  ) {
    this.root = root.replace(/\/+$/, '');
  }

  async load(): Promise<void> {
    const readPath = `${this.root}/reading.json`;
    if (await this.adapter.exists(readPath)) {
      try {
        const parsed = JSON.parse(await this.adapter.read(readPath)) as { sessions?: ReadingSessionRecord[] };
        this.readingSessions.clear();
        for (const s of parsed.sessions ?? []) this.readingSessions.set(s.id, s);
      } catch {
        // Keep clean state
      }
    }
    const booksPath = `${this.root}/books.json`;
    if (await this.adapter.exists(booksPath)) {
      try {
        const parsed = JSON.parse(await this.adapter.read(booksPath)) as { books?: InteractiveBookRecord[] };
        this.books.clear();
        for (const b of parsed.books ?? []) this.books.set(b.id, b);
      } catch {
        // Keep clean state
      }
    }
  }

  // ── 5.1 Immersive Reading & Watching ───────────────────────────────────────

  async upsertReadingSession(input: {
    readonly id: string;
    readonly title: string;
    readonly mediaKind: ReadingMediaKind;
    readonly sourcePath: string;
    readonly progressPercent?: number;
    readonly lastLocation?: string;
    readonly addedMinutes?: number;
    readonly starred?: boolean;
    readonly transcript?: readonly VideoTranscriptSegment[];
  }): Promise<ReadingSessionRecord> {
    const prev = this.readingSessions.get(input.id);
    const session: ReadingSessionRecord = {
      id: input.id,
      title: input.title,
      mediaKind: input.mediaKind,
      sourcePath: input.sourcePath,
      progressPercent: Math.min(100, Math.max(0, input.progressPercent ?? prev?.progressPercent ?? 0)),
      lastLocation: input.lastLocation ?? prev?.lastLocation ?? 'start',
      totalMinutesSpent: (prev?.totalMinutesSpent ?? 0) + Math.max(0, input.addedMinutes ?? 0),
      starred: input.starred ?? prev?.starred ?? false,
      highlights: prev?.highlights ?? [],
      transcript: input.transcript ?? prev?.transcript,
      updatedAt: new Date().toISOString(),
    };
    this.readingSessions.set(session.id, session);
    await this.persistReading();
    if (this.traceStore) {
      await this.traceStore.appendTrace({
        surface: 'reading',
        kind: `reading:${session.mediaKind}`,
        entityId: session.id,
        summary: `Read "${session.title}" (${session.progressPercent}%, ${session.lastLocation})`,
      });
    }
    return session;
  }

  async addHighlight(
    sessionId: string,
    input: { readonly quote: string; readonly annotation?: string; readonly location: string },
  ): Promise<ReadingHighlight> {
    const session = this.readingSessions.get(sessionId);
    if (!session) throw new Error(`Reading session "${sessionId}" not found.`);
    const highlight: ReadingHighlight = {
      id: `hl_${Date.now()}_${session.highlights.length + 1}`,
      quote: input.quote.trim(),
      ...(input.annotation?.trim() ? { annotation: input.annotation.trim() } : {}),
      location: input.location,
      createdAt: new Date().toISOString(),
    };
    this.readingSessions.set(sessionId, {
      ...session,
      highlights: [...session.highlights, highlight],
      updatedAt: new Date().toISOString(),
    });
    await this.persistReading();
    return highlight;
  }

  searchVideoTranscript(sessionId: string, query: string): VideoTranscriptSegment[] {
    const session = this.readingSessions.get(sessionId);
    if (!session?.transcript) return [];
    const q = query.trim().toLowerCase();
    return session.transcript.filter(seg => seg.text.toLowerCase().includes(q));
  }

  async explainExcerpt(
    sessionId: string,
    excerpt: string,
    question?: string,
    signal?: AbortSignal,
  ): Promise<{ readonly explanation: string; readonly citation: string }> {
    const session = this.readingSessions.get(sessionId);
    if (!session) throw new Error(`Reading session "${sessionId}" not found.`);
    const explanation = await this.executor({
      systemPrompt: `You are an immersive reading tutor for "${session.title}" (${session.mediaKind}). Explain clearly and cite the source location.`,
      userPrompt: `Source: ${session.sourcePath} (${session.lastLocation})\nExcerpt: ${excerpt}\nQuestion: ${question ?? 'Explain this passage in context.'}`,
      signal,
    });
    return { explanation, citation: `${session.sourcePath} (${session.lastLocation})` };
  }

  async recordReadingQuizResult(input: {
    readonly sessionId: string;
    readonly questionId: string;
    readonly prompt: string;
    readonly userAnswer: string;
    readonly referenceAnswer: string;
    readonly isCorrect: boolean;
  }): Promise<void> {
    const session = this.readingSessions.get(input.sessionId);
    if (!session || !this.ledger) return;
    await this.ledger.recordAttempt({
      topicId: `reading:${session.id}`,
      kpId: session.lastLocation,
      questionId: input.questionId,
      questionPrompt: input.prompt,
      userAnswer: input.userAnswer,
      referenceAnswer: input.referenceAnswer,
      result: input.isCorrect ? 'correct' : 'incorrect',
      isCorrect: input.isCorrect,
      hintsUsed: 0,
      source: 'reading',
      sourceRef: `${session.sourcePath}#${session.lastLocation}`,
    });
  }

  listReadingSessions(): ReadingSessionRecord[] {
    return [...this.readingSessions.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  getReadingAnalytics(): ReadingAnalyticsSummary {
    const all = [...this.readingSessions.values()];
    return {
      totalItems: all.length,
      completedItems: all.filter(s => s.progressPercent >= 100).length,
      totalMinutesSpent: all.reduce((sum, s) => sum + s.totalMinutesSpent, 0),
      totalHighlights: all.reduce((sum, s) => sum + s.highlights.length, 0),
    };
  }

  // ── 5.2 Interactive Books (all 19 BlockTypes) ──────────────────────────────

  listSupportedBlockTypes(): readonly BookBlockType[] {
    return BOOK_BLOCK_TYPES;
  }

  async generateInteractiveBook(input: {
    readonly id: string;
    readonly title: string;
    readonly goal: string;
    readonly depth?: InteractiveBookRecord['depth'];
    readonly chapters?: readonly { readonly title: string; readonly summary: string }[];
    readonly signal?: AbortSignal;
  }): Promise<InteractiveBookRecord> {
    const depth = input.depth ?? 'standard';
    const chapterSpecs = input.chapters && input.chapters.length > 0
      ? input.chapters
      : [
        { title: `Foundations of ${input.title}`, summary: `Core concepts and mental models for ${input.goal}.` },
        { title: `Applied Mastery in ${input.title}`, summary: `Worked problems, visual models, and synthesis.` },
      ];

    const chapters: BookChapter[] = [];
    for (let i = 0; i < chapterSpecs.length; i += 1) {
      const spec = chapterSpecs[i];
      const explanation = await this.executor({
        systemPrompt: `You are an interactive textbook author writing at "${depth}" depth.`,
        userPrompt: `Write a concise, clear chapter introduction for "${spec.title}" in book "${input.title}": ${spec.summary}`,
        signal: input.signal,
      });

      const blocks: BookBlock[] = [
        { id: `b_${i + 1}_sec`, type: 'section', title: spec.title, content: spec.summary },
        { id: `b_${i + 1}_txt`, type: 'text', title: 'Core Explanation', content: explanation },
        { id: `b_${i + 1}_cal`, type: 'callout', title: 'Key Takeaway', content: `Remember the core invariant of ${spec.title}.` },
        { id: `b_${i + 1}_qz`, type: 'quiz', title: 'Checkpoint Quiz', content: `Explain the main principle of ${spec.title}.` },
        { id: `b_${i + 1}_fc`, type: 'flash_cards', title: 'Review Cards', content: `Q: Core idea of ${spec.title}?\nA: ${spec.summary}` },
        { id: `b_${i + 1}_cg`, type: 'concept_graph', title: 'Concept Graph', content: `graph LR\n  A["${input.title}"] --> B["${spec.title}"]` },
      ];

      chapters.push({
        id: `ch_${i + 1}`,
        order: i + 1,
        title: spec.title,
        summary: spec.summary,
        pages: [{ id: `p_${i + 1}_1`, title: spec.title, blocks, completed: false }],
      });
    }

    const conceptGraphMermaid = [
      'graph TD',
      ...chapters.map((ch, idx) =>
        idx === 0
          ? `  ROOT["${input.title}"] --> C${ch.order}["${ch.title}"]`
          : `  C${chapters[idx - 1].order} --> C${ch.order}["${ch.title}"]`),
    ].join('\n');

    const book: InteractiveBookRecord = {
      id: input.id,
      title: input.title,
      subtitle: input.goal,
      depth,
      conceptGraphMermaid,
      chapters,
      updatedAt: new Date().toISOString(),
    };
    this.books.set(book.id, book);
    await this.persistBooks();
    if (this.traceStore) {
      await this.traceStore.appendTrace({
        surface: 'book',
        kind: 'book:created',
        entityId: book.id,
        summary: `Generated interactive book "${book.title}" (${chapters.length} chapters)`,
      });
    }
    return book;
  }

  /** Edits a block enforcing DeepTutor's `_EDITABLE_BLOCK_TYPES` (`text`, `user_note`, `callout`). */
  async editBookBlock(
    bookId: string,
    blockId: string,
    nextContent: string,
  ): Promise<InteractiveBookRecord> {
    const book = this.books.get(bookId);
    if (!book) throw new Error(`Book "${bookId}" not found.`);

    let found = false;
    const chapters = book.chapters.map(ch => ({
      ...ch,
      pages: ch.pages.map(page => ({
        ...page,
        blocks: page.blocks.map(block => {
          if (block.id !== blockId) return block;
          if (!EDITABLE_BOOK_BLOCK_TYPES.has(block.type)) {
            throw new Error(`Block type "${block.type}" is not directly editable; regenerate instead.`);
          }
          found = true;
          return { ...block, content: nextContent };
        }),
      })),
    }));
    if (!found) throw new Error(`Block "${blockId}" not found in book "${bookId}".`);

    const updated: InteractiveBookRecord = { ...book, chapters, updatedAt: new Date().toISOString() };
    this.books.set(bookId, updated);
    await this.persistBooks();
    return updated;
  }

  async pageChat(bookId: string, pageId: string, question: string, signal?: AbortSignal): Promise<string> {
    const book = this.books.get(bookId);
    if (!book) throw new Error(`Book "${bookId}" not found.`);
    const page = book.chapters.flatMap(c => c.pages).find(p => p.id === pageId);
    if (!page) throw new Error(`Page "${pageId}" not found.`);
    const context = page.blocks.map(b => `[${b.type}] ${b.title ?? ''}: ${b.content}`).join('\n');
    return this.executor({
      systemPrompt: `You are the Page Chat tutor for "${book.title}" — page "${page.title}".`,
      userPrompt: `Page content:\n${context}\n\nLearner question: ${question}`,
      signal,
    });
  }

  exportBookToMarkdown(bookId: string): string {
    const book = this.books.get(bookId);
    if (!book) throw new Error(`Book "${bookId}" not found.`);
    const lines: string[] = [
      `# ${book.title}`,
      '',
      `> ${book.subtitle}`,
      '',
      '```mermaid',
      book.conceptGraphMermaid,
      '```',
      '',
    ];
    for (const ch of book.chapters) {
      lines.push(`## ${ch.order}. ${ch.title}`, '', ch.summary, '');
      for (const page of ch.pages) {
        for (const block of page.blocks) {
          if (block.title) lines.push(`### ${block.title} (${block.type})`);
          lines.push(block.content, '');
        }
      }
    }
    return lines.join('\n');
  }

  listBooks(): InteractiveBookRecord[] {
    return [...this.books.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  private async persistReading(): Promise<void> {
    await this.writeJson(`${this.root}/reading.json`, {
      version: 1,
      sessions: [...this.readingSessions.values()],
    });
  }

  private async persistBooks(): Promise<void> {
    await this.writeJson(`${this.root}/books.json`, {
      version: 1,
      books: [...this.books.values()],
    });
  }

  private async writeJson(path: string, data: unknown): Promise<void> {
    if (this.adapter.mkdir) {
      const parts = path.split('/');
      parts.pop();
      let cur = '';
      for (const p of parts) {
        cur = cur ? `${cur}/${p}` : p;
        if (!(await this.adapter.exists(cur))) await this.adapter.mkdir(cur);
      }
    }
    await this.adapter.write(path, JSON.stringify(data, null, 2));
  }
}
