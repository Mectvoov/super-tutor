/**
 * Pure, zero-I/O Markdown provenance schema for DeepTutor-compatible L1–L3 learner memory.
 *
 * - Stable 26-character Crockford Base32 ULID anchors (`<!--m_01...-->`).
 * - Integer superscript footnotes (`[^1]`) mapped to provenance targets at the bottom of the file:
 *   - L2 files cite `surface:entity_id`
 *   - L3 files cite bare surface names (`chat`, `notebook`, etc.)
 * - Strictly separated from short-term conversation history.
 */

export const MEMORY_SURFACES = [
  'chat',
  'notebook',
  'quiz',
  'kb',
  'book',
  'partner',
  'cowriter',
  'reading',
  'vault',
] as const;

export type MemorySurface = (typeof MEMORY_SURFACES)[number];

export const L3_MEMORY_SLOTS = [
  'recent',
  'profile',
  'scope',
  'preferences',
] as const;

export type L3MemorySlot = (typeof L3_MEMORY_SLOTS)[number];

export type AutoConsolidatedL3Slot = Exclude<L3MemorySlot, 'preferences'>;

export interface MemoryTraceEvent {
  readonly id: string;
  readonly ts: string;
  readonly surface: MemorySurface;
  readonly kind: string;
  readonly entityId: string;
  readonly summary: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface WorkspaceSnapshotEntry {
  readonly surface: MemorySurface;
  readonly entityId: string;
  readonly fingerprint: string;
  readonly title: string;
  readonly excerpt: string;
  readonly updatedAt: string;
}

export interface WorkspaceSnapshotDiff {
  readonly surface: MemorySurface;
  readonly added: readonly WorkspaceSnapshotEntry[];
  readonly updated: readonly WorkspaceSnapshotEntry[];
  readonly removedIds: readonly string[];
}

export interface MemoryFactEntry {
  readonly id: string;
  readonly section: string;
  readonly text: string;
  readonly refs: readonly string[];
}

export interface MemoryDocument {
  readonly title?: string;
  readonly entries: readonly MemoryFactEntry[];
}

export interface MemorySearchHit {
  readonly layer: 'L2' | 'L3';
  readonly slotOrSurface: string;
  readonly entryId: string;
  readonly section: string;
  readonly text: string;
  readonly refs: readonly string[];
  readonly score: number;
}

export type ConsolidationMode = 'update' | 'audit' | 'dedup' | 'merge';

export type ConsolidationRunStatus = 'running' | 'completed' | 'cancelled' | 'failed';

export interface ConsolidationRunStats {
  readonly surfacesProcessed: number;
  readonly entriesAdded: number;
  readonly entriesUpdated: number;
  readonly entriesRemoved: number;
}

export interface ConsolidationRunRecord {
  readonly runId: string;
  readonly mode: ConsolidationMode;
  readonly status: ConsolidationRunStatus;
  readonly progress: number;
  readonly stage: string;
  readonly startedAt: string;
  readonly completedAt?: string;
  readonly checkpointId?: string;
  readonly stats: ConsolidationRunStats;
  readonly errorMessage?: string;
}

export interface ConsolidationProgressEvent {
  readonly runId: string;
  readonly mode: ConsolidationMode;
  readonly progress: number;
  readonly stage: string;
}

export interface MemoryProvenanceNode {
  readonly id: string;
  readonly layer: 'L1' | 'L2' | 'L3';
  readonly label: string;
  readonly group: string;
}

export interface MemoryProvenanceEdge {
  readonly from: string;
  readonly to: string;
}

export interface MemoryProvenanceGraph {
  readonly nodes: readonly MemoryProvenanceNode[];
  readonly edges: readonly MemoryProvenanceEdge[];
}

export interface MemoryExportBundle {
  readonly version: 1;
  readonly exportedAt: string;
  readonly l2: Readonly<Record<string, string>>;
  readonly l3: Readonly<Record<string, string>>;
}

const CROCKFORD_BASE32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
let lastUlidTime = 0;
let lastUlidRandom = new Uint8Array(10);

/** Generates a 26-character Crockford Base32 ULID (monotonic within the same millisecond). */
export function generateUlid(nowMs: number = Date.now()): string {
  const time = Math.max(0, Math.floor(nowMs));
  const chars = new Array<string>(26);

  // Encode 48-bit timestamp into first 10 Base32 characters
  let remaining = time;
  for (let i = 9; i >= 0; i -= 1) {
    chars[i] = CROCKFORD_BASE32[remaining % 32];
    remaining = Math.floor(remaining / 32);
  }

  // Generate or increment 80-bit randomness
  const randomBytes = new Uint8Array(10);
  if (time === lastUlidTime) {
    randomBytes.set(lastUlidRandom);
    for (let i = 9; i >= 0; i -= 1) {
      if (randomBytes[i] < 255) {
        randomBytes[i] += 1;
        break;
      }
      randomBytes[i] = 0;
    }
  } else {
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      crypto.getRandomValues(randomBytes);
    } else {
      for (let i = 0; i < 10; i += 1) {
        randomBytes[i] = Math.floor(Math.random() * 256);
      }
    }
    lastUlidTime = time;
  }
  lastUlidRandom = randomBytes;

  // Encode 80 random bits into 16 Base32 characters (5 bits each)
  let bitBuffer = 0;
  let bitCount = 0;
  let charIdx = 10;
  for (let i = 0; i < 10; i += 1) {
    bitBuffer = (bitBuffer << 8) | randomBytes[i];
    bitCount += 8;
    while (bitCount >= 5 && charIdx < 26) {
      bitCount -= 5;
      chars[charIdx] = CROCKFORD_BASE32[(bitBuffer >> bitCount) & 31];
      charIdx += 1;
    }
  }

  return chars.join('');
}

export function createMemoryAnchorId(nowMs?: number): string {
  return `m_${generateUlid(nowMs)}`;
}

const ANCHOR_PATTERN = /<!--\s*(m_[0-9A-HJKMNP-TV-Z]{26})\s*-->/i;
const FOOTNOTE_REF_PATTERN = /\[\^(\d+)\]/g;
const FOOTNOTE_DEF_PATTERN = /^\[\^(\d+)\]:\s*(.+?)\s*$/;

export function normalizeMemoryText(text: string): string {
  return text.trim().replace(/\s+/g, ' ').toLowerCase();
}

/**
 * Pure parser for DeepTutor ULID-footnote Markdown memory documents.
 * Preserves section headings, bullet text, anchor IDs, and deduplicated footnote targets.
 */
export function parseMemoryDocument(markdown: string): MemoryDocument {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const footnoteDefs = new Map<string, string>();

  for (const rawLine of lines) {
    const defMatch = FOOTNOTE_DEF_PATTERN.exec(rawLine.trim());
    if (defMatch) {
      footnoteDefs.set(defMatch[1], defMatch[2].trim());
    }
  }

  let title: string | undefined;
  let currentSection = 'General';
  const entries: MemoryFactEntry[] = [];

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || FOOTNOTE_DEF_PATTERN.test(trimmed)) continue;

    if (trimmed.startsWith('# ') && !title) {
      title = trimmed.slice(2).trim();
      continue;
    }

    if (trimmed.startsWith('## ')) {
      currentSection = trimmed.slice(3).trim() || 'General';
      continue;
    }

    if (trimmed.startsWith('- ')) {
      let body = trimmed.slice(2).trim();
      const anchorMatch = ANCHOR_PATTERN.exec(body);
      const id = anchorMatch ? anchorMatch[1] : createMemoryAnchorId();
      if (anchorMatch) {
        body = body.replace(ANCHOR_PATTERN, '').trim();
      }

      const refs: string[] = [];
      const seenRefs = new Set<string>();
      FOOTNOTE_REF_PATTERN.lastIndex = 0;
      let refMatch: RegExpExecArray | null = FOOTNOTE_REF_PATTERN.exec(body);
      while (refMatch !== null) {
        const target = footnoteDefs.get(refMatch[1]);
        if (target && !seenRefs.has(target)) {
          seenRefs.add(target);
          refs.push(target);
        }
        refMatch = FOOTNOTE_REF_PATTERN.exec(body);
      }

      const cleanText = body.replace(FOOTNOTE_REF_PATTERN, '').replace(/\s+/g, ' ').trim();
      if (!cleanText) continue;

      entries.push({
        id,
        section: currentSection,
        text: cleanText,
        refs,
      });
    }
  }

  return {
    ...(title ? { title } : {}),
    entries,
  };
}

/**
 * Pure deterministic serializer for ULID-footnote Markdown memory documents.
 * Guarantees `serializeMemoryDocument(parseMemoryDocument(x)) === x` for canonical docs.
 */
export function serializeMemoryDocument(doc: MemoryDocument): string {
  const lines: string[] = [];
  if (doc.title) {
    lines.push(`# ${doc.title}`, '');
  }

  // Group entries by section preserving first-seen order
  const sectionOrder: string[] = [];
  const bySection = new Map<string, MemoryFactEntry[]>();
  for (const entry of doc.entries) {
    const section = entry.section.trim() || 'General';
    if (!bySection.has(section)) {
      sectionOrder.push(section);
      bySection.set(section, []);
    }
    bySection.get(section)!.push(entry);
  }

  // Assign deterministic 1-based footnote indices deduplicated by ref target
  const refToIndex = new Map<string, number>();
  const orderedRefs: string[] = [];
  const getRefIndex = (ref: string): number => {
    const trimmed = ref.trim();
    const existing = refToIndex.get(trimmed);
    if (existing !== undefined) return existing;
    const next = orderedRefs.length + 1;
    orderedRefs.push(trimmed);
    refToIndex.set(trimmed, next);
    return next;
  };

  for (const section of sectionOrder) {
    lines.push(`## ${section}`);
    for (const entry of bySection.get(section)!) {
      const refTokens = entry.refs
        .map(r => r.trim())
        .filter(Boolean)
        .filter((r, idx, arr) => arr.indexOf(r) === idx)
        .map(r => `[^${getRefIndex(r)}]`)
        .join('');
      const suffix = refTokens ? ` ${refTokens}` : '';
      lines.push(`- ${entry.text.trim()}${suffix} <!--${entry.id}-->`);
    }
    lines.push('');
  }

  if (orderedRefs.length > 0) {
    for (let i = 0; i < orderedRefs.length; i += 1) {
      lines.push(`[^${i + 1}]: ${orderedRefs[i]}`);
    }
    lines.push('');
  }

  return lines.join('\n').trimEnd() + '\n';
}

export function scoreMemoryQuery(query: string, text: string): number {
  const qNorm = normalizeMemoryText(query);
  const tNorm = normalizeMemoryText(text);
  if (!qNorm || !tNorm) return 0;
  if (tNorm.includes(qNorm)) return 1.0;

  const tokens = qNorm.split(/[^a-z0-9\u4e00-\u9fff]+/i).filter(t => t.length >= 2);
  if (tokens.length === 0) return 0;
  let hits = 0;
  for (const token of tokens) {
    if (tNorm.includes(token)) hits += 1;
  }
  return hits / tokens.length;
}
