import type { LabExperimentRecord } from '@/core/coding/CodingLabModels';
import { parameterValues, simulate } from '@/core/interactive/Simulation';
import type { BoardDrawing, SurfaceAction } from '@/core/interactive/SurfaceProtocol';
import type { TutorRuntimeServices } from '@/features/chat/ChatFeatureHost';

import { mountBoard } from './SurfaceBoard';
import { mountQuiz } from './SurfaceQuiz';
import { mountSimulation } from './SurfaceSimulation';

export interface InteractiveLabPanelOptions {
  readonly activeTopicId?: string;
  readonly onExperimentChange?: (experiment?: LabExperimentRecord) => void;
  readonly onOpenGraph?: (graphId?: string) => void;
  readonly onOpenLearningDashboard?: () => void;
  readonly onSendToTutor?: (prompt: string) => Promise<void> | void;
  readonly onAssessed?: () => void;
}

export class InteractiveLabPanel {
  private experiments: LabExperimentRecord[] = [];
  private activeId: string | null = null;
  private simCleanup?: () => void;
  private quizCleanup?: () => void;
  private boardHistory: BoardDrawing[] = [];
  private boardRedo: BoardDrawing[] = [];
  private showGenerator = false;
  private showQuiz = false;
  private statusMessage = '';
  private busy = false;
  private abortController = new AbortController();
  private profile = '';
  private disposed = false;

  constructor(
    private readonly services: TutorRuntimeServices,
    private readonly contentEl: HTMLElement,
    private options: InteractiveLabPanelOptions = {},
  ) {}

  mount(): void {
    if (!this.services.codingLab) {
      this.contentEl.createEl('p', { text: 'Interactive lab service is not initialized.' });
      return;
    }
    this.disposed = false;
    this.abortController = new AbortController();
    this.profile = this.getProfileId();
    this.loadExperiments();
    this.render();
  }

  setActiveTopic(topicId?: string): void {
    this.options = { ...this.options, activeTopicId: topicId };
  }

  refresh(): void {
    if (this.disposed) return;
    if (this.profile !== this.getProfileId()) {
      this.profile = this.getProfileId();
      this.activeId = null;
      this.statusMessage = '';
      this.loadExperiments();
    }
    this.render();
  }

  getActiveExperiment(): LabExperimentRecord | undefined {
    return this.experiments.find(e => e.id === this.activeId);
  }

  dispose(): void {
    this.disposed = true;
    this.abortController.abort();
    this.simCleanup?.();
    this.simCleanup = undefined;
    this.quizCleanup?.();
    this.quizCleanup = undefined;
    this.contentEl.empty();
  }

  private getProfileId(): string {
    return this.services.platformManagement?.getActiveProfile().id ?? 'default';
  }

  private loadExperiments(): void {
    const lab = this.services.codingLab;
    if (!lab) return;
    this.experiments = [...lab.listExperiments(this.profile)];
    if (!this.experiments.some(e => e.id === this.activeId)) {
      this.activeId = this.experiments[0]?.id ?? null;
    }
    this.options.onExperimentChange?.(this.getActiveExperiment());
  }

  private summarizeSimulation(exp: LabExperimentRecord): string {
    if (!exp.simulation) return exp.description;
    const values = parameterValues(exp.simulation, exp.parameterValues);
    const out = simulate(exp.simulation, values);
    const parts = out.series.map(s => {
      const nums = s.values.filter((v): v is number => typeof v === 'number');
      if (nums.length === 0) return `${s.label}: undefined`;
      const min = Math.min(...nums);
      const max = Math.max(...nums);
      const last = nums.at(-1) ?? 0;
      return `${s.label}: min=${min.toPrecision(4)}, max=${max.toPrecision(4)}, final=${last.toPrecision(4)}`;
    });
    return `${parts.join(' | ')}`;
  }

  private async saveCurrent(patch: Partial<LabExperimentRecord>): Promise<LabExperimentRecord | undefined> {
    const lab = this.services.codingLab;
    const current = this.getActiveExperiment();
    if (!lab || !current) return undefined;
    const updated: LabExperimentRecord = {
      ...current,
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    const saved = await lab.saveExperiment(updated);
    const idx = this.experiments.findIndex(e => e.id === saved.id);
    if (idx >= 0) this.experiments[idx] = saved;
    else this.experiments.unshift(saved);
    this.options.onExperimentChange?.(saved);
    return saved;
  }

  private setStatus(msg: string): void {
    this.statusMessage = msg;
    const el = this.contentEl.querySelector('.st-lab-status');
    if (el) el.setText(msg);
  }

  private render(): void {
    if (this.disposed) return;
    this.simCleanup?.();
    this.simCleanup = undefined;
    this.quizCleanup?.();
    this.quizCleanup = undefined;
    this.contentEl.empty();
    this.contentEl.addClass('st-lab-panel');
    const lab = this.services.codingLab;
    if (!lab) return;

    const addBtn = (host: HTMLElement, text: string, fn: () => void, cls = '', disabled = false) => {
      const b = host.createEl('button', { text, ...(cls ? { cls } : {}), attr: { type: 'button' } });
      b.disabled = disabled;
      b.onclick = fn;
      return b;
    };

    const topBar = this.contentEl.createDiv({ cls: 'st-kg-toolbar' });
    const select = topBar.createEl('select', { attr: { 'aria-label': 'Select lab experiment' } });
    for (const exp of this.experiments) {
      const opt = select.createEl('option', { text: `[${exp.kind}] ${exp.title}`, value: exp.id });
      if (exp.id === this.activeId) opt.selected = true;
    }
    select.onchange = () => {
      this.activeId = select.value;
      this.boardHistory = [];
      this.boardRedo = [];
      this.showQuiz = false;
      this.options.onExperimentChange?.(this.getActiveExperiment());
      this.render();
    };

    addBtn(topBar, this.showGenerator ? 'Hide generator' : 'AI generate lab', () => {
      this.showGenerator = !this.showGenerator;
      this.render();
    }, 'mod-cta');
    if (this.options.onOpenGraph) {
      addBtn(topBar, 'Open graph', () => this.options.onOpenGraph?.(this.getActiveExperiment()?.graphId));
    }

    this.contentEl.createDiv({ cls: 'st-lab-status st-kg-status', attr: { role: 'status', 'aria-live': 'polite' }, text: this.statusMessage });

    if (this.showGenerator) {
      const gen = this.contentEl.createDiv({ cls: 'st-kg-generator' });
      gen.createEl('strong', { text: 'Create interactive experiment with AI' });
      const promptInput = gen.createEl('input', {
        attr: { placeholder: 'Describe an experiment (wave interference, supply and demand)...', 'aria-label': 'Experiment description' },
      });
      const actions = gen.createDiv({ cls: 'st-book-actions' });
      addBtn(actions, 'Generate experiment', () => {
        const prompt = promptInput.value.trim();
        if (!prompt) return;
        void this.handleGenerate(prompt);
      }, 'mod-cta', this.busy);
      addBtn(actions, 'Close', () => { this.showGenerator = false; this.render(); });
    }

    const exp = this.getActiveExperiment();
    if (!exp) {
      this.contentEl.createEl('p', { text: 'Select or generate an experiment to explore.' });
      return;
    }

    const meta = this.contentEl.createDiv({ cls: 'st-kg-subbox' });
    meta.createEl('strong', { text: exp.title });
    if (exp.description) meta.createEl('p', { text: exp.description });

    // Learning objective binding
    const topics = this.services.learningManagement?.listTopics() ?? [];
    if (topics.length > 0) {
      const bindBar = meta.createDiv({ cls: 'st-book-actions' });
      const topicSel = bindBar.createEl('select', { attr: { 'aria-label': 'Link experiment to learning path' } });
      topicSel.createEl('option', { text: 'Unbound exploration', value: '' });
      for (const t of topics) {
        const opt = topicSel.createEl('option', { text: t.goal.title, value: t.id });
        if (t.id === (exp.topicId ?? this.options.activeTopicId)) opt.selected = true;
      }
      addBtn(bindBar, 'Save binding', () => {
        const topicId = topicSel.value || undefined;
        const topic = topics.find(t => t.id === topicId);
        const kpId = topic?.modules[0]?.objectives[0]?.id;
        void this.saveCurrent({ topicId, kpId }).then(() => {
          this.setStatus(topic ? `Linked experiment to "${topic.goal.title}".` : 'Unlinked experiment.');
        });
      });
    }

    // Live interactive surface (Chart/Simulation OR Whiteboard OR Graph link)
    const stage = this.contentEl.createDiv({ cls: 'st-lab-stage st-kg-subbox' });
    if ((exp.kind === 'simulation' || exp.kind === 'chart') && exp.simulation) {
      const initialValues = parameterValues(exp.simulation, exp.parameterValues);
      const simHandle = mountSimulation(
        stage,
        {
          version: 1,
          id: exp.id,
          kind: exp.kind,
          title: exp.title,
          simulation: exp.simulation,
          ...(exp.kind === 'simulation' && exp.markup ? { markup: exp.markup } : {}),
        },
        initialValues,
        (action: SurfaceAction) => {
          if (action.type !== 'parameters') return;
          const summary = this.summarizeSimulation({ ...exp, parameterValues: action.values });
          void this.saveCurrent({ parameterValues: action.values, lastSummary: summary });
          this.setStatus('Saved parameter state.');
        },
      );
      this.simCleanup = () => simHandle.destroy();
    } else if (exp.kind === 'whiteboard') {
      const initialBoard: BoardDrawing = exp.boardDrawing ?? { nodes: [], links: [], strokes: [] };
      const updateBoard = mountBoard(
        stage,
        { kind: 'whiteboard', drawing: initialBoard, undo: this.boardHistory, redo: this.boardRedo },
        action => {
          const cur = this.getActiveExperiment()?.boardDrawing ?? initialBoard;
          let nextDrawing: BoardDrawing;
          if (action.type === 'board-edit') {
            this.boardHistory = [...this.boardHistory.slice(-20), cur];
            this.boardRedo = [];
            nextDrawing = action.drawing;
          } else if (action.type === 'board-undo' && this.boardHistory.length > 0) {
            this.boardRedo = [...this.boardRedo, cur];
            nextDrawing = this.boardHistory.pop()!;
          } else if (action.type === 'board-redo' && this.boardRedo.length > 0) {
            this.boardHistory = [...this.boardHistory, cur];
            nextDrawing = this.boardRedo.pop()!;
          } else {
            return;
          }
          void this.saveCurrent({ boardDrawing: nextDrawing });
          updateBoard({ kind: 'whiteboard', drawing: nextDrawing, undo: this.boardHistory, redo: this.boardRedo });
        },
      );
    } else {
      stage.createEl('p', { text: 'Open the linked knowledge graph to explore relationships interactively.' });
      if (this.options.onOpenGraph) {
        addBtn(stage, 'Open knowledge graph', () => this.options.onOpenGraph?.(exp.graphId), 'mod-cta');
      }
    }

    // Hypothesis & Observation Lab Notebook
    const notesBox = this.contentEl.createDiv({ cls: 'st-kg-subbox' });
    notesBox.createEl('strong', { text: 'Lab notebook' });
    const hypInput = notesBox.createEl('input', {
      attr: { placeholder: 'Hypothesis before adjusting parameters...', 'aria-label': 'Experiment hypothesis' },
    });
    hypInput.value = exp.hypothesis;
    const obsInput = notesBox.createEl('textarea', {
      attr: { rows: '2', placeholder: 'Record observed pattern & reasoning...', 'aria-label': 'Experiment observation' },
    });
    obsInput.value = exp.observation;

    const actions = notesBox.createDiv({ cls: 'st-book-actions' });
    addBtn(actions, 'Save experiment state', () => {
      const summary = this.summarizeSimulation(exp);
      void this.saveCurrent({
        hypothesis: hypInput.value,
        observation: obsInput.value,
        lastSummary: summary,
      }).then(() => {
        this.setStatus('Saved hypothesis, observation, and parameters.');
        void lab.recordLearningEvent?.({
          surface: 'book',
          kind: 'lab:observation',
          entityId: exp.topicId && exp.kpId ? `${exp.topicId}:${exp.kpId}` : exp.id,
          summary: `Lab "${exp.title}": ${obsInput.value.slice(0, 120) || summary.slice(0, 120)}`,
        });
      });
    }, 'mod-cta');
    addBtn(actions, 'AI explain results', () => {
      void this.handleExplain(hypInput.value, obsInput.value);
    }, '', this.busy);
    addBtn(actions, this.showQuiz ? 'Hide quiz check' : 'Quick quiz check', () => {
      this.showQuiz = !this.showQuiz;
      this.render();
    });
    if (this.options.onSendToTutor) {
      addBtn(actions, 'Discuss with tutor', () => {
        const summary = this.summarizeSimulation(exp);
        void this.options.onSendToTutor?.(`Explain what happens in experiment "${exp.title}" with parameters ${JSON.stringify(exp.parameterValues ?? {})}. Computed output: ${summary}. Hypothesis: ${hypInput.value}. Observation: ${obsInput.value}.`);
        this.setStatus('Sent experiment snapshot to AI tutor.');
      });
    }

    if (exp.lastAiExplanation) {
      const aiBox = this.contentEl.createDiv({ cls: 'st-kg-subbox' });
      aiBox.createEl('strong', { text: 'AI experiment explanation' });
      aiBox.createEl('p', { text: exp.lastAiExplanation });
    }

    if (this.showQuiz) {
      const quizHost = this.contentEl.createDiv({ cls: 'st-kg-subbox st-kg-quiz-host' });
      const isBound = Boolean(exp.topicId && exp.kpId);
      this.quizCleanup = mountQuiz(
        quizHost,
        {
          version: 1,
          kind: 'quiz',
          id: `lab_quiz_${exp.id}`,
          title: exp.title,
          subject: `${exp.title}: ${exp.description}`.slice(0, 200),
          ...(isBound ? { topicId: exp.topicId, kpId: exp.kpId } : {}),
        },
        this.services.learningManagement,
        { kind: 'quiz' },
        action => {
          if (action.type === 'quiz-progress' && action.progress.feedback) {
            this.contentEl.dispatchEvent(new CustomEvent('st-assessed', { bubbles: true }));
            this.options.onAssessed?.();
          }
        },
        () => this.profile === this.getProfileId(),
        () => this.options.onOpenLearningDashboard?.(),
      );
    }
  }

  private async handleGenerate(prompt: string): Promise<void> {
    const lab = this.services.codingLab;
    if (!lab || this.busy) return;
    this.busy = true;
    this.setStatus('Generating interactive experiment with AI...');
    try {
      const res = await lab.generateExperiment({
        profileId: this.profile,
        prompt,
        topicId: this.options.activeTopicId,
      }, this.abortController.signal);
      await lab.saveExperiment(res.experiment);
      this.experiments.unshift(res.experiment);
      this.activeId = res.experiment.id;
      this.showGenerator = false;
      this.setStatus(res.aiGenerated ? `Generated "${res.experiment.title}".` : `Created template (${res.fallbackReason ?? 'AI unavailable'}).`);
      this.options.onExperimentChange?.(res.experiment);
    } catch (err: unknown) {
      if (!this.abortController.signal.aborted) {
        this.setStatus(`Experiment generation failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    } finally {
      this.busy = false;
      this.render();
    }
  }

  private async handleExplain(hypothesis: string, observation: string): Promise<void> {
    const lab = this.services.codingLab;
    const exp = this.getActiveExperiment();
    if (!lab || !exp || this.busy) return;
    this.busy = true;
    this.setStatus('Asking AI to explain experimental results...');
    try {
      const summary = this.summarizeSimulation(exp);
      const updated = await this.saveCurrent({ hypothesis, observation, lastSummary: summary });
      const text = await lab.explainExperiment({ experiment: updated ?? exp, computedSummary: summary }, this.abortController.signal);
      await this.saveCurrent({ lastAiExplanation: text, lastSummary: summary });
      this.setStatus('Explanation updated.');
    } catch (err: unknown) {
      this.setStatus(`Explain failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      this.busy = false;
      this.render();
    }
  }
}
