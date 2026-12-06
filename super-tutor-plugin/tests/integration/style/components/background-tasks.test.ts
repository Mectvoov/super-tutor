// @test-ci {"inputs":["src/style/**"]}
/** @vitest-environment jsdom */

import { readFileSync } from 'node:fs';
import path from 'node:path';

describe('Agent history full height styles', () => {
  // jsdom applies rules in sheet order regardless of specificity; the utilities load last, as in index.css.
  const css = [
    'src/style/base/container.css',
    'src/style/components/messages.css',
    'src/style/components/input.css',
    'src/style/components/side-chat.css',
    'src/style/components/background-tasks.css',
    'src/style/base/visibility.css',
  ].map(file => readFileSync(path.resolve(file), 'utf8')).join('\n');

  afterEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  function renderView(fullHeight: boolean, agentView = false) {
    const style = document.createElement('style');
    style.textContent = css;
    document.head.appendChild(style);
    document.body.innerHTML = `
      <div class="super-tutor-container">
        <div class="super-tutor-chat-panel${fullHeight ? ' super-tutor-chat-panel--agent-detail-full-height' : ''}${agentView ? ' super-tutor-chat-panel--agent-detail-open' : ''}">
          <div class="super-tutor-tab-content-container"></div>
          <div class="super-tutor-input-footer">
            <div class="super-tutor-background-tasks-panel-slot">
              <div class="super-tutor-background-tasks-panel${fullHeight ? ' super-tutor-background-tasks-panel--full-height' : ''}">
                <ul class="super-tutor-background-tasks-list"></ul>
                <div class="super-tutor-agent-detail"><div class="super-tutor-agent-detail-body"></div></div>
              </div>
            </div>
            <div class="super-tutor-input-nav-row"><div class="super-tutor-side-chat-chip-slot"></div></div>
            <div class="super-tutor-active-input-slot">
              <div class="super-tutor-input-composer${agentView ? ' super-tutor-input-composer--agent-view' : ''}">
                <div class="super-tutor-side-chat-chip-slot claudian-wide-chips"></div>
                <div class="super-tutor-ask-question-inline"></div>
                <div class="super-tutor-input-container"></div>
              </div>
            </div>
          </div>
        </div>
      </div>
    `;
    const get = (selector: string) => window.getComputedStyle(document.querySelector<HTMLElement>(selector)!);
    return { get };
  }

  it('frames the agent view with the panel\'s border alone', () => {
    // jsdom does not expand border shorthands, so the rule is read as written.
    const rule = /\n\.super-tutor-agent-detail \{([^}]*)\}/.exec(readFileSync(path.resolve('src/style/components/background-tasks.css'), 'utf8'))!;
    expect(rule[1]).not.toMatch(/border/);
  });

  it('gives the wide layout\'s full height to the composer that holds the panel, not the empty compact slot', () => {
    const style = document.createElement('style');
    style.textContent = css;
    document.head.appendChild(style);
    document.body.innerHTML = `
      <div class="super-tutor-container super-tutor-wide-session-layout">
        <div class="super-tutor-chat-panel super-tutor-chat-panel--agent-detail-full-height super-tutor-chat-panel--agent-detail-open">
          <div class="super-tutor-tab-content-container"></div>
          <div class="super-tutor-input-footer">
            <div class="super-tutor-background-tasks-panel-slot"></div>
            <div class="super-tutor-active-input-slot">
              <div class="super-tutor-input-composer super-tutor-input-composer--agent-view">
                <div class="super-tutor-background-tasks-panel super-tutor-background-tasks-panel--full-height"></div>
              </div>
            </div>
          </div>
        </div>
      </div>
    `;
    const get = (selector: string) => window.getComputedStyle(document.querySelector<HTMLElement>(selector)!);
    expect(get('.super-tutor-background-tasks-panel-slot').display).toBe('none');
    expect(get('.super-tutor-active-input-slot').flexGrow).toBe('1');
  });

  it('marks the focused pill and row with a fill rather than a ring, since Escape hands focus back to them', () => {
    const style = document.createElement('style');
    style.textContent = css;
    document.head.appendChild(style);
    document.body.innerHTML = `
      <button type="button" class="super-tutor-background-tasks-pill">Agents (1)</button>
      <button type="button" class="super-tutor-background-task-main">Survey</button>
    `;
    for (const selector of ['.super-tutor-background-tasks-pill', '.super-tutor-background-task-main']) {
      const el = document.querySelector<HTMLElement>(selector)!;
      el.focus();
      const computed = window.getComputedStyle(el);
      expect([selector, computed.outlineStyle || computed.outline, computed.backgroundColor])
        .toEqual([selector, 'none', 'var(--background-modifier-hover)']);
    }
  });

  it('avoids :has, which forces broad selector invalidation', () => {
    expect(readFileSync(path.resolve('src/style/components/background-tasks.css'), 'utf8')).not.toContain(':has(');
  });

  it('gives the main transcript space to the agent history while full height', () => {
    const { get } = renderView(true);
    expect(get('.super-tutor-tab-content-container').display).toBe('none');
    expect(get('.super-tutor-input-footer').flexGrow).toBe('1');
    expect(get('.super-tutor-background-tasks-panel-slot').flexGrow).toBe('1');
    expect(get('.super-tutor-background-tasks-panel').flexGrow).toBe('1');
    expect(get('.super-tutor-agent-detail-body').maxHeight).toBe('none');
    // The compact composer keeps its own height below the history.
    expect(get('.super-tutor-active-input-slot > .super-tutor-input-composer').flexGrow).not.toBe('1');
  });

  it('caps the agent history and keeps the transcript at default height', () => {
    const { get } = renderView(false);
    expect(get('.super-tutor-tab-content-container').display).not.toBe('none');
    expect(get('.super-tutor-agent-detail-body').maxHeight).toBe('55vh');
    expect(get('.super-tutor-input-container').display).not.toBe('none');
  });

  it('leaves the lower part to an agent\'s view: no nav row, chips, or input, but any pending prompt', () => {
    const { get } = renderView(false, true);
    expect(get('.super-tutor-input-nav-row').display).toBe('none');
    // Wide: the chips and the input sit in the composer beside the panel.
    expect(get('.claudian-wide-chips').display).toBe('none');
    expect(get('.super-tutor-input-container').display).toBe('none');
    expect(get('.super-tutor-background-tasks-panel-slot').display).not.toBe('none');
    // An approval or question the turn waits on stays answerable.
    expect(get('.super-tutor-ask-question-inline').display).not.toBe('none');
  });
});
