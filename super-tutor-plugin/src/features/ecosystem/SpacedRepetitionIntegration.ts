import { type App, TFile, TFolder } from 'obsidian';

import {
  formatSrCardDraft,
  normalizeDeckTag,
  normalizeSrCardKey,
  type ParsedSrCard,
  parseSrCardsFromMarkdown,
  type SrFlashcardDraft,
  summarizeSrDeckStats,
} from '@/core/review/SpacedRepetitionMarkdown';
import { vaultPath } from '@/core/session-tools/EcosystemTool';

export const SPACED_REPETITION_ID = 'obsidian-spaced-repetition';

const KNOWN_SR_REVIEW_COMMANDS = [
  'obsidian-spaced-repetition:srs-flashcards-open',
  'obsidian-spaced-repetition:srs-note-review-open-note',
  'obsidian-spaced-repetition:srs-cram-flashcards',
] as const;

export interface SpacedRepetitionAvailability {
  readonly installed: boolean;
  readonly enabled: boolean;
  readonly version?: string;
  readonly publicApiAvailable: boolean;
  readonly availableCommands: readonly string[];
  readonly available: boolean;
  readonly markdownInteropAvailable: boolean;
}

export interface LearningDeckLink {
  readonly linkId: string;
  readonly deckTag: string;
  readonly notePath: string;
  readonly topicId: string;
  readonly kpId?: string;
  readonly objectiveTitle: string;
  readonly sourceRef?: string;
  readonly schedulerAuthority: 'obsidian-spaced-repetition';
  readonly totalCards: number;
  readonly reviewedCards: number;
  readonly dueCards: number;
  readonly updatedAt: string;
}

export interface SpacedRepetitionDeckStore {
  read(): Promise<readonly LearningDeckLink[]>;
  write(links: readonly LearningDeckLink[]): Promise<void>;
}

export interface SpacedRepetitionHooks {
  readonly onRecallTrace?: (input: {
    readonly deckTag: string;
    readonly notePath: string;
    readonly reviewedCards: number;
    readonly dueCards: number;
  }) => Promise<void> | void;
}

interface ObsidianPluginCommandHost {
  plugins?: {
    manifests?: Record<string, { version: string }>;
    enabledPlugins?: Set<string>;
    getPlugin?(id: string): { manifest?: { version?: string } } | undefined;
  };
  commands?: {
    commands?: Record<string, unknown>;
    executeCommandById?(id: string): boolean;
  };
}

/**
 * Optional adapter for `st3v3nmw/obsidian-spaced-repetition` (MIT).
 * - Does NOT fabricate a non-existent runtime API or touch internal plugin data.
 * - Uses standard SR Markdown formats (`::`, `:::`, `?`/`??`, `==cloze==`) and
 *   read-only parsing of `<!--SR:!YYYY-MM-DD,interval,ease-->` scheduling comments.
 * - Guarantees single-scheduler authority: SR owns scheduling for SR Markdown cards;
 *   Super Tutor's 3 built-in SRS engines remain independent and untouched.
 * - Never auto-updates MasteryEngine from self-reported SR review ratings.
 */
export class SpacedRepetitionIntegration {
  private readonly links = new Map<string, LearningDeckLink>();
  private loaded = false;

  constructor(
    private readonly app: App,
    private readonly deckStore?: SpacedRepetitionDeckStore,
    private readonly hooks: SpacedRepetitionHooks = {},
  ) {}

  async load(): Promise<void> {
    this.links.clear();
    if (this.deckStore) {
      try {
        const persisted = await this.deckStore.read();
        for (const link of persisted) {
          this.links.set(link.linkId, link);
        }
      } catch {
        // Preserve clean state on corrupt link store
      }
    }
    this.loaded = true;
  }

  private async ensureLoaded(): Promise<void> {
    if (!this.loaded) await this.load();
  }

  private async persistLinks(): Promise<void> {
    if (!this.deckStore) return;
    await this.deckStore.write([...this.links.values()]);
  }

  detectAvailability(): SpacedRepetitionAvailability {
    const host = this.app as App & ObsidianPluginCommandHost;
    const manifest = host.plugins?.manifests?.[SPACED_REPETITION_ID];
    const plugin = host.plugins?.getPlugin?.(SPACED_REPETITION_ID);
    const installed = !!manifest || !!plugin;
    const enabled = host.plugins?.enabledPlugins?.has(SPACED_REPETITION_ID) === true || !!plugin;
    const allCmds = Object.keys(host.commands?.commands ?? {});
    const availableCommands = allCmds.filter(
      id => id.startsWith(`${SPACED_REPETITION_ID}:`) || (KNOWN_SR_REVIEW_COMMANDS as readonly string[]).includes(id),
    );
    return {
      installed,
      enabled,
      ...(manifest?.version || plugin?.manifest?.version ? { version: manifest?.version ?? plugin?.manifest?.version } : {}),
      // st3v3nmw/obsidian-spaced-repetition does not expose a stable public JS API; interop is Markdown + commands.
      publicApiAvailable: false,
      availableCommands,
      available: installed && enabled,
      markdownInteropAvailable: true,
    };
  }

  /**
   * Reads a deck Markdown note, parses all SR cards and read-only `<!--SR:...-->` schedules,
   * updates linked deck stats, and optionally logs a self-reported recall trace (never MasteryEngine!).
   */
  async readDeckNote(notePath: string): Promise<{
    readonly notePath: string;
    readonly cards: readonly ParsedSrCard[];
    readonly stats: ReturnType<typeof summarizeSrDeckStats>;
  }> {
    await this.ensureLoaded();
    const file = this.app.vault.getAbstractFileByPath(notePath);
    if (!(file instanceof TFile)) {
      throw new Error(`Flashcard deck note not found: ${notePath}`);
    }
    const content = await this.app.vault.read(file);
    const cards = parseSrCardsFromMarkdown(content);
    const stats = summarizeSrDeckStats(cards);

    // Sync read-only deck stats on any linked learning deck record
    let updated = false;
    const now = new Date().toISOString();
    for (const [id, link] of this.links.entries()) {
      if (link.notePath !== notePath) continue;
      const prevReviewed = link.reviewedCards;
      this.links.set(id, {
        ...link,
        totalCards: stats.totalCards,
        reviewedCards: stats.reviewedCards,
        dueCards: stats.dueCards,
        updatedAt: now,
      });
      updated = true;
      if (stats.reviewedCards > prevReviewed) {
        await this.hooks.onRecallTrace?.({
          deckTag: link.deckTag,
          notePath,
          reviewedCards: stats.reviewedCards,
          dueCards: stats.dueCards,
        });
      }
    }
    if (updated) await this.persistLinks();

    return { notePath, cards, stats };
  }

  /**
   * Appends deduplicated SR-compatible flashcards to a Markdown deck note while
   * preserving all existing user Markdown content and never writing `<!--SR:...-->` comments.
   */
  async createCardsInDeck(input: {
    readonly notePath: string;
    readonly deckTag: string;
    readonly cards: readonly SrFlashcardDraft[];
    readonly topicId?: string;
    readonly kpId?: string;
    readonly objectiveTitle?: string;
    readonly sourceRef?: string;
  }): Promise<{
    readonly notePath: string;
    readonly deckTag: string;
    readonly addedCount: number;
    readonly skippedDuplicates: number;
    readonly createdNote: boolean;
    readonly link?: LearningDeckLink;
  }> {
    await this.ensureLoaded();
    if (!vaultPath(input.notePath) || !input.notePath.toLowerCase().endsWith('.md')) {
      throw new Error('Deck note path must be a valid Vault-relative Markdown (.md) path.');
    }
    if (input.cards.length === 0) {
      throw new Error('At least one flashcard draft is required.');
    }

    const deckTag = normalizeDeckTag(input.deckTag);
    const existingFile = this.app.vault.getAbstractFileByPath(input.notePath);
    let existingContent = '';
    let createdNote = false;
    if (existingFile instanceof TFile) {
      existingContent = await this.app.vault.read(existingFile);
    }

    const existingCards = parseSrCardsFromMarkdown(existingContent);
    const seenKeys = new Set(existingCards.map(c => normalizeSrCardKey(c.front, c.back)));

    const formattedToAdd: string[] = [];
    let skippedDuplicates = 0;
    for (const draft of input.cards) {
      const key = normalizeSrCardKey(draft.front, draft.back ?? draft.front);
      if (seenKeys.has(key)) {
        skippedDuplicates += 1;
        continue;
      }
      seenKeys.add(key);
      formattedToAdd.push(formatSrCardDraft(draft));
    }

    if (formattedToAdd.length > 0) {
      const block = `${formattedToAdd.join('\n\n')}\n`;
      if (existingFile instanceof TFile) {
        const needsTag = !existingContent.includes(deckTag);
        const prefix = existingContent.endsWith('\n') || existingContent.length === 0 ? '\n' : '\n\n';
        const tagHeader = needsTag ? `${deckTag}\n\n` : '';
        await this.app.vault.append(existingFile, `${prefix}${tagHeader}${block}`);
      } else {
        const folderPath = input.notePath.includes('/') ? input.notePath.slice(0, input.notePath.lastIndexOf('/')) : '';
        const folder = folderPath ? this.app.vault.getAbstractFileByPath(folderPath) : this.app.vault.getRoot();
        if (!(folder instanceof TFolder)) {
          throw new Error(`Target folder does not exist for deck note: ${input.notePath}`);
        }
        const title = input.notePath.split('/').pop()?.replace(/\.md$/i, '') ?? 'Flashcards';
        const header = `${deckTag}\n\n# ${title}\n\n`;
        await this.app.vault.create(input.notePath, `${header}${block}`);
        createdNote = true;
      }
    }

    const totalAfter = existingCards.length + formattedToAdd.length;
    const existingStats = summarizeSrDeckStats(existingCards);
    let link: LearningDeckLink | undefined;
    if (input.topicId) {
      link = await this.linkDeckToObjective({
        deckTag,
        notePath: input.notePath,
        topicId: input.topicId,
        kpId: input.kpId,
        objectiveTitle: input.objectiveTitle ?? deckTag,
        sourceRef: input.sourceRef,
        totalCards: totalAfter,
        reviewedCards: existingStats.reviewedCards,
        dueCards: existingStats.dueCards,
      });
    }

    return {
      notePath: input.notePath,
      deckTag,
      addedCount: formattedToAdd.length,
      skippedDuplicates,
      createdNote,
      ...(link ? { link } : {}),
    };
  }

  async linkDeckToObjective(input: {
    readonly deckTag: string;
    readonly notePath: string;
    readonly topicId: string;
    readonly kpId?: string;
    readonly objectiveTitle: string;
    readonly sourceRef?: string;
    readonly totalCards?: number;
    readonly reviewedCards?: number;
    readonly dueCards?: number;
  }): Promise<LearningDeckLink> {
    await this.ensureLoaded();
    const existing = [...this.links.values()].find(
      l => l.notePath === input.notePath && l.topicId === input.topicId,
    );
    const link: LearningDeckLink = {
      linkId: existing?.linkId ?? `srdeck_${Date.now()}_${this.links.size + 1}`,
      deckTag: normalizeDeckTag(input.deckTag),
      notePath: input.notePath,
      topicId: input.topicId,
      ...(input.kpId ? { kpId: input.kpId } : {}),
      objectiveTitle: input.objectiveTitle.trim(),
      ...(input.sourceRef ? { sourceRef: input.sourceRef } : {}),
      schedulerAuthority: 'obsidian-spaced-repetition',
      totalCards: input.totalCards ?? existing?.totalCards ?? 0,
      reviewedCards: input.reviewedCards ?? existing?.reviewedCards ?? 0,
      dueCards: input.dueCards ?? existing?.dueCards ?? 0,
      updatedAt: new Date().toISOString(),
    };
    this.links.set(link.linkId, link);
    await this.persistLinks();
    return link;
  }

  listDeckLinks(topicId?: string): readonly LearningDeckLink[] {
    const all = [...this.links.values()];
    return topicId ? all.filter(l => l.topicId === topicId) : all;
  }

  async openDeckNote(notePath: string): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(notePath);
    if (!(file instanceof TFile)) {
      throw new Error(`Deck note not found: ${notePath}`);
    }
    await this.app.workspace.openLinkText(file.path, '', false);
  }

  /**
   * Executes a verified public Spaced Repetition command (e.g. open flashcard review)
   * only when the external plugin is actually installed and enabled.
   */
  executeReviewCommand(commandId?: string): { readonly executed: boolean; readonly commandId?: string; readonly error?: string } {
    const avail = this.detectAvailability();
    if (!avail.available) {
      return { executed: false, error: 'Spaced Repetition plugin is not installed or enabled.' };
    }
    const targetCmd = commandId
      ? avail.availableCommands.find(c => c === commandId)
      : avail.availableCommands.find(c => c.includes('flashcards')) ?? avail.availableCommands[0];
    if (!targetCmd) {
      return { executed: false, error: 'No matching Spaced Repetition review command is registered.' };
    }
    const host = this.app as App & ObsidianPluginCommandHost;
    const ok = host.commands?.executeCommandById?.(targetCmd) === true;
    return ok
      ? { executed: true, commandId: targetCmd }
      : { executed: false, commandId: targetCmd, error: `Failed to execute command "${targetCmd}".` };
  }
}
