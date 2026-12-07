import type { App } from 'obsidian';
import { describe, expect, it, vi } from 'vitest';

import { decodeEcosystemRequest } from '@/core/session-tools/EcosystemTool';
import { EcosystemIntegration } from '@/features/ecosystem/EcosystemIntegration';

describe('Obsidian ecosystem tool', () => {
  it('does not accept paths outside the visible Vault or arbitrary operation keys', () => {
    expect(decodeEcosystemRequest({ target: 'canvas', action: 'create', path: '../escape.canvas' })).toBeUndefined();
    expect(decodeEcosystemRequest({ target: 'canvas', action: 'create', path: 'Learning.canvas',
      changes: JSON.stringify([{ id: 'a', action: 'add', x: 1, y: 1, script: 'unexpected' }]) })).toBeUndefined();
  });

  it('returns unavailable or denied before touching the Vault', async () => {
    const enabled = { enabled: false };
    const create = vi.fn();
    const confirm = vi.fn(async () => false);
    const app = { internalPlugins: { plugins: { canvas: enabled } }, viewRegistry: { getTypeByExtension: () => 'canvas' },
      vault: { process: vi.fn(), create, getAbstractFileByPath: vi.fn() } };
    const integration = new EcosystemIntegration(app as unknown as App, () => 'profile', confirm);
    const request = { target: 'canvas', action: 'create', path: 'Learning.canvas', operations: [] } as const;
    const signal = new AbortController().signal;
    await expect(integration.invoke('chat', request, signal)).resolves.toMatchObject({ status: 'unavailable' });
    expect(confirm).not.toHaveBeenCalled();
    enabled.enabled = true;
    await expect(integration.invoke('chat', request, signal)).resolves.toMatchObject({ status: 'denied' });
    expect(app.vault.getAbstractFileByPath).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });
});
