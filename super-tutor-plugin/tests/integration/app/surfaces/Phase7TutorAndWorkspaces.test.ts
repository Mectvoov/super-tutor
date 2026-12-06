import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';

import { createTutorRuntimeComposition } from '@/composition/TutorRuntimeComposition';
import type { ProviderHost } from '@/core/providers/ProviderHost';
import type { VaultFileAdapter } from '@/core/storage/VaultFileAdapter';
import {
  BOOK_BLOCK_TYPES,
  type BookBlock,
  EDITABLE_BOOK_BLOCK_TYPES,
} from '@/core/surfaces/SurfaceModels';
import {
  listRenderedBookBlockTypes,
  renderBookBlock,
} from '@/features/surfaces/BookBlockRenderer';

const tmpDirs: string[] = [];

function createTempAdapter() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'st-phase7b-'));
  tmpDirs.push(root);
  const abs = (rel: string) => path.join(root, rel);
  return {
    root,
    adapter: {
      exists: async (rel: string) => fs.existsSync(abs(rel)),
      read: async (rel: string) => fs.readFileSync(abs(rel), 'utf8'),
      write: async (rel: string, data: string) => {
        fs.mkdirSync(path.dirname(abs(rel)), { recursive: true });
        fs.writeFileSync(abs(rel), data, 'utf8');
      },
      mkdir: async (rel: string) => {
        fs.mkdirSync(abs(rel), { recursive: true });
      },
      list: async (rel: string) => {
        const target = abs(rel);
        if (!fs.existsSync(target)) return { files: [], folders: [] };
        const entries = fs.readdirSync(target, { withFileTypes: true });
        return {
          files: entries.filter(e => e.isFile()).map(e => path.posix.join(rel, e.name)),
          folders: entries.filter(e => e.isDirectory()).map(e => path.posix.join(rel, e.name)),
        };
      },
      remove: async (rel: string) => {
        if (fs.existsSync(abs(rel))) fs.unlinkSync(abs(rel));
      },
    },
  };
}

/** Minimal Obsidian-compatible DOM mock for testing renderBookBlock across all 19 block types. */
function createMockElement(tag = 'div', text = ''): HTMLElement {
  const children: HTMLElement[] = [];
  const listeners = new Map<string, Array<() => void>>();
  const el = {
    tagName: tag.toUpperCase(),
    textContent: text,
    value: '',
    className: '',
    children,
    createDiv(opts?: { cls?: string }) {
      const child = createMockElement('div');
      if (opts?.cls) child.className = opts.cls;
      children.push(child);
      return child;
    },
    createEl(childTag: string, opts?: { text?: string; cls?: string }) {
      const child = createMockElement(childTag, opts?.text ?? '');
      if (opts?.cls) child.className = opts.cls;
      children.push(child);
      return child;
    },
    addEventListener(event: string, fn: () => void) {
      const list = listeners.get(event) ?? [];
      list.push(fn);
      listeners.set(event, list);
    },
    click() {
      for (const fn of listeners.get('click') ?? []) fn();
    },
  };
  return el as unknown as HTMLElement;
}

function createStubProviderHost(): ProviderHost {
  return {
    getSettings: () => ({}),
    getVaultPath: () => '/tmp/vault',
  } as unknown as ProviderHost;
}

describe('Phase 7.2 & 7.3 — Interactive Tutor Closure & Learning Workspaces', () => {
  afterEach(() => {
    while (tmpDirs.length > 0) {
      const dir = tmpDirs.pop();
      if (dir) fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('7.2: runs AI-generated quote-validated question card with forced turn-end, grading, and repair', async () => {
    const { adapter } = createTempAdapter();
    const sourceText = 'Backpropagation computes gradients using the chain rule from output to input.';
    const composition = await createTutorRuntimeComposition({
      storage: { getAdapter: () => adapter as unknown as VaultFileAdapter },
      providerHost: createStubProviderHost(),
      tutorModelExecutor: async ({ systemPrompt }) => {
        if (systemPrompt.includes('Generate one assessment question')) {
          return JSON.stringify({
            kind: 'short',
            prompt: 'Which calculus rule does backpropagation use to compute gradients?',
            referenceAnswer: 'chain rule',
            sourceQuote: 'computes gradients using the chain rule',
          });
        }
        if (systemPrompt.includes('curriculum')) {
          return JSON.stringify({
            modules: [{
              id: 'm1',
              title: 'Neural Basics',
              order: 1,
              objectives: [{
                id: 'kp-backprop',
                title: 'Backpropagation',
                description: 'Understand gradient computation via chain rule',
                knowledgeType: 'MEMORY',
                prerequisites: [],
                sourceIds: ['src-bp'],
              }],
            }],
          });
        }
        return 'Backpropagation applies the chain rule across layers.';
      },
    });
    const lm = composition.services.learningManagement!;
    const draft = await lm.createCurriculumDraft({
      goal: {
        id: 'dl-basics',
        title: 'Deep Learning Basics',
        description: 'Backpropagation fundamentals',
        teachingStrategy: 'teach_first',
      },
      sources: [{ id: 'src-bp', kind: 'file', title: 'Backprop', content: sourceText, mustCover: true }],
    });
    const topic = await lm.commitCurriculumDraft(draft.draftId, draft.stateDigest);

    // Step 1 (teach_first): teaches unvisited objective and marks it visited
    const teachStep = await lm.runInteractiveTutorStep({
      topicId: topic.id,
      sourceText,
    });
    expect(teachStep.decision.action).toBe('teach');
    expect(teachStep.turnEnded).toBe(false);
    expect(teachStep.explanationText).toContain('chain rule');

    // Step 2: visited unmastered objective -> policy selects practice/assess, AI generates card, forces turn end
    const step = await lm.runInteractiveTutorStep({
      topicId: topic.id,
      sourceText,
    });
    expect(step.turnEnded).toBe(true);
    expect(step.turnEndReason).toBe('question_card_presented');
    expect(step.explanationText).toBeUndefined();
    expect(step.questionCard?.prompt).toContain('calculus rule');
    expect(lm.getPendingCard(topic.id)?.interactionId).toBe(step.questionCard?.interactionId);

    // Answer submission via interactive step grades the pending card
    const answered = await lm.runInteractiveTutorStep({
      topicId: topic.id,
      learnerMessage: 'chain rule',
    });
    expect(answered.turnEnded).toBe(true);
    expect(answered.turnEndReason).toBe('answered');
    expect(answered.answerFeedback).toContain('correct');
    expect(lm.getPendingCard(topic.id)).toBeNull();

    // Generate another card and verify repairQuestion voids and clears active card
    const firstObjectiveId = topic.modules[0].objectives[0].id;
    const card2 = await lm.generateAndPresentQuestionCard({
      topicId: topic.id,
      kpId: firstObjectiveId,
      sourceText,
    });
    expect(lm.getPendingCard(topic.id)?.interactionId).toBe(card2.interactionId);
    await lm.repairQuestion({
      topicId: topic.id,
      questionId: card2.interactionId,
      action: 'void',
      reason: 'Ambiguous wording',
    });
    expect(lm.getPendingCard(topic.id)).toBeNull();
  });

  it('7.3: renders all 19 Interactive Book block types and wires inline editing for editable types', () => {
    const supported = listRenderedBookBlockTypes();
    expect(supported.length).toBe(19);
    expect(supported).toEqual(BOOK_BLOCK_TYPES);

    const editedBlocks: Array<{ id: string; content: string }> = [];
    const editorPresence: Array<{ type: string; hasEditor: boolean; expectedEditable: boolean }> = [];
    for (const blockType of BOOK_BLOCK_TYPES) {
      const container = createMockElement('div');
      const block: BookBlock = {
        id: `blk_${blockType}`,
        type: blockType,
        title: `Sample ${blockType}`,
        content: `Initial content for ${blockType}`,
      };
      const rendered = renderBookBlock(container, block, {
        onEditBlock: (id, content) => editedBlocks.push({ id, content }),
      });
      expect(rendered.className).toContain(`super-tutor-block-${blockType}`);

      const editorDiv = Array.from(rendered.children).find(c => c.className === 'super-tutor-block-editor');
      editorPresence.push({
        type: blockType,
        hasEditor: Boolean(editorDiv),
        expectedEditable: EDITABLE_BOOK_BLOCK_TYPES.has(blockType),
      });
      if (editorDiv) {
        const textarea = Array.from(editorDiv.children).find(c => c.tagName === 'TEXTAREA') as unknown as { value: string };
        const saveBtn = Array.from(editorDiv.children).find(c => c.tagName === 'BUTTON') as unknown as { click: () => void };
        textarea.value = `Updated ${blockType}`;
        saveBtn.click();
      }
    }

    expect(editorPresence.every(e => e.hasEditor === e.expectedEditable)).toBe(true);
    expect(editedBlocks).toHaveLength(3);
    expect(editedBlocks.map(e => e.id).sort()).toEqual(['blk_callout', 'blk_text', 'blk_user_note']);
  });

  it('7.3: executes Reading, Book Page Chat, Notebook/Co-Writer auth, Flashcards, Exam Mimic, and Deep Solve via production port', async () => {
    const { adapter } = createTempAdapter();
    const composition = await createTutorRuntimeComposition({
      storage: { getAdapter: () => adapter as unknown as VaultFileAdapter },
      providerHost: createStubProviderHost(),
      tutorModelExecutor: async ({ systemPrompt }) => {
        if (systemPrompt.includes('flashcards')) {
          return JSON.stringify([
            { front: 'What is Bayes theorem?', back: 'P(A|B) = P(B|A)P(A)/P(B)' },
          ]);
        }
        if (systemPrompt.includes('mimic')) {
          return JSON.stringify([
            {
              questionType: 'short_answer',
              difficulty: 'medium',
              prompt: 'Compute P(A|B) given P(B|A)=0.8, P(A)=0.5, P(B)=0.6.',
              referenceAnswer: '2/3',
              explanation: 'Apply Bayes rule directly.',
            },
          ]);
        }
        if (systemPrompt.includes('Solve step-by-step')) {
          return JSON.stringify({
            steps: [
              { stepNumber: 1, title: 'Set up Bayes rule', reasoning: 'Write P(A|B) formula.', hint: 'Start with conditional probability definition.' },
              { stepNumber: 2, title: 'Substitute values', reasoning: '0.8 * 0.5 / 0.6 = 2/3.', hint: 'Multiply numerator first.' },
            ],
            finalAnswer: '2/3',
            verified: true,
          });
        }
        return 'Grounded tutor explanation.';
      },
    });
    const sm = composition.services.surfacesManagement!;

    // Reading + Highlight + Contextual Explain
    const rs = await sm.upsertReadingSession({
      id: 'read-bayes',
      title: 'Bayesian Inference Notes',
      mediaKind: 'markdown',
      sourcePath: 'Study/Bayes.md',
      progressPercent: 45,
      addedMinutes: 15,
    });
    expect(rs.progressPercent).toBe(45);
    const hl = await sm.addReadingHighlight(rs.id, {
      quote: 'Posterior is proportional to likelihood times prior',
      location: 'p.2',
    });
    expect(hl.quote).toContain('Posterior');
    const explain = await sm.explainReadingExcerpt(rs.id, hl.quote);
    expect(explain).toContain('Grounded tutor explanation');

    // Interactive Book + Inline Edit + Page Chat
    const book = await sm.generateBook({ id: 'book-bayes', title: 'Bayes Primer', goal: 'Master Bayes rule' });
    const pageId = book.chapters[0].pages[0].id;
    const textBlock = book.chapters[0].pages[0].blocks.find(b => b.type === 'text')!;
    const updatedBook = await sm.editBookBlock(book.id, textBlock.id, 'Updated intro text');
    expect(updatedBook.chapters[0].pages[0].blocks.find(b => b.id === textBlock.id)?.content).toBe('Updated intro text');
    const chatReply = await sm.bookPageChat(book.id, pageId, 'Explain the prior');
    expect(chatReply).toContain('Grounded tutor explanation');

    // Notebook + Co-Writer authorization gate + Source-linked Flashcards
    const nb = await sm.createNotebook('nb-stats', 'Statistics');
    expect(nb.name).toBe('Statistics');
    const proposal = await sm.proposeCoWriterEdit({
      targetNotePath: 'Study/Bayes.md',
      mode: 'append',
      instruction: 'Add Bayes summary',
    });
    await expect(sm.applyCoWriterProposal(proposal.proposalId, { authorized: false })).rejects.toThrow(/authorization/i);
    const cards = await sm.generateFlashcardsFromSource({
      notePath: 'Study/Bayes.md',
      sourceContent: 'Bayes theorem relates conditional probabilities.',
      count: 1,
    });
    expect(cards.length).toBe(1);
    expect(cards[0].notePath).toBe('Study/Bayes.md');

    // Exam Mimic + Deep Solve progressive hints & follow-up
    const mimicked = await sm.mimicExamWorksheet({
      worksheetTitle: 'Midterm 1',
      worksheetText: 'Q1: Compute posterior probability.',
    });
    expect(mimicked.length).toBe(1);
    expect(mimicked[0].mimickedFrom).toBe('Midterm 1');

    const solve = await sm.startSolve('Compute P(A|B)');
    const hint1 = await sm.revealNextSolveHint(solve.id);
    expect(hint1.revealedHints).toBe(1);
    expect(hint1.hint).toContain('conditional probability');
    const followup = await sm.askSolveFollowup(solve.id, 'Why divide by P(B)?');
    expect(followup).toContain('Grounded tutor explanation');
  });
});
