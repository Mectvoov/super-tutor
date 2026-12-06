import {
  BOOK_BLOCK_TYPES,
  type BookBlock,
  type BookBlockType,
  EDITABLE_BOOK_BLOCK_TYPES,
} from '@/core/surfaces/SurfaceModels';

export interface BookBlockRenderOptions {
  readonly onEditBlock?: (blockId: string, newContent: string) => void;
}

export const RENDERED_BOOK_BLOCK_LABELS: Readonly<Record<BookBlockType, string>> = {
  text: 'Text',
  callout: 'Callout',
  quiz: 'Quiz',
  user_note: 'Learner note',
  figure: 'Figure',
  interactive: 'Interactive demo',
  animation: 'Animation',
  code: 'Code example',
  timeline: 'Timeline',
  flash_cards: 'Flashcards',
  deep_dive: 'Deep dive',
  section: 'Section',
  concept_graph: 'Concept graph',
  diagnostic: 'Diagnostic',
  pretest: 'Pretest',
  retrieval_practice: 'Retrieval practice',
  error_diagnosis: 'Error diagnosis',
  module_test: 'Module test',
  progress_dashboard: 'Progress dashboard',
};

export function listRenderedBookBlockTypes(): readonly BookBlockType[] {
  return BOOK_BLOCK_TYPES;
}

/**
 * Renders any of the 19 DeepTutor Interactive Book block types into an Obsidian container.
 * Editable block types (`text`, `user_note`, `callout`) expose an inline save editor.
 */
export function renderBookBlock(
  container: HTMLElement,
  block: BookBlock,
  options: BookBlockRenderOptions = {},
): HTMLElement {
  const wrapper = container.createDiv({ cls: `super-tutor-book-block super-tutor-block-${block.type}` });
  const label = RENDERED_BOOK_BLOCK_LABELS[block.type] ?? block.type;
  wrapper.createEl('strong', { text: block.title ? `${label}: ${block.title}` : label });

  switch (block.type) {
    case 'code':
      wrapper.createEl('pre').createEl('code', { text: block.content });
      break;
    case 'concept_graph':
    case 'timeline':
    case 'figure':
    case 'animation':
      wrapper.createEl('pre', { text: block.content });
      break;
    case 'quiz':
    case 'diagnostic':
    case 'pretest':
    case 'retrieval_practice':
    case 'error_diagnosis':
    case 'module_test':
      wrapper.createEl('p', { text: block.content });
      wrapper.createEl('small', { text: `Interactive assessment block (${label}).` });
      break;
    case 'flash_cards':
    case 'progress_dashboard':
    case 'deep_dive':
    case 'interactive':
    case 'section':
      wrapper.createEl('p', { text: block.content });
      break;
    case 'text':
    case 'callout':
    case 'user_note':
    default:
      wrapper.createEl('p', { text: block.content });
      break;
  }

  if (EDITABLE_BOOK_BLOCK_TYPES.has(block.type) && options.onEditBlock) {
    const editRow = wrapper.createDiv({ cls: 'super-tutor-block-editor' });
    const textarea = editRow.createEl('textarea', {
      attr: { rows: '2', cols: '60' },
    });
    textarea.value = block.content;
    const saveBtn = editRow.createEl('button', { text: 'Save block', attr: { type: 'button' } });
    saveBtn.addEventListener('click', () => {
      options.onEditBlock?.(block.id, textarea.value);
    });
  }

  return wrapper;
}
