import type { MemoryFileAdapter } from '@/app/memory/MemoryTraceStore';
import { computeContentDigestHex } from '@/core/knowledge/ScopePolicy';
import type { ModuleRegistry } from '@/core/modules/ModuleRegistry';
import type {
  BackupSnapshotManifest,
  DoctorCheckItem,
  DoctorReport,
  ExternalCliAppRecord,
  RestorePreviewReport,
  RestoreResult,
} from '@/core/platform/PlatformModels';
import type { ProviderHealthTracker } from '@/core/providers/ProviderHealthTracker';
import { ProviderRegistry } from '@/core/providers/ProviderRegistry';
import type { VaultFileAdapter } from '@/core/storage/VaultFileAdapter';

import { resolveBackupFile, sanitizeBackupFile } from './BackupCredentials';

export { redactCredentials } from './BackupCredentials';

const DEFAULT_PLATFORM_ROOT = '.super-tutor/platform';
const CURRENT_SCHEMA_VERSION = 1;

const DEFAULT_CANONICAL_BACKUP_PATHS: readonly string[] = [
  '.super-tutor/runtime-state.json',
  '.super-tutor/memory/L3/recent.md',
  '.super-tutor/memory/L3/profile.md',
  '.super-tutor/memory/L3/scope.md',
  '.super-tutor/memory/L3/preferences.md',
  '.super-tutor/indexes/kb-registry.json',
  '.super-tutor/learning/paths.json',
  '.super-tutor/learning/progress.json',
  '.super-tutor/learning/ledger.json',
  '.super-tutor/learning/practice-sm2.json',
  '.super-tutor/learning/flashcards.json',
  '.super-tutor/surfaces/reading.json',
  '.super-tutor/surfaces/books.json',
  '.super-tutor/surfaces/notebooks.json',
  '.super-tutor/surfaces/questions.json',
  '.super-tutor/surfaces/solve.json',
  '.super-tutor/surfaces/journal.json',
  '.super-tutor/surfaces/research.json',
  '.super-tutor/platform/calendar.json',
  '.super-tutor/platform/tasks.json',
  '.super-tutor/platform/collaboration.json',
  '.super-tutor/platform/modules.json',
  '.super-tutor/platform/cli-apps.json',
];

const RESTORE_JOURNAL = '.super-tutor/platform/pending-restore.json';

function isPluginStoragePath(path: string): boolean {
  return path.startsWith('.super-tutor/') && path !== RESTORE_JOURNAL
    && !/[\\:]/u.test(path) && [...path].every(char => char.charCodeAt(0) >= 32 && char.charCodeAt(0) !== 127)
    && path.split('/').every(part => part !== '' && part !== '.' && part !== '..' && part.trim() === part);
}

type BackupFileAdapter = MemoryFileAdapter & Partial<Pick<VaultFileAdapter,
  'verifyManagedPath' | 'ensureManagedFolder' | 'listManagedFolder' | 'readManagedFile' | 'writeManagedFile' | 'removeManagedFile'
>>;

export interface ModuleStatusSummary {
  readonly id: string;
  readonly name: string;
  readonly enabled: boolean;
  readonly readinessStatus: 'ready' | 'disabled' | 'blocked' | 'unavailable';
  readonly readinessReason?: string;
  readonly requires: readonly string[];
}

/**
 * Phase 6.6 (External CLI Apps & URI invocation), 6.7 (Module Management),
 * 6.8 (Backup Snapshots, Restore Preview/Verification & Schema Migration),
 * and 6.9 (Security Redaction & Doctor Diagnostics).
 */
export class PlatformOperationsService {
  private readonly root: string;
  private readonly cliApps = new Map<string, ExternalCliAppRecord>();
  private readonly uriHandlers = new Map<string, (params: Readonly<Record<string, string>>) => void>();
  private schemaVersion = CURRENT_SCHEMA_VERSION;
  private restoring = false;

  constructor(
    private readonly adapter: BackupFileAdapter,
    private readonly moduleRegistry: ModuleRegistry,
    private readonly providerHealthTracker?: ProviderHealthTracker,
    root: string = DEFAULT_PLATFORM_ROOT,
  ) {
    this.root = root.replace(/\/+$/, '');
  }

  async load(): Promise<void> {
    await this.recoverPendingRestore();
    const cliPath = `${this.root}/cli-apps.json`;
    if (await this.adapter.exists(cliPath)) {
      try {
        const parsed = JSON.parse(await this.adapter.read(cliPath)) as { apps?: ExternalCliAppRecord[] };
        this.cliApps.clear();
        for (const app of parsed.apps ?? []) this.cliApps.set(app.id, app);
      } catch {
        // Keep clean state
      }
    }

    const modPath = `${this.root}/modules.json`;
    if (await this.adapter.exists(modPath)) {
      try {
        const parsed = JSON.parse(await this.adapter.read(modPath)) as {
          disabledIds?: string[];
          schemaVersion?: number;
        };
        if (typeof parsed.schemaVersion === 'number') this.schemaVersion = parsed.schemaVersion;
        const disabled = new Set(parsed.disabledIds ?? []);
        for (const { id } of this.moduleRegistry.listStatuses()) {
          this.moduleRegistry.setEnabled(id, !disabled.has(id));
        }
      } catch {
        // Keep clean state
      }
    }
  }

  // ── 6.6 External CLI Apps & Obsidian URI Invocation ────────────────────────

  async registerCliApp(app: ExternalCliAppRecord): Promise<ExternalCliAppRecord> {
    const cleanId = app.id.trim();
    if (!cleanId) throw new Error('CLI app ID cannot be empty.');
    this.cliApps.set(cleanId, { ...app, id: cleanId });
    await this.writeJson(`${this.root}/cli-apps.json`, { version: 1, apps: [...this.cliApps.values()] });
    return this.cliApps.get(cleanId)!;
  }

  listCliApps(): ExternalCliAppRecord[] {
    return [...this.cliApps.values()];
  }

  registerUriHandler(action: string, handler: (params: Readonly<Record<string, string>>) => void): void {
    this.uriHandlers.set(action.trim().toLowerCase(), handler);
  }

  dispatchUriAction(params: Readonly<Record<string, string>>): { readonly handled: boolean; readonly error?: string } {
    const action = (params.action ?? '').trim().toLowerCase();
    const handler = this.uriHandlers.get(action);
    if (!handler) {
      return { handled: false, error: `Unknown or unauthorized URI action "${action}".` };
    }
    handler(params);
    return { handled: true };
  }

  // ── 6.7 Module Management ──────────────────────────────────────────────────

  listModules(): ModuleStatusSummary[] {
    return this.moduleRegistry.listStatuses().map(s => ({
      id: s.id,
      name: s.name,
      enabled: s.enabled,
      readinessStatus: s.readiness.status,
      ...(s.readiness.status === 'unavailable' ? { readinessReason: s.readiness.reason } : {}),
      requires: s.requires,
    }));
  }

  async setModuleEnabled(moduleId: string, enabled: boolean): Promise<ModuleStatusSummary[]> {
    this.moduleRegistry.setEnabled(moduleId, enabled);
    const disabledIds = this.moduleRegistry.listStatuses()
      .filter(s => !s.enabled)
      .map(s => s.id);
    await this.writeJson(`${this.root}/modules.json`, {
      schemaVersion: this.schemaVersion,
      disabledIds,
    });
    return this.listModules();
  }

  // ── 6.8 Backup Snapshots, Restore Preview & Integrity Verification ─────────

  /**
   * Recursively discovers all Super Tutor plugin storage files under `.super-tutor/`.
   * Never enumerates personal Obsidian Vault notes outside `.super-tutor/`.
   */
  async collectAllPluginStoragePaths(root = '.super-tutor'): Promise<string[]> {
    const cleanRoot = root.replace(/\/+$/, '');
    if (cleanRoot !== '.super-tutor' && !isPluginStoragePath(cleanRoot)) {
      throw new Error('Refused enumerating paths outside .super-tutor/.');
    }
    const results = new Set<string>();
    const list = this.adapter.listManagedFolder?.bind(this.adapter) ?? this.adapter.list?.bind(this.adapter);
    if (!list) throw new Error('This Vault adapter cannot enumerate a complete backup.');
    const walk = async (dir: string): Promise<void> => {
      const listed = await list(dir);
      const isChild = (item: string) => isPluginStoragePath(item)
        && item.slice(0, item.lastIndexOf('/')) === dir;
      for (const file of listed.files.filter(isChild)) results.add(file);
      for (const sub of listed.folders.filter(isChild)) await walk(sub);
    };
    if (this.adapter.verifyManagedPath) {
      if (await this.adapter.verifyManagedPath(cleanRoot, { expectedType: 'folder', allowMissing: true })) await walk(cleanRoot);
    } else {
      await walk(cleanRoot);
      // Adapter implementations that report only files still expose the established stores.
      for (const path of DEFAULT_CANONICAL_BACKUP_PATHS) {
        if (path.startsWith(`${cleanRoot}/`) && await this.adapter.exists(path)) results.add(path);
      }
    }
    return [...results].sort();
  }

  async createBackupSnapshot(storagePaths?: readonly string[]): Promise<BackupSnapshotManifest> {
    const candidatePaths = storagePaths && storagePaths.length > 0
      ? storagePaths
      : await this.collectAllPluginStoragePaths('.super-tutor');
    const files: Record<string, string> = {};
    let totalBytes = 0;

    for (const p of new Set(candidatePaths)) {
      if (!isPluginStoragePath(p)) throw new Error('Backup refused path outside .super-tutor/ plugin storage.');
      const rawContent = await this.readBackupFile(p);
      if (rawContent === undefined) continue;
      // Exclude credentials/secrets from all backup snapshots (closes G-13)
      const sanitizedContent = sanitizeBackupFile(p, rawContent);
      files[p] = sanitizedContent;
      totalBytes += new TextEncoder().encode(sanitizedContent).length;
    }

    const sortedKeys = Object.keys(files).sort();
    const canonicalPayload = JSON.stringify(sortedKeys.map(k => [k, files[k]]));
    const checksumHex = await computeContentDigestHex(canonicalPayload);

    return {
      backupId: `bkp_${Date.now()}`,
      schemaVersion: this.schemaVersion,
      createdAt: new Date().toISOString(),
      fileCount: sortedKeys.length,
      totalBytes,
      checksumHex,
      files,
    };
  }

  async previewRestore(manifest: BackupSnapshotManifest): Promise<RestorePreviewReport> {
    return (await this.planRestore(manifest)).preview;
  }

  private async planRestore(manifest: BackupSnapshotManifest): Promise<{
    preview: RestorePreviewReport;
    writes: ReadonlyArray<readonly [string, string]>;
  }> {
    const integrityErrors: string[] = [];
    const filesToCreate: string[] = [];
    const filesToOverwrite: string[] = [];
    const credentialsRequiringReauthorization: { path: string; field: string }[] = [];
    const writes: [string, string][] = [];
    const validFiles = manifest?.files && typeof manifest.files === 'object' && !Array.isArray(manifest.files);
    const entries = validFiles ? Object.entries(manifest.files).sort(([a], [b]) => a < b ? -1 : Number(a > b)) : [];
    const checksumValid = Boolean(validFiles) && await computeContentDigestHex(JSON.stringify(entries)) === manifest.checksumHex;
    if (!checksumValid) integrityErrors.push('Backup SHA-256 checksum mismatch.');
    if (!Number.isInteger(manifest?.schemaVersion) || manifest.schemaVersion < 1 || manifest.schemaVersion > CURRENT_SCHEMA_VERSION) {
      integrityErrors.push('Backup schema version is unsupported.');
    }
    const contentIsText = entries.every(([, content]) => typeof content === 'string');
    if (!contentIsText || entries.length !== manifest?.fileCount
      || entries.reduce((sum, [, content]) => sum + (typeof content === 'string' ? new TextEncoder().encode(content).length : 0), 0) !== manifest?.totalBytes) {
      integrityErrors.push('Backup file count or byte count is invalid.');
    }
    if (entries.some(([path]) => !isPluginStoragePath(path))) {
      integrityErrors.push('Backup contains a noncanonical or out-of-scope path.');
    }
    if (!integrityErrors.length) {
      for (const [path, content] of entries) {
        const current = await this.readBackupFile(path);
        const exists = current !== undefined;
        const restored = resolveBackupFile(path, content, current);
        for (const field of restored.missing) credentialsRequiringReauthorization.push({ path, field });
        if (restored.content === undefined) continue;
        (exists ? filesToOverwrite : filesToCreate).push(path);
        writes.push([path, restored.content]);
      }
    }
    return {
      preview: {
        backupId: manifest?.backupId ?? '',
        schemaVersion: manifest?.schemaVersion ?? 0,
        checksumValid, filesToCreate, filesToOverwrite, integrityErrors, credentialsRequiringReauthorization,
      },
      writes,
    };
  }

  async applyRestore(
    manifest: BackupSnapshotManifest,
    auth: { readonly authorized: boolean },
  ): Promise<RestoreResult> {
    if (!auth.authorized) throw new Error('Explicit user authorization is required before applying a backup restore.');
    if (this.restoring) throw new Error('A restore is already in progress.');
    this.restoring = true;
    try {
      await this.recoverPendingRestore();
      const { preview } = await this.planRestore(manifest);
      if (preview.integrityErrors.length) throw new Error(`Restore aborted: ${preview.integrityErrors.join('; ')}`);
      // Persist only scrubbed input. Recovery resolves live credentials again for each file.
      const files = Object.fromEntries(Object.entries(manifest.files).map(([path, content]) => [path, sanitizeBackupFile(path, content)]));
      const entries = Object.keys(files).sort().map(path => [path, files[path]]);
      const journal = {
        backupId: `bkp_${Date.now()}`,
        schemaVersion: CURRENT_SCHEMA_VERSION,
        createdAt: new Date().toISOString(),
        fileCount: entries.length,
        files,
        totalBytes: entries.reduce((sum, [, content]) => sum + new TextEncoder().encode(content).length, 0),
        checksumHex: await computeContentDigestHex(JSON.stringify(entries)),
      };
      if (!this.adapter.removeManagedFile && !this.adapter.remove) {
        throw new Error('This Vault adapter does not support safe restore completion.');
      }
      await this.writeBackupFile(RESTORE_JOURNAL, JSON.stringify(journal));
      return await this.recoverPendingRestore();
    } finally {
      this.restoring = false;
    }
  }

  async recoverPendingRestore(): Promise<RestoreResult> {
    if (!(await this.adapter.exists(RESTORE_JOURNAL))) {
      return { restoredCount: 0, credentialsRequiringReauthorization: [] };
    }
    const pending = await this.readBackupFile(RESTORE_JOURNAL);
    if (pending === undefined) return { restoredCount: 0, credentialsRequiringReauthorization: [] };
    const manifest = JSON.parse(pending) as BackupSnapshotManifest;
    const { preview, writes } = await this.planRestore(manifest);
    if (preview.integrityErrors.length) throw new Error(`Pending restore aborted: ${preview.integrityErrors.join('; ')}`);
    for (const [path, content] of writes) await this.writeBackupFile(path, content);
    if (this.adapter.removeManagedFile) await this.adapter.removeManagedFile(RESTORE_JOURNAL);
    else await this.adapter.remove!(RESTORE_JOURNAL);
    return {
      restoredCount: writes.length,
      credentialsRequiringReauthorization: preview.credentialsRequiringReauthorization,
    };
  }

  private async readBackupFile(path: string): Promise<string | undefined> {
    const exists = this.adapter.verifyManagedPath
      ? await this.adapter.verifyManagedPath(path, { expectedType: 'file', allowMissing: true })
      : await this.adapter.exists(path);
    if (!exists) return undefined;
    return this.adapter.readManagedFile?.(path) ?? this.adapter.read(path);
  }

  private async writeBackupFile(path: string, content: string): Promise<void> {
    if (this.adapter.writeManagedFile) {
      await this.adapter.ensureManagedFolder!(path.slice(0, path.lastIndexOf('/')));
      await this.adapter.writeManagedFile(path, content);
    } else {
      await this.ensureParentDirs(path);
      await this.adapter.write(path, content);
    }
  }

  // ── 6.9 Security & Doctor Diagnostics ──────────────────────────────────────

  runDoctor(options: {
    readonly vaultWriteEnabled?: boolean;
    readonly configuredSidecarCount?: number;
  } = {}): DoctorReport {
    const checks: DoctorCheckItem[] = [];

    // 1. Module DAG validation
    try {
      const order = this.moduleRegistry.validateDependencyGraph();
      checks.push({
        id: 'modules-dag',
        category: 'modules',
        status: 'pass',
        message: `Module dependency graph valid (${order.length} modules registered).`,
      });
    } catch (error) {
      checks.push({
        id: 'modules-dag',
        category: 'modules',
        status: 'fail',
        message: error instanceof Error ? error.message : String(error),
      });
    }

    // 2. Registered AI providers
    const providers = ProviderRegistry.getRegisteredProviderIds();
    checks.push({
      id: 'providers-registered',
      category: 'providers',
      status: providers.length > 0 ? 'pass' : 'warn',
      message: `${providers.length} AI provider(s) registered: ${providers.join(', ') || 'none'}.`,
    });

    // 3. Provider health cooldowns
    if (this.providerHealthTracker) {
      const cooledDown = providers.filter(
        providerId => !this.providerHealthTracker!.isAvailable({ providerId, modelId: '*' }),
      );
      checks.push({
        id: 'providers-health',
        category: 'providers',
        status: cooledDown.length === 0 ? 'pass' : 'warn',
        message: cooledDown.length === 0
          ? 'No providers currently in failure cooldown.'
          : `Providers in cooldown: ${cooledDown.join(', ')}.`,
      });
    }

    // 4. Security posture (Vault read-only default)
    checks.push({
      id: 'security-vault-scope',
      category: 'security',
      status: options.vaultWriteEnabled ? 'warn' : 'pass',
      message: options.vaultWriteEnabled
        ? 'Obsidian Vault knowledge scope currently allows authorized writes.'
        : 'Obsidian Vault knowledge scope is read-only by default.',
    });

    // 5. Optional sidecars
    const sidecars = options.configuredSidecarCount ?? 0;
    checks.push({
      id: 'sidecars-optional',
      category: 'sidecars',
      status: 'pass',
      message: `${sidecars} optional sidecar/bridge endpoint(s) configured.`,
    });

    const hasFail = checks.some(c => c.status === 'fail');
    const hasWarn = checks.some(c => c.status === 'warn');
    return {
      generatedAt: new Date().toISOString(),
      overallStatus: hasFail ? 'unhealthy' : hasWarn ? 'degraded' : 'healthy',
      checks,
    };
  }

  private async writeJson(path: string, data: unknown): Promise<void> {
    await this.ensureParentDirs(path);
    await this.adapter.write(path, JSON.stringify(data, null, 2));
  }

  private async ensureParentDirs(filePath: string): Promise<void> {
    if (!this.adapter.mkdir) return;
    const parts = filePath.split('/');
    parts.pop();
    let cur = '';
    for (const p of parts) {
      cur = cur ? `${cur}/${p}` : p;
      if (!(await this.adapter.exists(cur))) await this.adapter.mkdir(cur);
    }
  }
}
