import { setIcon } from 'obsidian';

import { t } from '@/i18n/i18n';

const regions = ['materials', 'chat', 'interactive', 'context'] as const;
type Region = typeof regions[number];
type Side = Exclude<Region, 'chat'>;
const sides: Side[] = ['materials', 'interactive', 'context'];
const minimum = { materials: 172, interactive: 244, context: 172 };
const icons = { materials: 'library', chat: 'messages-square', interactive: 'panels-top-left', context: 'chart-no-axes-combined' };

function isRegion(value: unknown): value is Region {
  return regions.some(key => key === value);
}

/** Layout preferences only. Regions keep their DOM and their original owners while hidden. */
export class LearningShell {
  readonly chat: HTMLElement;
  readonly materials: HTMLElement;
  readonly interactive: HTMLElement;
  readonly context: HTMLElement;
  private readonly root: HTMLElement;
  private readonly buttons = new Map<Region, HTMLButtonElement>();
  private readonly handles = new Map<Side, HTMLElement>();
  private readonly observer?: ResizeObserver;
  private readonly widths = { materials: 214, interactive: 332, context: 220 };
  private readonly collapsed = new Set<Side>();
  private selected: Region = 'chat';
  private companion: Region = 'interactive';
  private interactiveExpanded = false;
  private width = 0;

  constructor(private readonly container: HTMLElement, private readonly save: () => void) {
    container.addClass('super-tutor-learning-host');
    this.root = container.createDiv({ cls: 'super-tutor-learning-shell' });
    const nav = this.root.createDiv({ cls: 'st-learning-nav', attr: {
      role: 'group', 'aria-label': t('learningShell.regions'),
    } });
    for (const key of regions) {
      const label = t(`learningShell.${key}`);
      const button = nav.createEl('button', { attr: { type: 'button', 'aria-label': label, title: label } });
      setIcon(button.createSpan(), icons[key]);
      button.createSpan({ text: label, cls: 'st-learning-label' });
      button.onclick = () => this.choose(key);
      this.buttons.set(key, button);
    }
    const body = this.root.createDiv({ cls: 'st-learning-body' });
    const region = (key: Region) => body.createDiv({
      cls: `st-learning-region st-learning-${key}`,
      attr: { role: 'region', 'aria-label': t(`learningShell.${key}`) },
    });
    this.materials = region('materials');
    this.createHandle(body, 'materials');
    this.chat = region('chat');
    this.chat.tabIndex = -1;
    this.createHandle(body, 'interactive');
    this.interactive = region('interactive');
    this.createHandle(body, 'context');
    this.context = region('context');
    this.width = this.root.getBoundingClientRect().width;
    this.render();
    const Observer = container.ownerDocument.defaultView?.ResizeObserver;
    if (Observer) {
      this.observer = new Observer(([entry]) => {
        if (!entry || !entry.contentRect.width) return;
        this.width = entry.contentRect.width;
        this.render();
      });
      this.observer.observe(this.root);
    }
  }

  getState(): Record<string, unknown> {
    return { version: 1, selected: this.selected, companion: this.companion,
      interactiveExpanded: this.interactiveExpanded,
      collapsed: [...this.collapsed], widths: { ...this.widths } };
  }

  setState(value: unknown): void {
    if (!value || typeof value !== 'object') return;
    const state = value as Record<string, unknown>;
    if (state.version !== 1) return;
    if (isRegion(state.selected)) this.selected = state.selected;
    if (isRegion(state.companion)) this.companion = state.companion;
    this.interactiveExpanded = state.interactiveExpanded === true;
    const widths = state.widths as Record<string, unknown> | undefined;
    this.collapsed.clear();
    for (const key of sides) {
      if (Array.isArray(state.collapsed) && state.collapsed.includes(key)) this.collapsed.add(key);
      const width = widths?.[key];
      if (typeof width === 'number' && Number.isFinite(width)) {
        this.widths[key] = Math.max(minimum[key], Math.min(960, Math.round(width)));
      }
    }
    this.render();
  }

  isInteractiveExpanded(): boolean {
    return this.interactiveExpanded;
  }

  setInteractiveExpanded(expanded: boolean): void {
    this.interactiveExpanded = expanded;
    if (expanded) {
      this.selected = this.companion = 'interactive';
      this.collapsed.delete('interactive');
    }
    this.render();
    this.save();
  }

  showTutor(): void {
    this.selected = 'chat';
    this.render();
    this.save();
  }

  showMaterials(): void {
    this.selected = this.companion = 'materials';
    this.collapsed.delete('materials');
    this.render();
    this.save();
  }

  showContext(): void {
    this.selected = this.companion = 'context';
    this.collapsed.delete('context');
    this.render();
    this.save();
  }

  showInteractive(): void {
    this.selected = this.companion = 'interactive';
    this.collapsed.delete('interactive');
    this.render();
    this.save();
  }

  dispose(): void {
    this.observer?.disconnect();
    this.container.removeClass('super-tutor-learning-host');
    this.root.remove();
  }

  private choose(key: Region): void {
    this.interactiveExpanded = false;
    this.selected = key;
    if (this.width >= 1100) {
      if (key === 'chat') {
        this.chat.focus();
        this.save();
        return;
      }
      if (this.collapsed.has(key)) this.collapsed.delete(key);
      else {
        this.collapsed.add(key);
        this.selected = 'chat';
      }
    } else if (this.width >= 700) {
      this.companion = key === this.companion ? 'chat' : key;
      this.selected = this.companion;
    }
    this.render();
    this.save();
  }

  private visible(key: Region): boolean {
    if (this.interactiveExpanded) return key === 'interactive';
    if (this.width < 700) return key === this.selected;
    if (key === 'chat') return true;
    return this.width < 1100 ? this.companion === key : !this.collapsed.has(key);
  }

  private limit(key: Side): number {
    const others = sides.filter(side => side !== key && this.visible(side));
    return Math.max(minimum[key], Math.min(960,
      Math.floor(this.width - 320 - 6 - others.reduce((total, side) => total + minimum[side] + 6, 0))));
  }

  private render(): void {
    this.root.toggleClass('is-interactive-expanded', this.interactiveExpanded);
    for (const [key, button] of this.buttons) {
      const visible = this.visible(key);
      this[key].hidden = !visible;
      button.setAttribute('aria-pressed', String(visible));
    }
    for (const [key, handle] of this.handles) {
      const limit = this.limit(key);
      const width = Math.min(this.widths[key], limit);
      this[key].style.setProperty('--st-pane-width', `${width}px`);
      handle.hidden = this.interactiveExpanded || this.width < 700 || !this.visible(key);
      handle.setAttribute('aria-valuemax', String(limit));
      handle.setAttribute('aria-valuenow', String(width));
    }
  }

  private createHandle(body: HTMLElement, key: Side): void {
    const handle = body.createDiv({ cls: 'st-learning-resize', attr: {
      role: 'separator', tabindex: '0', 'aria-orientation': 'vertical',
      'aria-label': t('learningShell.resize', { name: t(`learningShell.${key}`) }),
      'aria-valuemin': String(minimum[key]),
    } });
    this.handles.set(key, handle);
    const direction = key === 'materials' ? 1 : -1;
    const resize = (width: number) => {
      this.widths[key] = Math.max(minimum[key], Math.min(this.limit(key), Math.round(width)));
      this.render();
    };
    handle.onkeydown = event => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      resize(this[key].getBoundingClientRect().width + direction * (event.key === 'ArrowRight' ? 16 : -16));
      this.save();
    };
    handle.onpointerdown = event => {
      if (event.button !== 0) return;
      event.preventDefault();
      const start = this[key].getBoundingClientRect().width;
      handle.setPointerCapture(event.pointerId);
      handle.onpointermove = move => resize(start + direction * (move.clientX - event.clientX));
      handle.onlostpointercapture = () => {
        handle.onpointermove = null;
        this.save();
      };
    };
  }
}
