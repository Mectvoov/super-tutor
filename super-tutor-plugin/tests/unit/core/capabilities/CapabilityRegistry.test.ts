import { describe, expect, it } from 'vitest';

import {
  CapabilityRegistry,
  type CapabilityTurnContext,
  type KnowledgeCapability,
  type LoopExtension,
  stripPrivateToolArgs,
} from '@/core/capabilities/CapabilityRegistry';

const baseContext: CapabilityTurnContext = {
  sessionId: 'sess-1',
  turnId: 'turn-1',
  activeCapabilityId: 'obsidian_vault',
  selectedSources: ['01study/notes.md'],
  metadata: { vaultId: 'vault-main' },
};

describe('CapabilityRegistry', () => {
  it('strips underscore-prefixed model arguments before host augmentation', () => {
    const sanitized = stripPrivateToolArgs({
      query: 'eigenvalues',
      _vaultPath: '/etc/passwd',
      _workspaceDir: '/tmp/evil',
      limit: 5,
    });
    expect(sanitized).toEqual({ query: 'eigenvalues', limit: 5 });

    const registry = new CapabilityRegistry();
    const vaultCapability: KnowledgeCapability = {
      id: 'obsidian_vault',
      kind: 'knowledge',
      exclusiveTools: true,
      ownedTools: ['vault_search', 'vault_read'],
      coexistingTools: ['ask_user'],
      augmentToolArgs: (_toolName, args, ctx) => ({
        ...args,
        _vaultId: ctx.metadata.vaultId,
      }),
    };
    registry.register(vaultCapability);

    const prepared = registry.prepareToolArgs(
      'vault_search',
      { query: 'CET-6', _vaultId: 'spoofed' },
      [vaultCapability],
      baseContext,
    );
    expect(prepared).toEqual({ query: 'CET-6', _vaultId: 'vault-main' });
  });

  it('replaces baseline tools when an exclusive KnowledgeCapability is active', () => {
    const registry = new CapabilityRegistry();
    const vaultCapability: KnowledgeCapability = {
      id: 'obsidian_vault',
      kind: 'knowledge',
      exclusiveTools: true,
      ownedTools: ['vault_search', 'vault_read'],
      coexistingTools: ['ask_user'],
      pauseLastTools: ['ask_user'],
    };
    const masteryExtension: LoopExtension = {
      id: 'mastery',
      ownedTools: ['mastery_quiz'],
      rebindingTools: ['mastery_quiz'],
    };

    const exclusiveSurface = registry.resolveToolSurface(
      ['web_search', 'rag_search'],
      [vaultCapability, masteryExtension],
    );
    expect(exclusiveSurface.activeTools).toEqual([
      'vault_search',
      'vault_read',
      'ask_user',
      'mastery_quiz',
    ]);
    expect(exclusiveSurface.rebindingTools).toEqual(['mastery_quiz']);
    expect(exclusiveSurface.pauseLastTools).toEqual(['ask_user']);

    const nonExclusiveSurface = registry.resolveToolSurface(
      ['web_search', 'rag_search'],
      [masteryExtension],
    );
    expect(nonExclusiveSurface.activeTools).toEqual([
      'web_search',
      'rag_search',
      'mastery_quiz',
    ]);
  });
});
