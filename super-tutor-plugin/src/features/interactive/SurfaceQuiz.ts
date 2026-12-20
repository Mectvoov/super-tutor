import { guidedModes, guidedPlan } from '@/core/interactive/GuidedAssessment';
import type { QuizProgress, SurfaceAction, SurfaceDescription, SurfaceState } from '@/core/interactive/SurfaceProtocol';
import type { EvidenceRef } from '@/core/knowledge/EvidenceRef';
import type { TutorLearningManagementPort } from '@/features/chat/ChatFeatureHost';
import { t } from '@/i18n/i18n';

import { lessonEvidence } from './lessonEvidence';
import { isStudySource, type StudyContext } from './StudyContext';

export function mountQuiz(
  panel: HTMLElement,
  surface: Extract<SurfaceDescription, { kind: 'quiz' }>,
  learning: TutorLearningManagementPort | undefined,
  initial: Extract<SurfaceState, { kind: 'quiz' }>,
  dispatch: (action: SurfaceAction) => void,
  canAct: () => boolean,
  openLearning: () => void,
  study?: StudyContext,
  source?: (topic: string) => Promise<EvidenceRef | undefined>,
): () => void {
  if (!learning) {
    panel.createEl('p', { text: 'Learning management is unavailable.' });
    return () => undefined;
  }
  const topics = learning.listTopics();
  const subject = surface.subject || surface.title || 'the concept being discussed in this lesson';
  const select = panel.createEl('select', { attr: { 'aria-label': 'Learning topic' } });
  select.createEl('option', { text: 'Temporary practice', value: '' });
  for (const topic of topics) select.createEl('option', { text: topic.goal.title, value: topic.id });
  const selected = initial.progress?.card.topicId ?? surface.topicId ?? '';
  if (topics.some(topic => topic.id === selected)) select.value = selected;
  const next = panel.createEl('button', { text: 'Generate question', attr: { type: 'button' } });
  const dashboard = panel.createEl('button', { text: 'Open learning dashboard', attr: { type: 'button' } });
  dashboard.onclick = openLearning;
  const content = panel.createDiv();
  const status = panel.createDiv({ attr: { role: 'status', 'aria-live': 'polite' } });
  let progress = initial.progress;
  const mode = surface.mode;
  const plan = () => {
    if (!mode || !select.value) return;
    const topic = topics.find(item => item.id === select.value);
    if (!topic) return;
    const masteryList = learning.evaluateTopicMastery(select.value);
    const masteredSet = new Set(masteryList.filter(m => m.mastered).map(m => m.kpId));
    const allObjectives = topic.modules.flatMap(m => m.objectives.map(o => ({
      id: o.id,
      title: o.title,
      prerequisiteIds: o.prerequisiteIds,
      mastered: masteredSet.has(o.id),
    })));
    const anchor = progress?.anchor
      ?? learning.getNextObjective(select.value).objective?.id
      ?? topic.modules[0]?.objectives[0]?.id;
    const unit = topic.modules.find(item => item.objectives.some(o => o.id === anchor)) ?? topic.modules[0];
    if (!unit || !anchor) return;
    const unitObjectives = unit.objectives.map(o => ({
      id: o.id,
      title: o.title,
      prerequisiteIds: o.prerequisiteIds,
      mastered: masteredSet.has(o.id),
    }));
    return { anchor, ...guidedPlan(mode, unitObjectives, anchor, progress?.history ?? [], allObjectives) };
  };
  const syncMode = () => {
    if (!mode) return;
    select.disabled = !!progress || !!surface.topicId;
    const route = plan();
    next.disabled = !route?.next || !!(progress && !progress.feedback);
    next.setText(progress ? 'Next question' : 'Start assessment');
  };
  if (mode) select.onchange = syncMode;
  let pending: AbortController | undefined;
  let disposed = false;
  const save = (value: QuizProgress) => { progress = value; dispatch({ type: 'quiz-progress', progress: value }); };
  const cancel = panel.createEl('button', { text: 'Cancel assessment action', attr: { type: 'button' } });
  cancel.disabled = true;
  cancel.onclick = () => pending?.abort();

  const guarded = async (working: string, run: (signal: AbortSignal) => Promise<void>): Promise<void> => {
    if (pending || disposed) return;
    if (!canAct()) { status.setText('Switch to the originating learner profile first.'); return; }
    pending = new AbortController();
    const { signal } = pending;
    select.disabled = true;
    next.disabled = true;
    cancel.disabled = false;
    status.setText(working);
    try {
      await run(signal);
    } catch (error) {
      if (!disposed) status.setText(signal.aborted ? 'Assessment action cancelled.'
        : error instanceof Error ? error.message : 'The assessment action failed.');
    } finally {
      pending = undefined;
      if (!disposed) {
        select.disabled = false;
        next.disabled = false;
        cancel.disabled = true;
        syncMode();
      }
    }
  };

  const render = () => {
    content.empty();
    if (mode) {
      syncMode();
      content.createEl('strong', { text: guidedModes[mode] });
      content.createEl('p', { text: plan()?.summary ?? 'Select a learning path to begin.' });
    }
    const state = progress;
    if (!state) return;
    const { card } = state;
    content.createEl('p', { text: card.prompt });
    if (study && isStudySource(card.evidence)) {
      void study.citation(content, card.evidence);
      if (state.feedback && card.sourceQuote) content.createEl('blockquote', { text: card.sourceQuote });
    } else content.createEl('small', { text: t('study.unbound') });
    const form = content.createEl('form');
    const hints = card.hints?.length ? card.hints : surface.hints ?? [];
    let readAnswer: () => string;
    if (card.kind === 'choice' && card.options?.length) {
      const multiple = card.answerMode === 'multiple';
      const options = form.createEl('fieldset');
      options.createEl('legend', { text: multiple ? 'Select all correct answers' : 'Choose an answer' });
      const selectedAnswers = new Set(state.answer.split(','));
      for (const option of card.options) {
        const label = options.createEl('label', { cls: 'super-tutor-surface-choice' });
        const input = label.createEl('input', { type: multiple ? 'checkbox' : 'radio',
          attr: { name: 'surface-answer', value: option.label, ...(!multiple ? { required: '' } : {}) } });
        input.checked = selectedAnswers.has(option.label);
        input.disabled = !!state.feedback;
        label.createSpan({ text: option.text });
      }
      readAnswer = () => new FormData(form).getAll('surface-answer').filter(value => typeof value === 'string').join(',');
    } else {
      const field = card.answerMode === 'blank'
        ? form.createEl('input', { type: 'text', attr: { 'aria-label': 'Fill in the blank', required: '', maxlength: '1000' } })
        : form.createEl('textarea', { attr: { 'aria-label': 'Your answer', required: '', maxlength: '2000', rows: '2' } });
      field.value = state.answer;
      field.disabled = !!state.feedback;
      readAnswer = () => field.value.trim();
    }
    form.onchange = () => {
      if (progress && !progress.feedback) save({ ...progress, answer: readAnswer() });
    };
    if (hints.length && (!mode || mode === 'retrieval_practice')) {
      for (const hint of hints.slice(0, state.hintsUsed)) form.createEl('p', { text: hint });
      const reveal = form.createEl('button', { text: 'Show next hint', attr: { type: 'button' } });
      reveal.disabled = state.hintsUsed >= hints.length || !!state.feedback;
      reveal.onclick = () => { save({ ...state, answer: readAnswer(), hintsUsed: state.hintsUsed + 1 }); render(); };
    }
    if (state.feedback) {
      const evidence = lessonEvidence(state, learning);
      status.setText(state.feedback);
      if ('action' in evidence && !plan()?.deferFeedback) {
        content.createEl('p', { text: t('ecosystem.lessonProgress', {
          score: evidence.mastery === undefined ? '—' : Math.round(evidence.mastery * 100) + '%',
          action: evidence.action,
          objective: evidence.objective ?? '',
        }) });
      }
      if (!card.topicId && !state.promoted && learning.promoteTemporaryQuestion) {
        const promote = content.createEl('button', { text: 'Confirm and add to a learning path', attr: { type: 'button' } });
        promote.onclick = () => { void guarded('Creating a learning path…', async signal => {
          const topic = await learning.promoteTemporaryQuestion!(subject, card, state.answer, state.hintsUsed, signal);
          if (disposed || signal.aborted) return;
          save({ ...state, promoted: true, feedback: `${state.feedback ?? ''} · Added to ${topic.goal.title}.` });
          render();
        }); };
      }
      return;
    }
    const submit = form.createEl('button', { text: 'Submit answer', attr: { type: 'submit' } });
    form.onsubmit = event => {
      event.preventDefault();
      const answer = readAnswer();
      if (!answer || pending) return;
      submit.disabled = true;
      const controls = Array.from(form.querySelectorAll('input, textarea, button')).filter(control =>
        control.instanceOf(HTMLElement) && !control.hasAttribute('disabled'));
      for (const control of controls) control.setAttribute('disabled', '');
      const hintsUsed = progress?.hintsUsed ?? state.hintsUsed;
      void guarded('Grading…', async signal => {
        if (card.topicId ? !learning.submitSurfaceQuestion : !learning.gradeTemporaryQuestion) throw new Error('Grading is unavailable.');
        const verdict = card.topicId
          ? await learning.submitSurfaceQuestion!(card, answer, hintsUsed, signal, { baselineOnly: mode === 'pretest' })
          : await learning.gradeTemporaryQuestion!(card, answer, signal);
        if (disposed || signal.aborted) return;
        const attemptKey = verdict.attemptId || card.interactionId;
        const history = mode ? [...(state.history ?? [])] : undefined;
        if (history && attemptKey && !history.some(row => row.attempt === attemptKey)) {
          history.push({ kp: card.kpId, assisted: hintsUsed > 0, result: verdict.finalResult, attempt: attemptKey });
        }
        const postRoute = mode && history && select.value
          ? (() => {
            const topic = topics.find(item => item.id === select.value);
            const anchor = state.anchor ?? card.kpId;
            const unit = topic?.modules.find(item => item.objectives.some(o => o.id === anchor)) ?? topic?.modules[0];
            if (!topic || !unit) return undefined;
            return guidedPlan(
              mode,
              unit.objectives.map(o => ({ id: o.id, title: o.title, prerequisiteIds: o.prerequisiteIds })),
              anchor,
              history,
              topic.modules.flatMap(m => m.objectives.map(o => ({ id: o.id, title: o.title, prerequisiteIds: o.prerequisiteIds }))),
            );
          })()
          : undefined;
        const evidence = [
          verdict.attemptId ? `Attempt ${verdict.attemptId}` : '',
          verdict.mastery && hintsUsed > 0 ? t('ecosystem.lessonAssisted') : '',
        ].filter(Boolean);
        const feedback = postRoute?.deferFeedback
          ? 'Answer recorded. Complete remaining module questions to view full results.'
          : [verdict.finalResult, verdict.semantic?.feedback ?? verdict.deterministic.explanation, ...evidence].join(' · ');
        save({ ...state, card, answer, hintsUsed, feedback: feedback.slice(0, 4000), attemptId: attemptKey,
          ...(history ? { history } : {}) });
        render();
      }).finally(() => { if (!disposed) {
        submit.disabled = false;
        for (const control of controls) control.removeAttribute('disabled');
      } });
    };
  };
  next.onclick = () => { void guarded('Generating…', async signal => {
    const topicId = select.value;
    const route = plan();
    if (mode && (!route?.next || (progress && !progress.feedback))) return;
    let card;
    if (topicId) {
      const pinned = surface.kpId && topicId === surface.topicId ? { id: surface.kpId } : undefined;
      const objective = pinned ?? (route ? { id: route.next } : learning.getNextObjective(topicId).objective);
      if (!objective) { status.setText('This learning path has no pending objective.'); return; }
      const usePageSource = Boolean(pinned) || !route || route.next === route.anchor;
      const evidence = usePageSource ? await source?.(topicId) : undefined;
      if (signal.aborted || !canAct()) return;
      card = await learning.generateSurfaceQuestion?.(topicId, objective.id, signal, evidence);
    } else {
      card = await learning.generateTemporaryQuestion?.(subject, signal);
    }
    if (disposed || signal.aborted) return;
    if (!card) throw new Error('Question generation is unavailable.');
    save({ card, answer: '', hintsUsed: 0, ...(route ? { anchor: route.anchor, history: progress?.history ?? [] } : {}) });
    status.setText('');
    render();
  }); };
  render();
  return () => { disposed = true; pending?.abort(); };
}
