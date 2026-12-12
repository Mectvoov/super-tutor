import type { App, TFile } from 'obsidian';

import type { TutorRuntimeServices } from '@/features/chat/ChatFeatureHost';
import { lessonRequest } from '@/features/interactive/lessonEvidence';
import { t } from '@/i18n/i18n';

import { restoreTopic } from './learningSelection';
import { LearningShell } from './LearningShell';

export interface LearningWorkspacePort {
  send(session: string, text: string): Promise<void>;
  inspect(topic: string): { errors: string[]; hints: number; evidence: number };
  memory(topic: string): Promise<string[]>;
  dashboard(): void;
}

export class LearningWorkspace {
  readonly shell: LearningShell;
  private scope = '';
  private pendingLayout?: unknown;
  private readonly selections = new Map<string, string>();
  private topicId = '';
  private revision = 0;
  private readonly path: HTMLSelectElement;
  private readonly outline: HTMLElement;
  private readonly excerpt: HTMLTextAreaElement;
  private readonly source: HTMLElement;
  private readonly files: HTMLElement;
  private readonly search: HTMLInputElement;
  private readonly send: HTMLButtonElement;
  private readonly status: HTMLElement;
  private readonly placeholder: HTMLElement;
  private home?: HTMLElement;
  private active?: HTMLElement;
  private readRevision = 0;

  constructor(
    private readonly app: App,
    container: HTMLElement,
    private readonly services: TutorRuntimeServices,
    private readonly port: LearningWorkspacePort,
    private readonly session: () => string | null,
    private readonly tabId: () => string | undefined,
    state: unknown,
  ) {
    this.shell = new LearningShell(container, () => app.workspace.requestSaveLayout());
    this.shell.setState(state);
    this.pendingLayout = state;
    const { materials, interactive } = this.shell;
    const label = (text: string) => materials.createEl('h5', { text });
    label(t('study.path'));
    this.path = materials.createEl('select', { attr: { 'aria-label': t('study.path') } });
    this.path.onfocus = () => this.loadPaths();
    this.path.onchange = () => {
      this.topicId = this.path.value;
      this.pendingLayout = undefined;
      this.selections.set(this.scope, this.topicId);
      this.app.workspace.requestSaveLayout();
      this.renderContext();
    };
    this.outline = materials.createDiv();
    materials.createEl('button', { text: t('study.manage'), attr: { type: 'button' } }).onclick = () => port.dashboard();
    label(t('study.material'));
    this.search = materials.createEl('input', { attr: { type: 'search', placeholder: t('study.search'), 'aria-label': t('study.search') } });
    this.files = materials.createDiv({ cls: 'st-study-files' });
    this.search.oninput = () => this.listFiles();
    this.search.onfocus = () => this.listFiles();
    this.source = materials.createDiv({ cls: 'st-study-source' });
    this.excerpt = materials.createEl('textarea', { attr: {
      'aria-label': t('ecosystem.lessonExcerpt'), placeholder: t('ecosystem.lessonExcerpt'), maxlength: '1200', rows: '7',
    } });
    this.excerpt.oninput = () => { this.readRevision++; this.syncSend(); };
    this.send = materials.createEl('button', { cls: 'mod-cta', text: t('study.teach'), attr: { type: 'button' } });
    this.send.onclick = () => { void this.start(); };
    this.status = materials.createDiv({ attr: { role: 'status' } });
    this.placeholder = interactive.createEl('p', { text: t('study.expand') });
    this.shell.chat.addEventListener('st-dock', event => {
      const panel = event.target;
      if (!(panel instanceof HTMLElement) || !panel.hasClass('super-tutor-interactive-surface')) return;
      if (!this.session() || panel.closest('[data-super-tutor-session]')?.getAttribute('data-super-tutor-session') !== this.session()) return;
      event.preventDefault();
      this.returnPanel();
      this.home = panel.parentElement ?? undefined;
      panel.addClass('st-study-docked');
      this.active = panel;
      this.placeholder.hidden = true;
      interactive.createEl('button', { text: t('study.back'), attr: { type: 'button' } }).onclick = () => {
        this.returnPanel();
        this.shell.showTutor();
      };
      interactive.appendChild(panel);
      this.shell.showInteractive();
    });
    interactive.addEventListener('st-release', () => this.returnPanel());
    for (const region of [this.shell.chat, interactive]) {
      region.addEventListener('st-assessed', () => this.renderContext());
    }
    this.refresh();
  }

  private listFiles(): void {
    this.files.empty();
    const query = this.search.value.trim().toLocaleLowerCase();
    const files = query ? this.app.vault.getFiles().filter(file => file.path.toLocaleLowerCase().includes(query))
      : this.app.workspace.getLastOpenFiles().map(path => this.app.vault.getFileByPath(path));
    for (const file of files.filter((item): item is TFile => !!item && ['md', 'pdf'].includes(item.extension)).slice(0, 12)) {
      const button = this.files.createEl('button', { text: file.name, attr: { type: 'button', title: file.path } });
      button.onclick = () => { void this.selectFile(file); };
    }
  }

  private async selectFile(file: TFile): Promise<void> {
    const request = ++this.readRevision;
    this.excerpt.value = '';
    this.source.empty();
    this.syncSend();
    try {
      const text = file.extension === 'md' ? await this.app.vault.cachedRead(file) : '';
      if (request !== this.readRevision) return;
      this.source.empty();
      const open = this.source.createEl('button', { text: file.path, attr: { type: 'button' } });
      open.onclick = () => { void this.app.workspace.getLeaf('tab').openFile(file); };
      this.excerpt.value = text.slice(0, 1200);
      this.status.setText(text ? t('study.review') : t('ecosystem.lessonExcerpt'));
      this.files.empty();
      this.syncSend();
    } catch {
      if (request === this.readRevision) this.status.setText(t('study.failed'));
    }
  }

  getState(): Record<string, unknown> {
    const session = this.session();
    const profile = this.services.platformManagement?.getActiveProfile().id ?? 'default';
    const layout = this.shell.getState();
    if (this.topicId && session && this.scope === this.currentScope()) {
      return { ...layout, selection: { profile, session, topic: this.topicId } };
    }
    // Obsidian may request a snapshot before the tab workspace has restored
    // its active session. Keep the reference opaque until its owner matches.
    const pending = this.pendingLayout;
    if (!session && pending && typeof pending === 'object' && 'selection' in pending) {
      return { ...layout, selection: pending.selection };
    }
    return layout;
  }

  setState(state: unknown): void {
    this.shell.setState(state);
    this.pendingLayout = state;
    this.restoreSelection();
  }

  private restoreSelection(): void {
    const session = this.session();
    if (!session || !this.pendingLayout) return;
    const profile = this.services.platformManagement?.getActiveProfile().id ?? 'default';
    const id = restoreTopic(this.pendingLayout, profile, session, Array.from(this.path.options, item => item.value));
    if (!id) return;
    this.pendingLayout = undefined;
    this.path.value = this.topicId = id;
    this.selections.set(this.scope, id);
    this.renderContext();
  }

  private currentScope(): string {
    return JSON.stringify([this.services.platformManagement?.getActiveProfile().id, this.session() ?? this.tabId()]);
  }

  refresh(): void {
    const scope = this.currentScope();
    if (scope === this.scope) {
      this.restoreSelection();
      return;
    }
    this.scope = scope;
    this.readRevision++;
    this.returnPanel();
    this.files.empty();
    this.search.value = '';
    this.excerpt.value = '';
    this.source.empty();
    this.status.empty();
    this.topicId = this.selections.get(scope) ?? '';
    this.loadPaths();
    this.renderContext();
    this.restoreSelection();
  }

  private loadPaths(): void {
    this.path.empty();
    this.path.createEl('option', { text: t('study.choose'), value: '' });
    for (const topic of this.services.learningManagement?.listTopics() ?? []) {
      this.path.createEl('option', { text: topic.goal.title, value: topic.id });
    }
    this.path.value = this.topicId;
    if (this.path.selectedIndex < 0) {
      this.path.value = this.topicId = '';
      this.renderContext();
    }
  }

  private syncSend(): void {
    this.send.disabled = !this.topicId || !this.excerpt.value.trim() || this.excerpt.readOnly;
  }

  private async start(): Promise<void> {
    const session = this.session();
    const scope = this.scope;
    const learning = this.services.learningManagement;
    const topic = learning?.listTopics().find(item => item.id === this.topicId);
    if (!session || !topic || !learning || scope !== this.currentScope()) {
      this.status.setText(t('study.session'));
      return;
    }
    this.excerpt.readOnly = true;
    this.path.disabled = true;
    this.search.disabled = true;
    this.files.empty();
    this.syncSend();
    try {
      await this.port.send(session, lessonRequest(topic, learning.getNextObjective(topic.id), this.excerpt.value));
      if (scope === this.scope) {
        this.status.setText(t('study.sent'));
        this.shell.showTutor();
      }
    } catch {
      if (scope === this.scope) this.status.setText(t('study.failed'));
    } finally {
      this.excerpt.readOnly = false;
      this.path.disabled = false;
      this.search.disabled = false;
      this.syncSend();
    }
  }

  renderContext(): void {
    this.syncSend();
    const revision = ++this.revision;
    const learning = this.services.learningManagement;
    const topic = learning?.listTopics().find(item => item.id === this.topicId);
    const box = this.shell.context;
    box.empty();
    this.outline.empty();
    if (!topic || !learning) {
      box.createEl('p', { text: t('study.choose') });
      return;
    }
    const decision = learning.getNextObjective(topic.id);
    const mastery = learning.evaluateTopicMastery(topic.id);
    const objectives = topic.modules.flatMap(module => module.objectives);
    const title = (id: string) => objectives.find(item => item.id === id)?.title ?? id;
    const section = (name: string, value: string) => {
      box.createEl('h5', { text: name });
      box.createDiv({ text: value });
    };
    section(t('study.goal'), topic.goal.title);
    section(t('study.next'), [decision.action, decision.objective?.title].filter(Boolean).join(' · '));
    if (decision.objective?.prerequisiteIds.length) section(t('study.requires'), decision.objective.prerequisiteIds.map(title).join(', '));
    box.createEl('h5', { text: t('study.mastery') });
    for (const module of topic.modules) {
      const group = this.outline.createEl('details');
      group.createEl('summary', { text: module.title });
      for (const objective of module.objectives) {
        const score = mastery.find(item => item.kpId === objective.id)?.score ?? 0;
        const row = box.createDiv({ text: objective.title + ' · ' + Math.round(score * 100) + '%' });
        row.tabIndex = -1;
        row.createEl('progress', { attr: { max: '1', value: String(score), 'aria-label': objective.title } });
        const jump = group.createEl('button', { text: objective.title, attr: { type: 'button' } });
        jump.onclick = () => { this.shell.showContext(); row.focus(); };
      }
    }
    const data = this.port.inspect(topic.id);
    section(t('study.mistakes'), data.errors.join(' · ') || '—');
    section(t('study.hints'), String(data.hints));
    section(t('study.sources'), topic.sources.map(source => source.title).join(', ') || '—');
    section(t('study.evidence'), String(data.evidence));
    const review = learning.listAdaptiveReviewQueue(topic.id)[0];
    section(t('study.reviewAt'), review ? title(review.kpId) + ' · ' + new Date(review.state.nextReviewAtMs).toLocaleString() : '—');
    box.createEl('h5', { text: t('study.memory') });
    const memory = box.createDiv({ text: '—' });
    void this.port.memory(topic.id).then(items => {
      if (revision === this.revision && this.scope === this.currentScope()) memory.setText(items.join('\n') || '—');
    }).catch(() => { if (revision === this.revision) memory.setText(t('study.failed')); });
  }

  private returnPanel(): void {
    if (!this.active) return;
    this.active.removeClass('st-study-docked');
    this.home?.appendChild(this.active);
    this.active = undefined;
    this.home = undefined;
    this.shell.interactive.replaceChildren(this.placeholder);
    this.placeholder.hidden = false;
  }

  dispose(): void {
    this.readRevision++;
    this.revision++;
    this.returnPanel();
    this.shell.dispose();
  }
}
