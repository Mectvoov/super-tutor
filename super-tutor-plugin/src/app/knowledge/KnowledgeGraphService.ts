import type { MemoryFileAdapter } from '@/app/memory/MemoryTraceStore';
import {
  type AiGraphCollaborationInput,
  type AiGraphCollaborationProposal,
  applyGraphPatch,
  detectDuplicateNodes,
  type GenerateGraphDraftInput,
  type GraphSourceInput,
  GraphUndoStack,
  KNOWLEDGE_NODE_KINDS,
  KNOWLEDGE_RELATION_TYPES,
  type KnowledgeGraphAuthority,
  type KnowledgeGraphDocument,
  type KnowledgeGraphDraft,
  type KnowledgeGraphEdge,
  type KnowledgeGraphMode,
  type KnowledgeGraphNode,
  type KnowledgeGraphOperation,
  type KnowledgeGraphPatch,
  type KnowledgeNodeKind,
  type KnowledgeRelationType,
  type NodeLearningDetail,
  type NodeMasteryOverlay,
  tracePrerequisiteAncestors,
  type TutorKnowledgeGraphPort,
  validatePrerequisiteDag,
} from '@/core/knowledge/KnowledgeGraphModels';

import type { TutorModelExecutor } from '../learning/AdaptiveTutorService';
import type { LearningEngineCoordinator } from '../learning/LearningEngineCoordinator';
import type { LearningPathStore } from '../learning/LearningPathStore';

const GRAPHS_STORAGE_PATH = '.super-tutor/knowledge/graphs.json';

interface PersistedGraphsPayload {
  readonly version: 1;
  readonly graphs: readonly KnowledgeGraphDocument[];
}

function extractJsonObject(raw: string): Record<string, unknown> | null {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(raw);
  const candidate = fenced ? fenced[1].trim() : raw.trim();
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(candidate.slice(start, end + 1)) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function normalizeKind(raw: unknown): KnowledgeNodeKind {
  return KNOWLEDGE_NODE_KINDS.find(k => k === raw) ?? 'concept';
}

function normalizeRelation(raw: unknown): KnowledgeRelationType {
  return KNOWLEDGE_RELATION_TYPES.find(r => r === raw) ?? 'related';
}

export class KnowledgeGraphService implements TutorKnowledgeGraphPort {
  private readonly graphs = new Map<string, KnowledgeGraphDocument>();
  private readonly undoStacks = new Map<string, GraphUndoStack>();
  private readonly drafts = new Map<string, KnowledgeGraphDraft>();
  private loaded = false;

  constructor(
    private readonly adapter: MemoryFileAdapter,
    private readonly learningEngine?: LearningEngineCoordinator,
    private readonly learningPathStore?: LearningPathStore,
    private readonly modelExecutor?: TutorModelExecutor,
  ) {}

  async reload(): Promise<void> {
    this.loaded = false;
    this.graphs.clear();
    this.undoStacks.clear();
    this.drafts.clear();
    await this.load();
  }

  async load(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    try {
      const exists = await this.adapter.exists(GRAPHS_STORAGE_PATH);
      if (!exists) return;
      const raw = await this.adapter.read(GRAPHS_STORAGE_PATH);
      const parsed = JSON.parse(raw) as Partial<PersistedGraphsPayload> | null;
      if (!parsed || !Array.isArray(parsed.graphs)) return;
      this.graphs.clear();
      for (const entry of parsed.graphs as readonly unknown[]) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
        const item = entry as KnowledgeGraphDocument;
        if (typeof item.id === 'string' && Array.isArray(item.nodes) && Array.isArray(item.edges)) {
          this.graphs.set(item.id, item);
        }
      }
    } catch {
      // Preserve clean empty state on corrupted/missing file
    }
  }

  private async persist(): Promise<void> {
    const payload: PersistedGraphsPayload = {
      version: 1,
      graphs: [...this.graphs.values()],
    };
    const dir = GRAPHS_STORAGE_PATH.slice(0, GRAPHS_STORAGE_PATH.lastIndexOf('/'));
    if (this.adapter.mkdir) await this.adapter.mkdir(dir);
    await this.adapter.write(GRAPHS_STORAGE_PATH, JSON.stringify(payload, null, 2));
  }

  private stackFor(graphId: string): GraphUndoStack {
    let stack = this.undoStacks.get(graphId);
    if (!stack) {
      stack = new GraphUndoStack(30);
      this.undoStacks.set(graphId, stack);
    }
    return stack;
  }

  listGraphs(filter?: { readonly profileId?: string; readonly topicId?: string; readonly mode?: KnowledgeGraphMode }): readonly KnowledgeGraphDocument[] {
    const all = [...this.graphs.values()];
    return all
      .filter(g => {
        if (filter?.profileId && g.profileId !== filter.profileId) return false;
        if (filter?.topicId && g.topicId !== filter.topicId) return false;
        if (filter?.mode && g.mode !== filter.mode) return false;
        return true;
      })
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  getGraph(id: string): KnowledgeGraphDocument | undefined {
    return this.graphs.get(id);
  }

  async createGraph(input: {
    readonly id?: string;
    readonly title: string;
    readonly mode: KnowledgeGraphMode;
    readonly profileId: string;
    readonly sessionId?: string;
    readonly topicId?: string;
    readonly nodes?: readonly KnowledgeGraphNode[];
    readonly edges?: readonly KnowledgeGraphEdge[];
  }): Promise<KnowledgeGraphDocument> {
    await this.load();
    const now = new Date().toISOString();
    const doc: KnowledgeGraphDocument = {
      id: input.id ?? `kg_${crypto.randomUUID().slice(0, 12)}`,
      title: input.title.trim().slice(0, 140) || 'Untitled Knowledge Graph',
      mode: input.mode,
      revision: 1,
      profileId: input.profileId,
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
      ...(input.topicId ? { topicId: input.topicId } : {}),
      authority: 'super_tutor',
      nodes: input.nodes ?? [],
      edges: input.edges ?? [],
      createdAt: now,
      updatedAt: now,
    };
    const dag = validatePrerequisiteDag(doc.nodes, doc.edges);
    if (!dag.valid) {
      throw new Error(`Invalid prerequisite cycle: ${(dag.cyclePath ?? []).join(' -> ')}`);
    }
    this.graphs.set(doc.id, doc);
    await this.persist();
    return doc;
  }

  async deleteGraph(graphId: string): Promise<boolean> {
    await this.load();
    const deleted = this.graphs.delete(graphId);
    this.undoStacks.delete(graphId);
    if (deleted) await this.persist();
    return deleted;
  }

  async applyPatch(
    graphId: string,
    patch: KnowledgeGraphPatch,
    actor: 'user' | 'ai',
  ): Promise<KnowledgeGraphDocument> {
    await this.load();
    const current = this.graphs.get(graphId);
    if (!current) throw new Error(`Knowledge graph not found: ${graphId}`);
    const next = applyGraphPatch(current, patch, actor);
    this.stackFor(graphId).push(current);
    this.graphs.set(graphId, next);
    await this.persist();
    return next;
  }

  canUndo(graphId: string): boolean {
    return this.stackFor(graphId).canUndo();
  }

  canRedo(graphId: string): boolean {
    return this.stackFor(graphId).canRedo();
  }

  async undo(graphId: string): Promise<KnowledgeGraphDocument | null> {
    await this.load();
    const current = this.graphs.get(graphId);
    if (!current) return null;
    const restored = this.stackFor(graphId).undo(current);
    if (!restored) return null;
    this.graphs.set(graphId, restored);
    await this.persist();
    return restored;
  }

  async redo(graphId: string): Promise<KnowledgeGraphDocument | null> {
    await this.load();
    const current = this.graphs.get(graphId);
    if (!current) return null;
    const restored = this.stackFor(graphId).redo(current);
    if (!restored) return null;
    this.graphs.set(graphId, restored);
    await this.persist();
    return restored;
  }

  async recordLinkedExport(
    graphId: string,
    authority: KnowledgeGraphAuthority,
    linkedFilePath: string,
    linkedFileRevision?: string,
  ): Promise<KnowledgeGraphDocument> {
    await this.load();
    const current = this.graphs.get(graphId);
    if (!current) throw new Error(`Knowledge graph not found: ${graphId}`);
    const updated: KnowledgeGraphDocument = {
      ...current,
      authority,
      linkedFilePath,
      linkedFileRevision,
      updatedAt: new Date().toISOString(),
    };
    this.graphs.set(graphId, updated);
    await this.persist();
    return updated;
  }

  /**
   * Slice 5.3 — Generates a previewable Knowledge Graph / Mind Map draft.
   * All AI-inferred nodes/edges are tagged `provenance: 'ai_inferred'` unless backed by verified source refs.
   */
  async generateGraphDraft(input: GenerateGraphDraftInput, signal?: AbortSignal): Promise<KnowledgeGraphDraft> {
    await this.load();
    const now = new Date().toISOString();
    const nodes: KnowledgeGraphNode[] = [];
    const edges: KnowledgeGraphEdge[] = [];
    let aiGenerated = false;

    const sourceByPath = new Map<string, GraphSourceInput>();
    for (const s of input.sources) {
      if (s.path) sourceByPath.set(s.path, s);
    }

    if (this.modelExecutor && (input.sources.length > 0 || input.conversationExcerpt?.trim())) {
      const sourceText = input.sources
        .slice(0, 6)
        .map((s, i) => `[Source ${i + 1}] ${s.title}${s.path ? ` (${s.path})` : ''}:\n${(s.content ?? '').slice(0, 1200)}`)
        .join('\n\n');
      const systemPrompt = [
        `You are a knowledge-graph and mind-map extraction engine (${input.mode}).`,
        'Return ONLY valid JSON with shape: { "nodes": [{ "id": "n1", "kind": "concept|knowledge_point|term|material", "label": "...", "summary": "...", "sourcePath": "..." }], "edges": [{ "id": "e1", "from": "n1", "to": "n2", "relation": "prerequisite|contains|causes|contrasts|applies|related", "label": "..." }] }.',
        'Keep prerequisite edges strictly acyclic (DAG). Limit to 4-14 concise, high-value nodes.',
      ].join('\n');
      const userPrompt = [
        `Title: ${input.title}`,
        input.instructions ? `Instructions: ${input.instructions}` : '',
        sourceText ? `Materials:\n${sourceText}` : '',
        input.conversationExcerpt ? `Conversation context:\n${input.conversationExcerpt.slice(0, 1200)}` : '',
      ].filter(Boolean).join('\n\n');

      try {
        const raw = await this.modelExecutor({ systemPrompt, userPrompt, signal });
        const parsed = extractJsonObject(raw);
        if (parsed && Array.isArray(parsed.nodes)) {
          aiGenerated = true;
          const seenIds = new Set<string>();
          (parsed.nodes as unknown[]).forEach((entry, idx) => {
            if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return;
            const row = entry as Record<string, unknown>;
            const id = typeof row.id === 'string' && row.id.trim() ? row.id.trim().slice(0, 48) : `n_${idx + 1}`;
            if (seenIds.has(id)) return;
            seenIds.add(id);
            const label = typeof row.label === 'string' && row.label.trim() ? row.label.trim().slice(0, 140) : id;
            const summary = typeof row.summary === 'string' ? row.summary.trim().slice(0, 1200) : '';
            const sourcePath = typeof row.sourcePath === 'string' && sourceByPath.has(row.sourcePath)
              ? row.sourcePath
              : input.sources.length === 1
                ? input.sources[0].path
                : undefined;
            const matchedSource = sourcePath ? sourceByPath.get(sourcePath) : undefined;
            const evidenceRefs = matchedSource?.evidenceRef ? [matchedSource.evidenceRef] : undefined;
            nodes.push({
              id,
              kind: normalizeKind(row.kind),
              label,
              summary,
              x: 110 + (idx % 4) * 180,
              y: 80 + Math.floor(idx / 4) * 120,
              ...(input.topicId ? { topicId: input.topicId } : {}),
              ...(sourcePath ? { sourcePath } : {}),
              ...(evidenceRefs ? { evidenceRefs } : {}),
              // AI-extracted structure is ALWAYS marked ai_inferred unless explicitly verified
              provenance: 'ai_inferred',
              createdAt: now,
              updatedAt: now,
            });
          });

          if (Array.isArray(parsed.edges)) {
            (parsed.edges as unknown[]).forEach((entry, idx) => {
              if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return;
              const row = entry as Record<string, unknown>;
              const from = typeof row.from === 'string' ? row.from.trim() : '';
              const to = typeof row.to === 'string' ? row.to.trim() : '';
              if (!from || !to || from === to || !seenIds.has(from) || !seenIds.has(to)) return;
              const relation = normalizeRelation(row.relation);
              const candidateEdge: KnowledgeGraphEdge = {
                id: typeof row.id === 'string' && row.id.trim() ? row.id.trim().slice(0, 48) : `e_${idx + 1}`,
                from,
                to,
                relation,
                ...(typeof row.label === 'string' && row.label.trim() ? { label: row.label.trim().slice(0, 60) } : {}),
                provenance: 'ai_inferred',
              };
              // Guard prerequisite DAG legality during draft construction
              if (relation === 'prerequisite') {
                const check = validatePrerequisiteDag(nodes, [...edges, candidateEdge]);
                if (!check.valid) {
                  edges.push({ ...candidateEdge, relation: 'related' });
                  return;
                }
              }
              edges.push(candidateEdge);
            });
          }
        }
      } catch {
        // Fall back deterministically below if AI call fails or returns non-JSON
      }
    }

    // Fallback: project live LearningTopic objectives + prerequisites if nodes still empty
    if (nodes.length === 0 && input.topicId && this.learningPathStore) {
      const topic = this.learningPathStore.listTopics().find(t => t.id === input.topicId);
      if (topic) {
        const objectives = topic.modules.flatMap(m => m.objectives);
        objectives.forEach((obj, idx) => {
          nodes.push({
            id: obj.id,
            kind: 'knowledge_point',
            label: obj.title,
            summary: obj.description,
            x: 110 + (idx % 4) * 180,
            y: 80 + Math.floor(idx / 4) * 120,
            kpId: obj.id,
            topicId: topic.id,
            provenance: 'verified_source',
            createdAt: now,
            updatedAt: now,
          });
        });
        const nodeIds = new Set(nodes.map(n => n.id));
        let edgeIdx = 1;
        for (const obj of objectives) {
          for (const prereq of obj.prerequisiteIds) {
            if (nodeIds.has(prereq)) {
              edges.push({
                id: `e_prereq_${edgeIdx++}`,
                from: prereq,
                to: obj.id,
                relation: 'prerequisite',
                provenance: 'verified_source',
              });
            }
          }
        }
      }
    }

    // Secondary fallback from source titles if no AI and no topic
    if (nodes.length === 0) {
      input.sources.forEach((src, idx) => {
        nodes.push({
          id: `mat_${idx + 1}`,
          kind: 'material',
          label: src.title,
          summary: (src.content ?? '').slice(0, 260),
          x: 120 + (idx % 3) * 200,
          y: 90 + Math.floor(idx / 3) * 120,
          ...(src.path ? { sourcePath: src.path } : {}),
          ...(src.evidenceRef ? { evidenceRefs: [src.evidenceRef] } : {}),
          provenance: src.evidenceRef ? 'verified_source' : 'user_authored',
          createdAt: now,
          updatedAt: now,
        });
      });
    }

    const doc: KnowledgeGraphDocument = {
      id: `kg_${crypto.randomUUID().slice(0, 12)}`,
      title: input.title.trim().slice(0, 140) || 'Knowledge Graph',
      mode: input.mode,
      revision: 1,
      profileId: input.profileId,
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
      ...(input.topicId ? { topicId: input.topicId } : {}),
      authority: 'super_tutor',
      nodes,
      edges,
      createdAt: now,
      updatedAt: now,
    };

    const draft: KnowledgeGraphDraft = {
      draftId: `draft_${crypto.randomUUID().slice(0, 10)}`,
      graph: doc,
      duplicates: detectDuplicateNodes(doc.nodes),
      dagValidation: validatePrerequisiteDag(doc.nodes, doc.edges),
      aiGenerated,
    };
    this.drafts.set(draft.draftId, draft);
    return draft;
  }

  async commitGraphDraft(draftId: string, editedGraph?: KnowledgeGraphDocument): Promise<KnowledgeGraphDocument> {
    await this.load();
    const draft = this.drafts.get(draftId);
    const doc = editedGraph ?? draft?.graph;
    if (!doc) throw new Error(`Knowledge graph draft not found: ${draftId}`);
    const dag = validatePrerequisiteDag(doc.nodes, doc.edges);
    if (!dag.valid) {
      throw new Error(`Cannot commit graph with prerequisite cycle: ${(dag.cyclePath ?? []).join(' -> ')}`);
    }
    this.graphs.set(doc.id, doc);
    this.drafts.delete(draftId);
    await this.persist();
    return doc;
  }

  /**
   * Slice 5.4 — Collaborative AI Mind Map / Graph proposal (in-place patch, never overwrites user-edited nodes).
   */
  async proposeAiCollaboration(
    input: AiGraphCollaborationInput,
    signal?: AbortSignal,
  ): Promise<AiGraphCollaborationProposal> {
    await this.load();
    const doc = this.graphs.get(input.graphId);
    if (!doc) throw new Error(`Knowledge graph not found: ${input.graphId}`);

    const targetNode = input.targetNodeId ? doc.nodes.find(n => n.id === input.targetNodeId) : undefined;
    const targetEdge = input.targetEdgeId ? doc.edges.find(e => e.id === input.targetEdgeId) : undefined;

    if (input.action === 'explain_relation') {
      const edge = targetEdge ?? doc.edges[0];
      const fromNode = edge ? doc.nodes.find(n => n.id === edge.from) : targetNode;
      const toNode = edge ? doc.nodes.find(n => n.id === edge.to) : undefined;
      if (this.modelExecutor && fromNode) {
        const explanation = await this.modelExecutor({
          systemPrompt: 'Explain the pedagogical relationship between two knowledge graph nodes concisely.',
          userPrompt: edge && toNode
            ? `Explain why "${fromNode.label}" has relation "${edge.relation}" to "${toNode.label}". Context: ${fromNode.summary} / ${toNode.summary}`
            : `Explain the role of concept "${fromNode.label}" in "${doc.title}". Summary: ${fromNode.summary}`,
          signal,
        });
        return { action: 'explain_relation', explanation: explanation.trim() };
      }
      return {
        action: 'explain_relation',
        explanation: edge && fromNode && toNode
          ? `"${fromNode.label}" connects to "${toNode.label}" via "${edge.relation}".`
          : 'Select an edge or node to explain its relationship.',
      };
    }

    const operations: KnowledgeGraphOperation[] = [];
    const anchorX = targetNode?.x ?? 160;
    const anchorY = targetNode?.y ?? 120;

    if (this.modelExecutor) {
      const systemPrompt = [
        `You are collaboratively extending an existing ${doc.mode} without modifying user-edited nodes.`,
        `Action: ${input.action}.`,
        'Return ONLY valid JSON: { "newNodes": [{ "id": "...", "kind": "concept|knowledge_point|term", "label": "...", "summary": "..." }], "newEdges": [{ "from": "...", "to": "...", "relation": "contains|prerequisite|causes|contrasts|applies|related", "label": "..." }] }.',
        'Generate 2 to 4 concise child/missing nodes.',
      ].join('\n');
      const userPrompt = [
        `Graph title: ${doc.title}`,
        `Existing nodes: ${doc.nodes.map(n => `${n.id}:${n.label}`).join(', ')}`,
        targetNode ? `Target node: ${targetNode.id} (${targetNode.label}) — ${targetNode.summary}` : '',
        input.instructions ? `User instruction: ${input.instructions}` : '',
      ].filter(Boolean).join('\n');

      try {
        const raw = await this.modelExecutor({ systemPrompt, userPrompt, signal });
        const parsed = extractJsonObject(raw);
        const existingIds = new Set(doc.nodes.map(n => n.id));
        const addedIds: string[] = [];

        if (parsed && Array.isArray(parsed.newNodes)) {
          (parsed.newNodes as unknown[]).slice(0, 5).forEach((entry, idx) => {
            if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return;
            const row = entry as Record<string, unknown>;
            const rawId = typeof row.id === 'string' && row.id.trim() ? row.id.trim().slice(0, 40) : `ai_${crypto.randomUUID().slice(0, 8)}`;
            const id = existingIds.has(rawId) ? `${rawId}_${idx + 1}` : rawId;
            existingIds.add(id);
            addedIds.push(id);
            operations.push({
              type: 'add_node',
              node: {
                id,
                kind: normalizeKind(row.kind),
                label: typeof row.label === 'string' && row.label.trim() ? row.label.trim().slice(0, 140) : id,
                summary: typeof row.summary === 'string' ? row.summary.trim().slice(0, 1200) : '',
                x: anchorX + 190,
                y: anchorY + (idx - 1) * 95,
                ...(doc.topicId ? { topicId: doc.topicId } : {}),
                provenance: 'ai_inferred',
              },
            });
          });
        }

        if (parsed && Array.isArray(parsed.newEdges)) {
          (parsed.newEdges as unknown[]).forEach((entry, idx) => {
            if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return;
            const row = entry as Record<string, unknown>;
            const from = typeof row.from === 'string' ? row.from.trim() : '';
            const to = typeof row.to === 'string' ? row.to.trim() : '';
            if (!from || !to || from === to || !existingIds.has(from) || !existingIds.has(to)) return;
            operations.push({
              type: 'add_edge',
              edge: {
                id: `e_ai_${crypto.randomUUID().slice(0, 8)}_${idx}`,
                from,
                to,
                relation: normalizeRelation(row.relation),
                ...(typeof row.label === 'string' && row.label.trim() ? { label: row.label.trim().slice(0, 60) } : {}),
                provenance: 'ai_inferred',
              },
            });
          });
        }

        // Ensure targetNode connects to newly expanded nodes if AI omitted explicit edges
        if (targetNode && addedIds.length > 0 && !operations.some(op => op.type === 'add_edge')) {
          addedIds.forEach((childId, idx) => {
            operations.push({
              type: 'add_edge',
              edge: {
                id: `e_exp_${crypto.randomUUID().slice(0, 8)}_${idx}`,
                from: targetNode.id,
                to: childId,
                relation: 'contains',
                provenance: 'ai_inferred',
              },
            });
          });
        }
      } catch {
        // Fallback handled below
      }
    }

    if (operations.length === 0 && targetNode) {
      const subId = `ai_${crypto.randomUUID().slice(0, 8)}`;
      operations.push(
        {
          type: 'add_node',
          node: {
            id: subId,
            kind: 'concept',
            label: `${targetNode.label} — Sub-concept`,
            summary: `AI-suggested branch under ${targetNode.label}.`,
            x: anchorX + 190,
            y: anchorY,
            provenance: 'ai_inferred',
          },
        },
        {
          type: 'add_edge',
          edge: {
            id: `e_${crypto.randomUUID().slice(0, 8)}`,
            from: targetNode.id,
            to: subId,
            relation: 'contains',
            provenance: 'ai_inferred',
          },
        },
      );
    }

    return {
      action: input.action,
      patch: {
        expectedRevision: doc.revision,
        operations,
        summary: `AI ${input.action} (${operations.filter(o => o.type === 'add_node').length} nodes, ${operations.filter(o => o.type === 'add_edge').length} edges)`,
      },
      duplicateCandidates: detectDuplicateNodes(doc.nodes),
    };
  }

  /**
   * Slice 5.5 — Read-only live Mastery overlay from MasteryEngine (never creates a second mastery system).
   */
  getMasteryOverlay(graphId: string): ReadonlyMap<string, NodeMasteryOverlay> {
    const out = new Map<string, NodeMasteryOverlay>();
    const doc = this.graphs.get(graphId);
    if (!doc || !this.learningEngine) return out;

    const topicIds = new Set<string>();
    if (doc.topicId) topicIds.add(doc.topicId);
    for (const node of doc.nodes) {
      if (node.topicId) topicIds.add(node.topicId);
    }

    for (const topicId of topicIds) {
      const evals = this.learningEngine.evaluateTopicMastery(topicId);
      const evalByKp = new Map(evals.map(e => [e.kpId, e]));
      for (const node of doc.nodes) {
        const kpId = node.kpId ?? node.id;
        const row = evalByKp.get(kpId);
        if (row) {
          out.set(node.id, {
            kpId: row.kpId,
            score: row.score,
            mastered: row.mastered,
            status: row.status,
            eligibleAttempts: row.eligibleAttempts,
          });
        }
      }
    }
    return out;
  }

  getNodeLearningDetail(graphId: string, nodeId: string): NodeLearningDetail | null {
    const doc = this.graphs.get(graphId);
    if (!doc) return null;
    const node = doc.nodes.find(n => n.id === nodeId);
    if (!node) return null;
    const overlay = this.getMasteryOverlay(graphId);
    return {
      node,
      mastery: overlay.get(node.id) ?? null,
      prerequisites: tracePrerequisiteAncestors(doc, node.id),
      incomingEdges: doc.edges.filter(e => e.to === node.id),
      outgoingEdges: doc.edges.filter(e => e.from === node.id),
    };
  }
}
