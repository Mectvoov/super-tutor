import type { MasteryEvaluation } from '../learning/MasteryEngine';
import type { EcosystemOperation } from '../session-tools/EcosystemTool';
import type { EvidenceRef } from './EvidenceRef';

export const KNOWLEDGE_NODE_KINDS = [
  'concept',
  'knowledge_point',
  'term',
  'material',
] as const;

export type KnowledgeNodeKind = (typeof KNOWLEDGE_NODE_KINDS)[number];

export const KNOWLEDGE_RELATION_TYPES = [
  'prerequisite',
  'contains',
  'causes',
  'contrasts',
  'applies',
  'related',
] as const;

export type KnowledgeRelationType = (typeof KNOWLEDGE_RELATION_TYPES)[number];

export type KnowledgeProvenance = 'verified_source' | 'ai_inferred' | 'user_authored';

export type KnowledgeGraphMode = 'knowledge_graph' | 'mind_map';

export type KnowledgeGraphAuthority = 'super_tutor' | 'canvas_linked' | 'excalidraw_linked';

export interface KnowledgeGraphNode {
  readonly id: string;
  readonly kind: KnowledgeNodeKind;
  readonly label: string;
  readonly summary: string;
  readonly x: number;
  readonly y: number;
  readonly collapsed?: boolean;
  readonly kpId?: string;
  readonly topicId?: string;
  readonly sourcePath?: string;
  readonly evidenceRefs?: readonly EvidenceRef[];
  readonly provenance: KnowledgeProvenance;
  readonly userEdited?: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface KnowledgeGraphEdge {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly relation: KnowledgeRelationType;
  readonly label?: string;
  readonly provenance: KnowledgeProvenance;
  readonly evidenceRefs?: readonly EvidenceRef[];
  readonly userEdited?: boolean;
}

export interface KnowledgeGraphDocument {
  readonly id: string;
  readonly title: string;
  readonly mode: KnowledgeGraphMode;
  readonly revision: number;
  readonly topicId?: string;
  readonly profileId: string;
  readonly sessionId?: string;
  readonly authority: KnowledgeGraphAuthority;
  readonly linkedFilePath?: string;
  readonly linkedFileRevision?: string;
  readonly nodes: readonly KnowledgeGraphNode[];
  readonly edges: readonly KnowledgeGraphEdge[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface DuplicateNodeCandidate {
  readonly primaryId: string;
  readonly duplicateId: string;
  readonly normalizedLabel: string;
}

export type KnowledgeGraphOperation =
  | { readonly type: 'add_node'; readonly node: Omit<KnowledgeGraphNode, 'createdAt' | 'updatedAt'> }
  | {
      readonly type: 'update_node';
      readonly id: string;
      readonly label?: string;
      readonly summary?: string;
      readonly kind?: KnowledgeNodeKind;
      readonly sourcePath?: string;
      readonly kpId?: string;
      readonly topicId?: string;
    }
  | { readonly type: 'move_node'; readonly id: string; readonly x: number; readonly y: number }
  | { readonly type: 'delete_node'; readonly id: string }
  | { readonly type: 'toggle_collapse'; readonly id: string; readonly collapsed?: boolean }
  | { readonly type: 'add_edge'; readonly edge: KnowledgeGraphEdge }
  | { readonly type: 'update_edge'; readonly id: string; readonly relation?: KnowledgeRelationType; readonly label?: string }
  | { readonly type: 'delete_edge'; readonly id: string }
  | { readonly type: 'merge_nodes'; readonly primaryId: string; readonly duplicateId: string };

export interface KnowledgeGraphPatch {
  readonly expectedRevision: number;
  readonly operations: readonly KnowledgeGraphOperation[];
  readonly summary?: string;
}

export interface PrerequisiteDagValidation {
  readonly valid: boolean;
  readonly cyclePath?: readonly string[];
}

export class KnowledgeGraphConflictError extends Error {
  constructor(
    public readonly expectedRevision: number,
    public readonly actualRevision: number,
  ) {
    super(`Knowledge graph revision conflict: expected ${expectedRevision}, actual ${actualRevision}.`);
    this.name = 'KnowledgeGraphConflictError';
  }
}

export class PrerequisiteCycleError extends Error {
  constructor(public readonly cyclePath: readonly string[]) {
    super(`Prerequisite DAG cycle detected: ${cyclePath.join(' -> ')}`);
    this.name = 'PrerequisiteCycleError';
  }
}

export function normalizeConceptLabel(label: string): string {
  return label
    .trim()
    .toLowerCase()
    .replace(/[\s_\-.,;:!?()[\]{}'"`]+/g, ' ')
    .trim();
}

/**
 * Validates that prerequisite edges form a valid DAG (acyclic).
 * General knowledge relations (contains, causes, contrasts, applies, related) may contain cycles.
 */
export function validatePrerequisiteDag(
  nodes: readonly Pick<KnowledgeGraphNode, 'id'>[],
  edges: readonly Pick<KnowledgeGraphEdge, 'from' | 'to' | 'relation'>[],
): PrerequisiteDagValidation {
  const validNodeIds = new Set(nodes.map(n => n.id));
  const adjacency = new Map<string, string[]>();
  for (const node of nodes) adjacency.set(node.id, []);
  for (const edge of edges) {
    if (edge.relation !== 'prerequisite') continue;
    if (!validNodeIds.has(edge.from) || !validNodeIds.has(edge.to)) continue;
    if (edge.from === edge.to) {
      return { valid: false, cyclePath: [edge.from, edge.to] };
    }
    adjacency.get(edge.from)?.push(edge.to);
  }

  // 0 = unvisited, 1 = visiting, 2 = visited
  const state = new Map<string, number>();
  const stack: string[] = [];

  const dfs = (id: string): string[] | null => {
    state.set(id, 1);
    stack.push(id);
    for (const next of adjacency.get(id) ?? []) {
      const nextState = state.get(next) ?? 0;
      if (nextState === 1) {
        const idx = stack.indexOf(next);
        return [...stack.slice(idx), next];
      }
      if (nextState === 0) {
        const cycle = dfs(next);
        if (cycle) return cycle;
      }
    }
    stack.pop();
    state.set(id, 2);
    return null;
  };

  for (const node of nodes) {
    if ((state.get(node.id) ?? 0) === 0) {
      const cycle = dfs(node.id);
      if (cycle) return { valid: false, cyclePath: cycle };
    }
  }
  return { valid: true };
}

export function detectDuplicateNodes(nodes: readonly KnowledgeGraphNode[]): readonly DuplicateNodeCandidate[] {
  const firstByKey = new Map<string, string>();
  const duplicates: DuplicateNodeCandidate[] = [];
  for (const node of nodes) {
    const key = normalizeConceptLabel(node.label);
    if (!key) continue;
    const primaryId = firstByKey.get(key);
    if (primaryId && primaryId !== node.id) {
      duplicates.push({ primaryId, duplicateId: node.id, normalizedLabel: key });
    } else if (!primaryId) {
      firstByKey.set(key, node.id);
    }
  }
  return duplicates;
}

export function tracePrerequisiteAncestors(
  doc: Pick<KnowledgeGraphDocument, 'nodes' | 'edges'>,
  nodeId: string,
): readonly KnowledgeGraphNode[] {
  const byId = new Map(doc.nodes.map(n => [n.id, n]));
  const visited = new Set<string>([nodeId]);
  const result: KnowledgeGraphNode[] = [];
  const queue: string[] = [nodeId];

  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const edge of doc.edges) {
      if (edge.relation !== 'prerequisite' || edge.to !== current) continue;
      if (visited.has(edge.from)) continue;
      visited.add(edge.from);
      const prereq = byId.get(edge.from);
      if (prereq) {
        result.push(prereq);
        queue.push(prereq.id);
      }
    }
  }
  return result;
}

export function getHiddenDescendantIds(
  doc: Pick<KnowledgeGraphDocument, 'nodes' | 'edges'>,
): ReadonlySet<string> {
  const collapsedIds = new Set(doc.nodes.filter(n => n.collapsed).map(n => n.id));
  if (collapsedIds.size === 0) return new Set();

  const outgoing = new Map<string, string[]>();
  for (const edge of doc.edges) {
    if (edge.relation !== 'contains' && edge.relation !== 'prerequisite') continue;
    const list = outgoing.get(edge.from) ?? [];
    list.push(edge.to);
    outgoing.set(edge.from, list);
  }

  const hidden = new Set<string>();
  const queue = [...collapsedIds];
  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const child of outgoing.get(current) ?? []) {
      if (collapsedIds.has(child) || hidden.has(child)) continue;
      hidden.add(child);
      queue.push(child);
    }
  }
  return hidden;
}

export function applyGraphPatch(
  doc: KnowledgeGraphDocument,
  patch: KnowledgeGraphPatch,
  actor: 'user' | 'ai',
  nowIso = new Date().toISOString(),
): KnowledgeGraphDocument {
  if (patch.expectedRevision !== doc.revision) {
    throw new KnowledgeGraphConflictError(patch.expectedRevision, doc.revision);
  }

  const nodes = new Map(doc.nodes.map(n => [n.id, n]));
  const edges = new Map(doc.edges.map(e => [e.id, e]));

  for (const op of patch.operations) {
    switch (op.type) {
      case 'add_node': {
        if (nodes.has(op.node.id)) break;
        const safeProvenance: KnowledgeProvenance =
          actor === 'ai'
            ? op.node.evidenceRefs && op.node.evidenceRefs.length > 0 && op.node.provenance === 'verified_source'
              ? 'verified_source'
              : 'ai_inferred'
            : op.node.provenance;
        nodes.set(op.node.id, {
          ...op.node,
          label: op.node.label.trim().slice(0, 140) || op.node.id,
          summary: op.node.summary.trim().slice(0, 1200),
          provenance: safeProvenance,
          userEdited: actor === 'user' ? true : op.node.userEdited === true,
          createdAt: nowIso,
          updatedAt: nowIso,
        });
        break;
      }

      case 'update_node': {
        const existing = nodes.get(op.id);
        if (!existing) break;
        // Collaborative invariant: AI updates NEVER overwrite manually edited user nodes
        if (actor === 'ai' && (existing.userEdited || existing.provenance === 'user_authored')) {
          break;
        }
        nodes.set(op.id, {
          ...existing,
          ...(op.label !== undefined ? { label: op.label.trim().slice(0, 140) || existing.label } : {}),
          ...(op.summary !== undefined ? { summary: op.summary.trim().slice(0, 1200) } : {}),
          ...(op.kind !== undefined ? { kind: op.kind } : {}),
          ...(op.sourcePath !== undefined ? { sourcePath: op.sourcePath || undefined } : {}),
          ...(op.kpId !== undefined ? { kpId: op.kpId || undefined } : {}),
          ...(op.topicId !== undefined ? { topicId: op.topicId || undefined } : {}),
          userEdited: actor === 'user' ? true : existing.userEdited,
          updatedAt: nowIso,
        });
        break;
      }

      case 'move_node': {
        const existing = nodes.get(op.id);
        if (!existing) break;
        if (actor === 'ai' && (existing.userEdited || existing.provenance === 'user_authored')) break;
        nodes.set(op.id, {
          ...existing,
          x: Math.round(op.x),
          y: Math.round(op.y),
          userEdited: actor === 'user' ? true : existing.userEdited,
          updatedAt: nowIso,
        });
        break;
      }

      case 'delete_node': {
        const existing = nodes.get(op.id);
        if (!existing) break;
        // AI cannot delete user-authored or user-edited nodes
        if (actor === 'ai' && (existing.userEdited || existing.provenance === 'user_authored')) {
          break;
        }
        nodes.delete(op.id);
        for (const [edgeId, edge] of edges) {
          if (edge.from === op.id || edge.to === op.id) edges.delete(edgeId);
        }
        break;
      }

      case 'toggle_collapse': {
        const existing = nodes.get(op.id);
        if (!existing) break;
        nodes.set(op.id, {
          ...existing,
          collapsed: op.collapsed !== undefined ? op.collapsed : !existing.collapsed,
          updatedAt: nowIso,
        });
        break;
      }

      case 'add_edge': {
        if (!nodes.has(op.edge.from) || !nodes.has(op.edge.to)) break;
        if (op.edge.from === op.edge.to) break;
        const duplicate = [...edges.values()].some(
          e => e.from === op.edge.from && e.to === op.edge.to && e.relation === op.edge.relation,
        );
        if (duplicate) break;
        const safeProvenance: KnowledgeProvenance =
          actor === 'ai'
            ? op.edge.evidenceRefs && op.edge.evidenceRefs.length > 0 && op.edge.provenance === 'verified_source'
              ? 'verified_source'
              : 'ai_inferred'
            : op.edge.provenance;
        edges.set(op.edge.id, {
          ...op.edge,
          provenance: safeProvenance,
          userEdited: actor === 'user' ? true : op.edge.userEdited === true,
        });
        break;
      }

      case 'update_edge': {
        const existing = edges.get(op.id);
        if (!existing) break;
        if (actor === 'ai' && (existing.userEdited || existing.provenance === 'user_authored')) break;
        edges.set(op.id, {
          ...existing,
          ...(op.relation !== undefined ? { relation: op.relation } : {}),
          ...(op.label !== undefined ? { label: op.label.trim().slice(0, 60) || undefined } : {}),
          userEdited: actor === 'user' ? true : existing.userEdited,
        });
        break;
      }

      case 'delete_edge': {
        const existing = edges.get(op.id);
        if (!existing) break;
        if (actor === 'ai' && (existing.userEdited || existing.provenance === 'user_authored')) break;
        edges.delete(op.id);
        break;
      }

      case 'merge_nodes': {
        const primary = nodes.get(op.primaryId);
        const dup = nodes.get(op.duplicateId);
        if (!primary || !dup || op.primaryId === op.duplicateId) break;
        if (
          actor === 'ai'
          && (primary.userEdited || primary.provenance === 'user_authored' || dup.userEdited || dup.provenance === 'user_authored')
        ) {
          break;
        }
        const combinedSummary = primary.summary && dup.summary && primary.summary !== dup.summary
          ? `${primary.summary}\n${dup.summary}`.slice(0, 1200)
          : primary.summary || dup.summary;
        const mergedRefs = [...(primary.evidenceRefs ?? []), ...(dup.evidenceRefs ?? [])];
        nodes.set(primary.id, {
          ...primary,
          summary: combinedSummary,
          sourcePath: primary.sourcePath ?? dup.sourcePath,
          kpId: primary.kpId ?? dup.kpId,
          evidenceRefs: mergedRefs.length > 0 ? mergedRefs : undefined,
          userEdited: actor === 'user' ? true : primary.userEdited,
          updatedAt: nowIso,
        });
        nodes.delete(dup.id);
        const updatedEdges = new Map<string, KnowledgeGraphEdge>();
        for (const [edgeId, edge] of edges) {
          const from = edge.from === dup.id ? primary.id : edge.from;
          const to = edge.to === dup.id ? primary.id : edge.to;
          if (from === to) continue;
          const alreadyExists = [...updatedEdges.values()].some(
            e => e.from === from && e.to === to && e.relation === edge.relation,
          );
          if (!alreadyExists) {
            updatedEdges.set(edgeId, { ...edge, from, to });
          }
        }
        edges.clear();
        for (const [id, e] of updatedEdges) edges.set(id, e);
        break;
      }
    }
  }

  const nextNodes = [...nodes.values()];
  const nextEdges = [...edges.values()];
  const dagCheck = validatePrerequisiteDag(nextNodes, nextEdges);
  if (!dagCheck.valid) {
    throw new PrerequisiteCycleError(dagCheck.cyclePath ?? []);
  }

  return {
    ...doc,
    revision: doc.revision + 1,
    nodes: nextNodes,
    edges: nextEdges,
    updatedAt: nowIso,
  };
}

export class GraphUndoStack {
  private readonly undoStack: KnowledgeGraphDocument[] = [];
  private readonly redoStack: KnowledgeGraphDocument[] = [];
  private readonly maxDepth: number;

  constructor(maxDepth = 30) {
    this.maxDepth = maxDepth;
  }

  push(snapshot: KnowledgeGraphDocument): void {
    this.undoStack.push(snapshot);
    if (this.undoStack.length > this.maxDepth) this.undoStack.shift();
    this.redoStack.length = 0;
  }

  canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  undo(current: KnowledgeGraphDocument): KnowledgeGraphDocument | null {
    const previous = this.undoStack.pop();
    if (!previous) return null;
    this.redoStack.push(current);
    return { ...previous, revision: current.revision + 1 };
  }

  redo(current: KnowledgeGraphDocument): KnowledgeGraphDocument | null {
    const next = this.redoStack.pop();
    if (!next) return null;
    this.undoStack.push(current);
    return { ...next, revision: current.revision + 1 };
  }
}

export interface GraphSourceInput {
  readonly title: string;
  readonly path?: string;
  readonly content: string;
  readonly evidenceRef?: EvidenceRef;
}

export interface GenerateGraphDraftInput {
  readonly title: string;
  readonly mode: KnowledgeGraphMode;
  readonly profileId: string;
  readonly sessionId?: string;
  readonly topicId?: string;
  readonly sources: readonly GraphSourceInput[];
  readonly conversationExcerpt?: string;
  readonly instructions?: string;
}

export interface KnowledgeGraphDraft {
  readonly draftId: string;
  readonly graph: KnowledgeGraphDocument;
  readonly duplicates: readonly DuplicateNodeCandidate[];
  readonly dagValidation: PrerequisiteDagValidation;
  readonly aiGenerated: boolean;
}

export type AiGraphCollaborationAction =
  | 'expand_branch'
  | 'fill_gaps'
  | 'decompose_topic'
  | 'explain_relation';

export interface AiGraphCollaborationInput {
  readonly graphId: string;
  readonly action: AiGraphCollaborationAction;
  readonly targetNodeId?: string;
  readonly targetEdgeId?: string;
  readonly instructions?: string;
}

export interface AiGraphCollaborationProposal {
  readonly action: AiGraphCollaborationAction;
  readonly explanation?: string;
  readonly patch?: KnowledgeGraphPatch;
  readonly duplicateCandidates?: readonly DuplicateNodeCandidate[];
}

export interface NodeMasteryOverlay {
  readonly kpId: string;
  readonly score: number;
  readonly mastered: boolean;
  readonly status: MasteryEvaluation['status'];
  readonly eligibleAttempts: number;
}

export interface NodeLearningDetail {
  readonly node: KnowledgeGraphNode;
  readonly mastery: NodeMasteryOverlay | null;
  readonly prerequisites: readonly KnowledgeGraphNode[];
  readonly incomingEdges: readonly KnowledgeGraphEdge[];
  readonly outgoingEdges: readonly KnowledgeGraphEdge[];
}

export interface TutorKnowledgeGraphPort {
  listGraphs(filter?: {
    readonly profileId?: string;
    readonly topicId?: string;
    readonly mode?: KnowledgeGraphMode;
  }): readonly KnowledgeGraphDocument[];
  getGraph(id: string): KnowledgeGraphDocument | undefined;
  createGraph(input: {
    readonly id?: string;
    readonly title: string;
    readonly mode: KnowledgeGraphMode;
    readonly profileId: string;
    readonly sessionId?: string;
    readonly topicId?: string;
    readonly nodes?: readonly KnowledgeGraphNode[];
    readonly edges?: readonly KnowledgeGraphEdge[];
  }): Promise<KnowledgeGraphDocument>;
  deleteGraph(graphId: string): Promise<boolean>;
  applyPatch(graphId: string, patch: KnowledgeGraphPatch, actor: 'user' | 'ai'): Promise<KnowledgeGraphDocument>;
  canUndo(graphId: string): boolean;
  canRedo(graphId: string): boolean;
  undo(graphId: string): Promise<KnowledgeGraphDocument | null>;
  redo(graphId: string): Promise<KnowledgeGraphDocument | null>;
  recordLinkedExport(
    graphId: string,
    authority: KnowledgeGraphAuthority,
    linkedFilePath: string,
    linkedFileRevision?: string,
  ): Promise<KnowledgeGraphDocument>;
  generateGraphDraft(input: GenerateGraphDraftInput, signal?: AbortSignal): Promise<KnowledgeGraphDraft>;
  commitGraphDraft(draftId: string, editedGraph?: KnowledgeGraphDocument): Promise<KnowledgeGraphDocument>;
  proposeAiCollaboration(input: AiGraphCollaborationInput, signal?: AbortSignal): Promise<AiGraphCollaborationProposal>;
  getMasteryOverlay(graphId: string): ReadonlyMap<string, NodeMasteryOverlay>;
  getNodeLearningDetail(graphId: string, nodeId: string): NodeLearningDetail | null;
}

export function toEcosystemOperations(
  doc: Pick<KnowledgeGraphDocument, 'nodes' | 'edges'>,
  target: 'canvas' | 'excalidraw',
): readonly EcosystemOperation[] {
  const ops: EcosystemOperation[] = [];
  const shapeForKind = (kind: KnowledgeNodeKind): 'rectangle' | 'ellipse' | 'diamond' => {
    if (kind === 'term') return 'ellipse';
    if (kind === 'material') return 'diamond';
    return 'rectangle';
  };

  for (const node of doc.nodes) {
    const badge = node.provenance === 'ai_inferred' ? ' [AI inferred]' : '';
    const text = node.summary
      ? `${node.label}${badge}\n${node.summary.slice(0, 220)}`
      : `${node.label}${badge}`;
    if (target === 'canvas' && node.sourcePath && node.sourcePath.endsWith('.md')) {
      ops.push({
        action: 'add',
        id: node.id,
        x: Math.round(node.x),
        y: Math.round(node.y),
        file: node.sourcePath,
      });
    } else {
      ops.push({
        action: 'add',
        id: node.id,
        x: Math.round(node.x),
        y: Math.round(node.y),
        text,
        shape: shapeForKind(node.kind),
      });
    }
  }

  for (const edge of doc.edges) {
    ops.push({
      action: 'connect',
      id: edge.id,
      from: edge.from,
      to: edge.to,
    });
  }

  return ops;
}
