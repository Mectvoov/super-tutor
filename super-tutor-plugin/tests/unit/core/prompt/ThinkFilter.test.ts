import { describe, expect, it } from 'vitest';

import { stripThinkingTags, ThinkFilter } from '@/core/prompt/ThinkFilter';

describe('ThinkFilter', () => {
  it('splits inline think tags across arbitrary chunk boundaries', () => {
    const filter = new ThinkFilter();
    const chunks = [
      'Intro <th',
      'ink>step 1 ',
      'step 2</th',
      'ink> Final answer.',
    ];

    let thinking = '';
    let content = '';
    for (const chunk of chunks) {
      const result = filter.push(chunk);
      thinking += result.thinking;
      content += result.content;
    }
    const tail = filter.flush();
    thinking += tail.thinking;
    content += tail.content;

    expect(thinking).toBe('step 1 step 2');
    expect(content).toBe('Intro  Final answer.');
    expect(filter.isInsideThink).toBe(false);
  });

  it('flushes buffered partial tags cleanly when no think block opens', () => {
    const filter = new ThinkFilter();
    const first = filter.push('2 < 3 and <th');
    expect(first.content).toBe('2 < 3 and ');
    expect(first.thinking).toBe('');

    const tail = filter.flush();
    expect(tail.content).toBe('<th');
    expect(tail.thinking).toBe('');
  });

  it('strips think blocks for non-streaming text', () => {
    expect(stripThinkingTags('<think>internal reasoning</think>Concise answer')).toBe(
      'Concise answer',
    );
  });
});
