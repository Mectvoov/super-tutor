import { createHash } from 'node:crypto';

import { type App, loadPdfJs, MarkdownView, type TFile } from 'obsidian';

import type { EvidenceRef } from '@/core/knowledge/EvidenceRef';
import { computeContentDigestHex } from '@/core/knowledge/ScopePolicy';
import { t } from '@/i18n/i18n';

export interface StudyDraft {
  excerpt: string;
  source?: EvidenceRef;
  expanded?: string;
  topic?: string;
}

export interface StudyAccess {
  read(key: string): Promise<unknown>;
  write(key: string, value: unknown): Promise<void>;
  register(ref: EvidenceRef): EvidenceRef;
  pdf(path: string): Promise<{page: number; selectedText?: string} | undefined>;
}

export function studyKey(profile: string, session: string, lesson = '') {
  return createHash('sha256').update(JSON.stringify(['study-v1', profile, session, lesson])).digest('hex');
}

export function verifiedQuote(text: string, quote: string) {
  const normalize = (value: string) => value.trim().replace(/\s+/g, ' ');
  return !!normalize(quote) && normalize(text).includes(normalize(quote));
}

export function markdownLocation(text: string, offset: number) {
  const preceding = text.slice(0, offset).split('\n');
  const heading = text.slice(0, text.indexOf('\n', offset) < 0 ? text.length : text.indexOf('\n', offset))
    .split('\n').reverse().map(line => /^#{1,6}\s+(.+)$/.exec(line)?.[1]).find(Boolean);
  return { heading, line: preceding.length };
}

interface PdfDocument {
  getPage(page: number): Promise<{getTextContent(): Promise<{items: {str?: string}[]}>}>;
  destroy(): Promise<void>;
}

export function isStudySource(value: unknown): value is EvidenceRef {
  if (!value || typeof value !== 'object') return false;
  const ref = value as Partial<EvidenceRef>;
  return typeof ref.sourcePath === 'string' && !ref.sourcePath.split('/').some(part => !part || part.startsWith('.'))
    && typeof ref.excerpt === 'string' && ref.excerpt.length <= 1200 && typeof ref.evidenceId === 'string'
    && typeof ref.contentDigest === 'string' && (ref.kind === 'markdown_paragraph' || ref.kind === 'pdf_page');
}

export class StudyContext {
  private readonly writes = new Map<string, Promise<void>>();

  constructor(private readonly app: App, readonly access: StudyAccess) {}

  save(key: string, value: StudyDraft): Promise<void> {
    const next = (this.writes.get(key) ?? Promise.resolve()).catch(() => undefined).then(() => this.access.write(key, value));
    this.writes.set(key, next);
    const done = () => { if (this.writes.get(key) === next) this.writes.delete(key); };
    void next.then(done, done);
    return next;
  }

  async load(key: string): Promise<StudyDraft | undefined> {
    await this.writes.get(key);
    const data = await this.access.read(key) as Partial<StudyDraft> | undefined;
    if (typeof data?.excerpt !== 'string' || data.excerpt.length > 1200) return;
    return {
      excerpt: data.excerpt,
      source: isStudySource(data.source) ? data.source : undefined,
      expanded: typeof data.expanded === 'string' ? data.expanded : undefined,
      topic: typeof data.topic === 'string' ? data.topic : undefined,
    };
  }

  async capture(file: TFile, range?: { start: number; text: string; pdfPage?: number }): Promise<EvidenceRef> {
    const path = file.path;
    let excerpt: string;
    let contentDigest: string;
    let pageIndex: number | undefined;
    let heading: string | undefined;
    let line: number | undefined;
    if (file.extension === 'pdf') {
      const visible = this.app.workspace.getLeavesOfType('pdf').find(leaf => leaf.getViewState().state?.file === path);
      const view = visible ? await this.access.pdf(path) : undefined;
      pageIndex = range?.pdfPage ?? view?.page ?? 1;
      const data = await this.app.vault.readBinary(file);
      contentDigest = createHash('sha256').update(new Uint8Array(data)).digest('hex');
      const pdf = await loadPdfJs() as { getDocument(data: {data: ArrayBuffer; isEvalSupported: false}): {promise: Promise<PdfDocument>} };
      const document = await pdf.getDocument({ data, isEvalSupported: false }).promise;
      try {
        const page = await document.getPage(pageIndex);
        const text = (await page.getTextContent()).items.map(item => item.str ?? '').join(' ').trim();
        const selected = range?.text ?? view?.selectedText;
        if (selected && !verifiedQuote(text, selected)) throw new Error(t('study.invalidSource'));
        excerpt = (selected ?? text).slice(0, 1200);
      } finally { await document.destroy(); }
    } else {
      const text = await this.app.vault.read(file);
      const editor = this.app.workspace.getLeavesOfType('markdown').map(leaf => leaf.view)
        .find((view): view is MarkdownView => view instanceof MarkdownView && view.file?.path === path && view.editor.somethingSelected())?.editor;
      const offset = range?.start ?? (editor ? editor.posToOffset(editor.getCursor('from')) : 0);
      excerpt = (range?.text ?? editor?.getSelection() ?? text).slice(0, 1200);
      if (text.slice(offset, offset + excerpt.length) !== excerpt) throw new Error(t('study.invalidSource'));
      contentDigest = await computeContentDigestHex(text);
      ({ heading, line } = markdownLocation(text, offset));
    }
    if (!excerpt.trim() || file.path !== path) throw new Error(t('study.invalidSource'));
    const evidenceId = 'src:lesson:' + studyKey(path, contentDigest, JSON.stringify([pageIndex, line, excerpt]));
    return this.access.register({
      evidenceId, kind: pageIndex ? 'pdf_page' : 'markdown_paragraph', kbId: pageIndex ? 'obsidian-vault-pdf' : 'obsidian-vault',
      documentKey: path, sourcePath: path, contentDigest, excerpt, heading, pageIndex, paragraphIndex: line,
      obsidianLinkText: path + (pageIndex ? '#page=' + pageIndex : heading ? '#' + heading : ''),
    });
  }

  async status(ref: EvidenceRef): Promise<'valid' | 'missing' | 'changed'> {
    if (!isStudySource(ref)) return 'missing';
    const file = this.app.vault.getFileByPath(ref.sourcePath);
    if (!file) return 'missing';
    const digest = file.extension === 'pdf'
      ? createHash('sha256').update(new Uint8Array(await this.app.vault.readBinary(file))).digest('hex')
      : await computeContentDigestHex(await this.app.vault.read(file));
    return digest === ref.contentDigest ? 'valid' : 'changed';
  }

  async citation(container: HTMLElement, ref: EvidenceRef): Promise<void> {
    if (!isStudySource(ref)) return;
    this.access.register(ref);
    const button = container.createEl('button', { text: ref.obsidianLinkText, attr: { type: 'button', title: ref.excerpt } });
    const status = container.createDiv({ attr: { role: 'status' } });
    const check = async () => {
      const value = await this.status(ref).catch(() => 'missing' as const);
      status.setText(t(`study.${value}`));
      return value;
    };
    button.onclick = async () => {
      if (await check() === 'missing') return;
      const file = this.app.vault.getFileByPath(ref.sourcePath);
      if (file) await this.app.workspace.getLeaf('tab').openFile(file, { eState: ref.pageIndex
        ? { subpath: '#page=' + ref.pageIndex } : { line: Math.max(0, (ref.paragraphIndex ?? 1) - 1) } });
    };
    await check();
  }
}
