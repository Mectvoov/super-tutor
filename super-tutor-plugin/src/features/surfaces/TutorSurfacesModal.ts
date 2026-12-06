import { type App, Modal, Notice } from 'obsidian';

import {
  DEEP_QUESTION_TYPES,
  type DeepQuestionType,
  VISUALIZER_IDS,
  type VisualizerId,
} from '@/core/surfaces/SurfaceModels';
import type { TutorSurfacesManagementPort } from '@/features/chat/ChatFeatureHost';

type SurfaceTabId = 'reading' | 'books' | 'questions' | 'solve' | 'journal' | 'research' | 'visuals';

/**
 * Obsidian-native Learning Surfaces Hub covering Reading, Interactive Books,
 * Notebooks/Co-Writer, Deep Questions/Mimic, Deep Solve, Learning Journal,
 * Deep Research, Visualizers (sandboxed iframe), and Manim/Video/Audio planning.
 */
export class TutorSurfacesModal extends Modal {
  private activeTab: SurfaceTabId = 'reading';
  private outputText = '';
  private sandboxHtml: string | null = null;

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
      const stats = this.port.getReadingAnalytics();
      contentEl.createEl('p', {
        text: `Reading analytics: ${stats.totalItems} items, ${stats.completedItems} completed, ${stats.totalHighlights} highlights, ${stats.totalMinutesSpent} min.`,
      });
      const sessions = this.port.listReadingSessions();
      const ul = contentEl.createEl('ul');
      for (const s of sessions) {
        ul.createEl('li', { text: `${s.title} (${s.mediaKind}, ${s.progressPercent}%, ${s.lastLocation})` });
      }
    } else if (this.activeTab === 'books') {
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
          this.outputText = this.port.exportBookMarkdown(book.id);
          new Notice(`Generated interactive book "${book.title}".`);
          this.render();
        });
      });
      const books = this.port.listBooks();
      const ul = contentEl.createEl('ul');
      for (const b of books) {
        ul.createEl('li', { text: `${b.title} (${b.chapters.length} chapters, depth: ${b.depth})` });
      }
    } else if (this.activeTab === 'questions') {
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
    } else if (this.activeTab === 'solve') {
      const row = contentEl.createDiv();
      const probInput = row.createEl('input', { attr: { type: 'text', placeholder: 'Enter problem to solve step-by-step' } });
      const solveBtn = row.createEl('button', { text: 'Start deep solve', attr: { type: 'button' } });
      solveBtn.addEventListener('click', () => {
        const problem = probInput.value.trim();
        if (!problem) return;
        void this.port.startSolve(problem).then(session => {
          this.outputText = session.steps.map(s => `Step ${s.stepNumber}: ${s.title}\n${s.reasoning}`).join('\n\n');
          this.render();
        });
      });
    } else if (this.activeTab === 'journal') {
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
    } else if (this.activeTab === 'research') {
      const row = contentEl.createDiv();
      const topicInput = row.createEl('input', { attr: { type: 'text', placeholder: 'Deep research topic' } });
      const runBtn = row.createEl('button', { text: 'Run research', attr: { type: 'button' } });
      runBtn.addEventListener('click', () => {
        const topic = topicInput.value.trim();
        if (!topic) return;
        void this.port.runDeepResearch(topic).then(run => {
          this.outputText = run.reportMarkdown || `Status: ${run.status}`;
          this.render();
        });
      });
    } else {
      const row = contentEl.createDiv();
      const visSelect = row.createEl('select');
      for (const vid of VISUALIZER_IDS) {
        visSelect.createEl('option', { text: vid, attr: { value: vid } });
      }
      const payloadArea = contentEl.createEl('textarea', {
        attr: { rows: '5', cols: '68', placeholder: 'Visualization payload (SVG, Mermaid, Chart.js JSON, or HTML)' },
      });
      const renderBtn = row.createEl('button', { text: 'Validate and preview', attr: { type: 'button' } });
      renderBtn.addEventListener('click', () => {
        const vid = visSelect.value as VisualizerId;
        void this.port.createVisualization(vid, `Preview (${vid})`, payloadArea.value).then(art => {
          this.outputText = art.validationPassed
            ? `Validated ${art.visualizerId} artifact (${art.id}).`
            : `Validation failed: ${art.validationError ?? 'invalid payload'}`;
          this.sandboxHtml = art.validationPassed && art.visualizerId === 'html' ? art.payload : null;
          this.render();
        });
      });
    }

    if (this.outputText) {
      contentEl.createEl('pre', { text: this.outputText });
    }
    if (this.sandboxHtml) {
      contentEl.createEl('iframe', {
        cls: 'super-tutor-sandbox-iframe',
        attr: {
          sandbox: 'allow-scripts',
          srcdoc: this.sandboxHtml,
        },
      });
    }
  }
}
