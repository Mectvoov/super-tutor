import { type App, Component, MarkdownRenderer, type TFile } from 'obsidian';

import { chapters } from '@/core/surfaces/BookRegistry';
import type { BookBlock } from '@/core/surfaces/SurfaceModels';
import type { TutorRuntimeServices } from '@/features/chat/ChatFeatureHost';
import { studyKey } from '@/features/interactive/StudyContext';

import { renderContent } from './BookContent';
import type { LearningWorkspacePort } from './LearningWorkspace';

interface Page {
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
}

export class BookReader {
  private component?: Component;
  private epoch = 0;
  private pending = Promise.resolve();
  private scope = '';
  private readonly menu: HTMLElement;
  private readonly pane: HTMLElement;

  constructor(private app: App, private services: TutorRuntimeServices, private port: LearningWorkspacePort,
    nav: HTMLElement, host: HTMLElement, private session: () => string | null, private topic: () => string, private show: () => void) {
    this.menu = nav.createDiv({ cls: 'st-reader-menu' });
    this.pane = host.createDiv({ cls: 'st-reader' });
  }

  dispose() {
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
    const refresh = () => {
      list.empty();
      const match = (name: string) => name.toLowerCase().includes(filter.value.toLowerCase());
      const files = this.app.vault.getMarkdownFiles().filter(f => match(f.path)).slice(0, 60);
      for (const book of this.services.surfacesManagement?.listBooks() ?? []) {
        if (!match(book.title)) continue;
        list.createEl('button', { text: book.title }).onclick = () => {
          const pages = book.chapters.flatMap(c => c.pages.map(p => ({ title: c.title + ' / ' + p.title,
            blocks: p.blocks, start: 0, body: p.blocks.map(b => b.content).join('\n') })));
          void this.open('book:' + book.id, pages);
        };
      }
      for (const file of files) list.createEl('button', { text: file.path }).onclick = () => { void this.open(file.path, [], file); };
    };
    filter.oninput = refresh;
    catalog.ontoggle = () => { if (catalog.open) refresh(); };
  }

  private async open(id: string, pages: Page[], file?: TFile) {
    const epoch = ++this.epoch;
    this.component?.unload();
    this.show();
    this.pane.setText('正在读取…');
    const key = studyKey(this.scope, id, 'reader-v1');
    try {
      if (file) pages = chapters(await this.app.vault.read(file)).map(ch => ({ ...ch, blocks: [] }));
      await this.pending;
      const saved = await this.port.study.access.read(key) as Reading | undefined;
      if (epoch !== this.epoch) return;
      if (!pages.length) throw new Error();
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
        const body = this.pane.createEl('article');
        const note = this.pane.createEl('textarea', { attr: { placeholder: '私人批注', 'aria-label': '私人批注' } });
        note.value = state.notes[index] ?? '';
        note.onchange = () => { state.notes[index] = note.value; save(); };
        const restore = state.scroll;
        body.onscroll = () => { state.scroll = body.scrollTop; save(); };
        const ready = file ? MarkdownRenderer.render(this.app, page.body, body, file.path, component) : Promise.resolve();
        for (const block of page.blocks) {
          const prefix = studyKey(key, String(index), block.id);
          renderContent(body, block, {
            get: name => state.flags[prefix + name],
            put: (name, value) => { if (component === this.component) { state.flags[prefix + name] = value; save(); } },
            media: path => {
              const asset = this.app.vault.getFileByPath(path);
              return asset ? this.app.vault.getResourcePath(asset) : undefined;
            },
            topic: this.topic,
            progress: () => {
              const info = this.port.inspect(this.topic());
              return ['证据 ' + info.evidence, '提示 ' + info.hints, ...info.errors].join(' · ');
            },
            mount: (el, surface) => {
              const session = this.session();
              const profile = this.services.platformManagement?.getActiveProfile().id ?? 'default';
              if (!session || !this.port.bookRuntime || studyKey(profile, session) !== this.scope) return;
              const scoped = { ...surface, id: studyKey(prefix, JSON.stringify(surface), this.topic()) };
              component.register(this.port.bookRuntime.mount(el, { surface: scoped, owner: { message: key, session, profile } }, component));
            },
          });
        }
        void ready.then(() => { body.scrollTop = restore; }).catch(() => body.setText(page.body));
        save();
      };
      render(pages[state.page] ? state.page : 0);
    } catch {
      if (epoch === this.epoch) this.pane.setText('无法读取教材，请检查文件和阅读记录。');
    }
  }
}
