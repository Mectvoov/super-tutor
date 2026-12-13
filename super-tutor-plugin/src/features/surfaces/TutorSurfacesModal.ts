import { type App, Modal, Notice } from 'obsidian';

import {
  type CoWriterProposal,
  DEEP_QUESTION_TYPES,
  type DeepQuestionType,
  type ReadingMediaKind,
  type VisualizationArtifact,
  VISUALIZER_IDS,
  type VisualizerId,
} from '@/core/surfaces/SurfaceModels';
import type { TutorSurfacesManagementPort } from '@/features/chat/ChatFeatureHost';
import { renderBookBlock } from '@/features/surfaces/BookBlockRenderer';
import { renderVisualizationArtifact } from '@/features/surfaces/VisualizationRenderer';
import { t } from '@/i18n/i18n';

type SurfaceTabId = 'reading' | 'books' | 'notebooks' | 'questions' | 'solve' | 'journal' | 'research' | 'visuals';

/**
 * Obsidian-native Learning Surfaces Hub covering Reading & Video, Interactive Books
 * (all 19 block types + inline block edit + Page Chat), Notebooks & Co-Writer +
 * Source-Linked Flashcards, Deep Questions / Exam Mimic, Deep Solve (progressive hints +
 * follow-up), Learning Journal, Deep Research, and Visualizers.
 */
export class TutorSurfacesModal extends Modal {
  private activeTab: SurfaceTabId = 'reading';
  private outputText = '';
  private lastVisualization: VisualizationArtifact | null = null;
  private selectedBookId: string | null = null;
  private selectedNotebookId: string | null = null;
  private pendingCoWriter: CoWriterProposal | null = null;
  private activeSolveId: string | null = null;
  private activeResearchId: string | null = null;

  constructor(
    app: App,
    private readonly port: TutorSurfacesManagementPort,
  ) {
    super(app);
  }

  onOpen(): void {
    this.render();
  }

  onClose(): void {
    this.contentEl.empty();
  }

  private render(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl('h2', { text: 'Learning surfaces hub' });

    const nav = contentEl.createDiv();
    const tabs: readonly { readonly id: SurfaceTabId; readonly label: string }[] = [
      { id: 'reading', label: 'Reading' },
      { id: 'books', label: 'Books' },
      { id: 'notebooks', label: 'Notebooks' },
      { id: 'questions', label: 'Questions' },
      { id: 'solve', label: 'Deep solve' },
      { id: 'journal', label: 'Journal' },
      { id: 'research', label: 'Research' },
      { id: 'visuals', label: 'Visuals and media' },
    ];
    for (const tab of tabs) {
      const btn = nav.createEl('button', { text: tab.label, attr: { type: 'button' } });
      btn.addEventListener('click', () => {
        this.activeTab = tab.id;
        this.render();
      });
    }

    if (this.activeTab === 'reading') {
      this.renderReadingTab(contentEl);
    } else if (this.activeTab === 'books') {
      this.renderBooksTab(contentEl);
    } else if (this.activeTab === 'notebooks') {
      this.renderNotebooksTab(contentEl);
    } else if (this.activeTab === 'questions') {
      this.renderQuestionsTab(contentEl);
    } else if (this.activeTab === 'solve') {
      this.renderSolveTab(contentEl);
    } else if (this.activeTab === 'journal') {
      this.renderJournalTab(contentEl);
    } else if (this.activeTab === 'research') {
      this.renderResearchTab(contentEl);
    } else {
      this.renderVisualsTab(contentEl);
    }

    if (this.outputText) {
      contentEl.createEl('pre', { text: this.outputText });
    }
    if (this.lastVisualization && this.activeTab === 'visuals') {
      renderVisualizationArtifact(contentEl, this.lastVisualization);
    }
  }

  private renderReadingTab(contentEl: HTMLElement): void {
    const stats = this.port.getReadingAnalytics();
    contentEl.createEl('p', {
      text: `Reading analytics: ${stats.totalItems} items, ${stats.completedItems} completed, ${stats.totalHighlights} highlights, ${stats.totalMinutesSpent} min.`,
    });

    const addRow = contentEl.createDiv();
    const titleInput = addRow.createEl('input', { attr: { type: 'text', placeholder: 'Resource title' } });
    const pathInput = addRow.createEl('input', { attr: { type: 'text', placeholder: 'Vault path or video link' } });
    const kindSelect = addRow.createEl('select');
    const kinds: readonly ReadingMediaKind[] = ['markdown', 'pdf', 'epub', 'video'];
    for (const k of kinds) {
      kindSelect.createEl('option', { text: k, attr: { value: k } });
    }
    const saveBtn = addRow.createEl('button', { text: 'Log reading session', attr: { type: 'button' } });
    saveBtn.addEventListener('click', () => {
      const title = titleInput.value.trim();
      const sourcePath = pathInput.value.trim();
      if (!title || !sourcePath) return;
      void this.port.upsertReadingSession({
        id: `read_${Date.now()}`,
        title,
        mediaKind: kindSelect.value as ReadingMediaKind,
        sourcePath,
        progressPercent: 10,
        addedMinutes: 5,
      }).then(() => {
        new Notice(`Saved reading session "${title}".`);
        this.render();
      });
    });

    const sessions = this.port.listReadingSessions();
    const ul = contentEl.createEl('ul');
    for (const s of sessions) {
      const li = ul.createEl('li', {
        text: `${s.title} (${s.mediaKind}, ${s.progressPercent}%, ${s.lastLocation}, ${s.highlights.length} highlights) `,
      });
      const excerpt = li.createEl('textarea', { attr: {
        placeholder: t('ecosystem.lessonExcerpt'), 'aria-label': t('ecosystem.lessonExcerpt'), maxlength: '1200',
      } });
      const hlBtn = li.createEl('button', { text: 'Add highlight', attr: { type: 'button' } });
      hlBtn.addEventListener('click', () => {
        if (!excerpt.value.trim()) return;
        void this.port.addReadingHighlight(s.id, {
          quote: excerpt.value.trim(),
          location: s.lastLocation,
        }).then(() => {
          new Notice('Added highlight.');
          this.render();
        });
      });
      const explainBtn = li.createEl('button', { text: 'Explain excerpt', attr: { type: 'button' } });
      explainBtn.addEventListener('click', () => {
        if (!excerpt.value.trim()) return;
        void this.port.explainReadingExcerpt(s.id, excerpt.value.trim()).then(reply => {
          this.outputText = reply;
          this.render();
        });
      });
    }
  }

  private renderBooksTab(contentEl: HTMLElement): void {
    const row = contentEl.createDiv();
    const titleInput = row.createEl('input', { attr: { type: 'text', placeholder: 'Interactive book title' } });
    const goalInput = row.createEl('input', { attr: { type: 'text', placeholder: 'Book learning goal' } });
    const genBtn = row.createEl('button', { text: 'Generate book', attr: { type: 'button' } });
    genBtn.addEventListener('click', () => {
      const title = titleInput.value.trim();
      if (!title) return;
      void this.port.generateBook({
        id: `book_${Date.now()}`,
        title,
        goal: goalInput.value.trim() || title,
      }).then(book => {
        this.selectedBookId = book.id;
        this.outputText = this.port.exportBookMarkdown(book.id);
        new Notice(`Generated interactive book "${book.title}".`);
        this.render();
      });
    });

    const books = this.port.listBooks();
    if (!this.selectedBookId && books.length > 0) {
      this.selectedBookId = books[0].id;
    }
    const ul = contentEl.createEl('ul');
    for (const b of books) {
      const li = ul.createEl('li', { text: `${b.title} (${b.chapters.length} chapters, depth: ${b.depth}) ` });
      const openBtn = li.createEl('button', { text: 'Open', attr: { type: 'button' } });
      openBtn.addEventListener('click', () => {
        this.selectedBookId = b.id;
        this.render();
      });
    }

    const activeBook = books.find(b => b.id === this.selectedBookId);
    const firstPage = activeBook?.chapters[0]?.pages[0];
    if (activeBook && firstPage) {
      contentEl.createEl('h3', { text: `${activeBook.title} — ${firstPage.title}` });
      for (const block of firstPage.blocks) {
        renderBookBlock(contentEl, block, {
          onEditBlock: (blockId, newContent) => {
            void this.port.editBookBlock(activeBook.id, blockId, newContent).then(() => {
              new Notice('Saved block edit.');
              this.render();
            });
          },
        });
      }

      const chatRow = contentEl.createDiv();
      const chatInput = chatRow.createEl('input', { attr: { type: 'text', placeholder: 'Ask page chat about this page' } });
      const chatBtn = chatRow.createEl('button', { text: 'Ask page chat', attr: { type: 'button' } });
      chatBtn.addEventListener('click', () => {
        const q = chatInput.value.trim();
        if (!q) return;
        void this.port.bookPageChat(activeBook.id, firstPage.id, q).then(reply => {
          this.outputText = reply;
          this.render();
        });
      });
    }
  }

  private renderNotebooksTab(contentEl: HTMLElement): void {
    const createRow = contentEl.createDiv();
    const nbInput = createRow.createEl('input', { attr: { type: 'text', placeholder: 'New notebook title' } });
    const createBtn = createRow.createEl('button', { text: 'Create notebook', attr: { type: 'button' } });
    createBtn.addEventListener('click', () => {
      const title = nbInput.value.trim();
      if (!title) return;
      void this.port.createNotebook(`nb_${Date.now()}`, title).then(nb => {
        this.selectedNotebookId = nb.id;
        new Notice(`Created notebook "${nb.name}".`);
        this.render();
      });
    });

    const notebooks = this.port.listNotebooks();
    if (!this.selectedNotebookId && notebooks.length > 0) {
      this.selectedNotebookId = notebooks[0].id;
    }
    const ul = contentEl.createEl('ul');
    for (const nb of notebooks) {
      ul.createEl('li', { text: `${nb.name} (${nb.entries.length} entries)` });
    }

    if (this.selectedNotebookId) {
      const nbId = this.selectedNotebookId;
      const entryRow = contentEl.createDiv();
      const eTitle = entryRow.createEl('input', { attr: { type: 'text', placeholder: 'Note entry title' } });
      const eBody = entryRow.createEl('input', { attr: { type: 'text', placeholder: 'Note entry content' } });
      const saveEntryBtn = entryRow.createEl('button', { text: 'Add entry', attr: { type: 'button' } });
      saveEntryBtn.addEventListener('click', () => {
        const title = eTitle.value.trim();
        const content = eBody.value.trim();
        if (!title || !content) return;
        void this.port.saveNotebookEntry(nbId, { title, content }).then(() => {
          new Notice('Saved notebook entry.');
          this.render();
        });
      });
    }

    contentEl.createEl('h3', { text: 'Co-writer and flashcards' });
    const cwRow = contentEl.createDiv();
    const notePathInput = cwRow.createEl('input', { attr: { type: 'text', placeholder: 'Target note path (e.g. Study/summary.md)' } });
    const instrInput = cwRow.createEl('input', { attr: { type: 'text', placeholder: 'Co-writer instruction or source excerpt' } });
    const propBtn = cwRow.createEl('button', { text: 'Propose edit', attr: { type: 'button' } });
    propBtn.addEventListener('click', () => {
      const targetNotePath = notePathInput.value.trim();
      const instruction = instrInput.value.trim();
      if (!targetNotePath || !instruction) return;
      void this.port.proposeCoWriterEdit({
        targetNotePath,
        mode: 'append',
        instruction,
      }).then(prop => {
        this.pendingCoWriter = prop;
        this.outputText = prop.proposedText;
        this.render();
      });
    });
    const fcBtn = cwRow.createEl('button', { text: 'Generate flashcards', attr: { type: 'button' } });
    fcBtn.addEventListener('click', () => {
      const notePath = notePathInput.value.trim() || 'Study/Notes.md';
      const sourceContent = instrInput.value.trim();
      if (!sourceContent) return;
      void this.port.generateFlashcardsFromSource({
        notePath,
        sourceContent,
        count: 3,
      }).then(cards => {
        this.outputText = `Created ${cards.length} source-linked flashcard(s) for ${notePath}.`;
        new Notice(this.outputText);
        this.render();
      });
    });

    if (this.pendingCoWriter) {
      const prop = this.pendingCoWriter;
      const applyBtn = contentEl.createEl('button', { text: 'Authorize and apply co-writer edit', attr: { type: 'button' } });
      applyBtn.addEventListener('click', () => {
        void this.port.applyCoWriterProposal(prop.proposalId, { authorized: true }).then(() => {
          this.pendingCoWriter = null;
          new Notice(`Applied co-writer edit to ${prop.targetNotePath}.`);
          this.render();
        }).catch((err: unknown) => {
          this.outputText = err instanceof Error ? err.message : String(err);
          new Notice(this.outputText);
          this.render();
        });
      });
    }
  }

  private renderQuestionsTab(contentEl: HTMLElement): void {
    const row = contentEl.createDiv();
    const topicInput = row.createEl('input', { attr: { type: 'text', placeholder: 'Question topic' } });
    const typeSelect = row.createEl('select');
    for (const qt of DEEP_QUESTION_TYPES) {
      typeSelect.createEl('option', { text: qt, attr: { value: qt } });
    }
    const genBtn = row.createEl('button', { text: 'Generate questions', attr: { type: 'button' } });
    genBtn.addEventListener('click', () => {
      const topic = topicInput.value.trim();
      if (!topic) return;
      void this.port.generateQuestions({
        topic,
        questionTypes: [typeSelect.value as DeepQuestionType],
        count: 2,
      }).then(qs => {
        this.outputText = qs.map(q => `[${q.questionType}] ${q.prompt}\nAnswer: ${q.referenceAnswer}`).join('\n\n');
        this.render();
      });
    });

    const mimicRow = contentEl.createDiv();
    const wsTitle = mimicRow.createEl('input', { attr: { type: 'text', placeholder: 'Worksheet title' } });
    const wsText = mimicRow.createEl('input', { attr: { type: 'text', placeholder: 'Paste sample exam question' } });
    const mimicBtn = mimicRow.createEl('button', { text: 'Mimic exam worksheet', attr: { type: 'button' } });
    mimicBtn.addEventListener('click', () => {
      const worksheetTitle = wsTitle.value.trim() || 'Sample exam';
      const worksheetText = wsText.value.trim();
      if (!worksheetText) return;
      void this.port.mimicExamWorksheet({ worksheetTitle, worksheetText }).then(qs => {
        this.outputText = qs.map(q => `[Mimic ${q.questionType}] ${q.prompt}\nAnswer: ${q.referenceAnswer}`).join('\n\n');
        this.render();
      });
    });
  }

  private renderSolveTab(contentEl: HTMLElement): void {
    const row = contentEl.createDiv();
    const probInput = row.createEl('input', { attr: { type: 'text', placeholder: 'Enter problem to solve step-by-step' } });
    const solveBtn = row.createEl('button', { text: 'Start deep solve', attr: { type: 'button' } });
    solveBtn.addEventListener('click', () => {
      const problem = probInput.value.trim();
      if (!problem) return;
      void this.port.startSolve(problem).then(session => {
        this.activeSolveId = session.id;
        this.outputText = session.steps.map(s => `Step ${s.stepNumber}: ${s.title}\n${s.reasoning}`).join('\n\n');
        this.render();
      });
    });

    const sessions = this.port.listSolveSessions();
    if (!this.activeSolveId && sessions.length > 0) {
      this.activeSolveId = sessions[0].id;
    }
    if (this.activeSolveId) {
      const solveId = this.activeSolveId;
      const followRow = contentEl.createDiv();
      const hintBtn = followRow.createEl('button', { text: 'Reveal next hint', attr: { type: 'button' } });
      hintBtn.addEventListener('click', () => {
        void this.port.revealNextSolveHint(solveId).then(res => {
          this.outputText = res.hint ? `Hint ${res.revealedHints}: ${res.hint}` : 'All hints revealed.';
          this.render();
        });
      });
      const qInput = followRow.createEl('input', { attr: { type: 'text', placeholder: 'Ask follow-up question' } });
      const askBtn = followRow.createEl('button', { text: 'Ask follow-up', attr: { type: 'button' } });
      askBtn.addEventListener('click', () => {
        const q = qInput.value.trim();
        if (!q) return;
        void this.port.askSolveFollowup(solveId, q).then(ans => {
          this.outputText = ans;
          this.render();
        });
      });
    }
  }

  private renderJournalTab(contentEl: HTMLElement): void {
    const row = contentEl.createDiv();
    const titleInput = row.createEl('input', { attr: { type: 'text', placeholder: 'Journal title' } });
    const reflInput = row.createEl('input', { attr: { type: 'text', placeholder: 'Learning reflection' } });
    const saveBtn = row.createEl('button', { text: 'Save entry', attr: { type: 'button' } });
    saveBtn.addEventListener('click', () => {
      const title = titleInput.value.trim();
      const reflection = reflInput.value.trim();
      if (!title || !reflection) return;
      void this.port.recordJournalEntry(title, reflection).then(() => {
        new Notice('Saved journal entry.');
        this.render();
      });
    });
    const entries = this.port.listJournalEntries();
    const ul = contentEl.createEl('ul');
    for (const e of entries.slice(0, 10)) {
      ul.createEl('li', { text: `${e.date} — ${e.title}: ${e.reflection}` });
    }
  }

  private renderResearchTab(contentEl: HTMLElement): void {
    const row = contentEl.createDiv();
    const topicInput = row.createEl('input', { attr: { type: 'text', placeholder: 'Deep research topic' } });
    const runBtn = row.createEl('button', { text: 'Run research', attr: { type: 'button' } });
    runBtn.addEventListener('click', () => {
      const topic = topicInput.value.trim();
      if (!topic) return;
      void this.port.runDeepResearch(topic).then(run => {
        this.activeResearchId = run.id;
        this.outputText = run.reportMarkdown || `Status: ${run.status}`;
        this.render();
      });
    });
    if (this.activeResearchId) {
      const runId = this.activeResearchId;
      const cancelBtn = row.createEl('button', { text: 'Cancel research', attr: { type: 'button' } });
      cancelBtn.addEventListener('click', () => {
        const cancelled = this.port.cancelResearch(runId);
        new Notice(cancelled ? 'Requested research cancellation.' : 'Research run already completed.');
      });
    }
  }

  private renderVisualsTab(contentEl: HTMLElement): void {
    const row = contentEl.createDiv();
    const visSelect = row.createEl('select');
    for (const vid of VISUALIZER_IDS) {
      visSelect.createEl('option', { text: vid, attr: { value: vid } });
    }
    const payloadArea = contentEl.createEl('textarea', {
      attr: { rows: '5', cols: '68', placeholder: 'Visualization payload (SVG, Mermaid, chart JSON, or HTML)' },
    });
    const renderBtn = row.createEl('button', { text: 'Validate and preview', attr: { type: 'button' } });
    renderBtn.addEventListener('click', () => {
      const vid = visSelect.value as VisualizerId;
      void this.port.createVisualization(vid, `Preview (${vid})`, payloadArea.value).then(art => {
        this.lastVisualization = art;
        this.outputText = art.validationPassed
          ? `Validated ${art.visualizerId} artifact (${art.id}).`
          : `Validation failed: ${art.validationError ?? 'invalid payload'}`;
        this.render();
      });
    });

    const healthRow = contentEl.createDiv();
    const sidecarUrlInput = healthRow.createEl('input', {
      attr: { type: 'text', placeholder: 'Media sidecar endpoint URL (optional)' },
    });
    const testBtn = healthRow.createEl('button', { text: 'Test sidecar health', attr: { type: 'button' } });
    testBtn.addEventListener('click', () => {
      const url = sidecarUrlInput.value.trim();
      if (!url) return;
      void this.port.testMediaSidecarHealth(url).then(res => {
        this.outputText = res.ok
          ? `Sidecar healthy (HTTP ${res.statusCode ?? 200}, ${res.latencyMs}ms).`
          : `Sidecar unhealthy: ${res.error ?? 'connection failed'}.`;
        new Notice(this.outputText);
        this.render();
      });
    });
  }
}
