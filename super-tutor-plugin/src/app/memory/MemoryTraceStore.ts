import {
  createMemoryAnchorId,
  type MemorySurface,
  type MemoryTraceEvent,
  type WorkspaceSnapshotDiff,
  type WorkspaceSnapshotEntry,
} from '@/core/memory/MemoryDocument';

export interface MemoryFileAdapter {
  exists(path: string): Promise<boolean>;
  read(path: string): Promise<string>;
  write(path: string, content: string): Promise<void>;
  mkdir?(path: string): Promise<void>;
  remove?(path: string): Promise<void>;
  list?(path: string): Promise<{ files: string[]; folders: string[] }>;
}

const DEFAULT_MEMORY_ROOT = '.super-tutor/memory';

function formatUtcDate(isoTs: string): string {
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(isoTs);
  return match ? match[1] : new Date().toISOString().slice(0, 10);
}

/**
 * L1 Raw Activity Trace (JSONL) and Live Workspace Snapshot Store.
 *
 * Persists:
 * - `.super-tutor/memory/L1/trace/<surface>/<YYYY-MM-DD>.jsonl`
 * - `.super-tutor/memory/L1/snapshots/<surface>.json`
 */
export class MemoryTraceStore {
  private readonly root: string;
  private readonly dateIndex = new Map<MemorySurface, Set<string>>();

  constructor(
    private readonly adapter: MemoryFileAdapter,
    root: string = DEFAULT_MEMORY_ROOT,
  ) {
    this.root = root.replace(/\/+$/, '');
  }

  getTracePath(surface: MemorySurface, dateStr: string): string {
    return `${this.root}/L1/trace/${surface}/${dateStr}.jsonl`;
  }

  getSnapshotPath(surface: MemorySurface): string {
    return `${this.root}/L1/snapshots/${surface}.json`;
  }

  async appendTrace(input: Omit<MemoryTraceEvent, 'id' | 'ts'> & {
    readonly id?: string;
    readonly ts?: string;
  }): Promise<MemoryTraceEvent> {
    const ts = input.ts ?? new Date().toISOString();
    const event: MemoryTraceEvent = {
      id: input.id ?? createMemoryAnchorId(),
      ts,
      surface: input.surface,
      kind: input.kind,
      entityId: input.entityId,
      summary: input.summary.trim(),
      ...(input.metadata ? { metadata: input.metadata } : {}),
    };

    const dateStr = formatUtcDate(ts);
    const tracePath = this.getTracePath(event.surface, dateStr);
    await this.ensureParentDirs(tracePath);

    let existing = '';
    if (await this.adapter.exists(tracePath)) {
      existing = await this.adapter.read(tracePath);
    }
    const line = `${JSON.stringify(event)}\n`;
    const next = existing.length > 0 && !existing.endsWith('\n')
      ? `${existing}\n${line}`
      : `${existing}${line}`;
    await this.adapter.write(tracePath, next);

    let knownDates = this.dateIndex.get(event.surface);
    if (!knownDates) {
      knownDates = new Set();
      this.dateIndex.set(event.surface, knownDates);
    }
    knownDates.add(dateStr);

    return event;
  }

  async readTraces(options: {
    readonly surface?: MemorySurface;
    readonly sinceIso?: string;
    readonly limit?: number;
  } = {}): Promise<MemoryTraceEvent[]> {
    const surfaces: readonly MemorySurface[] = options.surface
      ? [options.surface]
      : ['chat', 'notebook', 'quiz', 'kb', 'book', 'partner', 'cowriter', 'reading', 'vault'];

    const results: MemoryTraceEvent[] = [];
    for (const surface of surfaces) {
      const files = await this.listTraceFiles(surface);
      for (const filePath of files) {
        if (!(await this.adapter.exists(filePath))) continue;
        const content = await this.adapter.read(filePath);
        for (const line of content.split('\n')) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          try {
            const parsed = JSON.parse(trimmed) as MemoryTraceEvent;
            if (!parsed || typeof parsed.ts !== 'string' || typeof parsed.summary !== 'string') continue;
            if (options.sinceIso && parsed.ts < options.sinceIso) continue;
            results.push(parsed);
          } catch {
            // Skip malformed JSONL lines without crashing readers
          }
        }
      }
    }

    results.sort((a, b) => a.ts.localeCompare(b.ts));
    if (options.limit !== undefined && results.length > options.limit) {
      return results.slice(results.length - options.limit);
    }
    return results;
  }

  async readSnapshot(surface: MemorySurface): Promise<WorkspaceSnapshotEntry[]> {
    const path = this.getSnapshotPath(surface);
    if (!(await this.adapter.exists(path))) return [];
    try {
      const parsed = JSON.parse(await this.adapter.read(path)) as { entries?: WorkspaceSnapshotEntry[] };
      return Array.isArray(parsed.entries) ? parsed.entries : [];
    } catch {
      return [];
    }
  }

  async recordAndDiffSnapshot(
    surface: MemorySurface,
    currentEntries: readonly WorkspaceSnapshotEntry[],
  ): Promise<WorkspaceSnapshotDiff> {
    const previous = await this.readSnapshot(surface);
    const prevById = new Map(previous.map(e => [e.entityId, e]));
    const nextById = new Map(currentEntries.map(e => [e.entityId, e]));

    const added: WorkspaceSnapshotEntry[] = [];
    const updated: WorkspaceSnapshotEntry[] = [];
    const removedIds: string[] = [];

    for (const entry of currentEntries) {
      const prev = prevById.get(entry.entityId);
      if (!prev) {
        added.push(entry);
      } else if (prev.fingerprint !== entry.fingerprint) {
        updated.push(entry);
      }
    }

    for (const prev of previous) {
      if (!nextById.has(prev.entityId)) {
        removedIds.push(prev.entityId);
      }
    }

    const path = this.getSnapshotPath(surface);
    await this.ensureParentDirs(path);
    await this.adapter.write(path, JSON.stringify({
      surface,
      updatedAt: new Date().toISOString(),
      entries: currentEntries,
    }, null, 2));

    return { surface, added, updated, removedIds };
  }

  private async listTraceFiles(surface: MemorySurface): Promise<string[]> {
    const dir = `${this.root}/L1/trace/${surface}`;
    const files = new Set<string>();
    const knownDates = this.dateIndex.get(surface);
    if (knownDates) {
      for (const d of knownDates) {
        files.add(this.getTracePath(surface, d));
      }
    }
    if (this.adapter.list && (await this.adapter.exists(dir))) {
      try {
        const listed = await this.adapter.list(dir);
        for (const f of listed.files) {
          if (f.endsWith('.jsonl')) files.add(f);
        }
      } catch {
        // Fallback to in-memory date index
      }
    }
    return [...files].sort();
  }

  private async ensureParentDirs(filePath: string): Promise<void> {
    if (!this.adapter.mkdir) return;
    const parts = filePath.split('/');
    parts.pop();
    let current = '';
    for (const part of parts) {
      current = current ? `${current}/${part}` : part;
      if (!(await this.adapter.exists(current))) {
        await this.adapter.mkdir(current);
      }
    }
  }
}
