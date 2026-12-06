import { extractResolvedAnswersFromResultText } from '@/core/tools/toolInput';
import type {
  AskUserQuestionItem,
  AskUserQuestionOption,
  ToolCallInfo,
} from '@/core/types';
import { contentFallback } from '@/features/chat/rendering/tools/toolContentPrimitives';
import { t } from '@/i18n/i18n';

function formatAnswer(raw: unknown): string {
  if (Array.isArray(raw)) return raw.join(', ');
  if (typeof raw === 'string') return raw;
  return '';
}

function resolveAskUserAnswers(toolCall: ToolCallInfo): Record<string, unknown> | undefined {
  if (toolCall.resolvedAnswers) return toolCall.resolvedAnswers;

  const parsed = extractResolvedAnswersFromResultText(toolCall.result);
  if (parsed) {
    toolCall.resolvedAnswers = parsed;
    return parsed;
  }

  return undefined;
}

function renderAskUserQuestionResult(container: HTMLElement, toolCall: ToolCallInfo): boolean {
  const questions = toolCall.input.questions as AskUserQuestionItem[] | undefined;
  const answers = resolveAskUserAnswers(toolCall);
  if (!questions || !Array.isArray(questions) || !answers) return false;
  const answered = (question: AskUserQuestionItem): boolean =>
    Boolean(question.id && Object.hasOwn(answers, question.id)) || Object.hasOwn(answers, question.question);
  if (!questions.some(answered)) return false;
  if (toolCall.input.replyMode === 'user-message' && !questions.every(answered)) return false;
  container.empty();

  const reviewEl = container.createDiv({ cls: 'super-tutor-ask-review' });
  for (let i = 0; i < questions.length; i++) {
    const q = questions[i];
    const answer = formatAnswer(
      (q.id && Object.hasOwn(answers, q.id) ? answers[q.id] : undefined)
        ?? (Object.hasOwn(answers, q.question) ? answers[q.question] : undefined)
    );
    const displayAnswer = q.isSecret === true && answer ? '••••••••' : answer;
    const pairEl = reviewEl.createDiv({ cls: 'super-tutor-ask-review-pair' });
    const bodyEl = pairEl.createDiv({ cls: 'super-tutor-ask-review-body' });
    bodyEl.createDiv({ text: q.question, cls: 'super-tutor-ask-review-q-text' });
    bodyEl.createDiv({
      text: displayAnswer || t('chat.questions.notAnswered'),
      cls: answer ? 'super-tutor-ask-review-a-text' : 'super-tutor-ask-review-empty',
    });
  }

  return true;
}

function renderAskUserQuestionOption(
  parentEl: HTMLElement,
  option: AskUserQuestionOption,
  isMultiSelect: boolean,
): void {
  const itemEl = parentEl.createDiv({ cls: 'super-tutor-ask-item is-disabled' });

  if (isMultiSelect) {
    itemEl.createDiv({ cls: 'super-tutor-ask-check', attr: { 'aria-hidden': 'true' } });
  } else {
    itemEl.createDiv({ cls: 'super-tutor-ask-radio', attr: { 'aria-hidden': 'true' } });
  }

  const contentEl = itemEl.createDiv({ cls: 'super-tutor-ask-item-content' });
  const labelRowEl = contentEl.createDiv({ cls: 'super-tutor-ask-label-row' });
  labelRowEl.createDiv({ cls: 'super-tutor-ask-item-label', text: option.label });

  if (option.description) {
    contentEl.createDiv({ cls: 'super-tutor-ask-item-desc', text: option.description });
  }
}

function renderAskUserQuestionFallback(container: HTMLElement, toolCall: ToolCallInfo, initialText?: string): void {
  container.empty();

  const questions = Array.isArray(toolCall.input.questions)
    ? toolCall.input.questions as AskUserQuestionItem[]
    : [];

  if (questions.length === 0) {
    contentFallback(container, initialText || toolCall.result || t('chat.questions.waiting'));
    return;
  }

  if (initialText || toolCall.result) {
    container.createDiv({
      cls: 'super-tutor-ask-review-prompt',
      text: initialText || toolCall.result || t('chat.questions.waiting'),
    });
  }

  for (let questionIndex = 0; questionIndex < questions.length; questionIndex++) {
    const question = questions[questionIndex];
    const reviewEl = container.createDiv({ cls: 'super-tutor-ask-review' });
    const pairEl = reviewEl.createDiv({ cls: 'super-tutor-ask-review-pair' });
    const bodyEl = pairEl.createDiv({ cls: 'super-tutor-ask-review-body' });
    bodyEl.createDiv({ text: question.question, cls: 'super-tutor-ask-review-q-text' });

    if (!Array.isArray(question.options) || question.options.length === 0) {
      bodyEl.createDiv({ cls: 'super-tutor-ask-review-empty', text: t('chat.questions.noOptions') });
      continue;
    }

    const listEl = bodyEl.createDiv({ cls: 'super-tutor-ask-list' });
    question.options.forEach((option) => {
      renderAskUserQuestionOption(listEl, option, question.multiSelect === true);
    });
  }
}

/**
 * Card body for a question: the answered review once answers resolve, otherwise
 * the recorded options with a prompt (`pending` while the live card awaits them).
 */
export function renderAskUserQuestionContent(container: HTMLElement, tool: ToolCallInfo, pending: boolean): void {
  container.addClass('super-tutor-tool-content-ask');
  if (renderAskUserQuestionResult(container, tool)) return;
  const prompt = tool.input.replyMode === 'user-message'
    ? tool.questionStatus === 'pending' ? t('chat.questions.answerBelow') : t('chat.questions.expired')
    : pending ? t('chat.questions.waiting') : undefined;
  renderAskUserQuestionFallback(container, tool, prompt);
}
