import type { ObsidianVaultSource } from '@/app/knowledge/ObsidianVaultSource';
import type { TutorModelExecutor } from '@/app/learning/AdaptiveTutorService';
import type { LearningEngineCoordinator } from '@/app/learning/LearningEngineCoordinator';
import type { MemoryFileAdapter, MemoryTraceStore } from '@/app/memory/MemoryTraceStore';
import type { NoteFlashcardItem } from '@/core/review/NoteFlashcardSrs';
import type {
  CoWriterProposal,
  NotebookCollection,
  NotebookEntry,
} from '@/core/surfaces/SurfaceModels';

const DEFAULT_SURFACE_ROOT = '.super-tutor/surfaces';

/**
 * Phase 5.3 (Notebooks & Co-Writer with explicit note-write authorization)
 * and Phase 5.4 (AI & Manual Flashcards wired to Notes Flashcard SRS + Anki export).
 */
export class NotebookAndFlashcardsService {
  private readonly root: string;
  private readonly notebooks = new Map<string, NotebookCollection>();
  private readonly proposals = new Map<string, CoWriterProposal>();

  constructor(
    private readonly adapter: MemoryFileAdapter,
    private readonly executor: TutorModelExecutor,
    private readonly learningEngine?: LearningEngineCoordinator,
    private readonly vaultSource?: ObsidianVaultSource,
    private readonly traceStore?: MemoryTraceStore,
    root: string = DEFAULT_SURFACE_ROOT,
  ) {
    this.root = root.replace(/\/+$/, '');
  }

  async load(): Promise<void> {
    const path = `${this.root}/notebooks.json`;
    if (!(await this.adapter.exists(path))) return;
    try {
      const parsed = JSON.parse(await this.adapter.read(path)) as {
        notebooks?: NotebookCollection[];
        proposals?: CoWriterProposal[];
      };
      this.notebooks.clear();
      this.proposals.clear();
      for (const nb of parsed.notebooks ?? []) this.notebooks.set(nb.id, nb);
      for (const p of parsed.proposals ?? []) this.proposals.set(p.proposalId, p);
    } catch {
      // Keep clean state
    }
  }

  // ── 5.3 Notebooks & Co-Writer ──────────────────────────────────────────────

  async createNotebook(id: string, name: string): Promise<NotebookCollection> {
    const nb: NotebookCollection = {
      id,
      name: name.trim() || id,
      entries: [],
      updatedAt: new Date().toISOString(),
    };
    this.notebooks.set(id, nb);
    await this.persist();
    return nb;
  }

  async saveNotebookEntry(
    notebookId: string,
    input: Omit<NotebookEntry, 'id' | 'updatedAt'> & { readonly id?: string },
  ): Promise<NotebookEntry> {
    const nb = this.notebooks.get(notebookId) ?? await this.createNotebook(notebookId, notebookId);
    const entry: NotebookEntry = {
      id: input.id ?? `nbe_${Date.now()}_${nb.entries.length + 1}`,
      title: input.title,
      ...(input.question ? { question: input.question } : {}),
      content: input.content,
      ...(input.sourceRef ? { sourceRef: input.sourceRef } : {}),
      favorite: input.favorite,
      tags: [...input.tags],
      updatedAt: new Date().toISOString(),
    };
    const nextEntries = [...nb.entries.filter(e => e.id !== entry.id), entry];
    this.notebooks.set(notebookId, { ...nb, entries: nextEntries, updatedAt: new Date().toISOString() });
    await this.persist();
    if (this.traceStore) {
      await this.traceStore.appendTrace({
        surface: 'notebook',
        kind: 'notebook:saved',
        entityId: `${notebookId}:${entry.id}`,
        summary: `Saved notebook entry "${entry.title}"`,
      });
    }
    return entry;
  }

  async toggleFavorite(notebookId: string, entryId: string): Promise<boolean> {
    const nb = this.notebooks.get(notebookId);
    if (!nb) return false;
    let nextFav = false;
    const entries = nb.entries.map(e => {
      if (e.id !== entryId) return e;
      nextFav = !e.favorite;
      return { ...e, favorite: nextFav, updatedAt: new Date().toISOString() };
    });
    this.notebooks.set(notebookId, { ...nb, entries, updatedAt: new Date().toISOString() });
    await this.persist();
    return nextFav;
  }

  exportNotebookMarkdown(notebookId: string): string {
    const nb = this.notebooks.get(notebookId);
    if (!nb) throw new Error(`Notebook "${notebookId}" not found.`);
    const lines: string[] = [`# ${nb.name}`, ''];
    for (const e of nb.entries) {
      lines.push(`## ${e.favorite ? '★ ' : ''}${e.title}`);
      if (e.question) lines.push(`> **Q**: ${e.question}`, '');
      lines.push(e.content);
      if (e.sourceRef) lines.push('', `_Source: ${e.sourceRef}_`);
      lines.push('');
    }
    return lines.join('\n');
  }

  async proposeCoWriterEdit(input: {
    readonly targetNotePath: string;
    readonly mode: CoWriterProposal['mode'];
    readonly instruction: string;
    readonly existingContext?: string;
    readonly signal?: AbortSignal;
  }): Promise<CoWriterProposal> {
    const proposedText = await this.executor({
      systemPrompt: 'You are Super Tutor Co-Writer. Produce clean Obsidian Markdown matching the user instruction.',
      userPrompt: [
        `Target note: ${input.targetNotePath}`,
        `Mode: ${input.mode}`,
        input.existingContext ? `Current excerpt:\n${input.existingContext}` : '',
        `Instruction: ${input.instruction}`,
      ].filter(Boolean).join('\n\n'),
      signal: input.signal,
    });
    const proposal: CoWriterProposal = {
      proposalId: `cw_${Date.now()}_${this.proposals.size + 1}`,
      targetNotePath: input.targetNotePath,
      mode: input.mode,
      instruction: input.instruction,
      proposedText,
      status: 'pending',
      createdAt: new Date().toISOString(),
    };
    this.proposals.set(proposal.proposalId, proposal);
    await this.persist();
    return proposal;
  }

  /** Requires explicit user authorization before mutating any existing Obsidian note. */
  async applyCoWriterProposal(
    proposalId: string,
    authorization: { readonly authorized: boolean },
  ): Promise<CoWriterProposal> {
    const proposal = this.proposals.get(proposalId);
    if (!proposal) throw new Error(`Co-Writer proposal "${proposalId}" not found.`);
    if (!authorization.authorized) {
      throw new Error('Explicit user authorization is required before applying Co-Writer edits.');
    }
    if (!this.vaultSource) {
      throw new Error('ObsidianVaultSource is not connected for Co-Writer writes.');
    }
    if (proposal.mode === 'create_note') {
      await this.vaultSource.createNote(proposal.targetNotePath, proposal.proposedText, { authorized: true });
    } else {
      await this.vaultSource.appendToNote(proposal.targetNotePath, proposal.proposedText, { authorized: true });
    }
    const applied: CoWriterProposal = { ...proposal, status: 'applied' };
    this.proposals.set(proposalId, applied);
    await this.persist();
    return applied;
  }

  listNotebooks(): NotebookCollection[] {
    return [...this.notebooks.values()];
  }

  // ── 5.4 AI & Manual Source-Linked Flashcards (Engine C) ────────────────────

  async generateFlashcardsFromSource(input: {
    readonly notePath: string;
    readonly sourceContent: string;
    readonly count?: number;
    readonly tags?: readonly string[];
    readonly signal?: AbortSignal;
  }): Promise<NoteFlashcardItem[]> {
    const count = Math.min(10, Math.max(1, input.count ?? 3));
    const raw = await this.executor({
      systemPrompt: `Generate ${count} concise study flashcards as strict JSON array: [{"front":"...","back":"..."}].`,
      userPrompt: `Source (${input.notePath}):\n${input.sourceContent.slice(0, 2000)}`,
      signal: input.signal,
    });
    const match = /\[[\s\S]*\]/.exec(raw);
    const items = match
      ? (JSON.parse(match[0]) as Array<{ front?: string; back?: string }>)
      : [{ front: `Key concept from ${input.notePath}`, back: input.sourceContent.slice(0, 200) }];

    const created: NoteFlashcardItem[] = [];
    for (let i = 0; i < items.length; i += 1) {
      const pair = items[i];
      if (!pair.front?.trim() || !pair.back?.trim()) continue;
      if (this.learningEngine) {
        const card = await this.learningEngine.addNoteFlashcard({
          cardId: `fc_${Date.now()}_${i + 1}`,
          notePath: input.notePath,
          front: pair.front.trim(),
          back: pair.back.trim(),
          tags: input.tags,
        });
        created.push(card);
      }
    }
    return created;
  }

  private async persist(): Promise<void> {
    const path = `${this.root}/notebooks.json`;
    if (this.adapter.mkdir) {
      const parts = path.split('/');
      parts.pop();
      let cur = '';
      for (const p of parts) {
        cur = cur ? `${cur}/${p}` : p;
        if (!(await this.adapter.exists(cur))) await this.adapter.mkdir(cur);
      }
    }
    await this.adapter.write(path, JSON.stringify({
      version: 1,
      notebooks: [...this.notebooks.values()],
      proposals: [...this.proposals.values()],
    }, null, 2));
  }
}
