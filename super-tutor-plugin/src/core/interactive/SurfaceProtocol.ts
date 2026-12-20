import type { InteractiveQuestionCard } from '@/core/assessment/DeterministicGrader';

import { type GuidedMode, guidedMode, type GuidedResult, validHistory } from './GuidedAssessment';
import { decodeSimulation, type ParameterValues, parameterValues, type Simulation } from './Simulation';

export interface BoardNode {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly text: string;
  readonly shape?: 'note' | 'rect' | 'circle';
}
export interface BoardLink { readonly from: string; readonly to: string }
export interface BoardPoint { readonly x: number; readonly y: number }
export interface BoardDrawing {
  readonly nodes: readonly BoardNode[];
  readonly links: readonly BoardLink[];
  readonly strokes: readonly (readonly BoardPoint[])[];
}
type SurfaceBase = { readonly version: 1; readonly id: string; readonly title?: string };
export type SurfaceDescription = SurfaceBase & (
  | { readonly kind: 'descent'; readonly learningRate?: number; readonly start?: number }
  | { readonly kind: 'quiz'; readonly mode?: GuidedMode; readonly topicId?: string; readonly kpId?: string; readonly subject?: string; readonly hints?: readonly string[] }
  | { readonly kind: 'whiteboard'; readonly nodes?: readonly BoardNode[]; readonly links?: readonly BoardLink[] }
  | { readonly kind: 'mermaid'; readonly diagram: string }
  | { readonly kind: 'chart' | 'simulation'; readonly simulation: Simulation; readonly markup?: string }
);

export interface QuizProgress {
  readonly history?: GuidedResult[];
  readonly anchor?: string;
  readonly card: InteractiveQuestionCard;
  readonly answer: string;
  readonly hintsUsed: number;
  readonly feedback?: string;
  readonly attemptId?: string;
  readonly promoted?: boolean;
}

export type SurfaceState =
  | { readonly kind: 'descent'; readonly rate: number }
  | { readonly kind: 'quiz'; readonly feedback?: string; readonly progress?: QuizProgress }
  | { readonly kind: 'whiteboard'; readonly drawing: BoardDrawing; readonly undo: readonly BoardDrawing[]; readonly redo: readonly BoardDrawing[] }
  | { readonly kind: 'mermaid' }
  | { readonly kind: 'chart' | 'simulation'; readonly values: ParameterValues };

export type SurfaceAction =
  | { readonly type: 'descent-rate'; readonly rate: number }
  | { readonly type: 'quiz-progress'; readonly progress: QuizProgress }
  | { readonly type: 'quiz-feedback'; readonly feedback: string }
  | { readonly type: 'parameters'; readonly values: ParameterValues }
  | { readonly type: 'board-edit'; readonly drawing: BoardDrawing }
  | { readonly type: 'board-undo' }
  | { readonly type: 'board-redo' };

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const own = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const num = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
const limited = (value: unknown, max: number): value is string => typeof value === 'string' && value.length <= max;
const key = (value: unknown): value is string => typeof value === 'string' && ID.test(value);
const allowed = (value: Record<string, unknown>, properties: readonly string[]) => Object.keys(value).every(prop => properties.includes(prop));
const point = (value: unknown): value is BoardPoint => own(value) && num(value.x, 0, 600) && num(value.y, 0, 340);

function boardNode(value: unknown): value is BoardNode {
  return own(value) && allowed(value, ['id', 'x', 'y', 'text', 'shape']) && point(value)
    && key(value.id) && limited(value.text, 100) && (value.shape === undefined || value.shape === 'note' || value.shape === 'rect' || value.shape === 'circle');
}

function boardLink(value: unknown, ids: ReadonlySet<string>): value is BoardLink {
  return own(value) && allowed(value, ['from', 'to']) && key(value.from) && key(value.to)
    && value.from !== value.to && ids.has(value.from) && ids.has(value.to);
}

function drawing(value: unknown): value is BoardDrawing {
  if (!own(value) || !Array.isArray(value.nodes) || !Array.isArray(value.links) || !Array.isArray(value.strokes)) return false;
  if (value.nodes.length > 48 || !value.nodes.every(boardNode)) return false;
  const ids = new Set(value.nodes.map(node => node.id));
  return ids.size === value.nodes.length && value.links.length <= 96
    && value.links.every(link => boardLink(link, ids))
    && value.strokes.length <= 48 && value.strokes.every(stroke =>
      Array.isArray(stroke) && stroke.length <= 280 && stroke.every(point));
}

export function decodeSurfaceValue(value: unknown): SurfaceDescription | null {
  if (!own(value) || value.version !== 1 || !key(value.id) || (value.title !== undefined && !limited(value.title, 120))) return null;
  const base = ['version', 'id', 'kind', 'title'];
  switch (value.kind) {
    case 'descent':
      if (!allowed(value, [...base, 'learningRate', 'start'])
        || (value.learningRate !== undefined && !num(value.learningRate, 0.01, 0.99))
        || (value.start !== undefined && !num(value.start, -10, 10))) return null;
      break;
    case 'quiz':
      if (!allowed(value, [...base, 'topicId', 'subject', 'hints', 'mode'])
        || (value.mode !== undefined && !guidedMode(value.mode))
        || (value.topicId !== undefined && !key(value.topicId))
        || (value.subject !== undefined && !limited(value.subject, 180))
        || (value.hints !== undefined && (!Array.isArray(value.hints) || value.hints.length > 4 || !value.hints.every(hint => limited(hint, 300))))) return null;
      break;
    case 'whiteboard':
      if (!allowed(value, [...base, 'nodes', 'links'])
        || !drawing({ nodes: value.nodes ?? [], links: value.links ?? [], strokes: [] })) return null;
      break;
    case 'chart':
    case 'simulation': {
      if (!allowed(value, [...base, 'simulation', 'markup']) || !own(value.simulation)) return null;
      const { markup: nestedMarkup, ...configuration } = value.simulation;
      const simulation = decodeSimulation(configuration);
      const markup = value.markup ?? nestedMarkup;
      if (!simulation || (value.markup !== undefined && nestedMarkup !== undefined && value.markup !== nestedMarkup)
        || (markup !== undefined && (value.kind !== 'simulation' || typeof markup !== 'string' || markup.length > 8000))) return null;
      return { version: 1, id: value.id, title: typeof value.title === 'string' ? value.title : undefined,
        kind: value.kind, simulation, ...(typeof markup === 'string' ? { markup } : {}) };
    }
    case 'mermaid':
      if (!allowed(value, [...base, 'diagram']) || !limited(value.diagram, 8000)
        || /[`]|%%\{|^---|<|https?:|\bclick\b/im.test(value.diagram)) return null;
      break;
    default:
      return null;
  }
  return value as SurfaceDescription;
}

export function decodeSurface(text: string): SurfaceDescription | null {
  if (text.length > 24_000) return null;
  try {
    return decodeSurfaceValue(JSON.parse(text));
  } catch {
    return null;
  }
}

export function initialSurfaceState(surface: SurfaceDescription): SurfaceState {
  if (surface.kind === 'descent') return { kind: 'descent', rate: surface.learningRate ?? 0.2 };
  if (surface.kind === 'chart' || surface.kind === 'simulation') return { kind: surface.kind, values: parameterValues(surface.simulation) };
  if (surface.kind === 'whiteboard') {
    return { kind: 'whiteboard', drawing: { nodes: surface.nodes ?? [], links: surface.links ?? [], strokes: [] }, undo: [], redo: [] };
  }
  return { kind: surface.kind };
}

export function restoreSurfaceState(surface: SurfaceDescription, persisted: unknown): SurfaceState {
  const fallback = initialSurfaceState(surface);
  if (!own(persisted) || persisted.kind !== surface.kind) return fallback;
  if (surface.kind === 'chart' || surface.kind === 'simulation') {
    return { kind: surface.kind, values: parameterValues(surface.simulation, persisted.values) };
  }
  if (persisted.kind === 'descent' && num(persisted.rate, 0.01, 0.99)) return { kind: 'descent', rate: persisted.rate };
  if (persisted.kind === 'quiz') {
    return { kind: 'quiz', feedback: limited(persisted.feedback, 4000) ? persisted.feedback : undefined,
      progress: validQuizProgress(persisted.progress) ? persisted.progress : undefined };
  }
  if (persisted.kind === 'whiteboard' && drawing(persisted.drawing)) {
    return { kind: 'whiteboard', drawing: persisted.drawing, undo: [], redo: [] };
  }
  return fallback;
}

function validQuizProgress(progress: unknown): progress is QuizProgress {
  if (!own(progress) || !own(progress.card)) return false;
  const card = progress.card;
  return key(card.interactionId) && limited(card.topicId, 100) && limited(card.kpId, 100)
    && (progress.history === undefined || validHistory(progress.history))
    && (progress.anchor === undefined || limited(progress.anchor, 100))
    && ['choice', 'short', 'open'].includes(typeof card.kind === 'string' ? card.kind : '')
    && limited(card.prompt, 4000) && limited(card.referenceAnswer, 2000)
    && limited(card.contractFingerprint, 128) && card.forceTurnEnd === true
    && (card.hints === undefined || (Array.isArray(card.hints) && card.hints.length <= 4 && card.hints.every(hint => limited(hint, 300))))
    && (card.options === undefined || (Array.isArray(card.options) && card.options.length <= 12 && card.options.every(option =>
      own(option) && limited(option.label, 12) && limited(option.text, 400))))
    && limited(progress.answer, 2000) && num(progress.hintsUsed, 0, 4) && Number.isInteger(progress.hintsUsed)
    && (progress.feedback === undefined || limited(progress.feedback, 4000))
    && (progress.attemptId === undefined || limited(progress.attemptId, 150));
}

export function reduceSurfaceState(state: SurfaceState, action: SurfaceAction): SurfaceState {
  if (state.kind === 'descent' && action.type === 'descent-rate' && num(action.rate, 0.01, 0.99)) return { ...state, rate: action.rate };
  if (state.kind === 'quiz' && action.type === 'quiz-progress' && validQuizProgress(action.progress)) return { ...state, progress: action.progress };
  if (state.kind === 'quiz' && action.type === 'quiz-feedback' && limited(action.feedback, 4000)) return { ...state, feedback: action.feedback };
  if ((state.kind === 'chart' || state.kind === 'simulation') && action.type === 'parameters') return { ...state, values: action.values };
  if (state.kind !== 'whiteboard') return state;
  if (action.type === 'board-edit' && drawing(action.drawing)) {
    return { ...state, drawing: action.drawing, undo: [...state.undo.slice(-19), state.drawing], redo: [] };
  }
  if (action.type === 'board-undo' && state.undo.length) {
    return { ...state, drawing: state.undo[state.undo.length - 1], undo: state.undo.slice(0, -1), redo: [...state.redo, state.drawing] };
  }
  if (action.type === 'board-redo' && state.redo.length) {
    return { ...state, drawing: state.redo[state.redo.length - 1], redo: state.redo.slice(0, -1), undo: [...state.undo, state.drawing] };
  }
  return state;
}

/** Loss values for f(x)=x², including the initial point. */
export function descentPoints(rate: number, start: number, steps = 16): number[] {
  let x = start;
  const values = [x * x];
  for (let step = 0; step < steps; step++) {
    x -= rate * 2 * x;
    values.push(x * x);
  }
  return values;
}

export const SURFACE_FENCE = 'super-tutor-surface';

export const SURFACE_PROMPT = [
  'For interactive learning in Super Tutor, optionally emit a closed super-tutor-surface Markdown fence containing one JSON object.',
  'Separate closed component fences with blank lines. Use version:1, a unique id of letters/numbers/underscore/hyphen, optional title, and one supported kind.',
  'descent: optional learningRate between 0.01 and 0.99 and start between -10 and 10. It visualizes gradient descent on x².',
  'quiz: optional subject and topicId. With no learning path the learner can try a temporary question. The host generates and assesses questions through the learning engine. Do not put an answer into the component.',
  'whiteboard: optional nodes [{id,x,y,text,shape}] (shape is note, rect, or circle) in a 600×340 space and links [{from,to}] between node ids.',
  'mermaid: diagram string containing plain Mermaid syntax without links, HTML or directives.',
  'chart or simulation: simulation={domain:[min,max],samples:2..160,parameters:[{name,label,min,max,step,value}], series:[{label,expression}]}.',
  'Expressions use numeric constants, x, a declared parameter name, or arrays with operators add,sub,mul,div,pow,sin,cos,abs,sqrt first. For an HTML teaching simulation, put the safe markup string alongside the outer kind, id and simulation keys, with {{parameter}} placeholders. Keep parameters, domain, samples and series inside the simulation object.',
  'A learner follow-up includes a structured event with component id, revision, event id, definition and state. To change the same component, emit a version 1 kind update fence containing eventId, revision, and a full replacement description as surface. Preserve its id and kind. Do not send unsolicited updates.',
  'For an existing whiteboard include operations (maximum 32): {op:add-node,node:{id,x,y,text,shape}}, {op:edit-node,id,x?,y?,text?,shape?}, {op:remove-node,id}, {op:add-link,from,to}, or {op:remove-link,from,to}. Quote all names and preserve unrelated learner shapes and ink. An operations update is atomic.',
  'For an existing chart or simulation include parameters as an object with only changed parameter names and numeric values within the supplied bounds. Include the complete existing surface definition, with edits only where needed.',
  'Never provide executable code. Learner actions are sent explicitly.',
].join('\n');

export type BoardOperation =
  | { readonly op: 'add-node'; readonly node: BoardNode }
  | { readonly op: 'edit-node'; readonly id: string; readonly x?: number; readonly y?: number; readonly text?: string; readonly shape?: BoardNode['shape'] }
  | { readonly op: 'remove-node'; readonly id: string }
  | { readonly op: 'add-link' | 'remove-link'; readonly from: string; readonly to: string };

function boardOperation(value: unknown): value is BoardOperation {
  if (!own(value)) return false;
  switch (value.op) {
    case 'add-node': return allowed(value, ['op', 'node']) && boardNode(value.node);
    case 'remove-node': return allowed(value, ['op', 'id']) && key(value.id);
    case 'edit-node':
      return allowed(value, ['op', 'id', 'x', 'y', 'text', 'shape']) && key(value.id)
        && (value.x === undefined || num(value.x, 0, 600)) && (value.y === undefined || num(value.y, 0, 340))
        && (value.text === undefined || limited(value.text, 100))
        && (value.shape === undefined || value.shape === 'note' || value.shape === 'rect' || value.shape === 'circle');
    case 'add-link':
    case 'remove-link':
      return allowed(value, ['op', 'from', 'to']) && key(value.from) && key(value.to) && value.from !== value.to;
    default: return false;
  }
}

export function updateBoard(before: BoardDrawing, operations: readonly BoardOperation[]): BoardDrawing | null {
  const nodes = new Map(before.nodes.map(node => [node.id, node]));
  let links = [...before.links];
  for (const operation of operations) {
    if (!boardOperation(operation)) return null;
    switch (operation.op) {
      case 'add-node':
        if (nodes.has(operation.node.id)) return null;
        nodes.set(operation.node.id, operation.node);
        break;
      case 'edit-node': {
        const existing = nodes.get(operation.id);
        if (!existing) return null;
        const { op: _op, ...fields } = operation;
        nodes.set(existing.id, { ...existing, ...fields });
        break;
      }
      case 'remove-node':
        if (!nodes.delete(operation.id)) return null;
        links = links.filter(link => link.from !== operation.id && link.to !== operation.id);
        break;
      case 'add-link':
      case 'remove-link': {
        if (!nodes.has(operation.from) || !nodes.has(operation.to)) return null;
        const same = (link: BoardLink) => link.from === operation.from && link.to === operation.to;
        if (operation.op === 'remove-link') links = links.filter(link => !same(link));
        else if (!links.some(same)) links.push({ from: operation.from, to: operation.to });
        break;
      }
    }
  }
  const result = { nodes: [...nodes.values()], links, strokes: before.strokes };
  return drawing(result) ? result : null;
}

export function surfaceFences(markdown: string): string[] {
  return [...markdown.matchAll(/^\x60\x60\x60super-tutor-surface[ \t]*\r?\n([\s\S]*?)^\x60\x60\x60[ \t]*(?=\r?$)/gm)]
    .map(match => match[1]);
}

export interface SurfaceUpdate {
  readonly eventId: string;
  readonly revision: number;
  readonly surface: SurfaceDescription;
  readonly operations?: readonly BoardOperation[];
  readonly parameters?: ParameterValues;
}

export function decodeSurfaceUpdate(text: string): SurfaceUpdate | null {
  if (text.length > 24_000) return null;
  try {
    const value: unknown = JSON.parse(text);
    if (!own(value) || value.version !== 1 || value.kind !== 'update'
      || !allowed(value, ['version', 'kind', 'eventId', 'revision', 'surface', 'operations', 'parameters'])
      || !key(value.eventId) || !num(value.revision, 0, Number.MAX_SAFE_INTEGER)
      || !Number.isInteger(value.revision)) return null;
    const surface = decodeSurfaceValue(value.surface);
    if (!surface) return null;
    const { operations, parameters } = value;
    if (operations !== undefined && (surface.kind !== 'whiteboard' || !Array.isArray(operations)
      || operations.length < 1 || operations.length > 32 || !operations.every(boardOperation))) return null;
    if (parameters !== undefined) {
      if ((surface.kind !== 'chart' && surface.kind !== 'simulation') || !own(parameters) || !Object.entries(parameters).every(([name, value]) =>
        surface.simulation.parameters.some(parameter => parameter.name === name && num(value, parameter.min, parameter.max)))) return null;
    }
    return { eventId: value.eventId, revision: value.revision, surface,
      ...(operations ? { operations: operations } : {}),
      ...(parameters ? { parameters: parameters as ParameterValues } : {}) };
  } catch {
    return null;
  }
}

export function canApplySurfaceUpdate(
  current: { readonly revision: number; readonly eventId?: string; readonly kind: SurfaceDescription['kind'] },
  update: SurfaceUpdate,
): boolean {
  return current.eventId === update.eventId && current.revision === update.revision && current.kind === update.surface.kind;
}

export function stateAfterSurfaceUpdate(before: SurfaceState, update: SurfaceUpdate): SurfaceState | null {
  const surface = update.surface;
  if (surface.kind === 'whiteboard' && before.kind === 'whiteboard') {
    const next = update.operations ? updateBoard(before.drawing, update.operations) : null;
    // A board revision must name precise edits to the current drawing; replaying
    // the model's original description would discard edits made by the learner.
    return next ? reduceSurfaceState(before, { type: 'board-edit', drawing: next }) : null;
  }
  if ((surface.kind === 'chart' || surface.kind === 'simulation') && before.kind === surface.kind) {
    return { kind: surface.kind, values: parameterValues(surface.simulation, { ...before.values, ...update.parameters }) };
  }
  return surface.kind === before.kind ? initialSurfaceState(surface) : null;
}
