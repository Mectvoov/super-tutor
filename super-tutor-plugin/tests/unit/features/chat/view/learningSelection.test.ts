import { expect, it } from 'vitest';

import { restoreTopic } from '@/features/chat/view/learningSelection';

it('only restores a valid path for the saved learner and durable chat', () => {
  const saved = { version: 1, selection: { profile: 'p', session: 's', topic: 't' } };
  expect(restoreTopic(saved, 'p', 's', ['t'])).toBe('t');
  expect(restoreTopic(saved, 'p', 'other', ['t'])).toBe('');
  expect(restoreTopic(saved, 'other', 's', ['t'])).toBe('');
  expect(restoreTopic(saved, 'p', null, ['t'])).toBe('');
  expect(restoreTopic(saved, 'p', 's', [])).toBe('');
  expect(restoreTopic({}, 'p', 's', ['t'])).toBe('');
});
