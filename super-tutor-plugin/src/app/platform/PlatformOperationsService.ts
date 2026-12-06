import type { MemoryFileAdapter } from '@/app/memory/MemoryTraceStore';
import { computeContentDigestHex } from '@/core/knowledge/ScopePolicy';
import type { ModuleRegistry } from '@/core/modules/ModuleRegistry';
import type {
  BackupSnapshotManifest,
  DoctorCheckItem,
  DoctorReport,
  ExternalCliAppRecord,
  RestorePreviewReport,
} from '@/core/platform/PlatformModels';
import type { ProviderHealthTracker } from '@/core/providers/ProviderHealthTracker';
import { ProviderRegistry } from '@/core/providers/ProviderRegistry';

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

const SECRET_PATTERNS: readonly RegExp[] = [
  /(sk-[a-zA-Z0-9_-]{12,})/g,
  /(Bearer\s+[a-zA-Z0-9._-]{12,})/gi,
  /((?:api[_-]?key|token|secret|password)\s*[:=]\s*["']?)([^\s"',;}{]{6,})/gi,
];

/** Redacts API keys, bearer tokens, and secret assignments from diagnostic text. */
export function redactCredentials(text: string): string {
  let out = text;
  out = out.replace(SECRET_PATTERNS[0], 'sk-[REDACTED]');
  out = out.replace(SECRET_PATTERNS[1], 'Bearer [REDACTED]');
  out = out.replace(SECRET_PATTERNS[2], '$1[REDACTED]');
  return out;
}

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

  constructor(
    private readonly adapter: MemoryFileAdapter,
    private readonly moduleRegistry: ModuleRegistry,
    private readonly providerHealthTracker?: ProviderHealthTracker,
    root: string = DEFAULT_PLATFORM_ROOT,
  ) {
    this.root = root.replace(/\/+$/, '');
  }

  async load(): Promise<void> {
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
        for (const id of parsed.disabledIds ?? []) {
          try {
            this.moduleRegistry.setEnabled(id, false);
          } catch {
            // Skip unknown IDs
          }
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
    const cleanRoot = root.replace(/\\/g, '/').replace(/\/+$/, '');
    if (cleanRoot !== '.super-tutor' && !cleanRoot.startsWith('.super-tutor/')) {
      throw new Error(`Refused enumerating paths outside .super-tutor/: "${cleanRoot}".`);
    }
    const results = new Set<string>(DEFAULT_CANONICAL_BACKUP_PATHS);
    if (!this.adapter.list) {
      return [...results].sort();
    }
    const walk = async (dir: string): Promise<void> => {
      try {
        const listed = await this.adapter.list!(dir);
        for (const f of listed.files) {
          const norm = f.replace(/\\/g, '/');
          if (norm.startsWith('.super-tutor/') && !norm.includes('..')) {
            results.add(norm);
          }
        }
        for (const sub of listed.folders) {
          const norm = sub.replace(/\\/g, '/');
          if (norm.startsWith('.super-tutor/') && !norm.includes('..')) {
            await walk(norm);
          }
        }
      } catch {
        // Ignore non-existent or non-listable directories
      }
    };
    await walk(cleanRoot);
    return [...results].sort();
  }

  async createBackupSnapshot(storagePaths?: readonly string[]): Promise<BackupSnapshotManifest> {
    const candidatePaths = storagePaths && storagePaths.length > 0
      ? storagePaths
      : await this.collectAllPluginStoragePaths('.super-tutor');
    const files: Record<string, string> = {};
    let totalBytes = 0;

    for (const rawPath of candidatePaths) {
      const p = rawPath.replace(/\\/g, '/').trim();
      if (!p.startsWith('.super-tutor/') || p.includes('..')) {
        throw new Error(`Backup refused path outside .super-tutor/ plugin storage: "${p}".`);
      }
      if (!(await this.adapter.exists(p))) continue;
      const rawContent = await this.adapter.read(p);
      // Exclude credentials/secrets from all backup snapshots (closes G-13)
      const sanitizedContent = redactCredentials(rawContent);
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
    const integrityErrors: string[] = [];
    const filesToCreate: string[] = [];
    const filesToOverwrite: string[] = [];

    const keys = Object.keys(manifest.files).sort();
    const canonicalPayload = JSON.stringify(keys.map(k => [k, manifest.files[k]]));
    const computed = await computeContentDigestHex(canonicalPayload);
    const checksumValid = computed === manifest.checksumHex;
    if (!checksumValid) {
      integrityErrors.push('Backup SHA-256 checksum mismatch (snapshot may be corrupted or tampered).');
    }
    if (manifest.schemaVersion > CURRENT_SCHEMA_VERSION) {
      integrityErrors.push(`Backup schema version ${manifest.schemaVersion} is newer than supported version ${CURRENT_SCHEMA_VERSION}.`);
    }

    for (const path of keys) {
      if (!path.startsWith('.super-tutor/') || path.includes('..')) {
        integrityErrors.push(`Refused non-plugin path "${path}" (personal Vault files are never overwritten).`);
        continue;
      }
      if (await this.adapter.exists(path)) filesToOverwrite.push(path);
      else filesToCreate.push(path);
    }

    return {
      backupId: manifest.backupId,
      schemaVersion: manifest.schemaVersion,
      checksumValid,
      filesToCreate,
      filesToOverwrite,
      integrityErrors,
    };
  }

  async applyRestore(
    manifest: BackupSnapshotManifest,
    auth: { readonly authorized: boolean },
  ): Promise<{ readonly restoredCount: number }> {
    if (!auth.authorized) {
      throw new Error('Explicit user authorization is required before applying a backup restore.');
    }
    const preview = await this.previewRestore(manifest);
    if (!preview.checksumValid || preview.integrityErrors.length > 0) {
      throw new Error(`Restore aborted: ${preview.integrityErrors.join('; ')}`);
    }

    let restoredCount = 0;
    for (const [path, content] of Object.entries(manifest.files)) {
      await this.ensureParentDirs(path);
      await this.adapter.write(path, content);
      restoredCount += 1;
    }
    return { restoredCount };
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
