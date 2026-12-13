import {
  decodeSurface,
  decodeSurfaceValue,
  type SurfaceDescription,
} from './SurfaceProtocol';

export const ERROR_CAUSE_CATEGORIES = [
  'conceptual_gap',
  'procedure_error',
  'misread_question',
  'careless_slip',
] as const;

export type ErrorCauseCategory = (typeof ERROR_CAUSE_CATEGORIES)[number];

export interface ErrorDiagnosisEntry {
  readonly cause: ErrorCauseCategory;
  readonly reflection: string;
  readonly resolved: boolean;
}

export type ErrorDiagnosisState = Record<string, ErrorDiagnosisEntry>;

export interface ConceptGraphNode {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly mastery?: 'mastered' | 'in_progress' | 'not_started';
  readonly score?: number;
}

export interface ConceptGraphEdge {
  readonly from: string;
  readonly to: string;
  readonly relation?: string;
}

export interface ConceptGraphModel {
  readonly nodes: readonly ConceptGraphNode[];
  readonly edges: readonly ConceptGraphEdge[];
}

export interface TopicObjectiveSnapshot {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly knowledgeType: string;
  readonly prerequisites: readonly string[];
  readonly mastered: boolean;
  readonly score: number;
  readonly eligibleAttempts: number;
}

export interface FlashcardDeckItem {
  readonly id: string;
  readonly front: string;
  readonly back: string;
  readonly hint?: string;
}

export interface FlashcardCardProgress {
  readonly reviews: number;
  readonly streak: number;
  readonly intervalDays: number;
  readonly lastResult: 'remembered' | 'forgotten';
  readonly needsReview: boolean;
}

export type FlashcardProgressMap = Record<string, FlashcardCardProgress>;

export interface FlashcardDeckSummary {
  readonly total: number;
  readonly reviewed: number;
  readonly remembered: number;
  readonly needsReview: number;
}

export interface DeepDiveLayer {
  readonly title: string;
  readonly body: string;
}

export interface TimelineStep {
  readonly id: string;
  readonly label: string;
  readonly date?: string;
  readonly detail: string;
  readonly takeaway?: string;
}

export interface OutlineItem {
  readonly id: string;
  readonly title: string;
  readonly body: string;
}

export interface ProgressDashboardSnapshot {
  readonly topicTitle: string;
  readonly totalKps: number;
  readonly masteredKps: number;
  readonly masteryPct: number;
  readonly evidenceCount: number;
  readonly hintsUsed: number;
  readonly errorCount: number;
  readonly adaptiveDue: number;
  readonly practiceDue: number;
  readonly flashcardDue: number;
  readonly nextAction?: string;
  readonly nextObjectiveTitle?: string;
  readonly kpRows: readonly {
    readonly id: string;
    readonly title: string;
    readonly knowledgeType: string;
    readonly scorePct: number;
    readonly status: 'mastered' | 'in_progress' | 'not_started';
  }[];
}

export function parseJsonState<T>(raw: string | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed !== null && typeof parsed === 'object' ? (parsed as T) : fallback;
  } catch {
    return fallback;
  }
}

export function parseIndexSet(raw: string | undefined): Set<number> {
  if (!raw) return new Set<number>();
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return new Set<number>();
    return new Set(parsed.filter((item): item is number => typeof item === 'number' && Number.isInteger(item) && item >= 0));
  } catch {
    return new Set<number>();
  }
}

export function serializeIndexSet(indices: ReadonlySet<number>): string {
  return JSON.stringify([...indices].sort((a, b) => a - b));
}

export function parseErrorDiagnosisState(raw: string | undefined): ErrorDiagnosisState {
  const parsed = parseJsonState<Record<string, unknown>>(raw, {});
  const out: ErrorDiagnosisState = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    const row = value as Record<string, unknown>;
    const cause = ERROR_CAUSE_CATEGORIES.find(c => c === row.cause);
    if (!cause) continue;
    out[key] = {
      cause,
      reflection: typeof row.reflection === 'string' ? row.reflection.slice(0, 500) : '',
      resolved: row.resolved === true,
    };
  }
  return out;
}

export function recordErrorDiagnosis(
  state: ErrorDiagnosisState,
  errorKey: string,
  cause: ErrorCauseCategory,
  reflection: string,
  resolved = false,
): ErrorDiagnosisState {
  return {
    ...state,
    [errorKey]: {
      cause,
      reflection: reflection.trim().slice(0, 500),
      resolved,
    },
  };
}

export function buildErrorRemediationPrompt(
  errorLabel: string,
  cause: ErrorCauseCategory,
  reflection: string,
): string {
  const causeText: Record<ErrorCauseCategory, string> = {
    conceptual_gap: 'conceptual misunderstanding',
    procedure_error: 'procedural step error',
    misread_question: 'misreading the prompt or constraints',
    careless_slip: 'calculation or careless slip',
  };
  const lines = [
    `Help me diagnose and remediate this recorded mistake: "${errorLabel}".`,
    `Self-diagnosed root cause: ${causeText[cause]}.`,
  ];
  if (reflection.trim()) lines.push(`My reflection: ${reflection.trim()}`);
  lines.push('Give a concise targeted explanation addressing this specific mistake, then ask one focused follow-up check.');
  return lines.join('\n');
}

export function normalizeConceptGraph(
  data: Record<string, unknown>,
  topicObjectives: readonly TopicObjectiveSnapshot[] = [],
): ConceptGraphModel {
  const objectiveMap = new Map(topicObjectives.map(o => [o.id, o]));
  const rawNodes: unknown[] = Array.isArray(data.nodes) ? (data.nodes as unknown[]) : [];
  const rawEdges: unknown[] = Array.isArray(data.edges) ? (data.edges as unknown[]) : [];

  const nodes: ConceptGraphNode[] = [];
  const seen = new Set<string>();

  for (let i = 0; i < rawNodes.length; i++) {
    const entry = rawNodes[i];
    if (typeof entry === 'string' && entry.trim()) {
      const id = `node_${i}`;
      if (seen.has(id)) continue;
      seen.add(id);
      nodes.push({ id, label: entry.trim(), description: '' });
      continue;
    }
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const item = entry as Record<string, unknown>;
    const id = typeof item.id === 'string' && item.id.trim() ? item.id.trim() : `node_${i}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const rawLabel = [item.label, item.title, item.name, id].find(v => typeof v === 'string' && v.trim());
    const label = typeof rawLabel === 'string' ? rawLabel : id;
    const rawDesc = [item.description, item.detail, item.body, item.summary].find(v => typeof v === 'string');
    const description = typeof rawDesc === 'string' ? rawDesc : undefined;
    const obj = objectiveMap.get(id);
    nodes.push({
      id,
      label: label.trim(),
      description: description?.trim() ?? obj?.description ?? '',
      ...(obj
        ? {
            mastery: obj.mastered ? 'mastered' : obj.eligibleAttempts > 0 ? 'in_progress' : 'not_started',
            score: Math.round(obj.score * 100),
          }
        : {}),
    });
  }

  const edges: ConceptGraphEdge[] = [];
  if (nodes.length > 0) {
    for (const entry of rawEdges) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
      const item = entry as Record<string, unknown>;
      const from = [item.from, item.source].find(v => typeof v === 'string' && v.trim()) as string | undefined;
      const to = [item.to, item.target].find(v => typeof v === 'string' && v.trim()) as string | undefined;
      if (!from || !to || !seen.has(from.trim()) || !seen.has(to.trim())) continue;
      edges.push({
        from: from.trim(),
        to: to.trim(),
        relation: typeof item.relation === 'string' ? item.relation.trim() : typeof item.label === 'string' ? item.label.trim() : undefined,
      });
    }
    return { nodes, edges };
  }

  // Fallback to live LearningPath topic objectives and prerequisite edges
  for (const obj of topicObjectives) {
    seen.add(obj.id);
    nodes.push({
      id: obj.id,
      label: obj.title,
      description: obj.description,
      mastery: obj.mastered ? 'mastered' : obj.eligibleAttempts > 0 ? 'in_progress' : 'not_started',
      score: Math.round(obj.score * 100),
    });
  }
  for (const obj of topicObjectives) {
    for (const prereq of obj.prerequisites) {
      if (seen.has(prereq)) edges.push({ from: prereq, to: obj.id, relation: 'prerequisite' });
    }
  }
  return { nodes, edges };
}

export function getConceptNeighbors(graph: ConceptGraphModel, nodeId: string): {
  readonly prerequisites: readonly ConceptGraphNode[];
  readonly unlocks: readonly ConceptGraphNode[];
} {
  const byId = new Map(graph.nodes.map(n => [n.id, n]));
  const prerequisites: ConceptGraphNode[] = [];
  const unlocks: ConceptGraphNode[] = [];
  for (const edge of graph.edges) {
    if (edge.to === nodeId) {
      const node = byId.get(edge.from);
      if (node && !prerequisites.some(p => p.id === node.id)) prerequisites.push(node);
    }
    if (edge.from === nodeId) {
      const node = byId.get(edge.to);
      if (node && !unlocks.some(u => u.id === node.id)) unlocks.push(node);
    }
  }
  return { prerequisites, unlocks };
}

export function buildConceptMermaid(graph: ConceptGraphModel): string | undefined {
  if (graph.nodes.length < 2 || graph.edges.length === 0) return undefined;
  const safeId = (id: string) => `n_${id.replace(/[^a-zA-Z0-9_]/g, '_')}`;
  const safeLabel = (label: string) => label.replace(/["[\]|\n\r]/g, ' ').trim().slice(0, 48);
  const lines = ['graph TD'];
  for (const node of graph.nodes.slice(0, 24)) {
    const tag = node.mastery === 'mastered' ? ' (Done)' : node.mastery === 'in_progress' ? ' (WIP)' : '';
    lines.push(`  ${safeId(node.id)}["${safeLabel(node.label + tag)}"]`);
  }
  for (const edge of graph.edges.slice(0, 48)) {
    const rel = edge.relation ? `|${safeLabel(edge.relation)}|` : '';
    lines.push(`  ${safeId(edge.from)} -->${rel} ${safeId(edge.to)}`);
  }
  return lines.join('\n');
}

export function normalizeFlashcards(data: Record<string, unknown>): readonly FlashcardDeckItem[] {
  const raw: unknown[] = Array.isArray(data.cards) ? (data.cards as unknown[]) : [];
  const items: FlashcardDeckItem[] = [];
  for (let i = 0; i < raw.length; i++) {
    const entry = raw[i];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const item = entry as Record<string, unknown>;
    const front = [item.front, item.question, item.title, item.term].find(v => typeof v === 'string' && v.trim()) as string | undefined;
    const back = [item.back, item.answer, item.definition, item.detail, item.body].find(v => typeof v === 'string' && v.trim()) as string | undefined;
    if (!front || !back) continue;
    const id = typeof item.id === 'string' && item.id.trim() ? item.id.trim() : `card_${i}`;
    const hint = typeof item.hint === 'string' && item.hint.trim() ? item.hint.trim() : undefined;
    items.push({ id, front: front.trim(), back: back.trim(), hint });
  }
  return items;
}

export function parseFlashcardProgress(raw: string | undefined): FlashcardProgressMap {
  const parsed = parseJsonState<Record<string, unknown>>(raw, {});
  const out: FlashcardProgressMap = {};
  for (const [id, value] of Object.entries(parsed)) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    const row = value as Record<string, unknown>;
    if (typeof row.reviews !== 'number' || typeof row.streak !== 'number' || typeof row.intervalDays !== 'number') continue;
    if (row.lastResult !== 'remembered' && row.lastResult !== 'forgotten') continue;
    out[id] = {
      reviews: Math.max(0, Math.floor(row.reviews)),
      streak: Math.max(0, Math.floor(row.streak)),
      intervalDays: Math.max(1, Math.floor(row.intervalDays)),
      lastResult: row.lastResult,
      needsReview: row.needsReview === true,
    };
  }
  return out;
}

/**
 * Book-local flashcard self-check tracker (strictly isolated from MasteryEngine
 * and NOT a formal SRS scheduler — formal scheduling remains exclusively in
 * AdaptiveExponentialSrs, Sm2Scheduler, and NoteFlashcardSrs).
 */
export function reviewFlashcardItem(
  progressMap: FlashcardProgressMap,
  cardId: string,
  remembered: boolean,
): FlashcardProgressMap {
  const prev = progressMap[cardId];
  const nextInterval = remembered
    ? prev && prev.lastResult === 'remembered'
      ? Math.min(128, prev.intervalDays * 2)
      : 1
    : 1;
  return {
    ...progressMap,
    [cardId]: {
      reviews: (prev?.reviews ?? 0) + 1,
      streak: remembered ? (prev?.streak ?? 0) + 1 : 0,
      intervalDays: nextInterval,
      lastResult: remembered ? 'remembered' : 'forgotten',
      needsReview: !remembered,
    },
  };
}

export function summarizeFlashcardDeck(
  cards: readonly FlashcardDeckItem[],
  progressMap: FlashcardProgressMap,
): FlashcardDeckSummary {
  let reviewed = 0;
  let remembered = 0;
  let needsReview = 0;
  for (const card of cards) {
    const progress = progressMap[card.id];
    if (!progress) {
      needsReview++;
      continue;
    }
    reviewed++;
    if (progress.lastResult === 'remembered' && !progress.needsReview) remembered++;
    else needsReview++;
  }
  return { total: cards.length, reviewed, remembered, needsReview };
}

export function normalizeDeepDiveLayers(content: string, data: Record<string, unknown>): readonly DeepDiveLayer[] {
  const rawList = [data.layers, data.steps, data.sections].find(Array.isArray) as unknown[] | undefined;
  const layers: DeepDiveLayer[] = [];
  if (rawList) {
    for (let i = 0; i < rawList.length; i++) {
      const entry = rawList[i];
      if (typeof entry === 'string' && entry.trim()) {
        layers.push({ title: `Step ${i + 1}`, body: entry.trim() });
      } else if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
        const item = entry as Record<string, unknown>;
        const body = [item.body, item.content, item.detail, item.text, item.explanation].find(v => typeof v === 'string' && v.trim()) as string | undefined;
        if (!body) continue;
        const title = [item.title, item.label, item.heading].find(v => typeof v === 'string' && v.trim()) as string | undefined;
        layers.push({ title: title?.trim() ?? `Step ${i + 1}`, body: body.trim() });
      }
    }
    if (layers.length > 0) return layers;
  }

  if (typeof data.derivation === 'string' && data.derivation.trim()) {
    layers.push({ title: 'Derivation', body: data.derivation.trim() });
  }
  if (typeof data.answer === 'string' && data.answer.trim()) {
    layers.push({ title: 'Detailed Explanation', body: data.answer.trim() });
  }
  if (typeof data.takeaway === 'string' && data.takeaway.trim()) {
    layers.push({ title: 'Key Takeaway', body: data.takeaway.trim() });
  }
  if (layers.length === 0 && content.trim()) {
    layers.push({ title: 'Deep Dive', body: content.trim() });
  }
  return layers;
}

export function buildDeepDivePrompt(title: string, excerpt: string): string {
  return [
    `I am studying the Deep Dive section "${title || 'Deep Dive'}".`,
    `Context: ${excerpt.slice(0, 600)}`,
    'Ask me one Socratic follow-up question to deepen my understanding of the underlying mechanism or edge cases.',
  ].join('\n');
}

export function normalizeTimelineSteps(data: Record<string, unknown>): readonly TimelineStep[] {
  const raw: unknown[] = Array.isArray(data.events)
    ? (data.events as unknown[])
    : Array.isArray(data.steps)
      ? (data.steps as unknown[])
      : [];
  const steps: TimelineStep[] = [];
  for (let i = 0; i < raw.length; i++) {
    const entry = raw[i];
    if (typeof entry === 'string' && entry.trim()) {
      steps.push({ id: `step_${i}`, label: `Step ${i + 1}`, detail: entry.trim() });
      continue;
    }
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const item = entry as Record<string, unknown>;
    const label = [item.title, item.label, item.name, item.date].find(v => typeof v === 'string' && v.trim()) as string | undefined;
    const detail = [item.detail, item.description, item.body, item.text, item.back].find(v => typeof v === 'string' && v.trim()) as string | undefined;
    if (!label && !detail) continue;
    steps.push({
      id: typeof item.id === 'string' && item.id.trim() ? item.id.trim() : `step_${i}`,
      label: label?.trim() ?? `Step ${i + 1}`,
      date: typeof item.date === 'string' && item.date.trim() ? item.date.trim() : undefined,
      detail: detail?.trim() ?? label?.trim() ?? '',
      takeaway: typeof item.takeaway === 'string' && item.takeaway.trim() ? item.takeaway.trim() : undefined,
    });
  }
  return steps;
}

export function checkSequenceOrder(
  steps: readonly TimelineStep[],
  currentIndex: number,
  chosenNextIndex: number,
): { readonly correct: boolean; readonly expectedLabel?: string } {
  const expected = currentIndex + 1;
  if (expected >= steps.length) return { correct: false };
  return {
    correct: chosenNextIndex === expected,
    expectedLabel: steps[expected]?.label,
  };
}

export function normalizeOutlineItems(data: Record<string, unknown>): readonly OutlineItem[] {
  const raw: unknown[] = Array.isArray(data.subsections) ? (data.subsections as unknown[]) : [];
  const items: OutlineItem[] = [];
  for (let i = 0; i < raw.length; i++) {
    const entry = raw[i];
    if (typeof entry === 'string' && entry.trim()) {
      items.push({ id: `sub_${i}`, title: `Section ${i + 1}`, body: entry.trim() });
      continue;
    }
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const item = entry as Record<string, unknown>;
    const title = [item.title, item.label, item.heading].find(v => typeof v === 'string' && v.trim()) as string | undefined;
    const body = [item.body, item.content, item.description, item.detail].find(v => typeof v === 'string' && v.trim()) as string | undefined;
    if (!title && !body) continue;
    items.push({
      id: typeof item.id === 'string' && item.id.trim() ? item.id.trim() : `sub_${i}`,
      title: title?.trim() ?? `Section ${i + 1}`,
      body: body?.trim() ?? '',
    });
  }
  return items;
}

export function buildInteractiveSurface(
  blockId: string,
  title: string | undefined,
  content: string,
  data: Record<string, unknown>,
): SurfaceDescription | null {
  if (data.surface !== undefined) {
    return typeof data.surface === 'string'
      ? decodeSurface(data.surface)
      : decodeSurfaceValue(data.surface);
  }
  const markup = typeof data.markup === 'string' ? data.markup : typeof data.html === 'string' ? data.html : undefined;
  const simulation = data.simulation && typeof data.simulation === 'object' && !Array.isArray(data.simulation)
    ? data.simulation
    : undefined;
  if (simulation) {
    const safeBlockId = blockId.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 58) || 'block';
    return decodeSurfaceValue({
      version: 1,
      kind: 'simulation',
      id: `sim_${safeBlockId}`,
      title: (title || 'Interactive Simulation').slice(0, 120),
      simulation,
      ...(markup && markup.trim() ? { markup } : {}),
    });
  }
  return content.trim() ? decodeSurface(content) : null;
}

export function formatProgressDashboardSummary(snapshot: ProgressDashboardSnapshot): string {
  const parts = [
    `${snapshot.topicTitle || 'Current Path'}: ${snapshot.masteredKps}/${snapshot.totalKps} KPs mastered (${snapshot.masteryPct}%)`,
    `Evidence: ${snapshot.evidenceCount}`,
    `Hints: ${snapshot.hintsUsed}`,
    `Errors: ${snapshot.errorCount}`,
    `Due Reviews — Adaptive SRS: ${snapshot.adaptiveDue} · Practice SM-2: ${snapshot.practiceDue} · Flashcards: ${snapshot.flashcardDue}`,
  ];
  if (snapshot.nextAction && snapshot.nextObjectiveTitle) {
    parts.push(`Next: ${snapshot.nextAction} — ${snapshot.nextObjectiveTitle}`);
  }
  return parts.join(' | ');
}
