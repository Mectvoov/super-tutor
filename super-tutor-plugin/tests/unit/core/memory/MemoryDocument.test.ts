import { describe, expect, it } from 'vitest';

import {
  createMemoryAnchorId,
  generateUlid,
  parseMemoryDocument,
  scoreMemoryQuery,
  serializeMemoryDocument,
} from '@/core/memory/MemoryDocument';

describe('MemoryDocument (ULID-footnote Markdown schema)', () => {
  it('generates monotonic 26-char Crockford Base32 ULIDs and m_ anchors', () => {
    const t = 1730000000000;
    const a = generateUlid(t);
    const b = generateUlid(t);
    expect(a).toHaveLength(26);
    expect(b).toHaveLength(26);
    expect(b > a).toBe(true);
    expect(createMemoryAnchorId(t)).toMatch(/^m_[0-9A-HJKMNP-TV-Z]{26}$/);
  });

  it('round-trips parse -> serialize idempotently and deduplicates footnotes', () => {
    const id1 = createMemoryAnchorId(1730000001000);
    const id2 = createMemoryAnchorId(1730000002000);
    const canonical = [
      '# L2 Memory (chat)',
      '',
      '## Learning Style',
      `- Prefers concise step-by-step proofs [^1] <!--${id1}-->`,
      `- Asks for edge-case counterexamples [^1][^2] <!--${id2}-->`,
      '',
      '[^1]: chat:conv-1',
      '[^2]: notebook:nb-3',
      '',
    ].join('\n');

    const parsed = parseMemoryDocument(canonical);
    expect(parsed.title).toBe('L2 Memory (chat)');
    expect(parsed.entries).toHaveLength(2);
    expect(parsed.entries[0]).toEqual({
      id: id1,
      section: 'Learning Style',
      text: 'Prefers concise step-by-step proofs',
      refs: ['chat:conv-1'],
    });
    expect(parsed.entries[1].refs).toEqual(['chat:conv-1', 'notebook:nb-3']);

    const serialized = serializeMemoryDocument(parsed);
    expect(serialized).toBe(canonical);
    expect(serializeMemoryDocument(parseMemoryDocument(serialized))).toBe(canonical);
  });

  it('scores both substring and tokenized bilingual queries', () => {
    expect(scoreMemoryQuery('eigenvalue', 'Struggles with eigenvalue multiplicity')).toBe(1);
    expect(scoreMemoryQuery('linear algebra', 'Reviewing linear maps and algebra proofs')).toBe(1);
    expect(scoreMemoryQuery('quantum', 'Classical mechanics notes')).toBe(0);
  });
});
