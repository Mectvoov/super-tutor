export type EcosystemTarget = 'canvas' | 'excalidraw' | 'pdf' | 'tasknotes' | 'spaced_repetition';
export type EcosystemOperation =
  | { action: 'add'; id: string; x: number; y: number; text?: string; file?: string; shape?: 'rectangle' | 'ellipse' | 'diamond' }
  | { action: 'edit'; id: string; text: string }
  | { action: 'move'; id: string; x: number; y: number }
  | { action: 'delete'; id: string }
  | { action: 'connect'; id: string; from: string; to: string };

export interface SrDraftOperation {
  readonly format: 'single_line' | 'single_line_reversed' | 'multiline' | 'multiline_reversed' | 'cloze';
  readonly front: string;
  readonly back?: string;
  readonly sourceRef?: string;
}

export interface EcosystemRequest {
  target: EcosystemTarget;
  action: 'status' | 'open' | 'read' | 'create' | 'patch' | 'annotate' | 'complete' | 'timer' | 'review';
  path?: string;
  revision?: string;
  page?: number;
  notePath?: string;
  quote?: string;
  annotation?: string;
  view?: 'all' | 'today' | 'overdue' | 'week';
  topicId?: string;
  kpId?: string;
  title?: string;
  priority?: string;
  due?: string;
  scheduled?: string;
  statusValue?: string;
  timerAction?: 'start' | 'stop' | 'pomodoro_start' | 'pomodoro_stop';
  deckTag?: string;
  cards?: readonly SrDraftOperation[];
  operations: readonly EcosystemOperation[];
}

export type EcosystemResult = { status: 'ok'; data: unknown }
  | { status: 'unavailable' | 'denied' | 'conflict' | 'cancelled' | 'error'; message: string };

const identifier = (value: unknown): value is string => typeof value === 'string' && /^[\w-]{1,80}$/.test(value);
const coordinate = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 100_000;
const content = (value: unknown): value is string => typeof value === 'string' && value.length <= 2000;
export const vaultPath = (value: unknown): value is string => typeof value === 'string' && value.length <= 500
  && !/[\\:\p{Cc}\p{Cf}]/u.test(value) && value.split('/').every(segment => segment.trim() === segment && !!segment && !segment.startsWith('.'));

export function decodeEcosystemRequest(value: Record<string, unknown>): EcosystemRequest | undefined {
  const {
    target, action, path, revision, changes, page, notePath, quote, annotation,
    view, topicId, kpId, title, priority, due, scheduled, statusValue, timerAction, deckTag, cards,
  } = value;
  if (target !== 'canvas' && target !== 'excalidraw' && target !== 'pdf' && target !== 'tasknotes' && target !== 'spaced_repetition') return;
  if (action !== 'status' && action !== 'open' && action !== 'read' && action !== 'create' && action !== 'patch' && action !== 'annotate' && action !== 'complete' && action !== 'timer' && action !== 'review') return;
  if (target === 'spaced_repetition') {
    if (action === 'patch' || action === 'annotate' || action === 'complete' || action === 'timer') return;
    if (action === 'status' || action === 'review') return { target, action, operations: [] };
    if (typeof path !== 'string' || !vaultPath(path) || !path.toLowerCase().endsWith('.md')) return;
    if (action === 'open' || action === 'read') return { target, action, path, operations: [] };
    // action === 'create'
    let parsedCards: unknown = cards;
    if (typeof cards === 'string') {
      try { parsedCards = JSON.parse(cards); } catch { return; }
    }
    if (!Array.isArray(parsedCards) || parsedCards.length === 0 || parsedCards.length > 30) return;
    const validCards: SrDraftOperation[] = [];
    for (const item of parsedCards as unknown[]) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return;
      const c = item as Record<string, unknown>;
      if (c.format !== 'single_line' && c.format !== 'single_line_reversed' && c.format !== 'multiline' && c.format !== 'multiline_reversed' && c.format !== 'cloze') return;
      if (typeof c.front !== 'string' || !c.front.trim() || c.front.length > 2000) return;
      if (c.back !== undefined && (typeof c.back !== 'string' || c.back.length > 2000)) return;
      if (c.sourceRef !== undefined && (typeof c.sourceRef !== 'string' || c.sourceRef.length > 400)) return;
      validCards.push({ format: c.format, front: c.front, back: c.back, sourceRef: c.sourceRef });
    }
    return {
      target,
      action,
      path,
      deckTag: typeof deckTag === 'string' && deckTag.length <= 120 ? deckTag : '#flashcards',
      topicId: typeof topicId === 'string' && topicId.length <= 120 ? topicId : undefined,
      kpId: typeof kpId === 'string' && kpId.length <= 120 ? kpId : undefined,
      cards: validCards,
      operations: [],
    };
  }
  if (action === 'review' || deckTag != null || cards != null) return;
  if (target === 'tasknotes') {
    if (action === 'annotate' || changes != null || revision != null || page != null || notePath != null || quote != null || annotation != null) return;
    if (action === 'status') return { target, action, operations: [] };
    if (path !== undefined && (!vaultPath(path) || !path.toLowerCase().endsWith('.md'))) return;
    if ((action === 'open' || action === 'patch' || action === 'complete') && typeof path !== 'string') return;
    if (view !== undefined && view !== 'all' && view !== 'today' && view !== 'overdue' && view !== 'week') return;
    if (action === 'create' && (typeof title !== 'string' || !title.trim() || title.length > 300)) return;
    if (action === 'timer') {
      if (timerAction !== 'start' && timerAction !== 'stop' && timerAction !== 'pomodoro_start' && timerAction !== 'pomodoro_stop') return;
      if ((timerAction === 'start' || timerAction === 'stop') && typeof path !== 'string') return;
    }
    return {
      target,
      action,
      path: typeof path === 'string' ? path : undefined,
      view,
      topicId: typeof topicId === 'string' && topicId.length <= 120 ? topicId : undefined,
      kpId: typeof kpId === 'string' && kpId.length <= 120 ? kpId : undefined,
      title: typeof title === 'string' ? title : undefined,
      priority: typeof priority === 'string' && priority.length <= 40 ? priority : undefined,
      due: typeof due === 'string' && due.length <= 32 ? due : undefined,
      scheduled: typeof scheduled === 'string' && scheduled.length <= 32 ? scheduled : undefined,
      statusValue: typeof statusValue === 'string' && statusValue.length <= 40 ? statusValue : undefined,
      timerAction: timerAction as EcosystemRequest['timerAction'],
      operations: [],
    };
  }
  if (action === 'complete' || action === 'timer' || view != null || topicId != null || kpId != null || title != null || priority != null || due != null || scheduled != null || statusValue != null || timerAction != null) return;
  if (target === 'pdf') {
    if (action === 'create' || action === 'patch') return;
    if (changes != null || revision != null) return;
    if (action === 'status') {
      if (path != null || page != null || notePath != null || quote != null || annotation != null) return;
      return { target, action, operations: [] };
    }
    if (path != null && (!vaultPath(path) || !path.toLowerCase().endsWith('.pdf'))) return;
    if ((action === 'open' || action === 'annotate') && typeof path !== 'string') return;
    if (page !== undefined && (typeof page !== 'number' || !Number.isInteger(page) || page < 1 || page > 100_000)) return;
    if (action === 'annotate') {
      if (typeof page !== 'number') return;
      if (notePath !== undefined && (!vaultPath(notePath) || !notePath.toLowerCase().endsWith('.md'))) return;
      if (quote !== undefined && (typeof quote !== 'string' || quote.length > 4000)) return;
      if (annotation !== undefined && (typeof annotation !== 'string' || annotation.length > 4000)) return;
      if (!quote?.trim() && !annotation?.trim()) return;
    } else if (notePath != null || quote != null || annotation != null) {
      return;
    }
    return {
      target,
      action,
      path: typeof path === 'string' ? path : undefined,
      page: typeof page === 'number' ? page : undefined,
      notePath: typeof notePath === 'string' ? notePath : undefined,
      quote: typeof quote === 'string' ? quote : undefined,
      annotation: typeof annotation === 'string' ? annotation : undefined,
      operations: [],
    };
  }
  if (action === 'annotate' || page != null || notePath != null || quote != null || annotation != null) return;
  const writing = action === 'create' || action === 'patch';
  if ((action !== 'status' && !vaultPath(path)) || (action === 'status' && path != null)) return;
  if (action === 'patch' ? typeof revision !== 'string' || !/^[a-f0-9]{64}$/.test(revision) : revision != null) return;
  if (changes != null && (!writing || typeof changes !== 'string' || changes.length > 32_000)) return;
  let parsed: unknown = [];
  try { if (typeof changes === 'string') parsed = JSON.parse(changes); } catch { return; }
  if (!Array.isArray(parsed) || parsed.length > 50 || (action === 'patch' && !parsed.length)) return;
  const operations: EcosystemOperation[] = [];
  for (const candidate of parsed as unknown[]) {
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return;
    const op = candidate as Record<string, unknown>;
    const { id, x, y, text, file, shape, from, to } = op;
    if (!identifier(id)) return;
    const keys = (...allowed: string[]) => Object.keys(op).every(key => ['action', 'id', ...allowed].includes(key));
    switch (op.action) {
      case 'add':
        if (!keys('x', 'y', 'text', 'file', 'shape') || !coordinate(x) || !coordinate(y)
          || (text !== undefined && !content(text)) || (file !== undefined && (target !== 'canvas' || !vaultPath(file) || !file.endsWith('.md') || text !== undefined))
          || (shape !== undefined && (target !== 'excalidraw' || (shape !== 'rectangle' && shape !== 'ellipse' && shape !== 'diamond')))) return;
        operations.push({ action: 'add', id, x, y, text, file, shape });
        break;
      case 'edit':
        if (!keys('text') || !content(text)) return;
        operations.push({ action: 'edit', id, text });
        break;
      case 'move':
        if (!keys('x', 'y') || !coordinate(x) || !coordinate(y)) return;
        operations.push({ action: 'move', id, x, y });
        break;
      case 'delete':
        if (!keys() || action === 'create') return;
        operations.push({ action: 'delete', id });
        break;
      case 'connect':
        if (!keys('from', 'to') || !identifier(from) || !identifier(to) || from === to) return;
        operations.push({ action: 'connect', id, from, to });
        break;
      default: return;
    }
  }
  return { target, action, path: typeof path === 'string' ? path : undefined,
    revision: typeof revision === 'string' ? revision : undefined, operations };
}
