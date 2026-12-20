import { createHash } from 'node:crypto';

import { type App, TFile, TFolder } from 'obsidian';

import type { EvidenceRef } from '@/core/knowledge/EvidenceRef';
import type {
  GraphSourceInput,
  KnowledgeGraphDraft,
  KnowledgeGraphMode,
} from '@/core/knowledge/KnowledgeGraphModels';
import { computeContentDigestHex } from '@/core/knowledge/ScopePolicy';
import type { TutorRuntimeServices } from '@/features/chat/ChatFeatureHost';
import { readPages } from '@/features/chat/view/BookSources';

import type { StudyContext } from './StudyContext';

export interface GraphGeneratorOptions {
  readonly app: App;
  readonly services: TutorRuntimeServices;
  readonly profileId: string;
  readonly sessionId?: string | null;
  readonly activeTopicId?: string;
  readonly study?: StudyContext;
  readonly getConversationExcerpt?: () => Promise<string> | string;
  readonly onDraftReady: (draft: KnowledgeGraphDraft) => void;
  readonly onStatus: (message: string) => void;
  readonly onClose: () => void;
}

export function parsePageRangeSpec(spec: string, totalPages: number): number[] {
  const cleaned = spec.trim();
  if (!cleaned || cleaned.toLowerCase() === 'all') {
    return Array.from({ length: Math.min(totalPages, 4) }, (_, i) => i + 1);
  }
  const picked = new Set<number>();
  for (const part of cleaned.split(',')) {
    const piece = part.trim();
    const range = /^(\d+)\s*-\s*(\d+)$/.exec(piece);
    if (range) {
      const start = Math.max(1, Math.min(totalPages, Number(range[1])));
      const end = Math.max(start, Math.min(totalPages, Number(range[2])));
      for (let p = start; p <= end && picked.size < 8; p += 1) picked.add(p);
    } else if (/^\d+$/.test(piece)) {
      const p = Number(piece);
      if (p >= 1 && p <= totalPages) picked.add(p);
    }
  }
  return [...picked].sort((a, b) => a - b);
}

const PIPELINE_STEPS = [
  '1. Select materials',
  '2. Parse sources',
  '3. Retrieve context',
  '4. AI extract concepts & relations',
  '5. Verify citations',
  '6. Draft preview',
] as const;

export function renderMultiSourceGenerator(container: HTMLElement, opts: GraphGeneratorOptions): void {
  container.empty();
  container.addClass('st-kg-generator');

  const header = container.createDiv({ cls: 'st-kg-gen-header' });
  header.createEl('strong', { text: 'Multi-source AI knowledge graph generator' });
  const closeBtn = header.createEl('button', { text: 'Close', attr: { type: 'button' } });
  closeBtn.onclick = opts.onClose;

  const pipelineEl = container.createDiv({ cls: 'st-kg-pipeline', attr: { role: 'status', 'aria-live': 'polite' } });
  const setPipelineStage = (activeIdx: number, detail = '') => {
    pipelineEl.empty();
    PIPELINE_STEPS.forEach((step, idx) => {
      const badge = pipelineEl.createSpan({
        cls: `st-kg-step${idx < activeIdx ? ' is-done' : idx === activeIdx ? ' is-active' : ''}`,
        text: step,
      });
      if (idx === activeIdx && detail) badge.setAttribute('title', detail);
    });
    if (detail) opts.onStatus(detail);
  };
  setPipelineStage(0);

  const metaRow = container.createDiv({ cls: 'st-kg-gen-row' });
  const activeFile = opts.app.workspace.getActiveFile();
  const titleInput = metaRow.createEl('input', {
    attr: { placeholder: 'Graph title...', 'aria-label': 'Generated graph title' },
  });
  titleInput.value = activeFile ? `${activeFile.basename} Knowledge Graph` : 'Multi-Source Knowledge Graph';

  const modeSelect = metaRow.createEl('select', { attr: { 'aria-label': 'Graph mode' } });
  modeSelect.createEl('option', { text: 'Knowledge graph', value: 'knowledge_graph' });
  modeSelect.createEl('option', { text: 'Collaborative mind map', value: 'mind_map' });

  const topics = opts.services.learningManagement?.listTopics() ?? [];
  const topicSelect = metaRow.createEl('select', { attr: { 'aria-label': 'Learning path context' } });
  topicSelect.createEl('option', { text: 'No learning path', value: '' });
  for (const topic of topics) {
    const opt = topicSelect.createEl('option', { text: `Path: ${topic.goal.title}`, value: topic.id });
    if (topic.id === opts.activeTopicId) opt.selected = true;
  }

  // Vault file picker (Markdown, PDF, EPUB)
  const filesSection = container.createEl('details', { cls: 'st-kg-gen-section' });
  filesSection.open = true;
  filesSection.createEl('summary', { text: 'Vault notes, PDF and book files' });
  const fileSearch = filesSection.createEl('input', {
    attr: { type: 'search', placeholder: 'Filter vault files (.md / .pdf / .epub)...', 'aria-label': 'Filter source files' },
  });
  const selectedPaths = new Set<string>(
    activeFile && ['md', 'pdf', 'epub'].includes(activeFile.extension) ? [activeFile.path] : [],
  );
  const fileListEl = filesSection.createDiv({ cls: 'st-kg-gen-list' });
  const renderFileList = () => {
    fileListEl.empty();
    const q = fileSearch.value.trim().toLowerCase();
    const candidates = opts.app.vault.getFiles()
      .filter(f => ['md', 'pdf', 'epub'].includes(f.extension) && (!q || f.path.toLowerCase().includes(q)))
      .slice(0, 24);
    if (candidates.length === 0) {
      fileListEl.createEl('small', { text: 'No matching .md / .pdf / .epub files.' });
      return;
    }
    for (const file of candidates) {
      const row = fileListEl.createEl('label', { cls: 'st-kg-check' });
      const cb = row.createEl('input', { attr: { type: 'checkbox' } });
      cb.checked = selectedPaths.has(file.path);
      cb.onchange = () => {
        if (cb.checked) selectedPaths.add(file.path);
        else selectedPaths.delete(file.path);
      };
      row.createSpan({ text: `[${file.extension.toUpperCase()}] ${file.path}` });
    }
  };
  fileSearch.oninput = renderFileList;
  renderFileList();

  const rangeRow = filesSection.createDiv({ cls: 'st-kg-gen-row' });
  const pdfPagesInput = rangeRow.createEl('input', {
    attr: { placeholder: 'PDF pages (e.g. 1-3, 5)', 'aria-label': 'PDF page range' },
  });
  const epubChaptersInput = rangeRow.createEl('input', {
    attr: { placeholder: 'Book chapters (e.g. 1-2)', 'aria-label': 'Book chapter range' },
  });

  // Folder selector
  const folderRow = container.createDiv({ cls: 'st-kg-gen-row' });
  const folderSelect = folderRow.createEl('select', { attr: { 'aria-label': 'Vault folder source' } });
  folderSelect.createEl('option', { text: 'No folder selected', value: '' });
  const folders = opts.app.vault.getAllLoadedFiles()
    .filter((f): f is TFolder => f instanceof TFolder && f.path !== '/' && !f.path.startsWith('.'))
    .slice(0, 40);
  for (const folder of folders) {
    folderSelect.createEl('option', { text: `Folder: ${folder.path}`, value: folder.path });
  }

  // Interactive Books picker
  const books = opts.services.surfacesManagement?.listBooks() ?? [];
  const selectedBooks = new Set<string>();
  if (books.length > 0) {
    const booksSection = container.createEl('details', { cls: 'st-kg-gen-section' });
    booksSection.createEl('summary', { text: `Interactive Books (${books.length})` });
    for (const book of books) {
      const row = booksSection.createEl('label', { cls: 'st-kg-check' });
      const cb = row.createEl('input', { attr: { type: 'checkbox' } });
      cb.onchange = () => {
        if (cb.checked) selectedBooks.add(book.id);
        else selectedBooks.delete(book.id);
      };
      row.createSpan({ text: `${book.title} (${book.chapters.length} ch)` });
    }
  }

  // Indexed Knowledge Bases & HybridRetrievalService RAG
  const kbs = opts.services.knowledgeManagement?.listKnowledgeBases() ?? [];
  const selectedKbs = new Set<string>();
  if (kbs.length > 0) {
    const kbSection = container.createEl('details', { cls: 'st-kg-gen-section' });
    kbSection.createEl('summary', { text: `Indexed Knowledge Bases (${kbs.length})` });
    for (const kb of kbs) {
      const row = kbSection.createEl('label', { cls: 'st-kg-check' });
      const cb = row.createEl('input', { attr: { type: 'checkbox' } });
      cb.onchange = () => {
        if (cb.checked) selectedKbs.add(kb.id);
        else selectedKbs.delete(kb.id);
      };
      row.createSpan({ text: `${kb.name} (${Object.keys(kb.documents).length} docs)` });
    }
  }

  const ragRow = container.createDiv({ cls: 'st-kg-gen-row' });
  const ragQueryInput = ragRow.createEl('input', {
    attr: { placeholder: 'Knowledge retrieval query (optional)...', 'aria-label': 'Knowledge retrieval query' },
  });

  // Conversation + Learning Path checkboxes
  const contextRow = container.createDiv({ cls: 'st-book-actions' });
  const includeConvLabel = contextRow.createEl('label', { cls: 'st-kg-check' });
  const includeConvCb = includeConvLabel.createEl('input', { attr: { type: 'checkbox' } });
  includeConvCb.checked = Boolean(opts.getConversationExcerpt);
  includeConvLabel.createSpan({ text: 'Include active AI conversation' });

  const includePathLabel = contextRow.createEl('label', { cls: 'st-kg-check' });
  const includePathCb = includePathLabel.createEl('input', { attr: { type: 'checkbox' } });
  includePathCb.checked = Boolean(opts.activeTopicId);
  includePathLabel.createSpan({ text: 'Include selected learning path objectives' });

  const instructionsInput = container.createEl('textarea', {
    attr: { placeholder: 'Optional extraction instructions (focus on prerequisites and caveats)...', 'aria-label': 'Generation instructions', rows: '2' },
  });

  const actionRow = container.createDiv({ cls: 'st-book-actions' });
  const generateBtn = actionRow.createEl('button', { text: 'Generate draft graph', cls: 'mod-cta', attr: { type: 'button' } });
  const cancelBtn = actionRow.createEl('button', { text: 'Cancel', attr: { type: 'button' } });
  cancelBtn.disabled = true;

  let activeAbort: AbortController | null = null;
  cancelBtn.onclick = () => {
    activeAbort?.abort();
    opts.onStatus('Graph generation canceled.');
  };

  generateBtn.onclick = async () => {
    const kg = opts.services.knowledgeGraph;
    if (!kg || activeAbort) return;
    const ac = new AbortController();
    activeAbort = ac;
    generateBtn.disabled = true;
    cancelBtn.disabled = false;

    try {
      const sources: GraphSourceInput[] = [];
      const warnings: string[] = [];
      setPipelineStage(1, 'Parsing selected materials...');

      // 1. Selected vault files (.md, .pdf, .epub)
      for (const path of selectedPaths) {
        if (ac.signal.aborted) return;
        const file = opts.app.vault.getAbstractFileByPath(path);
        if (!(file instanceof TFile)) continue;
        try {
          if (file.extension === 'md') {
            const raw = await opts.app.vault.read(file);
            const excerpt = raw.slice(0, 1200);
            const digest = await computeContentDigestHex(raw);
            const ref: EvidenceRef = {
              evidenceId: `src:kg:md:${createHash('sha256').update(`${path}:${digest}`).digest('hex').slice(0, 16)}`,
              kind: 'markdown_paragraph',
              kbId: 'obsidian-vault',
              documentKey: path,
              sourcePath: path,
              contentDigest: digest,
              excerpt,
              obsidianLinkText: path,
            };
            opts.services.knowledgeManagement?.registerSourceEvidence?.(ref);
            opts.study?.access.register(ref);
            sources.push({
              title: file.basename,
              path: file.path,
              content: raw.slice(0, 3200),
              sourceKind: 'markdown',
              evidenceRef: ref,
              verified: true,
            });
          } else if (file.extension === 'pdf') {
            const bin = await opts.app.vault.readBinary(file);
            if (ac.signal.aborted) return;
            const digest = createHash('sha256').update(new Uint8Array(bin)).digest('hex');
            const requested = parsePageRangeSpec(pdfPagesInput.value, 999);
            const pages = await readPages(opts.app, file, {
              data: bin,
              pageIndices: requested.length > 0 ? requested : [1, 2, 3, 4],
              signal: ac.signal,
            });
            for (const page of pages) {
              const pNum = page.pdfPage ?? 1;
              if (!page.body.trim()) continue;
              const excerpt = page.body.slice(0, 1000);
              const registered = opts.services.knowledgeManagement?.registerPdfEvidence?.({
                sourcePath: file.path,
                pageIndex: pNum,
                excerpt,
              });
              const ref: EvidenceRef = registered?.ref
                ? { ...registered.ref, contentDigest: digest, excerpt }
                : {
                    evidenceId: `src:kg:pdf:${pNum}:${digest.slice(0, 12)}`,
                    kind: 'pdf_page',
                    kbId: 'obsidian-vault-pdf',
                    documentKey: file.path,
                    sourcePath: file.path,
                    pageIndex: pNum,
                    contentDigest: digest,
                    excerpt,
                    obsidianLinkText: `${file.path}#page=${pNum}`,
                  };
              opts.services.knowledgeManagement?.registerSourceEvidence?.(ref);
              sources.push({
                title: `${file.basename} (p.${pNum})`,
                path: file.path,
                content: page.body.slice(0, 1800),
                sourceKind: 'pdf',
                pageRange: String(pNum),
                evidenceRef: ref,
                verified: true,
              });
            }
          } else if (file.extension === 'epub') {
            const chapters = await readPages(opts.app, file);
            const picked = parsePageRangeSpec(epubChaptersInput.value, chapters.length);
            for (const cIdx of picked) {
              const ch = chapters[cIdx - 1];
              if (!ch?.body.trim()) continue;
              sources.push({
                title: `${file.basename} — ${ch.title}`,
                path: file.path,
                content: ch.body.slice(0, 1800),
                sourceKind: 'epub',
                chapter: ch.title,
                verified: false,
              });
            }
          }
        } catch (err: unknown) {
          warnings.push(`Failed to parse ${path}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }

      // 2. Folder (.md files inside selected folder, bounded cap of 5)
      if (folderSelect.value) {
        const folder = opts.app.vault.getAbstractFileByPath(folderSelect.value);
        if (folder instanceof TFolder) {
          const mdFiles = opts.app.vault.getFiles()
            .filter(f => f.extension === 'md' && f.path.startsWith(`${folder.path}/`) && !selectedPaths.has(f.path))
            .slice(0, 5);
          for (const file of mdFiles) {
            if (ac.signal.aborted) return;
            const raw = await opts.app.vault.read(file);
            const digest = await computeContentDigestHex(raw);
            const ref: EvidenceRef = {
              evidenceId: `src:kg:folder:${createHash('sha256').update(`${file.path}:${digest}`).digest('hex').slice(0, 16)}`,
              kind: 'markdown_paragraph',
              kbId: 'obsidian-vault',
              documentKey: file.path,
              sourcePath: file.path,
              contentDigest: digest,
              excerpt: raw.slice(0, 800),
              obsidianLinkText: file.path,
            };
            opts.services.knowledgeManagement?.registerSourceEvidence?.(ref);
            sources.push({
              title: file.basename,
              path: file.path,
              content: raw.slice(0, 1500),
              sourceKind: 'folder',
              evidenceRef: ref,
              verified: true,
            });
          }
        }
      }

      // 3. Interactive Books
      for (const bookId of selectedBooks) {
        const book = books.find(b => b.id === bookId);
        if (!book) continue;
        const text = book.chapters
          .flatMap(ch => ch.pages.map(p => `[${ch.title} / ${p.title}]\n${p.blocks.map(b => `${b.title}: ${b.content}`).join('\n')}`))
          .join('\n\n')
          .slice(0, 2600);
        if (text.trim()) {
          sources.push({
            title: `Book: ${book.title}`,
            content: text,
            sourceKind: 'book',
            verified: false,
          });
        }
      }

      // 4. Knowledge Bases & HybridRetrievalService
      setPipelineStage(2, 'Retrieving indexed knowledge base context...');
      for (const kbId of selectedKbs) {
        const kb = kbs.find(k => k.id === kbId);
        if (!kb) continue;
        for (const doc of Object.values(kb.documents).slice(0, 3)) {
          let content = '';
          let evidenceRef: EvidenceRef | undefined;
          const file = opts.app.vault.getAbstractFileByPath(doc.sourcePath);
          if (file instanceof TFile && file.extension === 'md') {
            content = (await opts.app.vault.read(file)).slice(0, 1600);
          } else if (opts.services.knowledgeManagement) {
            const hit = await opts.services.knowledgeManagement.searchRag({ query: doc.title || kb.name }).catch(() => null);
            const matched = hit?.evidence.find(e =>
              e.documentKey === doc.documentKey || (Boolean(doc.sourcePath) && e.sourcePath === doc.sourcePath),
            );
            if (matched) {
              content = matched.excerpt.slice(0, 1600);
              evidenceRef = matched;
            }
          }
          sources.push({
            title: `${kb.name}: ${doc.title}`,
            path: doc.sourcePath,
            content: content || `Indexed document "${doc.title}" (${doc.chunkCount} chunks, digest ${doc.contentDigest.slice(0, 8)}).`,
            sourceKind: 'knowledge_base',
            ...(evidenceRef ? { evidenceRef } : {}),
            verified: Boolean(evidenceRef),
          });
        }
      }
      const ragQuery = ragQueryInput.value.trim();
      if (ragQuery && opts.services.knowledgeManagement) {
        const ragRes = await opts.services.knowledgeManagement.searchRag({ query: ragQuery });
        if (ragRes.warning) warnings.push(ragRes.warning);
        for (const ref of ragRes.evidence.slice(0, 5)) {
          sources.push({
            title: `RAG: ${ref.sourcePath}`,
            path: ref.sourcePath,
            content: ref.excerpt,
            sourceKind: 'rag',
            evidenceRef: ref,
            verified: true,
          });
        }
      }

      // 5. Learning path objectives
      const chosenTopicId = topicSelect.value || undefined;
      if (includePathCb.checked && chosenTopicId) {
        const topic = topics.find(t => t.id === chosenTopicId);
        if (topic) {
          const text = topic.modules
            .map(m => `${m.title}: ${m.objectives.map(o => `${o.title} (${o.description})`).join('; ')}`)
            .join('\n');
          sources.push({
            title: `Learning Path: ${topic.goal.title}`,
            content: text.slice(0, 2200),
            sourceKind: 'learning_path',
            verified: true,
          });
        }
      }

      // 6. Active AI conversation
      let conversationExcerpt = '';
      if (includeConvCb.checked && opts.getConversationExcerpt) {
        conversationExcerpt = (await opts.getConversationExcerpt()).trim();
      }

      if (ac.signal.aborted) return;
      setPipelineStage(3, 'Extracting concepts and relations with AI...');

      const draft = await kg.generateGraphDraft({
        title: titleInput.value.trim() || 'Knowledge Graph',
        mode: modeSelect.value as KnowledgeGraphMode,
        profileId: opts.profileId,
        sessionId: opts.sessionId ?? undefined,
        topicId: chosenTopicId,
        sources,
        ...(conversationExcerpt ? { conversationExcerpt } : {}),
        ...(instructionsInput.value.trim() ? { instructions: instructionsInput.value.trim() } : {}),
      }, ac.signal);

      if (ac.signal.aborted) return;
      setPipelineStage(5, draft.aiGenerated
        ? `AI draft ready (${draft.graph.nodes.length} nodes, ${draft.graph.edges.length} edges). Review provenance & approve.`
        : `Deterministic fallback draft ready (${draft.fallbackReason ?? 'AI unavailable'}). Review before saving.`);

      const mergedDraft: KnowledgeGraphDraft = warnings.length > 0
        ? { ...draft, warnings: [...warnings, ...(draft.warnings ?? [])] }
        : draft;
      opts.onDraftReady(mergedDraft);
    } catch (err: unknown) {
      if (ac.signal.aborted) return;
      opts.onStatus(`Generation failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      activeAbort = null;
      generateBtn.disabled = false;
      cancelBtn.disabled = true;
    }
  };
}
