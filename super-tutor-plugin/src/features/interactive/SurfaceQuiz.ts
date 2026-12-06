import type { SurfaceAction, SurfaceDescription, SurfaceState } from '@/core/interactive/SurfaceProtocol';
import type { TutorLearningManagementPort } from '@/features/chat/ChatFeatureHost';

export function mountQuiz(
  panel: HTMLElement,
  surface: Extract<SurfaceDescription, { kind: 'quiz' }>,
  learning: TutorLearningManagementPort | undefined,
  initial: Extract<SurfaceState, { kind: 'quiz' }>,
  dispatch: (action: SurfaceAction) => void,
  canAct: () => boolean,
): void {
  if (!learning) { panel.createEl('p', { text: 'Learning management is unavailable.' }); return; }
  const topics = learning.listTopics();
  if (!topics.length) {
    panel.createEl('p', { text: 'Create a learning path in the learning dashboard to generate and grade questions.' });
    return;
  }
  const select = panel.createEl('select', { attr: { 'aria-label': 'Learning topic' } });
  for (const topic of topics) select.createEl('option', { text: topic.goal.title, value: topic.id });
  if (surface.topicId && topics.some(topic => topic.id === surface.topicId)) select.value = surface.topicId;
  const next = panel.createEl('button', { text: 'Generate question', attr: { type: 'button' } });
  const content = panel.createDiv();
  const status = panel.createDiv({ attr: { role: 'status', 'aria-live': 'polite' } });
  status.setText(initial.feedback ?? '');
  let busy = false;

  const guarded = async (working: string, action: () => Promise<void>): Promise<void> => {
    if (busy) return;
    if (!canAct()) { status.setText('Switch to the originating learner profile first.'); return; }
    busy = true;
    select.disabled = true;
    next.disabled = true;
    status.setText(working);
    try {
      await action();
    } catch (error) {
      status.setText(error instanceof Error ? error.message : 'The assessment action failed.');
    } finally {
      busy = false;
      select.disabled = false;
      next.disabled = false;
    }
  };

  const render = () => {
    const card = learning.getPendingCard(select.value);
    content.empty();
    if (!card) return;
    content.createEl('p', { text: card.prompt });
    const form = content.createEl('form');
    let readAnswer: () => string;
    if (card.kind === 'choice' && card.options?.length) {
      const multiple = card.answerMode === 'multiple';
      const options = form.createEl('fieldset');
      options.createEl('legend', { text: multiple ? 'Select all correct answers' : 'Choose an answer' });
      for (const option of card.options) {
        const label = options.createEl('label', { cls: 'super-tutor-surface-choice' });
        label.createEl('input', { type: multiple ? 'checkbox' : 'radio',
          attr: { name: 'surface-answer', value: option.label, ...(!multiple ? { required: '' } : {}) } });
        label.createSpan({ text: option.text });
      }
      readAnswer = () => {
        return new FormData(form).getAll('surface-answer').filter(value => typeof value === 'string').join(',');
      };
    } else {
      const field = card.answerMode === 'blank'
        ? form.createEl('input', { type: 'text', attr: { 'aria-label': 'Fill in the blank', required: '', maxlength: '1000' } })
        : form.createEl('textarea', { attr: { 'aria-label': 'Your answer', required: '', maxlength: '2000', rows: '2' } });
      readAnswer = () => field.value.trim();
    }
    if (surface.hints?.length) {
      let index = 0;
      const hints = form.createDiv();
      const reveal = form.createEl('button', { text: 'Show next hint', attr: { type: 'button' } });
      reveal.onclick = () => {
        hints.createEl('p', { text: surface.hints![index++] });
        reveal.disabled = index >= surface.hints!.length;
      };
    }
    const submit = form.createEl('button', { text: 'Submit answer', attr: { type: 'submit' } });
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const answer = readAnswer();
      if (!answer || busy) return;
      submit.disabled = true;
      void guarded('Grading…', async () => {
        const verdict = await learning.submitQuestionAnswer(card.topicId, card.interactionId, answer);
        const feedback = `${verdict.finalResult} · ${verdict.semantic?.feedback ?? verdict.deterministic.explanation}`;
        dispatch({ type: 'quiz-feedback', feedback: feedback.slice(0, 4000) });
        status.setText(feedback);
        render();
      }).finally(() => { submit.disabled = false; });
    });
  };
  select.onchange = () => { status.setText(''); render(); };
  next.onclick = () => { void guarded('Generating…', async () => {
    const topicId = select.value;
    const decision = learning.getNextObjective(topicId);
    if (!decision.objective) { status.setText('This learning path has no pending objective.'); return; }
    if (!learning.getPendingCard(topicId)) {
      await learning.generateAndPresentQuestionCard({ topicId, kpId: decision.objective.id });
    }
    status.setText('');
    render();
  }); };
  render();
}
