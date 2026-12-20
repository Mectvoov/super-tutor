import {
  CODING_LANGUAGES,
  type CodingDifficulty,
  type CodingLanguage,
  type CodingSessionRecord,
  type CodingTestCase,
} from '@/core/coding/CodingLabModels';
import type { TutorRuntimeServices } from '@/features/chat/ChatFeatureHost';

import { CodeEditorWidget } from './CodeEditorWidget';

export interface CodingPracticePanelOptions {
  readonly activeTopicId?: string;
  readonly onSessionChange?: (session?: CodingSessionRecord) => void;
  readonly onSendToTutor?: (prompt: string) => Promise<void> | void;
  readonly onAssessed?: () => void;
}

export class CodingPracticePanel {
  private sessions: CodingSessionRecord[] = [];
  private activeSessionId: string | null = null;
  private editor?: CodeEditorWidget;
  private showGenerator = false;
  private statusMessage = '';
  private aiMessage = '';
  private customStdin = '';
  private busy = false;
  private abortController = new AbortController();
  private profile = '';
  private disposed = false;

  constructor(
    private readonly services: TutorRuntimeServices,
    private readonly contentEl: HTMLElement,
    private options: CodingPracticePanelOptions = {},
  ) {}

  mount(): void {
    if (!this.services.codingLab) {
      this.contentEl.createEl('p', { text: 'Coding lab service is not initialized.' });
      return;
    }
    this.disposed = false;
    this.abortController = new AbortController();
    this.profile = this.getProfileId();
    this.loadSessions();
    this.render();
  }

  setActiveTopic(topicId?: string): void {
    this.options = { ...this.options, activeTopicId: topicId };
  }

  refresh(): void {
    if (this.disposed) return;
    if (this.profile !== this.getProfileId()) {
      this.profile = this.getProfileId();
      this.activeSessionId = null;
      this.aiMessage = '';
      this.statusMessage = '';
      this.loadSessions();
    }
    this.render();
  }

  getActiveSession(): CodingSessionRecord | undefined {
    return this.sessions.find(s => s.id === this.activeSessionId);
  }

  dispose(): void {
    this.disposed = true;
    this.abortController.abort();
    this.editor?.destroy();
    this.editor = undefined;
    this.contentEl.empty();
  }

  private getProfileId(): string {
    return this.services.platformManagement?.getActiveProfile().id ?? 'default';
  }

  private loadSessions(): void {
    const lab = this.services.codingLab;
    if (!lab) return;
    this.sessions = [...lab.listSessions(this.profile)];
    if (!this.sessions.some(s => s.id === this.activeSessionId)) {
      this.activeSessionId = this.sessions[0]?.id ?? null;
    }
    this.options.onSessionChange?.(this.getActiveSession());
  }

  private async persistCurrent(patch: Partial<CodingSessionRecord>): Promise<CodingSessionRecord | undefined> {
    const lab = this.services.codingLab;
    const current = this.getActiveSession();
    if (!lab || !current) return undefined;
    const next: CodingSessionRecord = {
      ...current,
      ...patch,
      code: patch.code ?? this.editor?.getValue() ?? current.code,
      updatedAt: new Date().toISOString(),
    };
    const saved = await lab.saveSession(next);
    const idx = this.sessions.findIndex(s => s.id === saved.id);
    if (idx >= 0) this.sessions[idx] = saved;
    else this.sessions.unshift(saved);
    this.options.onSessionChange?.(saved);
    return saved;
  }

  private setStatus(msg: string): void {
    this.statusMessage = msg;
    const el = this.contentEl.querySelector('.st-code-status');
    if (el) el.setText(msg);
  }

  private render(): void {
    if (this.disposed) return;
    this.editor?.destroy();
    this.editor = undefined;
    this.contentEl.empty();
    this.contentEl.addClass('st-code-panel');
    const lab = this.services.codingLab;
    if (!lab) return;

    const session = this.getActiveSession();
    const topBar = this.contentEl.createDiv({ cls: 'st-kg-toolbar' });
    const select = topBar.createEl('select', { attr: { 'aria-label': 'Select coding exercise' } });
    for (const s of this.sessions) {
      const scoreTag = s.lastEvaluation ? ` · ${s.lastEvaluation.passedCount}/${s.lastEvaluation.totalCount}` : '';
      const opt = select.createEl('option', {
        text: `[${s.exercise.language}] ${s.exercise.title}${scoreTag}`,
        value: s.id,
      });
      if (s.id === this.activeSessionId) opt.selected = true;
    }
    select.onchange = () => {
      this.activeSessionId = select.value;
      this.aiMessage = '';
      this.statusMessage = '';
      this.options.onSessionChange?.(this.getActiveSession());
      this.render();
    };

    const addBtn = (host: HTMLElement, text: string, fn: () => void, cls = '', disabled = false) => {
      const b = host.createEl('button', { text, ...(cls ? { cls } : {}), attr: { type: 'button' } });
      b.disabled = disabled;
      b.onclick = fn;
      return b;
    };

    addBtn(topBar, this.showGenerator ? 'Hide generator' : 'AI generate exercise', () => {
      this.showGenerator = !this.showGenerator;
      this.render();
    }, 'mod-cta');

    this.contentEl.createDiv({ cls: 'st-code-status st-kg-status', attr: { role: 'status', 'aria-live': 'polite' }, text: this.statusMessage });

    if (this.showGenerator) {
      this.renderGenerator(this.contentEl, addBtn);
    }

    if (!session) {
      this.contentEl.createEl('p', { text: 'Generate or choose a coding exercise to begin.' });
      return;
    }

    // Exercise prompt card
    const promptBox = this.contentEl.createDiv({ cls: 'st-kg-subbox' });
    const headerRow = promptBox.createDiv({ cls: 'st-kg-gen-header' });
    headerRow.createEl('strong', { text: session.exercise.title });
    headerRow.createSpan({ cls: 'st-kg-badge', text: `${session.exercise.language} · ${session.exercise.difficulty}` });
    promptBox.createEl('p', { text: session.exercise.prompt });

    // Bind to Learning Path objective
    const topics = this.services.learningManagement?.listTopics() ?? [];
    if (topics.length > 0) {
      const bindRow = promptBox.createDiv({ cls: 'st-book-actions' });
      const topicSel = bindRow.createEl('select', { attr: { 'aria-label': 'Link exercise to learning path' } });
      topicSel.createEl('option', { text: 'Unbound practice', value: '' });
      for (const t of topics) {
        const opt = topicSel.createEl('option', { text: t.goal.title, value: t.id });
        if (t.id === (session.exercise.topicId ?? this.options.activeTopicId)) opt.selected = true;
      }
      addBtn(bindRow, 'Link learning path', () => {
        const topicId = topicSel.value || undefined;
        const topic = topics.find(t => t.id === topicId);
        const kpId = topic?.modules[0]?.objectives[0]?.id;
        void this.persistCurrent({
          exercise: { ...session.exercise, topicId, kpId },
        }).then(() => {
          this.setStatus(topic ? `Linked to "${topic.goal.title}".` : 'Unlinked from learning path.');
        });
      });
    }

    // Language switch & local execution notice
    const ctrlBar = this.contentEl.createDiv({ cls: 'st-kg-toolbar' });
    const langSel = ctrlBar.createEl('select', { attr: { 'aria-label': 'Programming language' } });
    for (const lang of CODING_LANGUAGES) {
      const opt = langSel.createEl('option', { text: lang, value: lang });
      if (lang === session.exercise.language) opt.selected = true;
    }
    langSel.onchange = () => {
      const nextLang = langSel.value as CodingLanguage;
      this.editor?.setLanguage(nextLang);
      void this.persistCurrent({ exercise: { ...session.exercise, language: nextLang } });
    };
    addBtn(ctrlBar, 'Run code', () => { void this.handleRun(); }, 'mod-cta', this.busy);
    addBtn(ctrlBar, 'Run tests', () => { void this.handleEvaluate(); }, '', this.busy);
    addBtn(ctrlBar, 'Cancel', () => {
      this.abortController.abort();
      this.abortController = new AbortController();
      this.busy = false;
      this.setStatus('Canceled execution.');
      this.render();
    }, '', !this.busy);
    addBtn(ctrlBar, 'Reset starter', () => {
      this.editor?.setValue(session.exercise.starterCode);
      void this.persistCurrent({ code: session.exercise.starterCode });
      this.setStatus('Reset to starter code.');
    });
    addBtn(ctrlBar, 'Save', () => {
      void this.persistCurrent({}).then(() => this.setStatus('Saved coding session.'));
    });

    this.contentEl.createEl('small', {
      cls: 'st-code-notice',
      text: 'Runs locally on click only (5 s timeout, 32 KB output limit). Use Ctrl/Cmd+Enter to run.',
    });

    // Real CodeMirror 6 Editor
    const editorHost = this.contentEl.createDiv({ cls: 'st-code-editor-host' });
    this.editor = new CodeEditorWidget(editorHost, {
      code: session.code,
      language: session.exercise.language,
      onRunShortcut: () => { void this.handleRun(); },
    });

    // Optional stdin input
    const stdinEl = this.contentEl.createEl('textarea', {
      attr: { rows: '2', placeholder: 'Custom stdin (optional)...', 'aria-label': 'Custom stdin' },
    });
    stdinEl.value = this.customStdin;
    stdinEl.oninput = () => { this.customStdin = stdinEl.value; };

    // Execution Output Console
    if (session.lastRun) {
      const r = session.lastRun;
      const outBox = this.contentEl.createDiv({ cls: `st-kg-subbox st-code-output${r.ok ? '' : ' is-error'}` });
      outBox.createEl('strong', {
        text: `Output (${r.ok ? 'exit 0' : r.timedOut ? 'timed out' : `exit ${r.exitCode ?? 'err'}`} · ${r.durationMs} ms${r.truncated ? ' · truncated' : ''})`,
      });
      if (r.stdout) outBox.createEl('pre').createEl('code', { text: r.stdout });
      if (r.stderr) outBox.createEl('pre', { cls: 'st-code-stderr' }).createEl('code', { text: r.stderr });
      if (!r.stdout && !r.stderr) outBox.createEl('small', { text: 'No output' });
    }

    // Test Case Evaluator
    const testsBox = this.contentEl.createDiv({ cls: 'st-kg-subbox' });
    const testHeader = testsBox.createDiv({ cls: 'st-kg-gen-header' });
    testHeader.createEl('strong', {
      text: session.lastEvaluation
        ? `Test cases (${session.lastEvaluation.passedCount}/${session.lastEvaluation.totalCount} passed)`
        : `Test cases (${session.exercise.testCases.length})`,
    });
    for (const tc of session.exercise.testCases) {
      const res = session.lastEvaluation?.results.find(r => r.testId === tc.id);
      const row = testsBox.createDiv({ cls: `st-code-test-row${res ? (res.passed ? ' is-pass' : ' is-fail') : ''}` });
      row.createSpan({
        cls: `st-kg-badge${res ? (res.passed ? ' is-valid' : ' is-stale') : ''}`,
        text: res ? (res.passed ? 'PASS' : 'FAIL') : 'PENDING',
      });
      row.createSpan({ text: ` ${tc.name}` });
      if (res && !res.passed) {
        row.createEl('small', {
          text: res.error ? ` — ${res.error}` : ` — expected ${JSON.stringify(res.expected)}, got ${JSON.stringify(res.actual)}`,
        });
      }
    }

    // Quick add custom test case
    const addTcRow = testsBox.createDiv({ cls: 'st-kg-gen-row' });
    const tcIn = addTcRow.createEl('input', { attr: { placeholder: 'Test stdin', 'aria-label': 'New test stdin' } });
    const tcExp = addTcRow.createEl('input', { attr: { placeholder: 'Expected stdout', 'aria-label': 'New test expected output' } });
    addBtn(addTcRow, 'Add test', () => {
      if (!tcExp.value.trim()) return;
      const nextTc: CodingTestCase = {
        id: `tc_${crypto.randomUUID().slice(0, 6)}`,
        name: `Custom test ${session.exercise.testCases.length + 1}`,
        ...(tcIn.value ? { stdin: tcIn.value } : {}),
        expectedOutput: tcExp.value.trim(),
      };
      void this.persistCurrent({
        exercise: { ...session.exercise, testCases: [...session.exercise.testCases, nextTc] },
      }).then(() => this.render());
    });

    // Progressive Hints
    if (session.exercise.hints.length > 0) {
      const hintBox = this.contentEl.createDiv({ cls: 'st-kg-subbox' });
      const hintBar = hintBox.createDiv({ cls: 'st-kg-gen-header' });
      hintBar.createEl('strong', { text: `Hints (${session.hintsRevealed}/${session.exercise.hints.length})` });
      if (session.hintsRevealed < session.exercise.hints.length) {
        addBtn(hintBar, 'Reveal next hint', () => {
          void this.persistCurrent({ hintsRevealed: session.hintsRevealed + 1 }).then(() => this.render());
        });
      }
      for (let i = 0; i < session.hintsRevealed; i += 1) {
        hintBox.createEl('p', { text: `Hint ${i + 1}: ${session.exercise.hints[i]}` });
      }
    }

    // AI Mentor Actions
    const aiBar = this.contentEl.createDiv({ cls: 'st-book-actions' });
    addBtn(aiBar, 'Explain error', () => { void this.handleExplainError(); }, '', this.busy);
    addBtn(aiBar, 'AI code review', () => { void this.handleReview(); }, '', this.busy);
    if (this.options.onSendToTutor) {
      addBtn(aiBar, 'Ask tutor in chat', () => {
        const code = (this.editor?.getValue() ?? session.code).slice(0, 2000);
        void this.options.onSendToTutor?.(`Help me with coding exercise "${session.exercise.title}" (${session.exercise.language}):\n\`\`\`${session.exercise.language}\n${code}\n\`\`\``);
        this.setStatus('Sent code to AI tutor.');
      });
    }

    if (this.aiMessage || session.lastReview) {
      const reviewBox = this.contentEl.createDiv({ cls: 'st-kg-subbox st-code-ai-box' });
      reviewBox.createEl('strong', { text: 'AI feedback' });
      reviewBox.createEl('p', { text: this.aiMessage || session.lastReview || '' });
    }
  }

  private renderGenerator(
    host: HTMLElement,
    addBtn: (el: HTMLElement, text: string, fn: () => void, cls?: string, disabled?: boolean) => HTMLButtonElement,
  ): void {
    const box = host.createDiv({ cls: 'st-kg-generator' });
    box.createEl('strong', { text: 'Generate coding exercise' });
    const row = box.createDiv({ cls: 'st-kg-gen-row' });
    const topicInput = row.createEl('input', { attr: { placeholder: 'Topic (binary search, aggregation)...', 'aria-label': 'Exercise topic' } });
    const langSel = row.createEl('select', { attr: { 'aria-label': 'Exercise language' } });
    for (const lang of CODING_LANGUAGES) langSel.createEl('option', { text: lang, value: lang });
    const diffSel = row.createEl('select', { attr: { 'aria-label': 'Exercise difficulty' } });
    for (const d of ['beginner', 'intermediate', 'advanced'] as const) diffSel.createEl('option', { text: d, value: d });
    const btnRow = box.createDiv({ cls: 'st-book-actions' });
    addBtn(btnRow, 'Generate exercise', () => {
      const topic = topicInput.value.trim();
      if (!topic) { this.setStatus('Enter a topic first.'); return; }
      void this.handleGenerateExercise(topic, langSel.value as CodingLanguage, diffSel.value as CodingDifficulty);
    }, 'mod-cta', this.busy);
    addBtn(btnRow, 'Close', () => { this.showGenerator = false; this.render(); });
  }

  private async handleGenerateExercise(topic: string, language: CodingLanguage, difficulty: CodingDifficulty): Promise<void> {
    const lab = this.services.codingLab;
    if (!lab || this.busy) return;
    this.busy = true;
    this.setStatus('Generating coding exercise with AI...');
    try {
      const res = await lab.generateExercise({
        profileId: this.profile,
        topic,
        language,
        difficulty,
        topicId: this.options.activeTopicId,
      }, this.abortController.signal);
      const record: CodingSessionRecord = {
        id: `session_${this.profile}_${res.exercise.id}`,
        profileId: this.profile,
        exercise: res.exercise,
        code: res.exercise.starterCode,
        hintsRevealed: 0,
        attempts: 0,
        updatedAt: new Date().toISOString(),
      };
      await lab.saveSession(record);
      this.sessions.unshift(record);
      this.activeSessionId = record.id;
      this.showGenerator = false;
      this.aiMessage = '';
      this.setStatus(res.aiGenerated ? `Generated "${res.exercise.title}".` : `Used starter template (${res.fallbackReason ?? 'AI unavailable'}).`);
      this.options.onSessionChange?.(record);
    } catch (err: unknown) {
      if (!this.abortController.signal.aborted) {
        this.setStatus(`Generation failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    } finally {
      this.busy = false;
      this.render();
    }
  }

  private async handleRun(): Promise<void> {
    const lab = this.services.codingLab;
    const session = this.getActiveSession();
    if (!lab || !session || this.busy) return;
    this.busy = true;
    const code = this.editor?.getValue() ?? session.code;
    this.setStatus(`Running ${session.exercise.language}...`);
    try {
      const run = await lab.executeCode({
        language: session.exercise.language,
        code,
        stdin: this.customStdin,
      }, this.abortController.signal);
      await this.persistCurrent({ code, lastRun: run });
      this.setStatus(run.ok ? `Ran in ${run.durationMs} ms.` : `Finished with errors (${run.timedOut ? 'timeout' : `exit ${run.exitCode}`}).`);
    } catch (err: unknown) {
      this.setStatus(`Run failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      this.busy = false;
      this.render();
    }
  }

  private async handleEvaluate(): Promise<void> {
    const lab = this.services.codingLab;
    const session = this.getActiveSession();
    if (!lab || !session || this.busy) return;
    this.busy = true;
    const code = this.editor?.getValue() ?? session.code;
    this.setStatus(`Running ${session.exercise.testCases.length} test case(s)...`);
    try {
      const evaluation = await lab.evaluateExercise(session.exercise, code, this.abortController.signal);
      await this.persistCurrent({ code, lastEvaluation: evaluation, attempts: session.attempts + 1 });
      this.setStatus(`Tests complete: ${evaluation.passedCount}/${evaluation.totalCount} passed.`);
      this.contentEl.dispatchEvent(new CustomEvent('st-assessed', { bubbles: true }));
      this.options.onAssessed?.();
    } catch (err: unknown) {
      this.setStatus(`Evaluation failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      this.busy = false;
      this.render();
    }
  }

  private async handleExplainError(): Promise<void> {
    const lab = this.services.codingLab;
    const session = this.getActiveSession();
    if (!lab || !session || this.busy) return;
    this.busy = true;
    this.setStatus('Asking AI to explain the error...');
    try {
      const code = this.editor?.getValue() ?? session.code;
      const errText = session.lastRun?.stderr
        || session.lastEvaluation?.results.filter(r => !r.passed).map(r => `${r.name}: expected=${r.expected}, actual=${r.actual} ${r.error ?? ''}`).join('\n')
        || 'No error output recorded yet. Run code or tests first.';
      this.aiMessage = await lab.explainError({ exercise: session.exercise, code, errorOutput: errText, evaluation: session.lastEvaluation }, this.abortController.signal);
      this.setStatus('Error explanation ready.');
    } catch (err: unknown) {
      this.setStatus(`Explain failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      this.busy = false;
      this.render();
    }
  }

  private async handleReview(): Promise<void> {
    const lab = this.services.codingLab;
    const session = this.getActiveSession();
    if (!lab || !session || this.busy) return;
    this.busy = true;
    this.setStatus('Running AI code review...');
    try {
      const code = this.editor?.getValue() ?? session.code;
      const review = await lab.reviewCode({ exercise: session.exercise, code, evaluation: session.lastEvaluation }, this.abortController.signal);
      this.aiMessage = review;
      await this.persistCurrent({ code, lastReview: review });
      this.setStatus('AI code review saved.');
    } catch (err: unknown) {
      this.setStatus(`Review failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      this.busy = false;
      this.render();
    }
  }
}
