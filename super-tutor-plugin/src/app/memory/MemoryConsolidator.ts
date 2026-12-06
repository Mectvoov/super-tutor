import {
  type AutoConsolidatedL3Slot,
  type ConsolidationMode,
  type ConsolidationProgressEvent,
  type ConsolidationRunRecord,
  type ConsolidationRunStats,
  createMemoryAnchorId,
  L3_MEMORY_SLOTS,
  type L3MemorySlot,
  MEMORY_SURFACES,
  type MemoryExportBundle,
  type MemoryFactEntry,
  type MemoryProvenanceEdge,
  type MemoryProvenanceGraph,
  type MemoryProvenanceNode,
  type MemorySurface,
  normalizeMemoryText,
  parseMemoryDocument,
  serializeMemoryDocument,
} from '@/core/memory/MemoryDocument';

import type { LearnerMemoryStore } from './LearnerMemoryStore';
import type { MemoryFileAdapter, MemoryTraceStore } from './MemoryTraceStore';

export type {
  ConsolidationMode,
  ConsolidationProgressEvent,
  ConsolidationRunRecord,
  ConsolidationRunStats,
  MemoryExportBundle,
  MemoryProvenanceEdge,
  MemoryProvenanceGraph,
  MemoryProvenanceNode,
};

interface CheckpointSnapshot {
  readonly checkpointId: string;
  readonly createdAt: string;
  readonly files: Readonly<Record<string, string | null>>;
}

const AUTO_L3_SLOTS: readonly AutoConsolidatedL3Slot[] = ['recent', 'profile', 'scope'];
const DEFAULT_MEMORY_ROOT = '.super-tutor/memory';

export type MemorySynthesizer = (input: {
  readonly systemPrompt: string;
  readonly userPrompt: string;
  readonly signal?: AbortSignal;
}) => Promise<string>;

/**
 * Manual L1->L2->L3 Memory Consolidation Engine with RunManager progress/cancellation,
 * atomic undo checkpoints, provenance graph projection, optional AI L3 profile synthesis,
 * and import/export/delete controls.
 *
 * Strictly preserves `L3/preferences.md` isolation across all automatic consolidation modes.
 */
export class MemoryConsolidator {
  private readonly root: string;
  private readonly runs = new Map<string, ConsolidationRunRecord>();
  private readonly activeControllers = new Map<string, AbortController>();
  private runSeq = 0;

  constructor(
    private readonly adapter: MemoryFileAdapter,
    private readonly traceStore: MemoryTraceStore,
    private readonly memoryStore: LearnerMemoryStore,
    root: string = DEFAULT_MEMORY_ROOT,
    private readonly synthesizer?: MemorySynthesizer,
  ) {
    this.root = root.replace(/\/+$/, '');
  }

  listRuns(): ConsolidationRunRecord[] {
    return [...this.runs.values()].sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  }

  getRun(runId: string): ConsolidationRunRecord | undefined {
    return this.runs.get(runId);
  }

  cancelRun(runId: string): boolean {
    const controller = this.activeControllers.get(runId);
    if (!controller) return false;
    controller.abort(new Error('Consolidation cancelled by user.'));
    return true;
  }

  async startRun(
    mode: ConsolidationMode,
    options: {
      readonly surfaces?: readonly MemorySurface[];
      readonly signal?: AbortSignal;
      readonly onProgress?: (event: ConsolidationProgressEvent) => void;
    } = {},
  ): Promise<ConsolidationRunRecord> {
    this.runSeq += 1;
    const runId = `run_${Date.now()}_${this.runSeq}`;
    const controller = new AbortController();
    this.activeControllers.set(runId, controller);

    const onExternalAbort = (): void => {
      controller.abort(options.signal?.reason ?? new Error('Consolidation cancelled.'));
    };
    if (options.signal) {
      if (options.signal.aborted) {
        onExternalAbort();
      } else {
        options.signal.addEventListener('abort', onExternalAbort, { once: true });
      }
    }

    const startedAt = new Date().toISOString();
    const surfaces = options.surfaces ?? MEMORY_SURFACES;
    let stats: ConsolidationRunStats = {
      surfacesProcessed: 0,
      entriesAdded: 0,
      entriesUpdated: 0,
      entriesRemoved: 0,
    };

    const emit = (progress: number, stage: string, checkpointId?: string): void => {
      const current = this.runs.get(runId);
      const record: ConsolidationRunRecord = {
        runId,
        mode,
        status: 'running',
        progress,
        stage,
        startedAt,
        checkpointId: checkpointId ?? current?.checkpointId,
        stats,
      };
      this.runs.set(runId, record);
      options.onProgress?.({ runId, mode, progress, stage });
    };

    try {
      emit(5, 'Creating undo checkpoint');
      const checkpointId = await this.createCheckpoint(surfaces);
      emit(15, `Running ${mode} consolidation`, checkpointId);

      if (controller.signal.aborted) {
        return this.finishCancelled(runId, mode, startedAt, checkpointId, stats);
      }

      if (mode === 'update') {
        stats = await this.runUpdate(runId, surfaces, controller.signal, (p, s) => emit(p, s, checkpointId));
      } else if (mode === 'audit') {
        stats = await this.runAudit(runId, surfaces, controller.signal, (p, s) => emit(p, s, checkpointId));
      } else if (mode === 'dedup') {
        stats = await this.runDedup(runId, surfaces, controller.signal, (p, s) => emit(p, s, checkpointId));
      } else {
        stats = await this.runMerge(runId, surfaces, controller.signal, (p, s) => emit(p, s, checkpointId));
      }

      if (controller.signal.aborted) {
        return this.finishCancelled(runId, mode, startedAt, checkpointId, stats);
      }

      const completed: ConsolidationRunRecord = {
        runId,
        mode,
        status: 'completed',
        progress: 100,
        stage: 'Completed',
        startedAt,
        completedAt: new Date().toISOString(),
        checkpointId,
        stats,
      };
      this.runs.set(runId, completed);
      options.onProgress?.({ runId, mode, progress: 100, stage: 'Completed' });
      return completed;
    } catch (error) {
      const checkpointId = this.runs.get(runId)?.checkpointId;
      if (controller.signal.aborted) {
        return this.finishCancelled(runId, mode, startedAt, checkpointId, stats);
      }
      const failed: ConsolidationRunRecord = {
        runId,
        mode,
        status: 'failed',
        progress: 100,
        stage: 'Failed',
        startedAt,
        completedAt: new Date().toISOString(),
        checkpointId,
        stats,
        errorMessage: error instanceof Error ? error.message : String(error),
      };
      this.runs.set(runId, failed);
      return failed;
    } finally {
      this.activeControllers.delete(runId);
      options.signal?.removeEventListener('abort', onExternalAbort);
    }
  }

  async undoRun(runId: string): Promise<boolean> {
    const record = this.runs.get(runId);
    if (!record?.checkpointId) return false;
    return this.restoreCheckpoint(record.checkpointId);
  }

  async restoreCheckpoint(checkpointId: string): Promise<boolean> {
    const path = `${this.root}/checkpoints/${checkpointId}.json`;
    if (!(await this.adapter.exists(path))) return false;
    const snapshot = JSON.parse(await this.adapter.read(path)) as CheckpointSnapshot;
    for (const [filePath, content] of Object.entries(snapshot.files)) {
      if (content === null) {
        if (this.adapter.remove && (await this.adapter.exists(filePath))) {
          await this.adapter.remove(filePath);
        }
      } else {
        await this.ensureParentDirs(filePath);
        await this.adapter.write(filePath, content);
      }
    }
    return true;
  }

  /**
   * Builds a concentric L1 -> L2 -> L3 provenance graph (omitting L3/preferences.md).
   */
  async buildProvenanceGraph(): Promise<MemoryProvenanceGraph> {
    const nodeMap = new Map<string, MemoryProvenanceNode>();
    const edgeSet = new Set<string>();
    const edges: MemoryProvenanceEdge[] = [];

    const addNode = (node: MemoryProvenanceNode): void => {
      if (!nodeMap.has(node.id)) nodeMap.set(node.id, node);
    };
    const addEdge = (from: string, to: string): void => {
      const key = `${from}->${to}`;
      if (edgeSet.has(key)) return;
      edgeSet.add(key);
      edges.push({ from, to });
    };

    const l2BySurface = new Map<MemorySurface, MemoryFactEntry[]>();

    for (const surface of MEMORY_SURFACES) {
      const doc = await this.memoryStore.readL2(surface);
      l2BySurface.set(surface, [...doc.entries]);
      for (const entry of doc.entries) {
        const l2NodeId = `L2:${entry.id}`;
        addNode({
          id: l2NodeId,
          layer: 'L2',
          label: entry.text,
          group: surface,
        });
        for (const ref of entry.refs) {
          const l1NodeId = `L1:${ref}`;
          addNode({
            id: l1NodeId,
            layer: 'L1',
            label: ref,
            group: surface,
          });
          addEdge(l1NodeId, l2NodeId);
        }
      }
    }

    for (const slot of AUTO_L3_SLOTS) {
      const doc = await this.memoryStore.readL3(slot);
      for (const entry of doc.entries) {
        const l3NodeId = `L3:${entry.id}`;
        addNode({
          id: l3NodeId,
          layer: 'L3',
          label: entry.text,
          group: slot,
        });
        for (const ref of entry.refs) {
          const surfaceEntries = l2BySurface.get(ref as MemorySurface);
          if (surfaceEntries && surfaceEntries.length > 0) {
            for (const l2Entry of surfaceEntries) {
              addEdge(`L2:${l2Entry.id}`, l3NodeId);
            }
          } else {
            const l1Fallback = `L1:${ref}`;
            addNode({ id: l1Fallback, layer: 'L1', label: ref, group: ref });
            addEdge(l1Fallback, l3NodeId);
          }
        }
      }
    }

    return {
      nodes: [...nodeMap.values()],
      edges,
    };
  }

  async exportMemoryBundle(): Promise<MemoryExportBundle> {
    const l2: Record<string, string> = {};
    const l3: Record<string, string> = {};

    for (const surface of MEMORY_SURFACES) {
      const doc = await this.memoryStore.readL2(surface);
      if (doc.entries.length > 0) {
        l2[surface] = serializeMemoryDocument(doc);
      }
    }
    for (const slot of L3_MEMORY_SLOTS) {
      const doc = await this.memoryStore.readL3(slot);
      if (doc.entries.length > 0) {
        l3[slot] = serializeMemoryDocument(doc);
      }
    }

    return {
      version: 1,
      exportedAt: new Date().toISOString(),
      l2,
      l3,
    };
  }

  async importMemoryBundle(
    bundle: MemoryExportBundle,
    mode: 'merge' | 'replace' = 'merge',
  ): Promise<{ checkpointId: string; importedL2: number; importedL3: number }> {
    const checkpointId = await this.createCheckpoint(MEMORY_SURFACES, true);
    let importedL2 = 0;
    let importedL3 = 0;

    if (mode === 'replace') {
      for (const surface of MEMORY_SURFACES) {
        await this.memoryStore.deleteSlotOrSurface('L2', surface);
      }
      for (const slot of L3_MEMORY_SLOTS) {
        await this.memoryStore.deleteSlotOrSurface('L3', slot);
      }
    }

    for (const [surface, markdown] of Object.entries(bundle.l2 ?? {})) {
      if (!(MEMORY_SURFACES as readonly string[]).includes(surface)) continue;
      const incoming = parseMemoryDocument(markdown);
      const existing = mode === 'merge' ? await this.memoryStore.readL2(surface as MemorySurface) : { entries: [] };
      const merged = this.deduplicateEntries([...existing.entries, ...incoming.entries]);
      await this.memoryStore.writeL2(surface as MemorySurface, {
        title: incoming.title ?? `L2 Memory (${surface})`,
        entries: merged.entries,
      });
      importedL2 += incoming.entries.length;
    }

    for (const [slot, markdown] of Object.entries(bundle.l3 ?? {})) {
      if (!(L3_MEMORY_SLOTS as readonly string[]).includes(slot)) continue;
      const incoming = parseMemoryDocument(markdown);
      const existing = mode === 'merge' ? await this.memoryStore.readL3(slot as L3MemorySlot) : { entries: [] };
      const merged = this.deduplicateEntries([...existing.entries, ...incoming.entries]);
      await this.memoryStore.writeL3Manual(slot as L3MemorySlot, {
        title: incoming.title ?? `L3 ${slot}`,
        entries: merged.entries,
      });
      importedL3 += incoming.entries.length;
    }

    return { checkpointId, importedL2, importedL3 };
  }

  async deleteMemoryWithCheckpoint(
    target: { readonly layer: 'L2' | 'L3'; readonly slotOrSurface: string } | 'all',
  ): Promise<string> {
    const checkpointId = await this.createCheckpoint(MEMORY_SURFACES, true);
    if (target === 'all') {
      for (const surface of MEMORY_SURFACES) {
        await this.memoryStore.deleteSlotOrSurface('L2', surface);
      }
      for (const slot of L3_MEMORY_SLOTS) {
        await this.memoryStore.deleteSlotOrSurface('L3', slot);
      }
    } else {
      await this.memoryStore.deleteSlotOrSurface(target.layer, target.slotOrSurface);
    }
    return checkpointId;
  }

  private async runUpdate(
    runId: string,
    surfaces: readonly MemorySurface[],
    signal: AbortSignal,
    emit: (progress: number, stage: string) => void,
  ): Promise<ConsolidationRunStats> {
    let entriesAdded = 0;
    let surfacesProcessed = 0;
    const recentEntries: MemoryFactEntry[] = [];
    const scopeEntries: MemoryFactEntry[] = [];

    for (let i = 0; i < surfaces.length; i += 1) {
      if (signal.aborted) break;
      const surface = surfaces[i];
      emit(20 + Math.floor((i / Math.max(1, surfaces.length)) * 55), `Consolidating L2 (${surface})`);

      const traces = await this.traceStore.readTraces({ surface, limit: 100 });
      const snapshots = await this.traceStore.readSnapshot(surface);
      if (traces.length === 0 && snapshots.length === 0) continue;

      const existing = await this.memoryStore.readL2(surface);
      const seenNorm = new Set(existing.entries.map(e => normalizeMemoryText(e.text)));
      const nextEntries: MemoryFactEntry[] = [...existing.entries];

      for (const trace of traces) {
        if (!trace.summary) continue;
        const norm = normalizeMemoryText(trace.summary);
        if (seenNorm.has(norm)) continue;
        seenNorm.add(norm);
        const entry: MemoryFactEntry = {
          id: createMemoryAnchorId(),
          section: 'Recent Activity',
          text: trace.summary,
          refs: [`${surface}:${trace.entityId}`],
        };
        nextEntries.push(entry);
        entriesAdded += 1;
      }

      for (const snap of snapshots) {
        const text = `${snap.title}: ${snap.excerpt}`.trim();
        const norm = normalizeMemoryText(text);
        if (!text || seenNorm.has(norm)) continue;
        seenNorm.add(norm);
        const entry: MemoryFactEntry = {
          id: createMemoryAnchorId(),
          section: 'Workspace Scope',
          text,
          refs: [`${surface}:${snap.entityId}`],
        };
        nextEntries.push(entry);
        entriesAdded += 1;
      }

      await this.memoryStore.writeL2(surface, {
        title: existing.title ?? `L2 Memory (${surface})`,
        entries: nextEntries,
      }, runId);
      surfacesProcessed += 1;

      const latest = nextEntries.slice(-3);
      for (const item of latest) {
        recentEntries.push({
          id: createMemoryAnchorId(),
          section: 'Recent Focus',
          text: item.text,
          refs: [surface],
        });
      }
      if (snapshots.length > 0) {
        scopeEntries.push({
          id: createMemoryAnchorId(),
          section: 'Active Surfaces',
          text: `Active ${surface} materials (${snapshots.length} items)`,
          refs: [surface],
        });
      }
    }

    if (!signal.aborted) {
      emit(85, 'Updating L3 cross-surface profile');
      if (recentEntries.length > 0) {
        const existingRecent = await this.memoryStore.readL3('recent');
        const deduped = this.deduplicateEntries([...existingRecent.entries, ...recentEntries]);
        await this.memoryStore.writeL3Auto('recent', {
          title: 'L3 recent',
          entries: deduped.entries,
        });
      }
      if (scopeEntries.length > 0) {
        const existingScope = await this.memoryStore.readL3('scope');
        const deduped = this.deduplicateEntries([...existingScope.entries, ...scopeEntries]);
        await this.memoryStore.writeL3Auto('scope', {
          title: 'L3 scope',
          entries: deduped.entries,
        });
      }
      // AI-based L3 learner profile synthesis (never touches preferences.md)
      if (this.synthesizer && recentEntries.length > 0) {
        try {
          const surfaceRefs = [...new Set(recentEntries.flatMap(e => e.refs))];
          const rawProfile = await this.synthesizer({
            systemPrompt: 'Synthesize 1-3 concise learner profile bullet statements from cross-surface activity. Output plain lines starting with "- ". Do not include preferences.',
            userPrompt: recentEntries.map(e => `[${e.refs.join(',')}] ${e.text}`).join('\n'),
            signal,
          });
          const profileLines = rawProfile
            .split('\n')
            .map(l => l.replace(/^[-*]\s*/, '').trim())
            .filter(l => l.length >= 8)
            .slice(0, 3);
          if (profileLines.length > 0) {
            const existingProfile = await this.memoryStore.readL3('profile');
            const newProfileEntries: MemoryFactEntry[] = profileLines.map(text => ({
              id: createMemoryAnchorId(),
              section: 'Learner Profile',
              text,
              refs: surfaceRefs.length > 0 ? surfaceRefs : ['chat'],
            }));
            const dedupedProfile = this.deduplicateEntries([...existingProfile.entries, ...newProfileEntries]);
            await this.memoryStore.writeL3Auto('profile', {
              title: 'L3 profile',
              entries: dedupedProfile.entries,
            });
            entriesAdded += newProfileEntries.length;
          }
        } catch {
          // Fail-open so deterministic L2/L3 updates still complete
        }
      }
    }

    return { surfacesProcessed, entriesAdded, entriesUpdated: 0, entriesRemoved: 0 };
  }

  private async runAudit(
    runId: string,
    surfaces: readonly MemorySurface[],
    signal: AbortSignal,
    emit: (progress: number, stage: string) => void,
  ): Promise<ConsolidationRunStats> {
    let entriesRemoved = 0;
    let surfacesProcessed = 0;

    for (let i = 0; i < surfaces.length; i += 1) {
      if (signal.aborted) break;
      const surface = surfaces[i];
      emit(20 + Math.floor((i / Math.max(1, surfaces.length)) * 65), `Auditing L2 (${surface})`);
      const doc = await this.memoryStore.readL2(surface);
      if (doc.entries.length === 0) continue;

      const valid = doc.entries.filter(entry => entry.text.trim().length > 0 && entry.refs.length > 0);
      const removed = doc.entries.length - valid.length;
      if (removed > 0) {
        await this.memoryStore.writeL2(surface, { title: doc.title, entries: valid }, runId);
        entriesRemoved += removed;
      }
      surfacesProcessed += 1;
    }

    return { surfacesProcessed, entriesAdded: 0, entriesUpdated: 0, entriesRemoved };
  }

  private async runDedup(
    runId: string,
    surfaces: readonly MemorySurface[],
    signal: AbortSignal,
    emit: (progress: number, stage: string) => void,
  ): Promise<ConsolidationRunStats> {
    let entriesRemoved = 0;
    let entriesUpdated = 0;
    let surfacesProcessed = 0;

    // Iterative up to 3 passes matching DeepTutor dedup semantics
    for (let pass = 1; pass <= 3; pass += 1) {
      if (signal.aborted) break;
      let passChanges = 0;
      emit(20 + pass * 20, `Deduplicating pass ${pass}/3`);

      for (const surface of surfaces) {
        const doc = await this.memoryStore.readL2(surface);
        if (doc.entries.length === 0) continue;
        const result = this.deduplicateEntries(doc.entries);
        if (result.removed > 0) {
          await this.memoryStore.writeL2(surface, { title: doc.title, entries: result.entries }, runId);
          entriesRemoved += result.removed;
          entriesUpdated += result.merged;
          passChanges += result.removed;
        }
        if (pass === 1) surfacesProcessed += 1;
      }

      for (const slot of AUTO_L3_SLOTS) {
        const doc = await this.memoryStore.readL3(slot);
        if (doc.entries.length === 0) continue;
        const result = this.deduplicateEntries(doc.entries);
        if (result.removed > 0) {
          await this.memoryStore.writeL3Auto(slot, { title: doc.title, entries: result.entries });
          entriesRemoved += result.removed;
          entriesUpdated += result.merged;
          passChanges += result.removed;
        }
      }

      if (passChanges === 0) break;
    }

    return { surfacesProcessed, entriesAdded: 0, entriesUpdated, entriesRemoved };
  }

  private async runMerge(
    runId: string,
    surfaces: readonly MemorySurface[],
    signal: AbortSignal,
    emit: (progress: number, stage: string) => void,
  ): Promise<ConsolidationRunStats> {
    let surfacesProcessed = 0;
    let entriesUpdated = 0;

    for (let i = 0; i < surfaces.length; i += 1) {
      if (signal.aborted) break;
      const surface = surfaces[i];
      emit(20 + Math.floor((i / Math.max(1, surfaces.length)) * 55), `Merging footnotes (${surface})`);
      const doc = await this.memoryStore.readL2(surface);
      if (doc.entries.length === 0) continue;
      await this.memoryStore.writeL2(surface, doc, runId);
      surfacesProcessed += 1;
      entriesUpdated += doc.entries.length;
    }

    for (const slot of AUTO_L3_SLOTS) {
      if (signal.aborted) break;
      const doc = await this.memoryStore.readL3(slot);
      if (doc.entries.length === 0) continue;
      await this.memoryStore.writeL3Auto(slot, doc);
    }

    return { surfacesProcessed, entriesAdded: 0, entriesUpdated, entriesRemoved: 0 };
  }

  private deduplicateEntries(entries: readonly MemoryFactEntry[]): {
    readonly entries: MemoryFactEntry[];
    readonly removed: number;
    readonly merged: number;
  } {
    const byNorm = new Map<string, MemoryFactEntry>();
    let removed = 0;
    let merged = 0;

    for (const entry of entries) {
      const key = normalizeMemoryText(entry.text);
      const existing = byNorm.get(key);
      if (!existing) {
        byNorm.set(key, {
          ...entry,
          refs: [...new Set(entry.refs)],
        });
      } else {
        const combinedRefs = [...new Set([...existing.refs, ...entry.refs])];
        byNorm.set(key, {
          ...existing,
          refs: combinedRefs,
        });
        removed += 1;
        merged += 1;
      }
    }

    return { entries: [...byNorm.values()], removed, merged };
  }

  private async createCheckpoint(
    surfaces: readonly MemorySurface[],
    includePreferences = false,
  ): Promise<string> {
    const checkpointId = `chk_${Date.now()}_${this.runSeq}`;
    const files: Record<string, string | null> = {};

    for (const surface of surfaces) {
      const mdPath = this.memoryStore.getL2Path(surface);
      const metaPath = this.memoryStore.getL2MetaPath(surface);
      files[mdPath] = (await this.adapter.exists(mdPath)) ? await this.adapter.read(mdPath) : null;
      files[metaPath] = (await this.adapter.exists(metaPath)) ? await this.adapter.read(metaPath) : null;
    }

    const slots: readonly L3MemorySlot[] = includePreferences ? L3_MEMORY_SLOTS : AUTO_L3_SLOTS;
    for (const slot of slots) {
      const path = this.memoryStore.getL3Path(slot);
      files[path] = (await this.adapter.exists(path)) ? await this.adapter.read(path) : null;
    }

    const checkpointPath = `${this.root}/checkpoints/${checkpointId}.json`;
    await this.ensureParentDirs(checkpointPath);
    const snapshot: CheckpointSnapshot = {
      checkpointId,
      createdAt: new Date().toISOString(),
      files,
    };
    await this.adapter.write(checkpointPath, JSON.stringify(snapshot, null, 2));
    return checkpointId;
  }

  private finishCancelled(
    runId: string,
    mode: ConsolidationMode,
    startedAt: string,
    checkpointId: string | undefined,
    stats: ConsolidationRunStats,
  ): ConsolidationRunRecord {
    const cancelled: ConsolidationRunRecord = {
      runId,
      mode,
      status: 'cancelled',
      progress: 100,
      stage: 'Cancelled',
      startedAt,
      completedAt: new Date().toISOString(),
      checkpointId,
      stats,
    };
    this.runs.set(runId, cancelled);
    return cancelled;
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
