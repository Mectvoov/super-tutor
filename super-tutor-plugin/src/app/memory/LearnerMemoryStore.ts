import {
  type AutoConsolidatedL3Slot,
  createMemoryAnchorId,
  L3_MEMORY_SLOTS,
  type L3MemorySlot,
  MEMORY_SURFACES,
  type MemoryDocument,
  type MemoryFactEntry,
  type MemorySearchHit,
  type MemorySurface,
  normalizeMemoryText,
  parseMemoryDocument,
  scoreMemoryQuery,
  serializeMemoryDocument,
} from '@/core/memory/MemoryDocument';

import type { MemoryFileAdapter, MemoryTraceStore } from './MemoryTraceStore';

export const MAX_MEMORY_READ_BYTES = 2 * 1024 * 1024; // 2 MiB DeepTutor cap
export const MAX_PREFERENCE_CHARS = 240;

export interface L2SurfaceMeta {
  readonly surface: MemorySurface;
  readonly updatedAt: string;
  readonly entryCount: number;
  readonly lastRunId?: string;
}

export interface ResolvedMemoryAnchor {
  readonly layer: 'L2' | 'L3';
  readonly slotOrSurface: string;
  readonly filePath: string;
  readonly entry: MemoryFactEntry;
}

export interface WritePreferenceResult {
  readonly status: 'written' | 'duplicate' | 'rejected';
  readonly entryId?: string;
  readonly message: string;
}

const DEFAULT_MEMORY_ROOT = '.super-tutor/memory';

function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

function assertContainedRelativeSegment(segment: string): void {
  if (!/^[a-z0-9_-]+$/i.test(segment) || segment.includes('..')) {
    throw new Error(`Invalid memory segment: ${segment}`);
  }
}

/**
 * L2 Per-Surface and L3 Cross-Surface Markdown Learner Memory Store.
 *
 * Strictly separated from conversation history (`.super-tutor/sessions/`).
 * - L2: `.super-tutor/memory/L2/<surface>.md` + `.meta.json`
 * - L3: `.super-tutor/memory/L3/{recent,profile,scope,preferences}.md`
 * - `preferences.md` is NEVER overwritten by automatic consolidation.
 */
export class LearnerMemoryStore {
  private readonly root: string;

  constructor(
    private readonly adapter: MemoryFileAdapter,
    private readonly traceStore?: MemoryTraceStore,
    root: string = DEFAULT_MEMORY_ROOT,
  ) {
    this.root = root.replace(/\/+$/, '');
  }

  getL2Path(surface: MemorySurface): string {
    assertContainedRelativeSegment(surface);
    return `${this.root}/L2/${surface}.md`;
  }

  getL2MetaPath(surface: MemorySurface): string {
    assertContainedRelativeSegment(surface);
    return `${this.root}/L2/${surface}.meta.json`;
  }

  getL3Path(slot: L3MemorySlot): string {
    assertContainedRelativeSegment(slot);
    return `${this.root}/L3/${slot}.md`;
  }

  async readL2(surface: MemorySurface): Promise<MemoryDocument> {
    const path = this.getL2Path(surface);
    if (!(await this.adapter.exists(path))) {
      return { title: `L2 Memory (${surface})`, entries: [] };
    }
    const raw = await this.readCapped(path);
    return parseMemoryDocument(raw);
  }

  async readL2Meta(surface: MemorySurface): Promise<L2SurfaceMeta | null> {
    const path = this.getL2MetaPath(surface);
    if (!(await this.adapter.exists(path))) return null;
    try {
      return JSON.parse(await this.adapter.read(path)) as L2SurfaceMeta;
    } catch {
      return null;
    }
  }

  async writeL2(surface: MemorySurface, doc: MemoryDocument, lastRunId?: string): Promise<void> {
    const mdPath = this.getL2Path(surface);
    const metaPath = this.getL2MetaPath(surface);
    await this.ensureParentDirs(mdPath);
    const content = serializeMemoryDocument({
      title: doc.title ?? `L2 Memory (${surface})`,
      entries: doc.entries,
    });
    await this.adapter.write(mdPath, content);
    const meta: L2SurfaceMeta = {
      surface,
      updatedAt: new Date().toISOString(),
      entryCount: doc.entries.length,
      ...(lastRunId ? { lastRunId } : {}),
    };
    await this.adapter.write(metaPath, JSON.stringify(meta, null, 2));
  }

  async readL3(slot: L3MemorySlot): Promise<MemoryDocument> {
    const path = this.getL3Path(slot);
    if (!(await this.adapter.exists(path))) {
      return { title: `L3 ${slot}`, entries: [] };
    }
    const raw = await this.readCapped(path);
    return parseMemoryDocument(raw);
  }

  /**
   * Writes an auto-consolidated L3 slot (`recent`, `profile`, `scope`).
   * `preferences` is strictly excluded by type and runtime guard.
   */
  async writeL3Auto(slot: AutoConsolidatedL3Slot, doc: MemoryDocument): Promise<void> {
    if ((slot as string) === 'preferences') {
      throw new Error('preferences.md is excluded from automatic consolidation.');
    }
    const path = this.getL3Path(slot);
    await this.ensureParentDirs(path);
    await this.adapter.write(path, serializeMemoryDocument({
      title: doc.title ?? `L3 ${slot}`,
      entries: doc.entries,
    }));
  }

  /** Direct manual user edit of an L3 slot (including `preferences`). */
  async writeL3Manual(slot: L3MemorySlot, doc: MemoryDocument): Promise<void> {
    const path = this.getL3Path(slot);
    await this.ensureParentDirs(path);
    await this.adapter.write(path, serializeMemoryDocument({
      title: doc.title ?? `L3 ${slot}`,
      entries: doc.entries,
    }));
  }

  /**
   * DeepTutor `write_memory` semantics:
   * - Writes ONLY to `L3/preferences.md`.
   * - Enforces <=240 chars and exact normalized deduplication.
   * - Emits L1 `chat:preference_stated` trace event.
   */
  async writePreference(
    text: string,
    options: { readonly section?: string; readonly ref?: string } = {},
  ): Promise<WritePreferenceResult> {
    const trimmed = text.trim().replace(/\s+/g, ' ');
    if (!trimmed) {
      return { status: 'rejected', message: 'Preference text cannot be empty.' };
    }
    if (trimmed.length > MAX_PREFERENCE_CHARS) {
      return {
        status: 'rejected',
        message: `Preference exceeds ${MAX_PREFERENCE_CHARS} characters (${trimmed.length}).`,
      };
    }

    const doc = await this.readL3('preferences');
    const normalized = normalizeMemoryText(trimmed);
    const duplicate = doc.entries.find(e => normalizeMemoryText(e.text) === normalized);
    if (duplicate) {
      return {
        status: 'duplicate',
        entryId: duplicate.id,
        message: 'Preference already recorded in L3/preferences.md.',
      };
    }

    const entryId = createMemoryAnchorId();
    const nextDoc: MemoryDocument = {
      title: doc.title ?? 'L3 preferences',
      entries: [
        ...doc.entries,
        {
          id: entryId,
          section: options.section?.trim() || 'Preferences',
          text: trimmed,
          refs: [options.ref?.trim() || 'chat'],
        },
      ],
    };
    await this.writeL3Manual('preferences', nextDoc);

    if (this.traceStore) {
      await this.traceStore.appendTrace({
        surface: 'chat',
        kind: 'chat:preference_stated',
        entityId: entryId,
        summary: trimmed,
      });
    }

    return {
      status: 'written',
      entryId,
      message: 'Saved preference to L3/preferences.md.',
    };
  }

  /**
   * DeepTutor `read_l3_concat` semantics: concatenates requested L3 slots under a 2 MiB total cap.
   */
  async readL3Concat(slots: readonly L3MemorySlot[] = L3_MEMORY_SLOTS): Promise<string> {
    const chunks: string[] = [];
    let totalBytes = 0;

    for (const slot of slots) {
      const path = this.getL3Path(slot);
      if (!(await this.adapter.exists(path))) continue;
      const content = await this.readCapped(path);
      if (!content.trim()) continue;
      const section = `<!-- slot:${slot} -->\n${content.trim()}`;
      const sectionBytes = utf8ByteLength(section);
      if (totalBytes + sectionBytes > MAX_MEMORY_READ_BYTES) {
        break;
      }
      chunks.push(section);
      totalBytes += sectionBytes;
    }

    return chunks.join('\n\n');
  }

  async hasMemory(): Promise<boolean> {
    for (const slot of L3_MEMORY_SLOTS) {
      if (await this.adapter.exists(this.getL3Path(slot))) {
        const doc = await this.readL3(slot);
        if (doc.entries.length > 0) return true;
      }
    }
    for (const surface of MEMORY_SURFACES) {
      if (await this.adapter.exists(this.getL2Path(surface))) {
        const doc = await this.readL2(surface);
        if (doc.entries.length > 0) return true;
      }
    }
    return false;
  }

  async searchMemory(
    query: string,
    options: {
      readonly layers?: readonly ('L2' | 'L3')[];
      readonly surfaces?: readonly MemorySurface[];
      readonly slots?: readonly L3MemorySlot[];
      readonly limit?: number;
    } = {},
  ): Promise<MemorySearchHit[]> {
    const layers = options.layers ?? ['L3', 'L2'];
    const limit = options.limit ?? 20;
    const hits: MemorySearchHit[] = [];

    if (layers.includes('L3')) {
      for (const slot of options.slots ?? L3_MEMORY_SLOTS) {
        const doc = await this.readL3(slot);
        for (const entry of doc.entries) {
          const score = scoreMemoryQuery(query, `${entry.section} ${entry.text}`);
          if (score > 0) {
            hits.push({
              layer: 'L3',
              slotOrSurface: slot,
              entryId: entry.id,
              section: entry.section,
              text: entry.text,
              refs: entry.refs,
              score,
            });
          }
        }
      }
    }

    if (layers.includes('L2')) {
      for (const surface of options.surfaces ?? MEMORY_SURFACES) {
        const doc = await this.readL2(surface);
        for (const entry of doc.entries) {
          const score = scoreMemoryQuery(query, `${entry.section} ${entry.text}`);
          if (score > 0) {
            hits.push({
              layer: 'L2',
              slotOrSurface: surface,
              entryId: entry.id,
              section: entry.section,
              text: entry.text,
              refs: entry.refs,
              score,
            });
          }
        }
      }
    }

    hits.sort((a, b) => b.score - a.score || a.entryId.localeCompare(b.entryId));
    return hits.slice(0, limit);
  }

  async resolveAnchor(entryId: string): Promise<ResolvedMemoryAnchor | null> {
    for (const slot of L3_MEMORY_SLOTS) {
      const path = this.getL3Path(slot);
      if (!(await this.adapter.exists(path))) continue;
      const doc = await this.readL3(slot);
      const found = doc.entries.find(e => e.id === entryId);
      if (found) {
        return { layer: 'L3', slotOrSurface: slot, filePath: path, entry: found };
      }
    }
    for (const surface of MEMORY_SURFACES) {
      const path = this.getL2Path(surface);
      if (!(await this.adapter.exists(path))) continue;
      const doc = await this.readL2(surface);
      const found = doc.entries.find(e => e.id === entryId);
      if (found) {
        return { layer: 'L2', slotOrSurface: surface, filePath: path, entry: found };
      }
    }
    return null;
  }

  async deleteSlotOrSurface(layer: 'L2' | 'L3', slotOrSurface: string): Promise<void> {
    if (layer === 'L3') {
      const slot = slotOrSurface as L3MemorySlot;
      const path = this.getL3Path(slot);
      if (this.adapter.remove && (await this.adapter.exists(path))) {
        await this.adapter.remove(path);
      } else {
        await this.writeL3Manual(slot, { title: `L3 ${slot}`, entries: [] });
      }
      return;
    }
    const surface = slotOrSurface as MemorySurface;
    const mdPath = this.getL2Path(surface);
    const metaPath = this.getL2MetaPath(surface);
    if (this.adapter.remove) {
      if (await this.adapter.exists(mdPath)) await this.adapter.remove(mdPath);
      if (await this.adapter.exists(metaPath)) await this.adapter.remove(metaPath);
    } else {
      await this.writeL2(surface, { title: `L2 Memory (${surface})`, entries: [] });
    }
  }

  private async readCapped(path: string): Promise<string> {
    const content = await this.adapter.read(path);
    if (utf8ByteLength(content) > MAX_MEMORY_READ_BYTES) {
      throw new Error(`Memory file "${path}" exceeds 2 MiB safety cap.`);
    }
    return content;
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
