import type { ChatMessage } from '@/core/types';

export interface CompactionWatermark {
  readonly compressedSummary: string;
  readonly summaryUpToMessageId: string;
}

export interface HistorySourceRecord {
  readonly sourceId: string;
  readonly messageId: string;
  readonly role: ChatMessage['role'];
  readonly content: string;
  readonly timestamp: number;
}

export interface ContextCompactionOptions {
  readonly maxHistoryChars: number;
  readonly minRecentMessages?: number;
  readonly snipToolResultsOverChars?: number;
  readonly rebuildSourceBudgetChars?: number;
}

export interface CompactedHistoryResult {
  readonly messages: readonly ChatMessage[];
  readonly foldedSources: readonly HistorySourceRecord[];
  readonly didCompact: boolean;
  readonly snippedToolResultCount: number;
  readonly summaryBlock: string | null;
  readonly nextWatermarkMessageId: string | null;
}

const SNIPPED_MARKER = '[Tool output snipped for context budget]';

function messageCharCost(message: ChatMessage): number {
  let chars = message.content.length;
  if (message.toolCalls) {
    for (const call of message.toolCalls) {
      chars += call.name.length + (call.result?.length ?? 0);
    }
  }
  return chars;
}

/**
 * Validates that an existing compaction watermark still lies on the active
 * conversation branch (prevents stale summaries after edit/branch switches).
 */
export function isWatermarkOnBranch(
  history: readonly ChatMessage[],
  watermark: CompactionWatermark | null | undefined,
): watermark is CompactionWatermark {
  if (!watermark || !watermark.summaryUpToMessageId || !watermark.compressedSummary.trim()) {
    return false;
  }
  return history.some((msg) => msg.id === watermark.summaryUpToMessageId);
}

/**
 * Projects conversation history to fit within a character budget:
 * 1. Applies a branch-valid compressed summary watermark when present.
 * 2. Snips oversized older tool outputs first while keeping recent turns intact.
 * 3. Folds oldest messages into retrievable `HistorySourceRecord`s without
 *    splitting assistant/user pairs unnecessarily, respecting `minRecentMessages`.
 */
export function projectConversationHistory(
  history: readonly ChatMessage[],
  options: ContextCompactionOptions,
  watermark?: CompactionWatermark | null,
): CompactedHistoryResult {
  const minRecent = Math.max(1, options.minRecentMessages ?? 4);
  const snipThreshold = options.snipToolResultsOverChars ?? 1200;
  const maxChars = Math.max(256, options.maxHistoryChars);

  let working: ChatMessage[] = history.map((msg) => ({ ...msg }));
  let summaryBlock: string | null = null;
  let nextWatermarkMessageId: string | null = null;
  let didCompact = false;

  if (isWatermarkOnBranch(working, watermark)) {
    const idx = working.findIndex((msg) => msg.id === watermark.summaryUpToMessageId);
    if (idx >= 0 && idx < working.length - 1) {
      summaryBlock = `[Compacted prior conversation summary]\n${watermark.compressedSummary.trim()}`;
      working = working.slice(idx + 1);
      nextWatermarkMessageId = watermark.summaryUpToMessageId;
      didCompact = true;
    }
  }

  let totalChars = working.reduce((sum, msg) => sum + messageCharCost(msg), 0);
  let snippedToolResultCount = 0;

  if (totalChars > maxChars && working.length > minRecent) {
    const snipCutoff = working.length - minRecent;
    for (let i = 0; i < snipCutoff && totalChars > maxChars; i += 1) {
      const msg = working[i];
      if (!msg.toolCalls || msg.toolCalls.length === 0) continue;
      let changed = false;
      const updatedCalls = msg.toolCalls.map((call) => {
        if (call.result && call.result.length > snipThreshold) {
          changed = true;
          snippedToolResultCount += 1;
          totalChars -= call.result.length - SNIPPED_MARKER.length;
          return { ...call, result: SNIPPED_MARKER };
        }
        return call;
      });
      if (changed) {
        working[i] = { ...msg, toolCalls: updatedCalls };
        didCompact = true;
      }
    }
  }

  const foldedSources: HistorySourceRecord[] = [];
  while (totalChars > maxChars && working.length > minRecent) {
    const removed = working.shift();
    if (!removed) break;
    totalChars -= messageCharCost(removed);
    didCompact = true;
    nextWatermarkMessageId = removed.id;
    foldedSources.push({
      sourceId: `history:${removed.id}`,
      messageId: removed.id,
      role: removed.role,
      content: removed.content,
      timestamp: removed.timestamp,
    });
  }

  if (foldedSources.length > 0 && !summaryBlock) {
    const rebuildBudget = options.rebuildSourceBudgetChars ?? 1600;
    const digestLines: string[] = [];
    let used = 0;
    for (const source of foldedSources) {
      const preview = `${source.role}: ${source.content.replace(/\s+/g, ' ').trim().slice(0, 180)}`;
      if (used + preview.length > rebuildBudget) break;
      digestLines.push(`- [${source.sourceId}] ${preview}`);
      used += preview.length;
    }
    summaryBlock = [
      `[Compacted ${foldedSources.length} earlier message(s); full text available via history_sources]`,
      ...digestLines,
    ].join('\n');
  }

  return {
    messages: working,
    foldedSources,
    didCompact,
    snippedToolResultCount,
    summaryBlock,
    nextWatermarkMessageId,
  };
}
