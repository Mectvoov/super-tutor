import { describe, expect, it } from 'vitest';

import { createTutorRuntimeComposition } from '@/composition/TutorRuntimeComposition';
import {
  applyGraphPatch,
  detectDuplicateNodes,
  getHiddenDescendantIds,
  KnowledgeGraphConflictError,
  type KnowledgeGraphDocument,
  PrerequisiteCycleError,
  toEcosystemOperations,
  tracePrerequisiteAncestors,
  validatePrerequisiteDag,
} from '@/core/knowledge/KnowledgeGraphModels';
import type { VaultFileAdapter } from '@/core/storage/VaultFileAdapter';

type CompOptions = Parameters<typeof createTutorRuntimeComposition>[0];

function createMemoryAdapter(): VaultFileAdapter {
  const files = new Map<string, string>();
  return {
    exists: async (p: string) => files.has(p),
    read: async (p: string) => {
      const val = files.get(p);
      if (val === undefined) throw new Error(`Not found: ${p}`);
      return val;
    },
    write: async (p: string, content: string) => { files.set(p, content); },
    remove: async (p: string) => { files.delete(p); },
    mkdir: async () => {},
    list: async (dir: string) => ({ files: [...files.keys()].filter(k => k.startsWith(dir)), folders: [] }),
  } as unknown as VaultFileAdapter;
}

function sampleDoc(): KnowledgeGraphDocument {
  const now = '2026-12-13T00:00:00.000Z';
  return {
    id: 'kg-1',
    title: 'Calculus Graph',
    mode: 'knowledge_graph',
    revision: 1,
    profileId: 'default',
    authority: 'super_tutor',
    nodes: [
      { id: 'n1', kind: 'concept', label: 'Limits', summary: 'Approach value', x: 100, y: 100, provenance: 'user_authored', userEdited: true, createdAt: now, updatedAt: now },
      { id: 'n2', kind: 'knowledge_point', label: 'Derivatives', summary: 'Rate of change', x: 300, y: 100, kpId: 'kp-1', provenance: 'ai_inferred', createdAt: now, updatedAt: now },
      { id: 'n3', kind: 'term', label: 'Chain Rule', summary: 'Composite derivative', x: 500, y: 100, provenance: 'ai_inferred', createdAt: now, updatedAt: now },
    ],
    edges: [
      { id: 'e1', from: 'n1', to: 'n2', relation: 'prerequisite', provenance: 'user_authored' },
      { id: 'e2', from: 'n2', to: 'n3', relation: 'prerequisite', provenance: 'ai_inferred' },
    ],
    createdAt: now,
    updatedAt: now,
  };
}

describe('Slice 5 — Knowledge Graph Engine & Collaborative Mind Maps', () => {
  it('enforces DAG acyclicity on prerequisite edges while allowing cycles on general knowledge relations', () => {
    const doc = sampleDoc();
    // Adding a general cyclic edge (n3 -> n1 'related' or 'causes') is ALLOWED
    const withGeneralCycle = applyGraphPatch(doc, {
      expectedRevision: 1,
      operations: [{ type: 'add_edge', edge: { id: 'e-rel', from: 'n3', to: 'n1', relation: 'causes', provenance: 'user_authored' } }],
    }, 'user');
    expect(withGeneralCycle.edges).toHaveLength(3);
    expect(validatePrerequisiteDag(withGeneralCycle.nodes, withGeneralCycle.edges).valid).toBe(true);

    // Adding a prerequisite cycle (n3 -> n1 'prerequisite') MUST throw PrerequisiteCycleError
    expect(() => applyGraphPatch(withGeneralCycle, {
      expectedRevision: 2,
      operations: [{ type: 'add_edge', edge: { id: 'e-bad', from: 'n3', to: 'n1', relation: 'prerequisite', provenance: 'user_authored' } }],
    }, 'user')).toThrow(PrerequisiteCycleError);
  });

  it('enforces optimistic revision conflicts and preserves user-edited nodes during AI collaboration', () => {
    const doc = sampleDoc();
    expect(() => applyGraphPatch(doc, {
      expectedRevision: 99,
      operations: [],
    }, 'ai')).toThrow(KnowledgeGraphConflictError);

    // AI attempts to overwrite user-edited node n1 and delete n1, while adding a new node n4
    const patched = applyGraphPatch(doc, {
      expectedRevision: 1,
      operations: [
        { type: 'update_node', id: 'n1', label: 'AI Overwrite Attempt', summary: 'Should be ignored' },
        { type: 'delete_node', id: 'n1' },
        { type: 'add_node', node: { id: 'n4', kind: 'concept', label: 'Product Rule', summary: 'fg\'+f\'g', x: 500, y: 220, provenance: 'verified_source' } },
      ],
    }, 'ai');

    const n1 = patched.nodes.find(n => n.id === 'n1');
    expect(n1?.label).toBe('Limits');
    expect(n1?.summary).toBe('Approach value');
    // AI-added node without evidenceRefs is forced to ai_inferred (never verified_source!)
    const n4 = patched.nodes.find(n => n.id === 'n4');
    expect(n4?.provenance).toBe('ai_inferred');
  });

  it('detects and merges duplicate concepts, traces prerequisite ancestors, collapses branches, and projects Canvas/Excalidraw ops', () => {
    const base = sampleDoc();
    const withDup = applyGraphPatch(base, {
      expectedRevision: 1,
      operations: [
        { type: 'add_node', node: { id: 'n-dup', kind: 'concept', label: '  limits! ', summary: 'Extra note', x: 120, y: 200, sourcePath: 'notes/limits.md', provenance: 'ai_inferred' } },
        { type: 'add_edge', edge: { id: 'e-dup', from: 'n-dup', to: 'n3', relation: 'applies', provenance: 'ai_inferred' } },
      ],
    }, 'user');

    const dups = detectDuplicateNodes(withDup.nodes);
    expect(dups).toHaveLength(1);
    expect(dups[0]).toEqual({ primaryId: 'n1', duplicateId: 'n-dup', normalizedLabel: 'limits' });

    const merged = applyGraphPatch(withDup, {
      expectedRevision: 2,
      operations: [{ type: 'merge_nodes', primaryId: 'n1', duplicateId: 'n-dup' }],
    }, 'user');
    expect(merged.nodes.find(n => n.id === 'n-dup')).toBeUndefined();
    expect(merged.nodes.find(n => n.id === 'n1')?.sourcePath).toBe('notes/limits.md');
    expect(merged.edges.some(e => e.from === 'n1' && e.to === 'n3' && e.relation === 'applies')).toBe(true);

    const ancestors = tracePrerequisiteAncestors(merged, 'n3');
    expect(ancestors.map(a => a.id)).toEqual(['n2', 'n1']);

    const collapsed = applyGraphPatch(merged, {
      expectedRevision: 3,
      operations: [{ type: 'toggle_collapse', id: 'n1', collapsed: true }],
    }, 'user');
    expect([...getHiddenDescendantIds(collapsed)]).toEqual(['n2', 'n3']);

    const canvasOps = toEcosystemOperations(merged, 'canvas');
    expect(canvasOps.some(op => op.action === 'add' && op.id === 'n1' && op.file === 'notes/limits.md')).toBe(true);
    const excalOps = toEcosystemOperations(merged, 'excalidraw');
    expect(excalOps.some(op => op.action === 'add' && op.id === 'n3' && op.shape === 'ellipse')).toBe(true);
  });

  it('integrates KnowledgeGraphService with TutorRuntimeComposition: AI draft approval, collaborative expand, undo/redo, live MasteryEngine overlay, and persistence', async () => {
    const adapter = createMemoryAdapter();
    const comp = await createTutorRuntimeComposition({
      storage: { getAdapter: () => adapter },
      providerHost: { getSettings: () => ({}), getVaultPath: () => '/tmp/vault' } as unknown as CompOptions['providerHost'],
      tutorModelExecutor: async ({ systemPrompt }) => {
        if (systemPrompt.includes('knowledge-graph')) {
          return JSON.stringify({
            nodes: [
              { id: 'c1', kind: 'concept', label: 'Scope Management', summary: 'Define project boundaries', sourcePath: 'pm.md' },
              { id: 'c2', kind: 'knowledge_point', label: 'Change Control', summary: 'Evaluate impact before approval', sourcePath: 'pm.md' },
            ],
            edges: [
              { id: 'e1', from: 'c1', to: 'c2', relation: 'prerequisite' },
            ],
          });
        }
        if (systemPrompt.includes('collaboratively extending')) {
          return JSON.stringify({
            newNodes: [{ id: 'c3', kind: 'term', label: 'CCB', summary: 'Change Control Board' }],
            newEdges: [{ from: 'c2', to: 'c3', relation: 'contains' }],
          });
        }
        return JSON.stringify({
          modules: [{
            id: 'm1',
            title: 'PM',
            order: 1,
            objectives: [{ id: 'c2', title: 'Change Control', description: 'Evaluate changes', knowledgeType: 'CONCEPT', prerequisites: [], sourceIds: [] }],
          }],
        });
      },
    });

    const kg = comp.knowledgeGraph;
    const lm = comp.services.learningManagement!;
    const currDraft = await lm.createCurriculumDraft({
      goal: { id: 'pm-topic', title: 'PM', description: 'Project management', teachingStrategy: 'teach_first' },
      sources: [],
    });
    const topic = await lm.commitCurriculumDraft(currDraft.draftId, currDraft.stateDigest);

    // 1. AI Draft generation -> requires approval before persisting
    const draft = await kg.generateGraphDraft({
      title: 'PM Graph',
      mode: 'knowledge_graph',
      profileId: 'default',
      topicId: topic.id,
      sources: [{ title: 'PM Note', path: 'pm.md', content: 'Scope and change control' }],
    });
    expect(draft.aiGenerated).toBe(true);
    expect(draft.graph.nodes.every(n => n.provenance === 'ai_inferred')).toBe(true);
    expect(kg.listGraphs()).toHaveLength(0);

    // 2. Approve & save
    const saved = await kg.commitGraphDraft(draft.draftId);
    expect(kg.listGraphs()).toHaveLength(1);

    // 3. User edits c1 -> binds c2 to topic KP -> AI expands branch -> c1 user edit preserved!
    const topicKpId = topic.modules[0].objectives[0].id;
    const edited = await kg.applyPatch(saved.id, {
      expectedRevision: saved.revision,
      operations: [
        { type: 'update_node', id: 'c1', label: 'My Custom Scope' },
        { type: 'update_node', id: 'c2', kpId: topicKpId },
      ],
    }, 'user');
    const proposal = await kg.proposeAiCollaboration({ graphId: edited.id, action: 'expand_branch', targetNodeId: 'c2' });
    expect(proposal.patch).toBeDefined();
    const expanded = await kg.applyPatch(edited.id, proposal.patch!, 'ai');
    expect(expanded.nodes.find(n => n.id === 'c1')?.label).toBe('My Custom Scope');
    expect(expanded.nodes.some(n => n.label === 'CCB')).toBe(true);

    // 4. Undo / Redo
    expect(kg.canUndo(expanded.id)).toBe(true);
    const undone = await kg.undo(expanded.id);
    expect(undone?.nodes.some(n => n.label === 'CCB')).toBe(false);
    const redone = await kg.redo(expanded.id);
    expect(redone?.nodes.some(n => n.label === 'CCB')).toBe(true);

    // 5. Mastery overlay reads live MasteryEngine and browsing/editing NEVER mutates mastery!
    const overlay = kg.getMasteryOverlay(expanded.id);
    expect(overlay.get('c2')?.mastered).toBe(false);
    expect(lm.evaluateTopicMastery(topic.id)[0].eligibleAttempts).toBe(0);

    // 6. Restart recovery via reload()
    await kg.reload();
    expect(kg.getGraph(expanded.id)?.nodes.some(n => n.label === 'CCB')).toBe(true);
  });
});
