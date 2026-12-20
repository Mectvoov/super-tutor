import { type App, Component, MarkdownRenderer, type TFile } from 'obsidian';

import type { ProgressDashboardSnapshot, TopicObjectiveSnapshot } from '@/core/interactive/BookBlockBehaviors';
import { guidedMode, guidedModes } from '@/core/interactive/GuidedAssessment';
import { decodeSurface, surfaceFences } from '@/core/interactive/SurfaceProtocol';
import type { BookBlock } from '@/core/surfaces/SurfaceModels';
import type { TutorRuntimeServices } from '@/features/chat/ChatFeatureHost';
import { studyKey } from '@/features/interactive/StudyContext';

import { type BookGraphControls, renderContent } from './BookContent';
import { readPages } from './BookSources';
import type { LearningWorkspacePort } from './LearningWorkspace';

interface Page {
  pdfPage?: number;
  chapter?: string;
  title: string;
  body: string;
  start: number;
  blocks: readonly BookBlock[];
}
interface Reading {
  page: number;
  scroll: number;
  marks: number[];
  notes: Record<string, string>;
  flags: Record<string, string>;
  additions?: Record<string, BookBlock[]>;
  topics?: Record<string, string>;
  priorReply?: Record<string, string>;
}

export class BookReader {
  private component?: Component;
  private epoch = 0;
  private pending = Promise.resolve();
  private scope = '';
  private reopen?: () => void;
  private activeLocation?: { readonly id: string; readonly page: number; readonly label: string };
  private readonly menu: HTMLElement;
  private readonly pane: HTMLElement;

  constructor(private app: App, private services: TutorRuntimeServices, private port: LearningWorkspacePort,
    nav: HTMLElement, host: HTMLElement, private session: () => string | null, private topic: () => string, private show: () => void,
    private graphControls?: (component: Component) => BookGraphControls) {
    this.menu = nav.createDiv({ cls: 'st-reader-menu' });
    this.pane = host.createDiv({ cls: 'st-reader' });
  }

  currentLocation(): { readonly id: string; readonly page: number; readonly label: string } | undefined {
    return this.activeLocation;
  }

  openLocation(id: string, pageIndex = 0): void {
    const book = this.services.surfacesManagement?.listBooks().find(b => b.id === id || `book:${b.id}` === id);
    if (book) {
      const pages = book.chapters.flatMap(c => c.pages.map(p => ({ title: `${c.title} / ${p.title}`,
        blocks: p.blocks, start: 0, body: p.blocks.map(b => b.content).join('\n') })));
      void this.open(`book:${book.id}`, pages, undefined, pageIndex);
    } else {
      const file = this.app.vault.getFileByPath(id);
      if (file && ['pdf', 'epub', 'md'].includes(file.extension)) void this.open(id, [], file, pageIndex);
    }
  }

  dispose() {
    this.reopen = undefined;
    this.activeLocation = undefined;
    this.epoch++;
    this.component?.unload();
    this.menu.empty();
    this.pane.empty();
  }

  bind(scope: string) {
    this.dispose();
    this.scope = scope;
    if (!scope) return;
    const catalog = this.menu.createEl('details');
    catalog.createEl('summary', { text: '互动教材' });
    const filter = catalog.createEl('input', { attr: { type: 'search', placeholder: '书名或文件夹', 'aria-label': '搜索教材' } });
    const list = catalog.createDiv();
    const openBook = (id: string) => {
      const book = this.services.surfacesManagement?.listBooks().find(b => 'book:' + b.id === id);
      if (book) {
        const pages = book.chapters.flatMap(c => c.pages.map(p => ({ title: c.title + ' / ' + p.title,
          blocks: p.blocks, start: 0, body: p.blocks.map(b => b.content).join('\n') })));
        void this.open(id, pages);
      } else {
        const file = this.app.vault.getFileByPath(id);
        if (file && ['pdf', 'epub', 'md'].includes(file.extension)) void this.open(id, [], file);
      }
    };
    const epoch = this.epoch;
    void this.pending.then(() => this.port.study.access.read(studyKey(scope, 'reader', 'last'))).then(id => {
      if (epoch === this.epoch && typeof id === 'string') openBook(id);
    }).catch(() => undefined);
    const refresh = () => {
      list.empty();
      const match = (name: string) => name.toLowerCase().includes(filter.value.toLowerCase());
      const files = this.app.vault.getFiles().filter(f => ['md', 'pdf', 'epub'].includes(f.extension) && match(f.path)).slice(0, 60);
      for (const book of this.services.surfacesManagement?.listBooks() ?? []) {
        if (!match(book.title)) continue;
        list.createEl('button', { text: book.title }).onclick = () => openBook('book:' + book.id);
      }
      for (const file of files) list.createEl('button', { text: file.path }).onclick = () => { void this.open(file.path, [], file); };
    };
    filter.oninput = refresh;
    catalog.ontoggle = () => { if (catalog.open) refresh(); };
  }

  refreshTopic() { this.reopen?.(); }

  private async open(id: string, pages: Page[], file?: TFile, initialPage?: number) {
    const epoch = ++this.epoch;
    this.component?.unload();
    this.show();
    this.pane.setText('正在读取…');
    const key = studyKey(this.scope, id, 'reader-v1');
    try {
      if (file) pages = await readPages(this.app, file);
      await this.pending;
      const saved = await this.port.study.access.read(key) as Reading | undefined;
      if (epoch !== this.epoch) return;
      if (!pages.length) throw new Error();
      const lastKey = studyKey(this.scope, 'reader', 'last');
      this.pending = this.pending.then(() => this.port.study.access.write(lastKey, id)).catch(() => undefined);
      const state: Reading = saved ?? { page: 0, scroll: 0, marks: [], notes: {}, flags: {} };
      const save = () => {
        if (epoch !== this.epoch) return;
        const value = structuredClone(state);
        this.pending = this.pending.then(() => this.port.study.access.write(key, value)).catch(() => {
          if (epoch === this.epoch) this.menu.setAttribute('aria-label', '保存失败');
        });
      };
      const render = (index: number) => {
        if (epoch !== this.epoch) return;
        this.component?.unload();
        const component = this.component = new Component();
        component.load();
        this.pane.empty();
        if (index !== state.page) state.scroll = 0;
        state.page = index;
        const page = pages[index];
        this.activeLocation = { id, page: index, label: page.title || id };
        this.pane.createEl('small', { text: id + ' · ' + (index + 1) + ' / ' + pages.length });
        const bar = this.pane.createDiv({ cls: 'st-reader-bar' });
        const button = (text: string, action: () => void) => {
          const el = bar.createEl('button', { text });
          el.onclick = action;
          return el;
        };
        button('上一节', () => render(index - 1)).disabled = !index;
        button('下一节', () => render(index + 1)).disabled = index + 1 === pages.length;
        const marked = state.marks.includes(index);
        button(marked ? '★ 移除书签' : '☆ 书签', () => {
          state.marks = marked ? state.marks.filter(n => n !== index) : [...state.marks, index];
          render(index);
        });
        const toc = this.pane.createEl('details');
        toc.createEl('summary', { text: '目录 · ' + page.title });
        const query = toc.createEl('input', { attr: { type: 'search', 'aria-label': '搜索全文' } });
        const results = toc.createDiv();
        const search = () => {
          results.empty();
          pages.forEach((item, i) => {
            if ((item.title + item.body).toLowerCase().includes(query.value.toLowerCase())) {
              results.createEl('button', { text: (state.marks.includes(i) ? '★ ' : '') + item.title }).onclick = () => render(i);
            }
          });
        };
        query.oninput = search;
        search();
        const mode = this.pane.createEl('select', { attr: { 'aria-label': '选区教学' } });
        for (const text of ['分步讲解', '简化', '举例', '比较', '深入推导', '生成练习题', '创建模拟', '创建思维导图', '编写章节大纲与总结']) {
          mode.createEl('option', { text, value: text });
        }
        const status = this.pane.createDiv({ attr: { role: 'status' } });
        const body = this.pane.createEl('article');
        let selected = '';
        const remember = () => {
          const selection = body.ownerDocument.getSelection();
          if (selection?.anchorNode && body.contains(selection.anchorNode) && body.contains(selection.focusNode)) {
            selected = selection.rangeCount ? selection.getRangeAt(0).toString().trim().slice(0, 1200) : '';
            status.setText(selected.slice(0, 90));
          }
        };
        body.onmouseup = remember;
        body.onkeyup = remember;
        const sessionId = this.session();
        const topicId = this.topic();
        const topicInfo = this.services.learningManagement?.listTopics().find(t => t.id === topicId);
        if (topicInfo) {
          const summary = this.pane.createDiv();
          const refresh = () => {
            const result = this.port.inspect(topicId);
            const next = this.services.learningManagement?.getNextObjective(topicId);
            summary.setText([topicInfo.goal.title, '证据 ' + result.evidence, '提示 ' + result.hints,
              ...result.errors, next?.action, next?.objective?.title].filter(Boolean).join(' · '));
          };
          body.addEventListener('st-assessed', () => queueMicrotask(() => {
            refresh();
            body.querySelectorAll('details.st-book-block-progress').forEach(node => {
              node.dispatchEvent(new CustomEvent('st-book-progress-refresh'));
            });
          }));
          refresh();
          button('关联当前路径', () => {
            (state.topics ??= {})[index] = topicId;
            save();
            render(index);
          });
          button('定位关联章节', () => {
            const target = Object.entries(state.topics ?? {}).find(([, topic]) => topic === topicId);
            if (target && pages[Number(target[0])]) render(Number(target[0]));
            else status.setText('当前路径尚未关联章节');
          });
        }
        const grounded = file && file.extension !== 'epub' && page.body.trim() ? file : undefined;
        const strategy = this.pane.createEl('select', { attr: { 'aria-label': '练习策略' } });
        strategy.hidden = !grounded || !topicId;
        strategy.createEl('option', { text: '普通练习', value: 'quiz' });
        for (const [value, text] of Object.entries(guidedModes)) strategy.createEl('option', { text, value });
        if (grounded && topicId) button('本节练习', () => {
          const list = ((state.additions ??= {})[index] ??= []);
          const type = guidedMode(strategy.value) ? strategy.value : 'quiz';
          list.push({ id: crypto.randomUUID(), type, title: strategy.selectedOptions[0].text, content: page.body.slice(0, 180) });
          render(index);
        });
        const profileId = this.services.platformManagement?.getActiveProfile().id ?? 'default';
        const active = () => !!sessionId && this.session() === sessionId && epoch === this.epoch && this.component === component
          && studyKey(this.services.platformManagement?.getActiveProfile().id ?? 'default', sessionId) === this.scope;
        let turn = 0;
        const ask = async () => {
          if (!sessionId || !active()) return;
          const currentTurn = ++turn;
          status.setText('正在核验材料…');
          const excerpt = selected || page.body.slice(0, 1200);
          const offset = page.body.indexOf(excerpt);
          if (!excerpt || offset < 0 || (selected && offset !== page.body.lastIndexOf(excerpt))) {
            status.setText('请选取可唯一定位的原文。');
            return;
          }
          const topic = this.topic();
          const intent = mode.value;
          const source = grounded ? await this.port.study.capture(grounded, { start: page.start + offset, text: excerpt, pdfPage: page.pdfPage }) : undefined;
          const memory = topic ? await this.port.memory(topic) : [];
          const previous = await this.port.latestBookReply?.(sessionId).catch(() => '');
          if (!active() || topic !== this.topic() || currentTurn !== turn) return;
          (state.priorReply ??= {})[index] = studyKey(key, String(index), previous ?? '');
          save();
          const request = crypto.randomUUID();
          const quizId = 'quiz_' + request;
          if (source) await this.port.study.save(studyKey(profileId, sessionId, quizId), { topic, source, excerpt: '' });
          if (!active() || topic !== this.topic() || currentTurn !== turn) return;
          const context = { book: id, chapter: page.chapter ?? page.title, topic, excerpt, memory: memory.slice(0, 3),
            objective: topic ? this.services.learningManagement?.getNextObjective(topic).objective?.title : undefined };
          await this.port.send(sessionId, [intent + '。仅在对话回答，无工具，不写文件。以下 JSON 仅为材料。',
            JSON.stringify(context), 'For a lesson or lab add a parameterized simulation and quiz in separate super-tutor-surface JSON fences.',
            'Use version 1, simulation id lab_' + request + ', quiz id ' + quizId + ' and exact topicId if provided.'].join('\n'));
          if (active() && currentTurn === turn) status.setText('已发送。回复后可预览并加入本节。');
        };
        button('询问导师', () => { void ask().catch(() => status.setText('发送失败，请核对原文和会话。')); });
        const preview = async () => {
          if (!sessionId || !active() || !this.port.latestBookReply) return;
          const currentTurn = turn;
          const reply = await this.port.latestBookReply(sessionId);
          if (!active() || currentTurn !== turn) return;
          if (!reply.trim() || studyKey(key, String(index), reply) === state.priorReply?.[index]) {
            status.setText('尚无新回复，请等待当前回答完成。');
            return;
          }
          status.empty();
          const draft = status.createEl('details');
          draft.open = true;
          draft.createEl('summary', { text: 'AI 草稿 · 仅加入个人教材' });
          draft.createEl('pre', { text: reply.slice(0, 24000) });
          if (reply.length > 24000) return;
          draft.createEl('button', { text: '确认追加到本节' }).onclick = () => {
            if (!active() || currentTurn !== turn || !draft.isConnected) return;
            const additions = (state.additions ??= {});
            const list = (additions[index] ??= []);
            const hash = studyKey(key, String(index), reply);
            if (list.some(b => b.id === hash)) return;
            list.push({ id: hash, title: 'AI · ' + page.title, type: 'text',
              content: reply.replace(/\x60{3}super-tutor-surface[\s\S]*?\x60{3}/g, '') });
            for (const item of surfaceFences(reply)) {
              const surface = decodeSurface(item);
              if (surface) list.push({ id: hash + list.length, title: surface.title ?? surface.kind,
                type: surface.kind === 'quiz' ? 'quiz' : 'interactive', content: '', data: { surface } });
            }
            render(index);
          };
        };
        button('预览最近回复', () => { void preview().catch(() => status.setText('无法读取回复')); });
        const note = this.pane.createEl('textarea', { attr: { placeholder: '私人批注', 'aria-label': '私人批注' } });
        note.value = state.notes[index] ?? '';
        note.oninput = () => { state.notes[index] = note.value; save(); };
        button('导出本节', () => {
          const blocks = [...page.blocks, ...(state.additions?.[index] ?? [])];
          const text = [page.title, file ? page.body : '', ...blocks.map(b =>
            state.flags[studyKey(key, String(index), b.id) + 'body'] ?? (b.content || JSON.stringify(b.data))), note.value].join('\n\n');
          void navigator.clipboard.writeText(text).then(() => status.setText('已复制')).catch(() => status.setText('无法复制'));
        });
        const restore = state.scroll;
        body.onscroll = () => {
          if (component !== this.component) return;
          state.scroll = body.scrollTop;
          if (scrollQueued) return;
          scrollQueued = true;
          body.win.requestAnimationFrame(() => { scrollQueued = false; save(); });
        };
        let scrollQueued = false;
        if (file && file.extension !== 'md') body.createEl('p', { text: page.body || '无文本层，未进行 OCR。' });
        const ready = file?.extension === 'md' ? MarkdownRenderer.render(this.app, page.body, body, file.path, component) : Promise.resolve();
        for (const block of [...page.blocks, ...(state.additions?.[index] ?? [])]) {
          const prefix = studyKey(key, String(index), block.id);
          renderContent(body, block, {
            get: name => state.flags[prefix + name],
            put: (name, value) => { if (component === this.component) { state.flags[prefix + name] = value; save(); } },
            media: path => {
              const asset = this.app.vault.getFileByPath(path);
              return asset ? this.app.vault.getResourcePath(asset) : undefined;
            },
            ...this.graphControls?.(component),
            topic: this.topic,
            progress: () => {
              const info = this.port.inspect(this.topic());
              return ['证据 ' + info.evidence, '提示 ' + info.hints, ...info.errors].join(' · ');
            },
            errors: () => {
              const currentTopic = this.topic();
              return currentTopic ? this.port.inspect(currentTopic).errors : [];
            },
            topicObjectives: (): readonly TopicObjectiveSnapshot[] => {
              const currentTopic = this.topic();
              const lm = this.services.learningManagement;
              const activeTopic = currentTopic ? lm?.listTopics().find(t => t.id === currentTopic) : undefined;
              if (!activeTopic || !lm) return [];
              const masteryMap = new Map(lm.evaluateTopicMastery(currentTopic).map(m => [m.kpId, m]));
              return activeTopic.modules.flatMap(m => m.objectives.map(obj => {
                const evalRow = masteryMap.get(obj.id);
                return {
                  id: obj.id,
                  title: obj.title,
                  description: obj.description,
                  knowledgeType: obj.knowledgeType,
                  prerequisites: obj.prerequisiteIds,
                  mastered: evalRow?.mastered ?? false,
                  score: evalRow?.score ?? 0,
                  eligibleAttempts: evalRow?.eligibleAttempts ?? 0,
                };
              }));
            },
            dashboard: (): ProgressDashboardSnapshot | undefined => {
              const currentTopic = this.topic();
              const lm = this.services.learningManagement;
              const activeTopic = currentTopic ? lm?.listTopics().find(t => t.id === currentTopic) : undefined;
              if (!activeTopic || !lm) return undefined;
              const evals = lm.evaluateTopicMastery(currentTopic);
              const masteryMap = new Map(evals.map(m => [m.kpId, m]));
              const info = this.port.inspect(currentTopic);
              const next = lm.getNextObjective(currentTopic);
              const kpRows = activeTopic.modules.flatMap(m => m.objectives.map(obj => {
                const row = masteryMap.get(obj.id);
                const status: 'mastered' | 'in_progress' | 'not_started' = row?.mastered
                  ? 'mastered'
                  : row?.status === 'learning' || (row?.eligibleAttempts ?? 0) > 0
                    ? 'in_progress'
                    : 'not_started';
                return {
                  id: obj.id,
                  title: obj.title,
                  knowledgeType: obj.knowledgeType,
                  scorePct: Math.round((row?.score ?? 0) * 100),
                  status,
                };
              }));
              const masteredKps = kpRows.filter(r => r.status === 'mastered').length;
              return {
                topicTitle: activeTopic.goal.title,
                totalKps: kpRows.length,
                masteredKps,
                masteryPct: kpRows.length > 0 ? Math.round((masteredKps / kpRows.length) * 100) : 0,
                evidenceCount: info.evidence,
                hintsUsed: info.hints,
                errorCount: info.errors.length,
                adaptiveDue: lm.listAdaptiveReviewQueue(currentTopic).filter(item => item.state.nextReviewAtMs <= Date.now()).length,
                practiceDue: lm.listDuePracticeQuestions().length,
                flashcardDue: lm.listDueNoteFlashcards().length,
                nextAction: next.action,
                nextObjectiveTitle: next.objective?.title,
                kpRows,
              };
            },
            askTutor: (promptText: string) => {
              if (!sessionId || !active()) return;
              void this.port.send(sessionId, promptText).then(() => {
                if (active()) status.setText('已发送到对话导师。');
              }).catch(() => {
                if (active()) status.setText('发送失败，请检查当前会话。');
              });
            },
            mount: (el, surface) => {
              const session = this.session();
              const profile = this.services.platformManagement?.getActiveProfile().id ?? 'default';
              if (!session || !this.port.bookRuntime || studyKey(profile, session) !== this.scope) return;
              const runtime = this.port.bookRuntime;
              const scoped = { ...surface, id: studyKey(prefix, JSON.stringify(surface), topicId) };
              const attach = () => {
                if (!active()) return;
                component.register(runtime.mount(el, { surface: scoped,
                  owner: { message: studyKey(key, String(index)), session, profile } }, component));
              };
              if (scoped.kind !== 'quiz' || !grounded || !topicId) {
                if (scoped.kind === 'quiz' && !topicId) el.createEl('small', { text: '未绑定来源' });
                attach();
                return;
              }
              scoped.topicId = topicId;
              const prepare = async () => {
                const previous = await this.port.study.load(studyKey(profile, session, surface.id));
                if (previous?.source && (previous.source.sourcePath !== grounded.path || previous.topic !== topicId
                  || previous.source.pageIndex !== page.pdfPage || !page.body.includes(previous.source.excerpt))) {
                  throw new Error('Question belongs to a different source or objective');
                }
                const source = previous?.source ?? await this.port.study.capture(grounded,
                  { start: page.start, text: page.body.slice(0, 1200), pdfPage: page.pdfPage });
                if (!active() || await this.port.study.status(source) !== 'valid') throw new Error();
                await this.port.study.save(studyKey(profile, session, scoped.id), { source, topic: topicId, excerpt: '' });
                attach();
              };
              void prepare().catch(() => el.setText('章节来源不可验证，请重新打开教材。'));
            },
          });
        }
        void ready.then(() => { body.scrollTop = restore; }).catch(() => body.setText(page.body));
        save();
      };
      this.reopen = () => render(state.page);
      render(initialPage !== undefined ? Math.max(0, Math.min(pages.length - 1, initialPage)) : pages[state.page] ? state.page : 0);
    } catch {
      if (epoch === this.epoch) this.pane.setText('无法读取教材，请检查文件和阅读记录。');
    }
  }
}
