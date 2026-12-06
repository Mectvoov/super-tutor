import { testDate } from '@test/helpers/testClock';
import { describe, expect, it } from 'vitest';

import {
  isWatermarkOnBranch,
  projectConversationHistory,
} from '@/core/prompt/ContextCompactor';
import type { ChatMessage } from '@/core/types';

function makeMessage(
  id: string,
  role: 'user' | 'assistant',
  content: string,
  offsetSeconds: number,
  toolResult?: string,
): ChatMessage {
  return {
    id,
    role,
    content,
    timestamp: testDate({ seconds: offsetSeconds }).getTime(),
    ...(toolResult
      ? {
          toolCalls: [
            {
              id: `tool-${id}`,
              name: 'vault_read',
              input: { path: 'notes.md' },
              status: 'completed' as const,
              result: toolResult,
            },
          ],
        }
      : {}),
  };
}

describe('ContextCompactor', () => {
  it('snips oversized older tool outputs first and folds oldest turns into history sources', () => {
    const history: ChatMessage[] = [
      makeMessage('m1', 'user', 'First question ' + 'a'.repeat(220), 1),
      makeMessage('m2', 'assistant', 'First reply ' + 'c'.repeat(220), 2, 'X'.repeat(2000)),
      makeMessage('m3', 'user', 'Second question ' + 'b'.repeat(220), 3),
      makeMessage('m4', 'assistant', 'Second reply ' + 'd'.repeat(220), 4),
      makeMessage('m5', 'user', 'Recent question', 5),
      makeMessage('m6', 'assistant', 'Recent reply', 6),
    ];

    const result = projectConversationHistory(history, {
      maxHistoryChars: 256,
      minRecentMessages: 2,
      snipToolResultsOverChars: 500,
    });

    expect(result.didCompact).toBe(true);
    expect(result.snippedToolResultCount).toBe(1);
    expect(result.messages.map((m) => m.id)).toEqual(['m5', 'm6']);
    expect(result.foldedSources.map((s) => s.sourceId)).toEqual([
      'history:m1',
      'history:m2',
      'history:m3',
      'history:m4',
    ]);
    expect(result.summaryBlock).toContain('Compacted 4 earlier message(s)');
  });

  it('applies branch-valid compaction watermarks and ignores off-branch watermarks', () => {
    const history: ChatMessage[] = [
      makeMessage('m1', 'user', 'Old 1', 1),
      makeMessage('m2', 'assistant', 'Old 2', 2),
      makeMessage('m3', 'user', 'Latest', 3),
    ];

    expect(
      isWatermarkOnBranch(history, {
        compressedSummary: 'Prior summary',
        summaryUpToMessageId: 'm2',
      }),
    ).toBe(true);

    expect(
      isWatermarkOnBranch(history, {
        compressedSummary: 'Other branch summary',
        summaryUpToMessageId: 'm-other-branch',
      }),
    ).toBe(false);

    const compacted = projectConversationHistory(
      history,
      { maxHistoryChars: 1000, minRecentMessages: 1 },
      { compressedSummary: 'Prior summary', summaryUpToMessageId: 'm2' },
    );

    expect(compacted.didCompact).toBe(true);
    expect(compacted.messages.map((m) => m.id)).toEqual(['m3']);
    expect(compacted.summaryBlock).toContain('Prior summary');
  });
});
