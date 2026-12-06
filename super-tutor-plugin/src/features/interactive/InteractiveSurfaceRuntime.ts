import { createHash } from 'node:crypto';

import { CategoryScale, Chart, LinearScale, LineController, LineElement, PointElement, Tooltip } from 'chart.js';
import { type App, type Component, ItemView, MarkdownRenderChild, MarkdownRenderer, type WorkspaceLeaf } from 'obsidian';

import {
  decodeSurface, decodeSurfaceValue, descentPoints, initialSurfaceState, reduceSurfaceState,
  restoreSurfaceState, type SurfaceAction, type SurfaceDescription, type SurfaceState,
} from '@/core/interactive/SurfaceProtocol';
import type { TutorLearningManagementPort } from '@/features/chat/ChatFeatureHost';

import { mountBoard } from './SurfaceBoard';
import { mountQuiz } from './SurfaceQuiz';

export const SURFACE_VIEW = 'super-tutor-surface';


interface SurfaceOwner { readonly session: string; readonly message: string; readonly profile: string }
interface SurfaceInput { readonly surface: SurfaceDescription; readonly owner: SurfaceOwner }
interface SurfaceHost {
  activeSession(): string | null;
  activeProfile(): string;
  learning(): TutorLearningManagementPort | undefined;
  read(key: string): Promise<unknown>;
  write(key: string, value: unknown): Promise<void>;
  send(session: string, text: string): Promise<void>;
}

const surfaceKey = ({ surface, owner }: SurfaceInput) => createHash('sha256').update(
  JSON.stringify([owner.profile, owner.session, owner.message, surface.id, surface.kind]),
).digest('hex');

interface Retained {
  state: SurfaceState;
  ready: Promise<void>;
  saved: Promise<void>;
  owners: number;
  readonly subscribers: Set<(state: SurfaceState) => void>;
}

export class InteractiveSurfaceRuntime {
  readonly #states = new Map<string, Retained>();

  constructor(private readonly app: App, private readonly host: SurfaceHost) {}

  createInline(el: HTMLElement, text: string): MarkdownRenderChild {
    let dispose: (() => void) | undefined;
    const prepare = (component: Component) => {
      const ancestor = el.closest<HTMLElement>('.super-tutor-message-assistant');
      const message = ancestor?.getAttribute('data-message-id');
      const session = ancestor?.getAttribute('data-super-tutor-session') ?? '';
      if (!message) {
        el.createEl('pre', { text });
        return;
      }
      const surface = decodeSurface(text);
      if (!surface) {
        el.createEl('p', { text: 'This interactive component has an invalid description.' });
        return;
      }
      const input: SurfaceInput = { surface, owner: { message, session, profile: this.host.activeProfile() } };
      dispose = this.mount(el, input, component, true);
    };
    return new class extends MarkdownRenderChild {
      onload(): void {
        const timer = el.win.requestAnimationFrame(() => prepare(this));
        this.register(() => el.win.cancelAnimationFrame(timer));
      }

      onunload(): void { dispose?.(); }
    }(el);
  }

  async expand(input: SurfaceInput): Promise<void> {
    const leaf = this.app.workspace.getLeaf('tab');
    await leaf.setViewState({ type: SURFACE_VIEW, active: true, state: { ...input } });
    await this.app.workspace.revealLeaf(leaf);
  }

  mount(container: HTMLElement, input: SurfaceInput, component: Component, inline = false): () => void {
    const { surface, owner } = input;
    const panel = container.createDiv({ cls: 'super-tutor-interactive-surface' });
    panel.createEl('h4', { text: surface.title || ({ descent: 'Gradient descent', quiz: 'Interactive quiz', whiteboard: 'Whiteboard', mermaid: 'Diagram' }[surface.kind]) });
    const status = panel.createDiv({ attr: { role: 'status', 'aria-live': 'polite' } });
    if (owner.profile !== this.host.activeProfile()) {
      status.setText('Switch to the originating learner profile to use this component.');
      return () => undefined;
    }
    const key = surfaceKey(input);
    let retained = this.#states.get(key);
    if (!retained) {
      const entry: Retained = { state: initialSurfaceState(surface), ready: Promise.resolve(), saved: Promise.resolve(), owners: 0, subscribers: new Set() };
      entry.ready = this.host.read(key).then(value => { entry.state = restoreSurfaceState(surface, value); });
      retained = entry;
      this.#states.set(key, retained);
    }
    const entry = retained;
    entry.owners++;
    const dispatch = (action: SurfaceAction) => {
      if (owner.profile !== this.host.activeProfile()) {
        status.setText('The learner profile changed. Reopen this component to continue.');
        return;
      }
      const next = reduceSurfaceState(entry.state, action);
      if (entry.state === next) return;
      entry.state = next;
      for (const listener of entry.subscribers) listener(next);
      const persisted = next.kind === 'whiteboard' ? { kind: next.kind, drawing: next.drawing } : next;
      entry.saved = entry.saved.catch(() => undefined).then(() => this.host.write(key, persisted));
      void entry.saved.catch(() => status.setText('The interaction could not be saved.'));
    };
    let disposed = false;
    let update: (state: SurfaceState) => void = () => undefined;
    let cleanup: () => void = () => undefined;
    void entry.ready.then(() => {
      if (disposed) return;
      const content = panel.createDiv();
      const state = entry.state;
      if (surface.kind === 'descent' && state.kind === 'descent') {
        const chart = this.mountDescent(content, surface, state.rate, dispatch);
        update = next => chart.update(next);
        cleanup = () => chart.destroy();
      } else if (surface.kind === 'quiz' && state.kind === 'quiz') {
        mountQuiz(content, surface, this.host.learning(), state, dispatch, () => owner.profile === this.host.activeProfile());
      } else if (surface.kind === 'whiteboard' && state.kind === 'whiteboard') {
        update = mountBoard(content, state, dispatch);
      } else if (surface.kind === 'mermaid') {
        void MarkdownRenderer.render(this.app, '```mermaid\n' + surface.diagram + '\n```', content, '', component)
          .catch(() => status.setText('Unable to render this diagram.'));
      }
      entry.subscribers.add(update);
      const actions = panel.createDiv({ cls: 'super-tutor-surface-actions' });
      if (inline) {
        const open = actions.createEl('button', { text: 'Open in workspace', attr: { type: 'button' } });
        open.onclick = () => { void this.expand(input).catch(() => status.setText('Unable to open this component.')); };
      }
      if (!owner.session || surface.kind === 'mermaid') return;
      const send = actions.createEl('button', { text: 'Continue with AI', attr: { type: 'button' } });
      send.onclick = () => {
        if (owner.profile !== this.host.activeProfile() || (inline && this.host.activeSession() !== owner.session)) {
          status.setText('Return to the originating chat and learner profile first.');
          return;
        }
        const next = entry.state;
        const summary = next.kind === 'descent'
          ? { learningRate: next.rate, losses: descentPoints(next.rate, surface.kind === 'descent' ? surface.start ?? 4 : 4, 4) }
          : next.kind === 'quiz' ? { assessmentFeedback: next.feedback ?? 'No answer submitted yet.' }
            : next.kind === 'whiteboard' ? { nodes: next.drawing.nodes, links: next.drawing.links } : {};
        send.disabled = true;
        status.setText('Sending interaction…');
        void this.host.send(owner.session, `Continue this lesson from my Super Tutor interaction. Component: ${surface.kind}. Learner data: ${JSON.stringify(summary)}`)
          .then(() => status.setText('Interaction sent to the chat.'))
          .catch((error: unknown) => status.setText(error instanceof Error ? error.message : 'Unable to send the interaction.'))
          .finally(() => { send.disabled = false; });
      };
    }).catch(() => { status.setText('Unable to restore the interactive component.'); });
    return () => {
      if (disposed) return;
      disposed = true;
      entry.owners--;
      cleanup();
      entry.subscribers.delete(update);
      // Streaming and transcript redraws can remount the same component. Keep it while saving.
      void entry.saved.catch(() => undefined).then(() => {
        if (!entry.owners && this.#states.get(key) === entry) this.#states.delete(key);
      });
    };
  }

  private mountDescent(
    container: HTMLElement,
    surface: Extract<SurfaceDescription, { kind: 'descent' }>,
    rate: number,
    dispatch: (action: SurfaceAction) => void,
  ): { update(state: SurfaceState): void; destroy(): void } {
    Chart.register(LineController, LineElement, PointElement, LinearScale, CategoryScale, Tooltip);
    const label = container.createEl('label', { text: 'Learning rate ' });
    const slider = label.createEl('input', { attr: { type: 'range', min: '0.01', max: '0.99', step: '0.01' } });
    const current = label.createSpan();
    const summary = container.createEl('p', { attr: { 'aria-live': 'polite' } });
    const frame = container.createDiv({ cls: 'super-tutor-surface-chart' });
    const canvas = frame.createEl('canvas', { attr: { role: 'img', 'aria-label': 'Squared loss by descent iteration' } });
    const chart = new Chart<'line', number[], string>(canvas, {
      type: 'line',
      data: { labels: Array.from({ length: 17 }, (_, index) => String(index)),
        datasets: [{ label: 'Squared loss', data: [], borderColor: '#7b62d0', pointRadius: 2 }] },
      options: { animation: false, responsive: true, maintainAspectRatio: false },
    });
    const show = (value: number) => {
      const points = descentPoints(value, surface.start ?? 4);
      current.setText(value.toFixed(2));
      slider.value = String(value);
      summary.setText(`Squared loss: ${points[0].toPrecision(3)} → ${points[points.length - 1].toPrecision(3)} after 16 steps`);
      chart.data.datasets[0].data = points;
      chart.update('none');
    };
    slider.oninput = () => show(Number(slider.value));
    slider.onchange = () => dispatch({ type: 'descent-rate', rate: Number(slider.value) });
    show(rate);
    return { update: next => { if (next.kind === 'descent') show(next.rate); }, destroy: () => chart.destroy() };
  }
}

export class InteractiveSurfaceView extends ItemView {
  #input: SurfaceInput | null = null;
  #dispose?: () => void;

  constructor(leaf: WorkspaceLeaf, private readonly runtime: InteractiveSurfaceRuntime) { super(leaf); }
  getViewType(): string { return SURFACE_VIEW; }
  getDisplayText(): string { return this.#input?.surface.title || 'Interactive learning'; }
  getState(): Record<string, unknown> { return this.#input ? { ...this.#input } : {}; }

  async setState(state: unknown, result: Parameters<ItemView['setState']>[1]): Promise<void> {
    const input = state as Partial<SurfaceInput> | null;
    const surface = decodeSurfaceValue(input?.surface);
    const owner = input?.owner;
    this.#input = surface && owner && [owner.message, owner.session, owner.profile].every(part => typeof part === 'string' && part.length <= 200)
      ? { surface, owner } : null;
    this.#dispose?.();
    this.contentEl.empty();
    if (this.#input) this.#dispose = this.runtime.mount(this.contentEl, this.#input, this);
    await super.setState(state, result);
  }

  async onClose(): Promise<void> { this.#dispose?.(); }
}
