import { BOOK_BLOCK_TYPES, type BookBlock, type BookBlockType, EDITABLE_BOOK_BLOCK_TYPES } from './SurfaceModels';

export const bookControllers = {
  text: 'prose', callout: 'aside', user_note: 'note', section: 'outline',
  quiz: 'check', diagnostic: 'diagnose', pretest: 'baseline', module_test: 'exam',
  retrieval_practice: 'recall', error_diagnosis: 'correction', progress_dashboard: 'progress',
  figure: 'diagram', interactive: 'experiment', animation: 'video', code: 'source',
  timeline: 'sequence', flash_cards: 'cards', deep_dive: 'disclosure', concept_graph: 'relations',
} as const satisfies Record<BookBlockType, string>;

export function bookContract(type: string) {
  const kind = BOOK_BLOCK_TYPES.find(item => item === type);
  if (!kind) return;
  return { type: kind, controller: bookControllers[kind], editable: EDITABLE_BOOK_BLOCK_TYPES.has(kind) };
}

export function importBlock(raw: Record<string, unknown>): BookBlock | undefined {
  const spec = bookContract(String(raw.type));
  if (!spec || typeof raw.id !== 'string' || !raw.id.trim() || raw.status === 'hidden') return;
  const payload = raw.payload ?? raw.data ?? {};
  if (typeof payload !== 'object' || Array.isArray(payload)) return;
  const data = payload as Record<string, unknown>;
  const content = [raw.content, data.body, data.text, data.description, data.intro, data.code, data.question].find(v => typeof v === 'string');
  return { id: raw.id, type: spec.type, title: typeof raw.title === 'string' ? raw.title : undefined,
    content: typeof content === 'string' ? content : '', data };
}

export function chapters(text: string) {
  const starts = [0];
  let fence = '';
  let offset = 0;
  for (const line of text.split('\n')) {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker && !fence) fence = marker;
    else if (marker?.startsWith(fence) && !line.trim().slice(marker.length)) fence = '';
    else if (!fence && offset && /^#{1,6}\s/.test(line)) starts.push(offset);
    offset += line.length + 1;
  }
  return starts.map((start, index) => {
    const body = text.slice(start, starts[index + 1]);
    return { start, body, title: body.split('\n')[0].replace(/^#+\s*/, '').slice(0, 100) || String(index + 1) };
  });
}
