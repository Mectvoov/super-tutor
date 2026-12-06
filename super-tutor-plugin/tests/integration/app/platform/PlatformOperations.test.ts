import { describe, expect, it, vi } from 'vitest';

import type { MemoryFileAdapter } from '@/app/memory/MemoryTraceStore';
import {
  PlatformOperationsService,
  redactCredentials,
} from '@/app/platform/PlatformOperationsService';
import { computeContentDigestHex } from '@/core/knowledge/ScopePolicy';
import { ModuleRegistry } from '@/core/modules/ModuleRegistry';

function createMemAdapter(initial: Record<string, string> = {}): MemoryFileAdapter & { files: Map<string, string> } {
  const files = new Map<string, string>(Object.entries(initial));
  return {
    files,
    exists: async (p) => files.has(p),
    read: async (p) => {
      const v = files.get(p);
      if (v === undefined) throw new Error(`ENOENT: ${p}`);
      return v;
    },
    write: async (p, c) => { files.set(p, c); },
    mkdir: async () => undefined,
    remove: async (p) => { files.delete(p); },
  };
}

describe('Phase 6.6-6.9 PlatformOperations (CLI/URI, Modules, Backup/Restore, Security & Doctor)', () => {
  it('registers CLI apps, dispatches URI actions, validates module toggles, enforces backup checksum & Vault protection, redacts secrets, and runs Doctor', async () => {
    const adapter = createMemAdapter({
      '.super-tutor/learning/paths.json': '{"version":1,"topics":[]}',
    });
    const registry = new ModuleRegistry();
    registry.register({ id: 'core-chat', name: 'Core Chat', description: 'Core chat runtime' });
    registry.register({ id: 'learning', name: 'Learning', description: 'Learning engine', requires: ['core-chat'] });

    const ops = new PlatformOperationsService(adapter, registry);

    // 6.6 CLI & URI
    await ops.registerCliApp({ id: 'pandoc', name: 'Pandoc', command: 'pandoc', description: 'Doc converter', enabled: true });
    expect(ops.listCliApps()).toHaveLength(1);
    const uriSpy = vi.fn();
    ops.registerUriHandler('dashboard', uriSpy);
    expect(ops.dispatchUriAction({ action: 'dashboard' }).handled).toBe(true);
    expect(uriSpy).toHaveBeenCalledTimes(1);
    expect(ops.dispatchUriAction({ action: 'evil-unknown' }).handled).toBe(false);

    // 6.7 Module management
    await ops.setModuleEnabled('learning', false);
    expect(ops.listModules().find(m => m.id === 'learning')?.enabled).toBe(false);
    await ops.setModuleEnabled('learning', true);
    expect(ops.listModules().find(m => m.id === 'learning')?.enabled).toBe(true);

    // 6.8 Backup, Restore Preview, Tamper Check & Vault Protection
    const backup = await ops.createBackupSnapshot(['.super-tutor/learning/paths.json']);
    expect(backup.fileCount).toBe(1);
    const preview = await ops.previewRestore(backup);
    expect(preview.checksumValid).toBe(true);
    expect(preview.filesToOverwrite).toEqual(['.super-tutor/learning/paths.json']);

    // Tampered checksum rejected
    const tampered = { ...backup, files: { '.super-tutor/learning/paths.json': '{"tampered":true}' } };
    expect((await ops.previewRestore(tampered)).checksumValid).toBe(false);
    await expect(ops.applyRestore(tampered, { authorized: true })).rejects.toThrow(/checksum/i);

    // Unauthorized restore rejected
    await expect(ops.applyRestore(backup, { authorized: false })).rejects.toThrow(/authorization/i);
    // Personal Vault path outside .super-tutor/ rejected
    await expect(ops.createBackupSnapshot(['Personal/Diary.md'])).rejects.toThrow(/outside \.super-tutor/i);

    const restored = await ops.applyRestore(backup, { authorized: true });
    expect(restored.restoredCount).toBe(1);

    // 6.9 Credential redaction & Doctor
    const redacted = redactCredentials('Authorization: Bearer secret_token_1234567890 key=sk-abcdefghijklmno');
    expect(redacted).not.toContain('secret_token_1234567890');
    expect(redacted).not.toContain('sk-abcdefghijklmno');

    const report = ops.runDoctor({ vaultWriteEnabled: false, configuredSidecarCount: 0 });
    expect(report.checks.some(c => c.id === 'modules-dag' && c.status === 'pass')).toBe(true);
    expect(report.checks.some(c => c.id === 'security-vault-scope' && c.status === 'pass')).toBe(true);
  });
});

describe('Phase 8 backup and restore integrity', () => {
  const settings = '.super-tutor/settings.json';
  const personal = 'Personal/Diary.md';
  const sample = {
    apiKeys: ['opaque-fixture-key', 'short'],
    environmentVariables: 'PROVIDER_CREDENTIAL=arbitrary-fixture-value',
    providers: { service: { apiKey: 'special fixture', enabled: true } },
  };

  it('excludes credential values, retains current credentials, and identifies missing credentials', async () => {
    const adapter = createMemAdapter({ [settings]: JSON.stringify(sample), [personal]: 'private fixture' });
    const ops = new PlatformOperationsService(adapter, new ModuleRegistry());
    const backup = await ops.createBackupSnapshot([settings]);
    for (const value of ['opaque-fixture-key', 'arbitrary-fixture-value', 'special fixture', 'short']) {
      expect(JSON.stringify(backup)).not.toContain(value);
    }
    const existing = {
      apiKeys: ['current-key'],
      providers: { service: { apiKey: 'current service', enabled: false }, newer: { apiKey: 'new credential' } },
    };
    await adapter.write(settings, JSON.stringify(existing));
    const preview = await ops.previewRestore(backup);
    expect(preview.credentialsRequiringReauthorization).toEqual([{ path: settings, field: 'environmentVariables' }]);
    const result = await ops.applyRestore(backup, { authorized: true });
    expect(result.credentialsRequiringReauthorization).toEqual(preview.credentialsRequiringReauthorization);
    const restored = await adapter.read(settings);
    expect(JSON.parse(restored)).toEqual({
      ...existing,
      providers: { ...existing.providers, service: { apiKey: 'current service', enabled: true } },
    });
    expect(restored).not.toContain('[REDACTED]');
    expect(await adapter.read(personal)).toBe('private fixture');
  });

  it('resumes an interrupted authorized restore before loading persisted modules', async () => {
    const a = '.super-tutor/platform/calendar.json';
    const b = '.super-tutor/platform/tasks.json';
    const adapter = createMemAdapter({ [a]: 'before-a', [b]: 'before-b', [personal]: 'private fixture' });
    const ops = new PlatformOperationsService(adapter, new ModuleRegistry());
    const backup = await ops.createBackupSnapshot([a, b]);
    await adapter.write(a, 'after-a');
    await adapter.write(b, 'after-b');
    const originalWrite = adapter.write;
    const write = vi.spyOn(adapter, 'write').mockImplementation(async (path, content) => {
      if (path === b) throw new Error('interrupted restore');
      await originalWrite(path, content);
    });
    await expect(ops.applyRestore(backup, { authorized: true })).rejects.toThrow('interrupted restore');
    write.mockRestore();
    const restarted = new PlatformOperationsService(adapter, new ModuleRegistry());
    await restarted.load();
    expect(await adapter.read(a)).toBe('before-a');
    expect(await adapter.read(b)).toBe('before-b');
    expect(await adapter.read(personal)).toBe('private fixture');
    expect([...adapter.files.keys()].sort()).toEqual([a, b, personal].sort());
  });

  it.each(['.super-tutor//settings.json', '.super-tutor/../Personal/Diary.md', 'Personal/Diary.md'])(
    'rejects a noncanonical or out-of-scope path even with a matching checksum (%s)',
    async (path) => {
      const adapter = createMemAdapter({ [settings]: '{}', [personal]: 'private fixture' });
      const ops = new PlatformOperationsService(adapter, new ModuleRegistry());
      const backup = await ops.createBackupSnapshot([settings]);
      const files = { [path]: 'untrusted fixture' };
      const checksumHex = await computeContentDigestHex(JSON.stringify([[path, files[path]]]));
      const invalid = { ...backup, files, checksumHex, totalBytes: files[path].length };
      await expect(ops.applyRestore(invalid, { authorized: true })).rejects.toThrow(/path/i);
      expect(await adapter.read(personal)).toBe('private fixture');
      expect(adapter.files.has(path) && path !== personal).toBe(false);
    },
  );
});
