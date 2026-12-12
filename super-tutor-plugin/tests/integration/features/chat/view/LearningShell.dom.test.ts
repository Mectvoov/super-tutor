/** @vitest-environment jsdom */
import { triggerResize } from '@test/helpers/dom/ResizeObserver';
import { fireEvent, within } from '@testing-library/dom';

import { LearningShell } from '@/features/chat/view/LearningShell';
import { t } from '@/i18n/i18n';

function mount(width: number) {
  const host = document.body.createDiv();
  const save = vi.fn();
  const shell = new LearningShell(host, save);
  const view = within(host);
  const resize = (size: number) => {
    triggerResize(host.firstElementChild!, {
      contentRect: new DOMRectReadOnly(0, 0, size, 760),
    } as Omit<ResizeObserverEntry, 'target'>);
  };
  resize(width);
  onTestFinished(() => {
    shell.dispose();
    host.remove();
  });
  return { shell, resize, save, view };
}

it('switches between four regions, a companion and one region without replacing learner work', () => {
  const { shell, resize, view } = mount(1100);
  const answer = shell.interactive.createEl('textarea');
  answer.value = 'unsubmitted answer';
  expect(view.getAllByRole('region')).toHaveLength(4);
  resize(1099);
  expect(view.getAllByRole('region')).toEqual([shell.chat, shell.interactive]);
  fireEvent.click(view.getByRole('button', { name: t('learningShell.materials') }));
  expect(view.getAllByRole('region')).toEqual([shell.materials, shell.chat]);
  resize(699);
  expect(view.getAllByRole('region')).toEqual([shell.materials]);
  shell.showInteractive();
  expect(view.getAllByRole('region')).toEqual([shell.interactive]);
  expect(shell.interactive.querySelector('textarea')).toBe(answer);
  expect(answer.value).toBe('unsubmitted answer');
  expect(JSON.stringify(shell.getState())).not.toContain(answer.value);
  resize(700);
  expect(view.getAllByRole('region')).toEqual([shell.chat, shell.interactive]);
});

it('restores keyboard resizing and collapsed panels, bounding untrusted layout widths', () => {
  const { shell, view, save } = mount(1450);
  const handle = view.getAllByRole('separator')[0];
  shell.materials.getBoundingClientRect = () => new DOMRect(0, 0, 240, 600);
  fireEvent.keyDown(handle, { key: 'ArrowRight' });
  expect(handle.getAttribute('aria-valuenow')).toBe('256');
  expect(save).toHaveBeenCalled();
  fireEvent.click(view.getByRole('button', { name: t('learningShell.context') }));
  const restored = mount(1450);
  restored.shell.setState(shell.getState());
  expect(restored.shell.context.hidden).toBe(true);
  const divider = restored.view.getAllByRole('separator')[0];
  expect(divider.getAttribute('aria-valuenow')).toBe('256');
  restored.shell.setState({ version: 99, widths: { materials: -30 } });
  expect(divider.getAttribute('aria-valuenow')).toBe('256');
  restored.shell.setState({ version: 1, widths: { materials: -30, interactive: Infinity } });
  expect(divider.getAttribute('aria-valuenow')).toBe(divider.getAttribute('aria-valuemin'));
  expect(restored.view.getAllByRole('separator')[1].getAttribute('aria-valuenow')).toBe('332');
});
