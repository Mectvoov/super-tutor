import { type App, TFile, TFolder } from 'obsidian';
import { describe, expect, it, vi } from 'vitest';

import {
  formatSrCardDraft,
  parseSrCardsFromMarkdown,
  parseSrScheduleComments,
  summarizeSrDeckStats,
} from '@/core/review/SpacedRepetitionMarkdown';
import { decodeEcosystemRequest } from '@/core/session-tools/EcosystemTool';
import { EcosystemIntegration } from '@/features/ecosystem/EcosystemIntegration';
import {
  type LearningDeckLink,
  SPACED_REPETITION_ID,
  SpacedRepetitionIntegration,
} from '@/features/ecosystem/SpacedRepetitionIntegration';

function makeFile(filePath: string): TFile {
  return Object.assign(Object.create(TFile.prototype) as TFile, { path: filePath });
}

function makeFolder(folderPath: string): TFolder {
  return Object.assign(Object.create(TFolder.prototype) as TFolder, { path: folderPath });
}

function createSrTestEnv(options: { installed?: boolean; enabled?: boolean; existingNotes?: Record<string, string> } = {}) {
  const files = new Map<string, TFile | TFolder>([['Decks', makeFolder('Decks')]]);
  const contents = new Map<string, string>();
  for (const [p, body] of Object.entries(options.existingNotes ?? {})) {
    files.set(p, makeFile(p));
    contents.set(p, body);
  }
  const executeCommandById = vi.fn(() => true);
  const openLinkText = vi.fn(async () => undefined);
  const installed = options.installed === true;
  const enabled = options.enabled === true;

  const app = {
    plugins: {
      manifests: installed ? { [SPACED_REPETITION_ID]: { version: '1.13.3' } } : {},
      enabledPlugins: new Set(enabled ? [SPACED_REPETITION_ID] : []),
      getPlugin: (id: string) => (installed && enabled && id === SPACED_REPETITION_ID ? { manifest: { version: '1.13.3' } } : undefined),
    },
    commands: {
      commands: installed && enabled ? { 'obsidian-spaced-repetition:srs-flashcards-open': {} } : {},
      executeCommandById,
    },
    vault: {
      getRoot: () => makeFolder('/'),
      getAbstractFileByPath: (p: string) => files.get(p) ?? null,
      read: vi.fn(async (file: TFile) => contents.get(file.path) ?? ''),
      create: vi.fn(async (p: string, data: string) => {
        const f = makeFile(p);
        files.set(p, f);
        contents.set(p, data);
        return f;
      }),
      append: vi.fn(async (file: TFile, data: string) => {
        contents.set(file.path, (contents.get(file.path) ?? '') + data);
      }),
    },
    workspace: { openLinkText },
  };

  return { app: app as unknown as App, files, contents, executeCommandById, openLinkText };
}

describe('SpacedRepetitionMarkdown & SpacedRepetitionIntegration', () => {
  it('formats and parses all 4 SR card formats and read-only <!--SR:...--> schedules without emitting SR comments', () => {
    const sample = [
      '#flashcards/physics',
      '',
      'Newton second law::F = m * a <!--SR:!2026-12-06,4,250-->',
      'SI unit of force:::Newton <!--SR:!2026-12-10,7,270!2026-12-05,3,230-->',
      '',
      'State conservation of momentum',
      '?',
      'Total momentum in an isolated system stays constant.',
      '',
      'Work equals ==force times displacement== along the direction of motion.',
    ].join('\n');

    const parsed = parseSrCardsFromMarkdown(sample);
    expect(parsed.map(c => c.format)).toEqual([
      'single_line',
      'single_line_reversed',
      'multiline',
      'cloze',
    ]);
    expect(parsed[0].schedules).toEqual([{ dueDate: '2026-12-06', intervalDays: 4, ease: 250 }]);
    expect(parsed[1].schedules).toHaveLength(2);
    expect(parseSrScheduleComments('<!--SR:!2026-12-07,1,210-->')).toEqual([{ dueDate: '2026-12-07', intervalDays: 1, ease: 210 }]);

    const stats = summarizeSrDeckStats(parsed, '2026-12-07');
    expect(stats).toEqual({
      totalCards: 4,
      reviewedCards: 2,
      dueCards: 2,
      unscheduledCards: 2,
    });

    const formatted = formatSrCardDraft({
      format: 'single_line',
      front: 'Kinetic energy formula',
      back: '1/2 m v^2',
      sourceRef: '[[Physics.pdf#page=12]]',
    });
    expect(formatted).toBe('Kinetic energy formula::1/2 m v^2 ([[Physics.pdf#page=12]])');
    expect(formatted).not.toContain('<!--SR:');
  });

  it('honestly reports unavailable when SR plugin is absent, and executes verified command when installed & enabled', () => {
    const absentEnv = createSrTestEnv({ installed: false, enabled: false });
    const absentSr = new SpacedRepetitionIntegration(absentEnv.app);
    expect(absentSr.detectAvailability()).toMatchObject({
      installed: false,
      enabled: false,
      publicApiAvailable: false,
      available: false,
      markdownInteropAvailable: true,
    });
    expect(absentSr.executeReviewCommand().executed).toBe(false);

    const activeEnv = createSrTestEnv({ installed: true, enabled: true });
    const activeSr = new SpacedRepetitionIntegration(activeEnv.app);
    expect(activeSr.detectAvailability()).toMatchObject({
      installed: true,
      enabled: true,
      version: '1.13.3',
      publicApiAvailable: false,
      available: true,
    });
    const exec = activeSr.executeReviewCommand();
    expect(exec).toEqual({ executed: true, commandId: 'obsidian-spaced-repetition:srs-flashcards-open' });
    expect(activeEnv.executeCommandById).toHaveBeenCalledWith('obsidian-spaced-repetition:srs-flashcards-open');
  });

  it('creates deduplicated SR flashcards with user authorization, preserves existing Markdown, and emits self-reported recall trace on read', async () => {
    let persistedDecks: LearningDeckLink[] = [];
    const recallTraces: Array<{ deckTag: string; reviewedCards: number }> = [];
    const env = createSrTestEnv({
      existingNotes: {
        'Decks/Thermo.md': '# Existing learner notes\n\nKeep this intro paragraph untouched.\n',
      },
    });
    const confirm = vi.fn(async () => false);
    const ecosystem = new EcosystemIntegration(
      env.app,
      () => 'default',
      confirm,
      {},
      undefined,
      {
        read: async () => persistedDecks,
        write: async (links) => { persistedDecks = [...links]; },
      },
      {
        onRecallTrace: ({ deckTag, reviewedCards }) => { recallTraces.push({ deckTag, reviewedCards }); },
      },
    );
    const signal = new AbortController().signal;

    // Validate request decoder
    expect(decodeEcosystemRequest({
      target: 'spaced_repetition',
      action: 'create',
      path: 'Decks/Thermo.md',
      deckTag: 'thermo',
      cards: JSON.stringify([{ format: 'single_line', front: 'First law', back: 'dU = dQ - dW' }]),
    })?.target).toBe('spaced_repetition');

    // Denied -> zero writes
    const denied = await ecosystem.invoke('chat-1', {
      target: 'spaced_repetition',
      action: 'create',
      path: 'Decks/Thermo.md',
      deckTag: 'thermo',
      topicId: 'thermo-1',
      cards: [{ format: 'single_line', front: 'First law', back: 'dU = dQ - dW' }],
      operations: [],
    }, signal);
    expect(denied.status).toBe('denied');
    expect(env.contents.get('Decks/Thermo.md')).not.toContain('First law');

    // Approved -> appends card, preserves existing Markdown, links deck
    confirm.mockResolvedValue(true);
    const saved = await ecosystem.invoke('chat-1', {
      target: 'spaced_repetition',
      action: 'create',
      path: 'Decks/Thermo.md',
      deckTag: 'thermo',
      topicId: 'thermo-1',
      cards: [
        { format: 'single_line', front: 'First law', back: 'dU = dQ - dW', sourceRef: '[[Thermo.pdf#page=4]]' },
        { format: 'cloze', front: 'Entropy of an isolated system ==never decreases==.' },
      ],
      operations: [],
    }, signal);
    expect(saved.status).toBe('ok');
    expect(env.contents.get('Decks/Thermo.md')).toContain('Keep this intro paragraph untouched.');
    expect(env.contents.get('Decks/Thermo.md')).toContain('#flashcards/thermo');
    expect(env.contents.get('Decks/Thermo.md')).toContain('First law::dU = dQ - dW ([[Thermo.pdf#page=4]])');
    expect(persistedDecks).toHaveLength(1);
    expect(persistedDecks[0].schedulerAuthority).toBe('obsidian-spaced-repetition');

    // Re-adding same card skips duplicates
    const dup = await ecosystem.invoke('chat-1', {
      target: 'spaced_repetition',
      action: 'create',
      path: 'Decks/Thermo.md',
      deckTag: 'thermo',
      topicId: 'thermo-1',
      cards: [{ format: 'single_line', front: 'First law', back: 'dU = dQ - dW' }],
      operations: [],
    }, signal);
    expect(dup.status).toBe('ok');
    expect(dup.status === 'ok' && (dup.data as { skippedDuplicates: number }).skippedDuplicates).toBe(1);

    // Simulate external SR plugin writing <!--SR:...--> schedule -> readDeckNote parses read-only and logs recall trace
    env.contents.set(
      'Decks/Thermo.md',
      (env.contents.get('Decks/Thermo.md') ?? '').replace(
        'First law::dU = dQ - dW ([[Thermo.pdf#page=4]])',
        'First law::dU = dQ - dW ([[Thermo.pdf#page=4]]) <!--SR:!2026-12-10,4,250-->',
      ),
    );
    const readRes = await ecosystem.spacedRepetition.readDeckNote('Decks/Thermo.md');
    expect(readRes.stats.reviewedCards).toBe(1);
    expect(recallTraces).toEqual([{ deckTag: '#flashcards/thermo', reviewedCards: 1 }]);
  });
});
