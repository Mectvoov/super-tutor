// @test-ci {"inputs":["src/style/**"]}
/** @vitest-environment jsdom */

import { readFileSync } from 'node:fs';
import path from 'node:path';

describe('Composer input styles', () => {
  const css = [
    'src/style/components/input.css',
    'src/style/components/composer-editor.css',
    'src/style/components/composer-info-row.css',
    'src/style/toolbar/model-selector.css',
    'src/style/toolbar/permission-toggle.css',
    'src/style/base/visibility.css',
  ]
    .map(file => readFileSync(path.resolve(file), 'utf8'))
    .join('\n');

  afterEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  function renderComposer(): HTMLElement {
    const style = document.createElement('style');
    style.textContent = css;
    document.head.appendChild(style);
    document.body.innerHTML = `
      <div class="super-tutor-input-composer">
        <div class="super-tutor-input-container">
          <div class="super-tutor-input-nav-row"></div>
          <div class="super-tutor-input-wrapper">
            <div class="super-tutor-input-queue-strip super-tutor-hidden"></div>
            <div class="super-tutor-context-row"></div>
            <div class="super-tutor-composer-editor"><div class="cm-content"></div></div>
            <div class="super-tutor-input-toolbar">
              <div class="super-tutor-toolbar-chip-anchor super-tutor-toolbar-chip-anchor--model"></div>
              <div class="super-tutor-toolbar-chip-anchor super-tutor-permission-toggle">
                <div class="super-tutor-toolbar-popover"></div>
              </div>
            </div>
          </div>
          <div class="super-tutor-input-info-row">
            <div class="super-tutor-input-info-linked"></div>
          </div>
        </div>
      </div>
    `;
    return document.querySelector('.super-tutor-input-composer') as HTMLElement;
  }

  const style = (el: Element) => window.getComputedStyle(el);

  it('sizes the idle input box from its content instead of a fixed floor', () => {
    const composer = renderComposer();
    const wrapper = style(composer.querySelector('.super-tutor-input-wrapper')!);
    expect(['', '0', '0px', 'auto']).toContain(wrapper.minHeight);
    expect(wrapper.flexDirection).toBe('column');
    // About two lines of text before the toolbar.
    expect(style(composer.querySelector('.super-tutor-composer-editor')!).minHeight).toBe('48px');
    expect(style(composer.querySelector('.cm-content')!).minHeight).toBe('48px');
  });

  it('lays a wrapped hint out inline, so the caret beside it stays one line tall', () => {
    const composer = renderComposer();
    const hint = document.createElement('span');
    hint.className = 'cm-placeholder';
    composer.querySelector('.cm-content')!.appendChild(hint);
    // CodeMirror's default inline-block makes the native caret as tall as the whole wrapped hint.
    expect(style(hint).display).toBe('inline');
  });

  it('keeps the input box unfilled, as before the redesign, and sizes toolbar labels from it', () => {
    const wrapper = style(renderComposer().querySelector('.super-tutor-input-wrapper')!);
    expect(['', 'rgba(0, 0, 0, 0)', 'transparent']).toContain(wrapper.getPropertyValue('background-color'));
    // The box, not the shrink-wrapped toolbar, is the size container for narrow-width labels.
    expect(wrapper.getPropertyValue('container-type')).toBe('inline-size');
  });

  it('shows the queued-message strip only while visible, as a cap on the input box', () => {
    const strip = renderComposer().querySelector<HTMLElement>('.super-tutor-input-queue-strip')!;
    expect(style(strip).display).toBe('none');
    strip.classList.replace('super-tutor-hidden', 'super-tutor-visible-flex');
    expect(style(strip).display).toBe('flex');
    // jsdom does not compute border longhands, so read the strip's own declaration.
    const rule = Array.from(document.head.querySelector('style')!.sheet!.cssRules)
      .find((candidate): candidate is CSSStyleRule => (
        candidate instanceof CSSStyleRule && candidate.selectorText === '.super-tutor-input-queue-strip'
      ))!;
    expect(rule.style.getPropertyValue('border-bottom')).toBe('1px solid var(--background-modifier-border)');
  });

  it('gives every composer button outside the toolbar a visible keyboard focus outline', () => {
    renderComposer();
    const rules = Array.from(document.head.querySelector('style')!.sheet!.cssRules)
      .filter((rule): rule is CSSStyleRule => rule instanceof CSSStyleRule);
    for (const control of [
      'super-tutor-input-info-linked-main',
      'super-tutor-input-info-linked-remove',
      'super-tutor-queue-indicator-action',
      'super-tutor-queue-indicator-icon-action',
    ]) {
      const outline = rules
        .filter(rule => rule.selectorText.split(',').some(selector => (
          selector.includes(':focus-visible')
          && (selector.includes(control) || selector.includes('.super-tutor-input-info-linked > button:focus-visible'))
        )))
        .map(rule => rule.style.getPropertyValue('outline'))
        .find(Boolean);
      expect([control, outline]).toEqual([control, '2px solid var(--interactive-accent)']);
    }
  });

  it('pushes the permission control to the far end of the toolbar, its menu opening end-aligned', () => {
    const composer = renderComposer();
    const anchor = composer.querySelector('.super-tutor-permission-toggle')!;
    expect(style(anchor).getPropertyValue('margin-inline-start')).toBe('auto');
    const popover = style(anchor.querySelector('.super-tutor-toolbar-popover')!);
    expect([popover.getPropertyValue('inset-inline-start'), popover.getPropertyValue('inset-inline-end')]).toEqual(['auto', '0']);
  });

  it('keeps the info row borderless', () => {
    const composer = renderComposer();
    const row = composer.querySelector<HTMLElement>('.super-tutor-input-info-row')!;
    expect(style(row).display).toBe('flex');
    expect(style(row).borderStyle).toBe('');
  });
});
