import { describe, expect, it } from 'vitest';

import { bookContract, chapters, importBlock } from '@/core/surfaces/BookRegistry';

describe('Interactive Books', () => {
  const types = 'text callout quiz user_note figure interactive animation code timeline flash_cards deep_dive section concept_graph diagnostic pretest retrieval_practice error_diagnosis module_test progress_dashboard'.split(' ');
  it.each(types)('imports and enforces edit rights for %s', type => {
    expect(importBlock({ type, id: 'a', payload: { body: 'read' } })).toMatchObject({ type, content: 'read' });
    expect(bookContract(type)?.editable).toBe(['text', 'callout', 'user_note'].includes(type));
    expect(importBlock({ type, id: 'a', status: 'hidden' })).toBeUndefined();
  });
  it('rejects unknown types', () => expect(importBlock({ type: 'constructor', id: 'a' })).toBeUndefined());
  it('preserves exact offsets and ignores headings inside code', () => {
    const text = '# A\n~~~\n# test\n~~~\n## B';
    expect(chapters(text).map(v => v.start)).toEqual([0, text.indexOf('## B')]);
  });
});
