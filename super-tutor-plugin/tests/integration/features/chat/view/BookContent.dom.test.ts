/** @vitest-environment jsdom */
import { BOOK_BLOCK_TYPES } from '@/core/surfaces/SurfaceModels';
import { renderContent } from '@/features/chat/view/BookContent';

it.each(BOOK_BLOCK_TYPES)('renders and saves disclosure for %s', type => {
  const host = document.createElement('div');
  const put = vi.fn();
  const mount = vi.fn();
  renderContent(host, { id: 'a', type, content: 'source', data: {
    surface: { version: 1, kind: 'descent', id: 'lab' }, cards: [{ front: 'front', back: 'back' }],
  } }, { get: () => undefined, put, mount, progress: () => 'stats', topic: () => 'topic', media: () => undefined });
  const panel = host.querySelector('details')!;
  expect(panel.querySelector('summary')?.textContent).toBe(type);
  panel.open = false;
  panel.dispatchEvent(new Event('toggle'));
  expect(put).toHaveBeenCalledWith('open', '0');
  if (type === 'flash_cards') Array.from(panel.querySelectorAll('button')).find(button => button.textContent === 'Reveal answer')!.click();
  expect(panel.textContent?.includes('back')).toBe(type === 'flash_cards');
  const interactive = ['interactive', 'figure', 'quiz', 'module_test', 'diagnostic', 'pretest', 'retrieval_practice', 'error_diagnosis'];
  expect(mount).toHaveBeenCalledTimes(interactive.includes(type) ? 1 : 0);
  expect(Boolean(panel.querySelector('textarea'))).toBe(['text', 'user_note', 'callout', 'interactive'].includes(type));
});
