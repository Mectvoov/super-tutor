import { describe, expect, it } from 'vitest';

import {
  assembleCacheStablePrompt,
  stabilizeToolOrder,
} from '@/core/prompt/CacheStablePromptAssembler';

describe('CacheStablePromptAssembler', () => {
  it('keeps system prefix stable and emits only changed or retracted runtime snapshots', () => {
    const turn1 = assembleCacheStablePrompt({
      stableSystemBlocks: [
        { id: 'general', content: 'You are Super Tutor.' },
        { id: 'empty', content: '   ' },
        { id: 'policy', content: 'Cite Vault sources.' },
      ],
      runtimeSnapshots: [
        { name: 'active_note', content: '01study/grammar.md' },
        { name: 'skills', content: 'flashcard-drill' },
      ],
    });

    expect(turn1.systemPrefix).toBe('You are Super Tutor.\n\nCite Vault sources.');
    expect(turn1.snapshotUpdates).toEqual([
      '[Runtime context: active_note]\n01study/grammar.md',
      '[Runtime context: skills]\nflashcard-drill',
    ]);

    const turn2 = assembleCacheStablePrompt({
      stableSystemBlocks: [
        { id: 'general', content: 'You are Super Tutor.' },
        { id: 'policy', content: 'Cite Vault sources.' },
      ],
      runtimeSnapshots: [
        { name: 'active_note', content: '01study/grammar.md' },
      ],
      previousSnapshots: turn1.nextEmittedSnapshots,
    });

    expect(turn2.systemPrefix).toBe(turn1.systemPrefix);
    expect(turn2.snapshotUpdates).toEqual([
      '[Runtime context: skills]\n(retracted)',
    ]);
  });

  it('preserves previous tool order and appends new tools alphabetically', () => {
    const tools = [
      { name: 'vault_search' },
      { name: 'ask_user' },
      { name: 'mastery_quiz' },
      { name: 'read_memory' },
    ];
    const ordered = stabilizeToolOrder(tools, ['read_memory', 'ask_user']);
    expect(ordered.map((t) => t.name)).toEqual([
      'read_memory',
      'ask_user',
      'mastery_quiz',
      'vault_search',
    ]);
  });
});
