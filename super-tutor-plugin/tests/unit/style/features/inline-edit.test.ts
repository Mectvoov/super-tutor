// @test-ci {"inputs":["src/style/**"]}
/** @vitest-environment jsdom */

import { readFileSync } from 'node:fs';
import path from 'node:path';

describe('inline-edit.css', () => {
  let styles: HTMLStyleElement[] = [];

  beforeEach(() => {
    // One sheet per file, as the build concatenates them: jsdom drops the rest of a sheet after an
    // at-rule it cannot parse, such as model-selector.css's @container.
    styles = ['base/variables.css', 'toolbar/model-selector.css', 'features/inline-edit.css'].map((file) => {
      const style = document.createElement('style');
      style.textContent = readFileSync(path.resolve('src/style', file), 'utf8');
      document.head.appendChild(style);
      return style;
    });
  });

  afterEach(() => {
    document.body.replaceChildren();
    for (const style of styles) style.remove();
  });

  function mountComposer(providerId: string): HTMLElement {
    const container = document.createElement('div');
    container.className = 'super-tutor-inline-input-container';
    container.dataset.provider = providerId;
    container.innerHTML = '<div class="super-tutor-inline-input-wrap"><div class="super-tutor-inline-spinner"></div></div>';
    document.body.appendChild(container);
    return container;
  }

  it('spins in the Obsidian accent rather than the provider brand', () => {
    const spinner = mountComposer('claude').querySelector<HTMLElement>('.super-tutor-inline-spinner')!;

    expect(window.getComputedStyle(spinner).borderTopColor).toBe('var(--interactive-accent)');
  });

  it('colours the model chip logo for the provider running the edit', () => {
    const composer = mountComposer('deepseek');

    expect(window.getComputedStyle(composer).getPropertyValue('--super-tutor-provider-logo').trim())
      .toBe('var(--super-tutor-brand-deepseek)');
  });

  it('uses the floating menu viewport placement outside the clipped editor in provider colours', () => {
    document.body.innerHTML = '<div class="super-tutor-inline-menu-layer" data-provider="deepseek">'
      + '<div class="super-tutor-toolbar-popover super-tutor-toolbar-popover--floating"></div></div>';
    const menu = window.getComputedStyle(document.querySelector('.super-tutor-toolbar-popover')!);
    // jsdom does not inherit custom properties, so the layer the menu inherits from is read directly.
    const layer = window.getComputedStyle(document.querySelector('.super-tutor-inline-menu-layer')!);

    // ToolbarMenu supplies the chosen edge and available height; CSS must consume all three.
    expect(menu.position).toBe('fixed');
    expect(menu.top).toBe('var(--super-tutor-toolbar-popover-top, auto)');
    expect(menu.maxHeight).toBe('min(var(--super-tutor-toolbar-popover-max-height, 420px), 60vh)');
    expect(menu.bottom).toBe('var(--super-tutor-toolbar-popover-bottom)');
    expect(layer.getPropertyValue('--super-tutor-provider-logo').trim()).toBe('var(--super-tutor-brand-deepseek)');
  });

  it('keeps the review gutter bars inside the widget box, which Obsidian clips', () => {
    document.body.innerHTML = '<div class="super-tutor-inline-diff-preview"><div class="super-tutor-inline-diff-preview-body">'
      + '<div class="super-tutor-diff-block super-tutor-diff-del"></div></div></div>';

    for (const selector of ['.super-tutor-inline-diff-preview-body', '.super-tutor-diff-block']) {
      const style = window.getComputedStyle(document.querySelector(selector)!);
      // jsdom keeps logical margins as declared, so a negative bleed shows up as a minus sign.
      expect(`${style.marginLeft} ${style.getPropertyValue('margin-inline')}`).not.toMatch(/-\d/);
    }
  });

  it('separates the composer from the selected text below with padding, since Obsidian zeroes widget margins', () => {
    const host = document.createElement('style');
    host.textContent = '.markdown-source-view.mod-cm6 .cm-content > * { margin: 0 !important; }';
    document.head.appendChild(host);
    for (const style of styles) document.head.appendChild(style);
    styles.push(host);
    document.body.innerHTML = '<div class="markdown-source-view mod-cm6"><div class="cm-content">'
      + '<div class="super-tutor-inline-input-container" contenteditable="false"></div></div></div>';
    const composer = window.getComputedStyle(document.querySelector('.super-tutor-inline-input-container')!);

    expect(parseFloat(composer.marginBottom || '0') + parseFloat(composer.paddingBottom || '0')).toBeGreaterThanOrEqual(8);
  });

  it('gates the ::highlight rule, since an ungated one adds a highlight style to every element restyle', () => {
    const css = readFileSync(path.resolve('src/style/features/inline-edit.css'), 'utf8');
    const highlightSelectors = css.match(/^[^{}\n]*::highlight\([^{]*/gm) ?? [];

    expect(highlightSelectors.map(selector => selector.trim()))
      .toEqual(['body.super-tutor-selection-highlight-active ::highlight(super-tutor-selection)']);
  });
});
