export interface PromptBlock {
  readonly id: string;
  readonly content: string;
}

export interface RuntimeSnapshotBlock {
  readonly name: string;
  readonly content: string;
}

export interface AssembledPrompt {
  readonly systemPrefix: string;
  readonly snapshotUpdates: readonly string[];
  readonly nextEmittedSnapshots: Readonly<Record<string, string>>;
}

export interface ToolDescriptorLike {
  readonly name: string;
}

function normalizeBlockText(content: string): string {
  return content.trim();
}

export function formatRuntimeSnapshot(name: string, content: string): string {
  return `[Runtime context: ${name}]\n${normalizeBlockText(content)}`;
}

export function formatRetractedSnapshot(name: string): string {
  return `[Runtime context: ${name}]\n(retracted)`;
}

/**
 * Separates byte-stable system prefix blocks from volatile append-only
 * user-role runtime snapshots so provider KV prompt caches remain warm across turns.
 */
export function assembleCacheStablePrompt(options: {
  readonly stableSystemBlocks: readonly PromptBlock[];
  readonly runtimeSnapshots: readonly RuntimeSnapshotBlock[];
  readonly previousSnapshots?: Readonly<Record<string, string>>;
}): AssembledPrompt {
  const systemParts: string[] = [];
  for (const block of options.stableSystemBlocks) {
    const normalized = normalizeBlockText(block.content);
    if (normalized) {
      systemParts.push(normalized);
    }
  }

  const prev = options.previousSnapshots ?? {};
  const nextEmitted: Record<string, string> = {};
  const snapshotUpdates: string[] = [];
  const currentNames = new Set<string>();

  for (const snapshot of options.runtimeSnapshots) {
    const normalized = normalizeBlockText(snapshot.content);
    if (!normalized) continue;
    currentNames.add(snapshot.name);
    nextEmitted[snapshot.name] = normalized;
    if (prev[snapshot.name] !== normalized) {
      snapshotUpdates.push(formatRuntimeSnapshot(snapshot.name, normalized));
    }
  }

  for (const prevName of Object.keys(prev)) {
    if (!currentNames.has(prevName)) {
      snapshotUpdates.push(formatRetractedSnapshot(prevName));
    }
  }

  return {
    systemPrefix: systemParts.join('\n\n'),
    snapshotUpdates,
    nextEmittedSnapshots: nextEmitted,
  };
}

/**
 * Preserves the previous turn's admitted tool order before appending new tools
 * alphabetically, avoiding unnecessary tool-schema prefix invalidation.
 */
export function stabilizeToolOrder<T extends ToolDescriptorLike>(
  tools: readonly T[],
  previousOrder: readonly string[],
): readonly T[] {
  const orderIndex = new Map<string, number>();
  previousOrder.forEach((name, idx) => {
    if (!orderIndex.has(name)) {
      orderIndex.set(name, idx);
    }
  });

  return [...tools].sort((a, b) => {
    const aIdx = orderIndex.get(a.name);
    const bIdx = orderIndex.get(b.name);
    if (aIdx !== undefined && bIdx !== undefined) return aIdx - bIdx;
    if (aIdx !== undefined) return -1;
    if (bIdx !== undefined) return 1;
    return a.name.localeCompare(b.name);
  });
}
