import { expect, it } from 'vitest';

import { markdownLocation, studyKey, verifiedQuote } from '@/features/interactive/StudyContext';

it('keeps a scoped material selection and the actual heading at the source offset', () => {
  const text = '# First\nsame\n## Second\nsame';
  expect(markdownLocation(text, text.lastIndexOf('same'))).toEqual({ heading: 'Second', line: 4 });
  expect(new Set([studyKey('a', 'bc'), studyKey('ab', 'c'), studyKey('a', 'c')]).size).toBe(3);
});

it('rejects fabricated quotes and preserves source wording', () => {
  expect(verifiedQuote('Force equals mass times acceleration.', 'mass plus acceleration')).toBe(false);
  expect(verifiedQuote('Force equals mass\ntimes acceleration.', 'mass times acceleration')).toBe(true);
  expect(verifiedQuote('source', '')).toBe(false);
});
