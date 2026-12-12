import { type App, Modal, Notice } from 'obsidian';

import type { CurriculumDraft } from '@/core/learning/CurriculumModels';
import type { Sm2Rating } from '@/core/review/Sm2Scheduler';
import type { TutorLearningManagementPort } from '@/features/chat/ChatFeatureHost';
import type { EcosystemIntegration } from '@/features/ecosystem/EcosystemIntegration';
import { lessonRequest } from '@/features/interactive/lessonEvidence';
import { t } from '@/i18n/i18n';

/**
 * Obsidian-native Learning Dashboard Modal:
 * - Learning path creation & 2-phase curriculum preview/commit
 * - Knowledge point navigation & mastery progress (system vs learner override)
 * - Interactive question card submission & assessment feedback
 * - Wrong-answer management & all 3 review queues (Mastery Path, Practice SM-2, Notes Flashcards)
 * - Teaching preferences management
 */
export class TutorLearningModal extends Modal {
  private selectedTopicId: string | null = null;
  private pendingDraft: CurriculumDraft | null = null;
  private feedbackText = '';

  constructor(
    app: App,
    private readonly port: TutorLearningManagementPort,
    private readonly ecosystem?: EcosystemIntegration,
    private readonly sendLesson?: (prompt: string) => Promise<void>,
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
    contentEl.createEl('h2', { text: 'Learning dashboard and mastery path' });

    if (this.feedbackText) {
      contentEl.createEl('p', { text: this.feedbackText });
    }

    // 1. Create Learning Path & 2-Phase Curriculum Preview
    contentEl.createEl('h3', { text: 'Create learning path' });
    const createRow = contentEl.createDiv();
    const titleInput = createRow.createEl('input', {
      attr: { type: 'text', placeholder: 'Learning goal title' },
    });
    const descInput = createRow.createEl('input', {
      attr: { type: 'text', placeholder: 'Goal description or source outline' },
    });
    const previewBtn = createRow.createEl('button', { text: 'Preview curriculum', attr: { type: 'button' } });
    previewBtn.addEventListener('click', () => {
      const title = titleInput.value.trim();
      if (!title) return;
      void this.port.createCurriculumDraft({
        goal: {
          id: title.toLowerCase().replace(/[^a-z0-9_-]+/g, '-'),
          title,
          description: descInput.value.trim() || title,
          teachingStrategy: 'teach_first',
        },
        sources: descInput.value.trim()
          ? [{ id: 'src-goal', kind: 'goal', title, content: descInput.value.trim(), mustCover: true }]
          : [],
      }).then(draft => {
        this.pendingDraft = draft;
        this.render();
      });
    });

    if (this.pendingDraft) {
      const draft = this.pendingDraft;
      const previewBox = contentEl.createDiv();
      previewBox.createEl('p', {
        text: `Draft "${draft.goal.title}": ${draft.modules.length} module(s), ${draft.coverageReport.coveredSources}/${draft.coverageReport.totalSources} sources covered.`,
      });
      const confirmBtn = previewBox.createEl('button', { text: 'Confirm and save path', attr: { type: 'button' } });
      confirmBtn.addEventListener('click', () => {
        void this.port.commitCurriculumDraft(draft.draftId, draft.stateDigest).then(topic => {
          this.pendingDraft = null;
          this.selectedTopicId = topic.id;
          new Notice(`Saved learning path "${topic.goal.title}".`);
          this.render();
        });
      });
    }

    // 2. Topic Selector & Mastery Progress
    const topics = this.port.listTopics();
    if (!this.selectedTopicId && topics.length > 0) {
      this.selectedTopicId = topics[0].id;
    }

    contentEl.createEl('h3', { text: 'Active learning paths' });
    if (topics.length === 0) {
      contentEl.createEl('p', { text: 'No learning paths yet. Create one above to begin.' });
    } else {
      const topicSelect = contentEl.createEl('select');
      for (const topic of topics) {
        const opt = topicSelect.createEl('option', {
          text: `${topic.goal.title} (rev ${topic.revision})`,
          attr: { value: topic.id },
        });
        if (topic.id === this.selectedTopicId) opt.selected = true;
      }
      topicSelect.addEventListener('change', () => {
        this.selectedTopicId = topicSelect.value;
        this.render();
      });
    }

    if (this.selectedTopicId) {
      const topicId = this.selectedTopicId;
      const decision = this.port.getNextObjective(topicId);
      contentEl.createEl('p', {
        text: `Next policy step: ${decision.action}${decision.objective ? ` — ${decision.objective.title} (${decision.objective.knowledgeType})` : ''}.`,
      });

      const masteryList = this.port.evaluateTopicMastery(topicId);
      const ul = contentEl.createEl('ul');
      for (const m of masteryList) {
        const li = ul.createEl('li', {
          text: `${m.kpId}: ${Math.round(m.score * 100)}% (${m.status}, source: ${m.masterySource}) `,
        });
        const overrideBtn = li.createEl('button', {
          text: m.masterySource === 'learner' ? 'Clear override' : 'Mark mastered',
          attr: { type: 'button' },
        });
        overrideBtn.addEventListener('click', () => {
          void this.port.setLearnerOverride(topicId, m.kpId, m.masterySource !== 'learner').then(() => {
            this.render();
          });
        });
      }

      // 3. Interactive Tutor Session & Question Card Controls
      contentEl.createEl('h3', { text: 'Interactive tutor session' });
      const tutorRow = contentEl.createDiv();
      const topic = topics.find(item => item.id === topicId);
      const sendLesson = this.sendLesson;
      if (topic && decision.objective && sendLesson) {
        const excerpt = tutorRow.createEl('textarea', {
          attr: { placeholder: t('ecosystem.lessonExcerpt'), 'aria-label': t('ecosystem.lessonExcerpt'), maxlength: '1200' },
        });
        const start = tutorRow.createEl('button', { text: t('ecosystem.lessonStart'), attr: { type: 'button' } });
        start.disabled = true;
        excerpt.oninput = () => { start.disabled = !excerpt.value.trim(); };
        start.onclick = async () => {
          start.disabled = true;
          excerpt.readOnly = true;
          try {
            await sendLesson(lessonRequest(topic, decision, excerpt.value));
            if (start.isConnected) this.close();
          } catch (error) {
            new Notice(error instanceof Error ? error.message : String(error));
            start.disabled = false;
            excerpt.readOnly = false;
          }
        };
      }
      const msgInput = tutorRow.createEl('input', {
        attr: { type: 'text', placeholder: 'Optional learner question or reply' },
      });
      const stepBtn = tutorRow.createEl('button', { text: 'Run next tutor step', attr: { type: 'button' } });
      stepBtn.addEventListener('click', () => {
        void this.port.runInteractiveTutorStep({
          topicId,
          learnerMessage: msgInput.value.trim() || undefined,
        }).then(step => {
          if (step.questionCard) {
            this.feedbackText = `Presented question card (turn ended: ${step.turnEndReason ?? 'question_card_presented'}).`;
          } else if (step.answerFeedback) {
            this.feedbackText = `Answer graded: ${step.answerFeedback}`;
          } else if (step.explanationText) {
            this.feedbackText = step.explanationText;
          } else {
            this.feedbackText = `Policy step: ${step.decision.action}`;
          }
          new Notice(this.feedbackText.slice(0, 120));
          this.render();
        }).catch((err: unknown) => {
          this.feedbackText = err instanceof Error ? err.message : String(err);
          new Notice(this.feedbackText);
          this.render();
        });
      });

      if (decision.objective) {
        const genCardBtn = tutorRow.createEl('button', {
          text: 'Generate question card',
          attr: { type: 'button' },
        });
        genCardBtn.addEventListener('click', () => {
          const objectiveId = decision.objective?.id;
          if (!objectiveId) return;
          void this.port.generateAndPresentQuestionCard({
            topicId,
            kpId: objectiveId,
          }).then(() => {
            this.feedbackText = 'Generated and presented a new question card.';
            new Notice(this.feedbackText);
            this.render();
          }).catch((err: unknown) => {
            this.feedbackText = err instanceof Error ? err.message : String(err);
            new Notice(this.feedbackText);
            this.render();
          });
        });
      }

      const pending = this.port.getPendingCard(topicId);
      if (pending) {
        contentEl.createEl('h3', { text: 'Active question card' });
        contentEl.createEl('p', { text: pending.prompt });
        if (pending.options && pending.options.length > 0) {
          const optList = contentEl.createEl('ul');
          for (const opt of pending.options) {
            optList.createEl('li', { text: `${opt.label}. ${opt.text}` });
          }
        }
        const ansInput = contentEl.createEl('input', {
          attr: { type: 'text', placeholder: 'Type your answer' },
        });
        const submitBtn = contentEl.createEl('button', { text: 'Submit answer', attr: { type: 'button' } });
        submitBtn.addEventListener('click', () => {
          void this.port.submitQuestionAnswer(topicId, pending.interactionId, ansInput.value).then(res => {
            this.feedbackText = `Result: ${res.finalResult} (${res.semantic?.feedback ?? res.deterministic.explanation})`;
            new Notice(this.feedbackText);
            this.render();
          });
        });
        const repairBtn = contentEl.createEl('button', { text: 'Repair flawed question', attr: { type: 'button' } });
        repairBtn.addEventListener('click', () => {
          void this.port.repairQuestion({
            topicId,
            questionId: pending.interactionId,
            action: 'void',
            reason: 'Reported flawed by learner',
          }).then(() => {
            this.feedbackText = 'Voided flawed question and cleared active card.';
            new Notice(this.feedbackText);
            this.render();
          });
        });
      }

      // 4. Linked TaskNotes Study Tasks (read-only projection + authorized create)
      if (this.ecosystem) {
        contentEl.createEl('h3', { text: 'Linked study tasks' });
        const tnAvail = this.ecosystem.tasknotes.detectAvailability();
        const progress = this.ecosystem.tasknotes.getObjectiveTaskProgress(topicId);
        if (!tnAvail.available) {
          contentEl.createEl('p', { text: 'Task plugin is not active; study task sync is unavailable.' });
        } else {
          contentEl.createEl('p', {
            text: `${progress.completed}/${progress.total} linked task(s) completed (task completion does not replace mastery assessment).`,
          });
          if (decision.objective) {
            const obj = decision.objective;
            const createTaskBtn = contentEl.createEl('button', {
              text: 'Create linked study task',
              attr: { type: 'button' },
            });
            createTaskBtn.addEventListener('click', () => {
              const ac = new AbortController();
              void this.ecosystem?.invoke('learning-dashboard', {
                target: 'tasknotes',
                action: 'create',
                topicId,
                kpId: obj.id,
                title: `Study: ${obj.title}`,
                priority: 'normal',
                operations: [],
              }, ac.signal).then(res => {
                this.feedbackText = res.status === 'ok'
                  ? `Linked study task for "${obj.title}".`
                  : res.message;
                new Notice(this.feedbackText);
                this.render();
              });
            });
          }
          if (progress.links.length > 0) {
            const taskUl = contentEl.createEl('ul');
            for (const link of progress.links) {
              const li = taskUl.createEl('li', {
                text: `[${link.lastKnownStatus}] ${link.objectiveTitle} `,
              });
              const openBtn = li.createEl('button', { text: 'Open task', attr: { type: 'button' } });
              openBtn.addEventListener('click', () => {
                void this.ecosystem?.tasknotes.openTaskNote(link.taskPath).catch((err: unknown) => {
                  new Notice(err instanceof Error ? err.message : String(err));
                });
              });
            }
          }
        }

        contentEl.createEl('h3', { text: 'Linked flashcard decks' });
        const srAvail = this.ecosystem.spacedRepetition.detectAvailability();
        const decks = this.ecosystem.listSpacedRepetitionDecks(topicId);
        if (!srAvail.available) {
          contentEl.createEl('p', {
            text: 'External spaced repetition plugin is not active; built-in review queues remain available below.',
          });
        } else {
          const reviewBtn = contentEl.createEl('button', { text: 'Open spaced repetition review', attr: { type: 'button' } });
          reviewBtn.addEventListener('click', () => {
            const res = this.ecosystem?.spacedRepetition.executeReviewCommand();
            if (res && !res.executed && res.error) new Notice(res.error);
          });
        }
        if (decks.length > 0) {
          const deckUl = contentEl.createEl('ul');
          for (const deck of decks) {
            const li = deckUl.createEl('li', {
              text: `${deck.deckTag} (${deck.totalCards} cards, ${deck.reviewedCards} reviewed, ${deck.dueCards} due) `,
            });
            const openDeckBtn = li.createEl('button', { text: 'Open deck note', attr: { type: 'button' } });
            openDeckBtn.addEventListener('click', () => {
              void this.ecosystem?.spacedRepetition.openDeckNote(deck.notePath).catch((err: unknown) => {
                new Notice(err instanceof Error ? err.message : String(err));
              });
            });
          }
        }
      }

      // 5. Mastery Path Adaptive SRS Queue (Engine A)
      const adaptiveQueue = this.port.listAdaptiveReviewQueue(topicId);
      contentEl.createEl('h3', { text: 'Mastery path review queue' });
      contentEl.createEl('p', {
        text: adaptiveQueue.length === 0
          ? 'No mastery reviews scheduled yet.'
          : adaptiveQueue.slice(0, 5).map(q => `${q.kpId} (risk ${Math.round(q.forgettingRisk * 100)}%)`).join(' · '),
      });

      // 5. Teaching Preferences
      contentEl.createEl('h3', { text: 'Teaching preferences' });
      const prefRow = contentEl.createDiv();
      const prefInput = prefRow.createEl('input', {
        attr: { type: 'text', placeholder: 'Add teaching preference' },
      });
      const prefBtn = prefRow.createEl('button', { text: 'Save preference', attr: { type: 'button' } });
      prefBtn.addEventListener('click', () => {
        const text = prefInput.value.trim();
        if (!text) return;
        void this.port.addTeachingPreference(topicId, text).then(() => {
          new Notice('Saved teaching preference.');
          this.render();
        });
      });
    }

    // 6. Practice SM-2 Queue (Engine B)
    contentEl.createEl('h3', { text: 'Practice review queue' });
    const practiceDue = this.port.listDuePracticeQuestions();
    if (practiceDue.length === 0) {
      contentEl.createEl('p', { text: 'No due practice questions.' });
    } else {
      const q = practiceDue[0];
      contentEl.createEl('p', { text: `${q.prompt} (answer: ${q.referenceAnswer})` });
      const ratingRow = contentEl.createDiv();
      const ratings: readonly Sm2Rating[] = ['again', 'hard', 'good', 'easy'];
      for (const rating of ratings) {
        const btn = ratingRow.createEl('button', { text: rating, attr: { type: 'button' } });
        btn.addEventListener('click', () => {
          void this.port.reviewPracticeQuestion(q.questionId, rating).then(() => {
            this.render();
          });
        });
      }
    }

    // 7. Notes Flashcards SRS (Engine C) & Anki Export
    contentEl.createEl('h3', { text: 'Notes flashcards' });
    const cards = this.port.listDueNoteFlashcards();
    if (cards.length === 0) {
      contentEl.createEl('p', { text: 'No due note flashcards.' });
    } else {
      const card = cards[0];
      contentEl.createEl('p', { text: `${card.front} -> ${card.back}` });
      const cardRow = contentEl.createDiv();
      const remBtn = cardRow.createEl('button', { text: 'Remembered', attr: { type: 'button' } });
      remBtn.addEventListener('click', () => {
        void this.port.reviewNoteFlashcard(card.cardId, true).then(() => this.render());
      });
      const forgBtn = cardRow.createEl('button', { text: 'Forgotten', attr: { type: 'button' } });
      forgBtn.addEventListener('click', () => {
        void this.port.reviewNoteFlashcard(card.cardId, false).then(() => this.render());
      });
    }
    const exportAnkiBtn = contentEl.createEl('button', { text: 'Export Anki tsv', attr: { type: 'button' } });
    exportAnkiBtn.addEventListener('click', () => {
      const tsv = this.port.exportFlashcardsAnkiTsv();
      this.feedbackText = `Exported ${tsv.split('\n').length - 4} flashcard(s) to Anki TSV.`;
      new Notice(this.feedbackText);
      this.render();
    });
  }
}
