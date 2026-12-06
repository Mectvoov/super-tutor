import { setIcon } from 'obsidian';

import type { AskUserAnswers, AskUserQuestionItem, AskUserQuestionOption } from '@/core/types/tools';
import { askOptionValue, parseAskUserQuestions } from '@/features/chat/interactions/askUserQuestions';
import { QuestionInteractionState } from '@/features/chat/interactions/QuestionInteractionState';
import { t } from '@/i18n/i18n';

const CHECK_GLYPH = '\u2713';
/** `focusedItemIndex` value while no item is active; arrow keys then start at the first item. */
const NO_FOCUSED_ITEM = -1;
let optionDescriptionSequence = 0;

export type QuestionAnswerHandler = (answers: AskUserAnswers) => Promise<void>;

/** Display parts of one picker row; the option's label remains its accessible name. */
export interface InlineActionRow {
  readonly icon: string;
  readonly subject: string;
  readonly location?: string;
}

/** Single-choice action list: icon title with a close button, icon rows, and key hints. */
export interface InlineActionPicker {
  readonly icon: string;
  rowFor(value: string): InlineActionRow | undefined;
  readonly chooseHint: string;
}

export interface InlineAskQuestionConfig {
  state?: QuestionInteractionState;
  onSubmit?: QuestionAnswerHandler;
  title?: string;
  headerEl?: HTMLElement;
  showCustomInput?: boolean;
  immediateSelect?: boolean;
  actionPicker?: InlineActionPicker;
}

export class InlineAskUserQuestion {
  private containerEl: HTMLElement | null;
  private readonly state: QuestionInteractionState;
  private input: Record<string, unknown>;
  private resolveCallback: (result: Record<string, string | string[]> | null) => void;
  private signal?: AbortSignal;
  private config: Required<Omit<InlineAskQuestionConfig, 'actionPicker' | 'headerEl' | 'onSubmit' | 'state'>>
    & Pick<InlineAskQuestionConfig, 'actionPicker' | 'headerEl' | 'onSubmit'>;

  private questions: AskUserQuestionItem[] = [];

  private focusedItemIndex = 0;
  private isInputFocused = false;

  private rootEl: HTMLElement | null = null;
  private tabBar: HTMLElement | null = null;
  private contentArea: HTMLElement | null = null;
  private tabElements: HTMLElement[] = [];
  private currentItems: HTMLElement[] = [];
  private boundKeyDown: (e: KeyboardEvent) => void;
  private abortHandler: (() => void) | null = null;

  constructor(
    containerEl: HTMLElement,
    input: Record<string, unknown>,
    resolve: (result: Record<string, string | string[]> | null) => void,
    signal?: AbortSignal,
    config?: InlineAskQuestionConfig,
  ) {
    this.containerEl = containerEl;
    this.state = config?.state ?? new QuestionInteractionState();
    this.input = input;
    this.resolveCallback = resolve;
    this.signal = signal;
    this.config = {
      onSubmit: config?.onSubmit,
      title: config?.title ?? t('chat.questions.title'),
      headerEl: config?.headerEl,
      actionPicker: config?.actionPicker,
      showCustomInput: config?.showCustomInput ?? true,
      immediateSelect: config?.immediateSelect ?? false,
    };
    this.boundKeyDown = (event) => this.#handleKeyDown(event);
  }

  render(): void {
    if (!this.containerEl || this.state.resolved) return;
    this.rootEl = this.containerEl.createDiv({ cls: 'super-tutor-ask-question-inline', attr: { role: 'region', 'aria-label': this.config.title } });

    const titleEl = this.rootEl.createDiv({ cls: 'super-tutor-ask-inline-title' });
    const picker = this.config.actionPicker;
    if (picker) {
      this.rootEl.addClass('super-tutor-ask-question-inline--picker');
      setIcon(titleEl.createSpan({ cls: 'super-tutor-ask-picker-icon', attr: { 'aria-hidden': 'true' } }), picker.icon);
      const headingEl = titleEl.createDiv({ cls: 'super-tutor-ask-picker-heading' });
      headingEl.createDiv({ cls: 'super-tutor-ask-picker-title', text: this.config.title });
      // The single question is the picker's subtitle, shown beside the icon rather than above the list.
      const question = parseAskUserQuestions(this.input)[0]?.question;
      if (question) headingEl.createDiv({ cls: 'super-tutor-ask-picker-subtitle', text: question });
      const closeEl = titleEl.createEl('button', { cls: 'super-tutor-ask-picker-close', attr: { type: 'button', 'aria-label': t('common.cancel') } });
      setIcon(closeEl, 'x');
      closeEl.addEventListener('click', () => this.#handleResolve(null));
    } else {
      titleEl.setText(this.config.title);
    }

    if (this.config.headerEl) {
      this.rootEl.appendChild(this.config.headerEl);
    }

    this.questions = parseAskUserQuestions(this.input);

    if (this.questions.length === 0) {
      this.#handleResolve(null);
      return;
    }

    if (this.config.immediateSelect && this.questions.length !== 1) {
      this.config.immediateSelect = false;
    }
    // Immediate-select (approval) options keep the provider's native order, often allow-first, so
    // nothing is active until the user picks one; a stray Enter after the panel takes focus does nothing.
    if (this.config.immediateSelect) this.focusedItemIndex = NO_FOCUSED_ITEM;

    for (let i = 0; i < this.questions.length; i++) {
      if (!this.state.answers.has(i)) this.state.answers.set(i, new Set());
      if (!this.state.customInputs.has(i)) this.state.customInputs.set(i, '');
    }

    if (!this.config.immediateSelect) {
      this.tabBar = this.rootEl.createDiv({ cls: 'super-tutor-ask-tab-bar' });
      this.#renderTabBar();
    }
    this.contentArea = this.rootEl.createDiv({ cls: 'super-tutor-ask-content' });
    this.#renderTabContent();
    if (picker) this.#renderKeyHints(picker);

    this.rootEl.setAttribute('tabindex', '0');
    this.rootEl.addEventListener('keydown', this.boundKeyDown);

    // Defer focus to after the element is in the DOM and laid out
    window.requestAnimationFrame(() => {
      if (this.state.resolved || !this.rootEl || this.rootEl.hidden) return;
      this.rootEl?.focus();
      this.rootEl.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    });

    if (this.signal) {
      this.abortHandler = () => this.#handleResolve(null);
      this.signal.addEventListener('abort', this.abortHandler, { once: true });
    }
  }

  setVisible(visible: boolean): void {
    if (this.rootEl) this.rootEl.hidden = !visible;
  }

  /** Drops only this view. The request, drafts and submission continue in session state. */
  disposePresentation(): void {
    this.rootEl?.removeEventListener('keydown', this.boundKeyDown);
    if (this.signal && this.abortHandler) this.signal.removeEventListener('abort', this.abortHandler);
    this.abortHandler = null;
    this.rootEl?.remove();
    this.rootEl = null;
    this.tabBar = null;
    this.contentArea = null;
    this.containerEl = null;
    this.tabElements = [];
    this.currentItems = [];
  }

  refresh(): void {
    if (!this.rootEl || this.state.resolved) return;
    this.rootEl.setAttribute('aria-busy', String(this.state.submitting));
    this.#renderTabBar();
    this.#renderTabContent();
  }

  destroy(): void {
    this.#handleResolve(null);
  }

  #renderTabBar(): void {
    if (!this.tabBar) return;
    this.tabBar.empty();
    this.tabElements = [];

    for (let idx = 0; idx < this.questions.length; idx++) {
      const answered = this.#isQuestionAnswered(idx);
      const tab = this.tabBar.createEl('button', { cls: 'super-tutor-ask-tab', attr: { type: 'button', 'aria-label': this.questions[idx].header ?? `Q${idx + 1}` } });
      tab.disabled = this.state.submitting;
      tab.createSpan({ text: answered ? CHECK_GLYPH : '', cls: 'super-tutor-ask-tab-step', attr: { 'aria-hidden': 'true' } });
      tab.createSpan({ text: this.questions[idx].header, cls: 'super-tutor-ask-tab-label' });

      if (idx === this.state.activeTabIndex) tab.addClass('is-active');
      if (answered) tab.addClass('is-answered');
      tab.addEventListener('click', () => this.#switchTab(idx));
      this.tabElements.push(tab);
    }

    const allAnswered = this.questions.every((_, i) => this.#isQuestionAnswered(i));
    const submitTab = this.tabBar.createEl('button', { cls: 'super-tutor-ask-tab super-tutor-ask-tab--submit', attr: { type: 'button', 'aria-label': t('chat.questions.submit') } });
    submitTab.disabled = this.state.submitting;
    submitTab.createSpan({ text: t('chat.questions.submit'), cls: 'super-tutor-ask-tab-label' });
    if (allAnswered) submitTab.addClass('is-ready');
    if (this.state.activeTabIndex === this.questions.length) submitTab.addClass('is-active');
    submitTab.addEventListener('click', () => this.#switchTab(this.questions.length));
    this.tabElements.push(submitTab);
  }

  #isQuestionAnswered(idx: number): boolean {
    return this.state.answers.get(idx)!.size > 0 || this.state.customInputs.get(idx)!.trim().length > 0;
  }

  #switchTab(index: number): void {
    if (!this.state.acceptsAnswer) return;
    const clamped = Math.max(0, Math.min(index, this.questions.length));
    if (clamped === this.state.activeTabIndex) return;
    this.state.activeTabIndex = clamped;
    this.focusedItemIndex = 0;
    this.isInputFocused = false;
    if (!this.config.immediateSelect) {
      this.#renderTabBar();
    }
    this.#renderTabContent();
    this.rootEl?.focus();
  }

  #renderTabContent(): void {
    if (!this.contentArea) return;
    this.contentArea.empty();
    this.currentItems = [];

    if (this.state.activeTabIndex < this.questions.length) {
      this.#renderQuestionTab(this.state.activeTabIndex);
    } else {
      this.#renderSubmitTab();
    }
    this.currentItems.forEach((item, index) => {
      item.addEventListener('focusin', () => {
        this.focusedItemIndex = index;
        this.#updateFocusIndicator();
      });
    });
  }

  #renderQuestionTab(idx: number): void {
    if (!this.contentArea) return;
    const q = this.questions[idx];
    const isMulti = q.multiSelect;
    const selected = this.state.answers.get(idx)!;

    if (!this.config.actionPicker) {
      this.contentArea.createDiv({
        text: q.question,
        cls: 'super-tutor-ask-question-text',
      });
    }

    const listEl = this.contentArea.createDiv({ cls: 'super-tutor-ask-list' });

    for (let optIdx = 0; optIdx < q.options.length; optIdx++) {
      const option = q.options[optIdx];
      const isFocused = optIdx === this.focusedItemIndex;
      const optionValue = askOptionValue(option);
      const isSelected = selected.has(optionValue);

      const row = listEl.createEl('button', { cls: 'super-tutor-ask-item', attr: { type: 'button', 'aria-label': option.label, 'aria-pressed': String(isSelected) } });
      if (isFocused) row.addClass('is-focused');
      if (isSelected) row.addClass('is-selected');

      const actionRow = this.config.actionPicker?.rowFor(optionValue);
      if (this.config.actionPicker) {
        setIcon(row.createSpan({ cls: 'super-tutor-ask-action-icon', attr: { 'aria-hidden': 'true' } }), actionRow?.icon ?? 'circle');
      } else {
        this.#renderIndicator(row, isMulti, isSelected);
      }

      const labelBlock = row.createSpan({ cls: 'super-tutor-ask-item-content' });
      const labelRow = labelBlock.createSpan({ cls: 'super-tutor-ask-label-row' });
      labelRow.createSpan({ text: actionRow?.subject ?? option.label, cls: 'super-tutor-ask-item-label' });
      if (actionRow?.location) {
        // Keeps the path's tail visible when it is cut: the outer span ellipsizes from the start.
        labelRow.createSpan({ cls: 'super-tutor-ask-action-location', text: actionRow.location });
      }

      if (option.description) {
        // The label replaces the button's content as its name, so the description must be linked to be announced.
        const descriptionId = `super-tutor-ask-item-desc-${++optionDescriptionSequence}`;
        labelBlock.createSpan({ text: option.description, cls: 'super-tutor-ask-item-desc', attr: { id: descriptionId } });
        row.setAttribute('aria-describedby', descriptionId);
      }

      row.addEventListener('click', () => {
        this.focusedItemIndex = optIdx;
        this.#updateFocusIndicator();
        this.selectOption(idx, option);
      });

      this.currentItems.push(row);
    }

    if (this.#canShowCustomInputForQuestion(q)) {
      const customIdx = q.options.length;
      const customFocused = customIdx === this.focusedItemIndex;
      const customText = this.state.customInputs.get(idx) ?? '';
      const hasCustomText = customText.trim().length > 0;

      const customRow = listEl.createDiv({ cls: 'super-tutor-ask-item super-tutor-ask-custom-item' });
      if (customFocused) customRow.addClass('is-focused');

      if (hasCustomText) customRow.addClass('is-selected');
      this.#renderIndicator(customRow, isMulti, hasCustomText);

      const inputEl = customRow.createEl('input', {
        cls: 'super-tutor-ask-custom-text',
        value: customText,
      });
      inputEl.value = customText;
      inputEl.setAttribute('type', q.isSecret ? 'password' : 'text');
      inputEl.setAttribute('aria-label', q.question);
      inputEl.setAttribute('placeholder', q.isSecret ? t('chat.questions.secret') : t('chat.questions.customAnswer'));

      inputEl.addEventListener('input', () => {
        this.state.customInputs.set(idx, inputEl.value);
        const hasText = inputEl.value.trim().length > 0;
        customRow.toggleClass('is-selected', hasText);
        this.#setIndicator(customRow, isMulti, hasText);
        if (!isMulti && inputEl.value.trim()) {
          selected.clear();
          this.#updateOptionVisuals(idx);
        }
        this.#updateTabIndicators();
      });
      inputEl.addEventListener('focus', () => {
        this.isInputFocused = true;
      });
      inputEl.addEventListener('blur', () => {
        this.isInputFocused = false;
      });

      customRow.addEventListener('click', () => {
        this.focusedItemIndex = customIdx;
        this.#updateFocusIndicator();
        inputEl.focus();
      });

      this.currentItems.push(customRow);
    }
  }

  #renderSubmitTab(): void {
    if (!this.contentArea) return;
    this.contentArea.createDiv({
      text: t('chat.questions.review'),
      cls: 'super-tutor-ask-review-title',
    });

    const reviewEl = this.contentArea.createDiv({ cls: 'super-tutor-ask-review' });

    for (let idx = 0; idx < this.questions.length; idx++) {
      const q = this.questions[idx];
      const answerText = this.#getAnswerText(idx);

      const pairEl = reviewEl.createEl('button', { cls: 'super-tutor-ask-review-pair', attr: { type: 'button', 'aria-label': t('chat.questions.editAnswer', { question: q.question }) } });
      pairEl.disabled = this.state.submitting;
      const bodyEl = pairEl.createSpan({ cls: 'super-tutor-ask-review-body' });
      bodyEl.createSpan({ text: q.question, cls: 'super-tutor-ask-review-q-text' });
      bodyEl.createSpan({
        text: answerText || t('chat.questions.notAnswered'),
        cls: answerText ? 'super-tutor-ask-review-a-text' : 'super-tutor-ask-review-empty',
      });
      pairEl.addEventListener('click', () => this.#switchTab(idx));
    }

    this.contentArea.createDiv({
      text: t('chat.questions.ready'),
      cls: 'super-tutor-ask-review-prompt',
    });

    const actionsEl = this.contentArea.createDiv({ cls: 'super-tutor-ask-actions' });
    const allAnswered = this.questions.every((_, i) => this.#isQuestionAnswered(i));

    const submitRow = actionsEl.createEl('button', { cls: 'super-tutor-ask-item super-tutor-ask-action super-tutor-ask-action--primary', attr: { type: 'button', 'aria-label': this.state.submitting ? t('chat.questions.sending') : t('chat.questions.submitAnswers') } });
    submitRow.disabled = this.state.submitting || !allAnswered;
    if (this.focusedItemIndex === 0) submitRow.addClass('is-focused');
    if (!allAnswered) submitRow.addClass('is-disabled');
    submitRow.createSpan({ text: this.state.submitting ? t('chat.questions.sending') : t('chat.questions.submitAnswers'), cls: 'super-tutor-ask-item-label' });
    submitRow.addEventListener('click', () => {
      this.focusedItemIndex = 0;
      this.#updateFocusIndicator();
      this.handleSubmit();
    });
    this.currentItems.push(submitRow);

    const cancelRow = actionsEl.createEl('button', { cls: 'super-tutor-ask-item super-tutor-ask-action', attr: { type: 'button', 'aria-label': t('common.cancel') } });
    cancelRow.disabled = this.state.submitting;
    if (this.focusedItemIndex === 1) cancelRow.addClass('is-focused');
    cancelRow.createSpan({ text: t('common.cancel'), cls: 'super-tutor-ask-item-label' });
    cancelRow.addEventListener('click', () => {
      if (this.state.submitting) return;
      this.focusedItemIndex = 1;
      this.#handleResolve(null);
    });
    this.currentItems.push(cancelRow);
    const { phase } = this.state;
    if (phase.kind === 'failed') {
      this.contentArea.createDiv({ text: phase.error, cls: 'super-tutor-ask-error', attr: { role: 'alert' } });
    }
  }

  #getAnswerText(idx: number): string {
    if (this.questions[idx].isSecret && this.#isQuestionAnswered(idx)) return '••••••••';
    const selected = this.#getSelectedLabels(idx);
    const custom = this.state.customInputs.get(idx)!;
    const parts: string[] = [];
    if (selected.length > 0) parts.push(selected.join(', '));
    if (custom.trim()) parts.push(custom.trim());
    return parts.join(', ');
  }

  private selectOption(qIdx: number, option: AskUserQuestionOption): void {
    if (!this.state.acceptsAnswer) return;
    const q = this.questions[qIdx];
    const selected = this.state.answers.get(qIdx)!;
    const isMulti = q.multiSelect;
    const optionValue = askOptionValue(option);

    if (isMulti) {
      if (selected.has(optionValue)) {
        selected.delete(optionValue);
      } else {
        selected.add(optionValue);
      }
    } else {
      selected.clear();
      selected.add(optionValue);
      this.state.customInputs.set(qIdx, '');
    }

    this.#updateOptionVisuals(qIdx);

    if (this.config.immediateSelect) {
      const key = q.id ?? q.question;
      const result: Record<string, string> = {};
      Object.defineProperty(result, key, { value: optionValue, enumerable: true, writable: true, configurable: true });
      this.#handleResolve(result);
      return;
    }

    this.#updateTabIndicators();

    if (!isMulti) {
      this.#switchTab(this.state.activeTabIndex + 1);
    }
  }

  /** Static hints; the rows and close button are the accessible controls. */
  #renderKeyHints(picker: InlineActionPicker): void {
    const footerEl = this.rootEl!.createDiv({ cls: 'super-tutor-ask-picker-hints', attr: { 'aria-hidden': 'true' } });
    for (const [keys, label] of [[['↑', '↓'], t('chat.approval.review.selectHint')], [['↵'], picker.chooseHint], [['esc'], t('chat.approval.review.cancelHint')]] as const) {
      const hint = footerEl.createSpan({ cls: 'super-tutor-ask-picker-hint' });
      for (const key of keys) hint.createEl('kbd', { text: key });
      hint.createSpan({ text: label });
    }
  }

  /** Leading marker: a radio for single-select, a checkbox for multi-select. */
  #renderIndicator(parent: HTMLElement, isMulti: boolean, checked: boolean): void {
    parent.createSpan({
      cls: `${isMulti ? 'super-tutor-ask-check' : 'super-tutor-ask-radio'}${checked ? ' is-checked' : ''}`,
      attr: { 'aria-hidden': 'true' },
    });
  }

  #setIndicator(parent: HTMLElement, isMulti: boolean, checked: boolean): void {
    const indicator = parent.querySelector(isMulti ? '.super-tutor-ask-check' : '.super-tutor-ask-radio');
    if (!indicator) return;
    indicator.toggleClass('is-checked', checked);
  }

  #updateOptionVisuals(qIdx: number): void {
    const q = this.questions[qIdx];
    const selected = this.state.answers.get(qIdx)!;
    const isMulti = q.multiSelect;

    for (let i = 0; i < q.options.length; i++) {
      const item = this.currentItems[i];
      const isSelected = selected.has(askOptionValue(q.options[i]));

      item.toggleClass('is-selected', isSelected);
      item.setAttribute('aria-pressed', String(isSelected));
      this.#setIndicator(item, isMulti, isSelected);
    }

    if (!isMulti && this.#canShowCustomInputForQuestion(q)) {
      const customRow = this.currentItems[q.options.length];
      const hasCustomText = this.state.customInputs.get(qIdx)!.trim().length > 0;
      if (customRow) {
        customRow.toggleClass('is-selected', hasCustomText);
        this.#setIndicator(customRow, false, hasCustomText);
      }
    }
  }

  #updateFocusIndicator(): void {
    for (let i = 0; i < this.currentItems.length; i++) {
      const item = this.currentItems[i];
      if (i === this.focusedItemIndex) {
        item.addClass('is-focused');
        item.scrollIntoView({ block: 'nearest' });
      } else {
        item.removeClass('is-focused');
      }
    }
  }

  #updateTabIndicators(): void {
    for (let idx = 0; idx < this.questions.length; idx++) {
      const tab = this.tabElements[idx];
      const step = tab.querySelector('.super-tutor-ask-tab-step');
      const answered = this.#isQuestionAnswered(idx);
      tab.toggleClass('is-answered', answered);
      if (step) step.textContent = answered ? CHECK_GLYPH : '';
    }
    const submitTab = this.tabElements[this.questions.length];
    if (submitTab) {
      submitTab.toggleClass('is-ready', this.questions.every((_, i) => this.#isQuestionAnswered(i)));
    }
  }

  #handleNavigationKey(e: KeyboardEvent, maxFocusIndex: number): boolean {
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        e.stopPropagation();
        this.focusedItemIndex = Math.min(this.focusedItemIndex + 1, maxFocusIndex);
        this.#updateFocusIndicator();
        this.rootEl?.focus();
        return true;
      case 'ArrowUp':
        e.preventDefault();
        e.stopPropagation();
        this.focusedItemIndex = Math.max(this.focusedItemIndex - 1, 0);
        this.#updateFocusIndicator();
        this.rootEl?.focus();
        return true;
      case 'ArrowLeft':
        if (this.config.immediateSelect) return false;
        e.preventDefault();
        e.stopPropagation();
        this.#switchTab(this.state.activeTabIndex - 1);
        return true;
      case 'Tab':
        if (this.config.immediateSelect) return false;
        e.preventDefault();
        e.stopPropagation();
        if (e.shiftKey) {
          this.#switchTab(this.state.activeTabIndex - 1);
        } else {
          this.#switchTab(this.state.activeTabIndex + 1);
        }
        return true;
      case 'Escape':
        e.preventDefault();
        e.stopPropagation();
        this.#handleResolve(null);
        return true;
      default:
        return false;
    }
  }

  #handleKeyDown(e: KeyboardEvent): void {
    if (e.isComposing) return;
    if (this.state.submitting) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    // Native buttons own Enter/Space; the panel owns its arrow-key selection.
    if ((e.key === 'Enter' || e.key === ' ') && (e.target as HTMLElement | null)?.closest?.('button')) return;

    if (this.isInputFocused) {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        this.isInputFocused = false;
        (this.rootEl?.ownerDocument.activeElement as HTMLElement | null)?.blur();
        this.rootEl?.focus();
        return;
      }
      if (e.key === 'Tab' || e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        this.isInputFocused = false;
        (this.rootEl?.ownerDocument.activeElement as HTMLElement | null)?.blur();
        if (e.key === 'Tab' && e.shiftKey) {
          this.#switchTab(this.state.activeTabIndex - 1);
        } else {
          this.#switchTab(this.state.activeTabIndex + 1);
        }
        return;
      }
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault();
        e.stopPropagation();
        (this.rootEl?.ownerDocument.activeElement as HTMLElement | null)?.blur();
        this.isInputFocused = false;
        const q = this.questions[this.state.activeTabIndex];
        const maxIdx = this.#canShowCustomInputForQuestion(q) ? q.options.length : q.options.length - 1;
        if (e.key === 'ArrowUp') {
          this.focusedItemIndex = Math.max(this.focusedItemIndex - 1, 0);
        } else {
          this.focusedItemIndex = Math.min(this.focusedItemIndex + 1, maxIdx);
        }
        this.#updateFocusIndicator();
        this.rootEl?.focus();
        return;
      }
      return;
    }

    if (this.config.immediateSelect) {
      const q = this.questions[this.state.activeTabIndex];
      const maxIdx = q.options.length - 1;
      if (this.#handleNavigationKey(e, maxIdx)) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        if (this.focusedItemIndex !== NO_FOCUSED_ITEM && this.focusedItemIndex <= maxIdx) {
          this.selectOption(this.state.activeTabIndex, q.options[this.focusedItemIndex]);
        }
      }
      return;
    }

    const isSubmitTab = this.state.activeTabIndex === this.questions.length;
    const q = this.questions[this.state.activeTabIndex];
    const maxFocusIndex = isSubmitTab
      ? 1
      : (this.#canShowCustomInputForQuestion(q) ? q.options.length : q.options.length - 1);

    if (this.#handleNavigationKey(e, maxFocusIndex)) return;

    if (isSubmitTab) {
      if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        if (this.focusedItemIndex === 0) this.handleSubmit();
        else this.#handleResolve(null);
      }
      return;
    }

    // Question tab: ArrowRight and Enter
    switch (e.key) {
      case 'ArrowRight':
        e.preventDefault();
        e.stopPropagation();
        this.#switchTab(this.state.activeTabIndex + 1);
        break;
      case 'Enter':
        e.preventDefault();
        e.stopPropagation();
        if (this.focusedItemIndex < q.options.length) {
          this.selectOption(this.state.activeTabIndex, q.options[this.focusedItemIndex]);
        } else if (this.#canShowCustomInputForQuestion(q)) {
          this.isInputFocused = true;
          const customRow = this.currentItems[this.focusedItemIndex];
          const input = customRow?.querySelector('.super-tutor-ask-custom-text') as HTMLInputElement;
          input?.focus();
        }
        break;
    }
  }

  private handleSubmit(): void {
    if (!this.state.acceptsAnswer) return;
    const allAnswered = this.questions.every((_, i) => this.#isQuestionAnswered(i));
    if (!allAnswered) return;

    const result: Record<string, string | string[]> = {};
    for (let i = 0; i < this.questions.length; i++) {
      const question = this.questions[i];
      const key = question.id ?? question.question;
      const selectedValues = [...this.state.answers.get(i)!];
      const customInput = this.state.customInputs.get(i)!.trim();

      if (question.multiSelect) {
        const answers = [...selectedValues];
        if (customInput) {
          answers.push(customInput);
        }
        Object.defineProperty(result, key, { value: answers, enumerable: true, writable: true, configurable: true });
        continue;
      }

      Object.defineProperty(result, key, { value: customInput || selectedValues[0] || '', enumerable: true, writable: true, configurable: true });
    }
    if (this.config.onSubmit) {
      void this.#submitAsync(result);
    } else {
      this.#handleResolve(result);
    }
  }

  async #submitAsync(result: AskUserAnswers): Promise<void> {
    if (!this.state.beginSubmit()) return;
    this.#notifyChange();
    try {
      await this.config.onSubmit!(result);
      this.#handleResolve(result);
    } catch (error) {
      if (this.state.failSubmit(error instanceof Error ? error.message : t('chat.questions.sendFailed'))) this.#notifyChange();
    }
  }

  #notifyChange(): void {
    if (this.state.onChange) this.state.onChange();
    else this.refresh();
  }

  #canShowCustomInputForQuestion(question: AskUserQuestionItem): boolean {
    return this.config.showCustomInput && question.isOther === true;
  }


  #getSelectedLabels(idx: number): string[] {
    const selected = this.state.answers.get(idx)!;
    const question = this.questions[idx];
    return question.options
      .filter(option => selected.has(askOptionValue(option)))
      .map(option => option.label);
  }

  #handleResolve(result: Record<string, string | string[]> | null): void {
    if (this.state.resolve()) {
      this.disposePresentation();
      this.resolveCallback(result);
    }
  }
}
