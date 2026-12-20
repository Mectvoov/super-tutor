import { type App, Notice } from 'obsidian';

import type { EvidenceRef } from '@/core/knowledge/EvidenceRef';
import {
  type AiGraphCollaborationAction,
  type AiGraphCollaborationProposal,
  detectDuplicateNodes,
  getHiddenDescendantIds,
  KNOWLEDGE_NODE_KINDS,
  KNOWLEDGE_RELATION_TYPES,
  type KnowledgeGraphDocument,
  type KnowledgeGraphDraft,
  type KnowledgeGraphMode,
  type KnowledgeGraphNode,
  type KnowledgeNodeKind,
  type KnowledgeRelationType,
  tracePrerequisiteAncestors,
} from '@/core/knowledge/KnowledgeGraphModels';
import type { TutorRuntimeServices } from '@/features/chat/ChatFeatureHost';

import {
  applyCanvasSyncPreview,
  applyExcalidrawSyncPreview,
  type EcosystemSyncPreview,
  exportOrPreviewCanvas,
  exportOrPreviewExcalidraw,
  openLinkedGraphFile,
} from './KnowledgeGraphEcosystem';
import { renderMultiSourceGenerator } from './KnowledgeGraphGenerator';
import type { StudyContext } from './StudyContext';
import { mountQuiz } from './SurfaceQuiz';

const SVG_NS = 'http://www.w3.org/2000/svg';

export type NodeDetailTab = 'understand' | 'practice' | 'diagnose' | 'manage';

export interface KnowledgeGraphViewState {
  activeGraphId: string | null;
  selectedNodeId: string | null;
  zoom: number;
  panX: number;
  panY: number;
  searchQuery: string;
  relationFilter: KnowledgeRelationType | 'all';
  focusPrereqIds: string[];
  detailTab: NodeDetailTab;
}

export interface KnowledgeGraphPanelOptions {
  readonly onClose?: () => void;
  readonly onSelection?: (graphId?: string, nodeId?: string) => void;
  readonly onViewStateChange?: (state: KnowledgeGraphViewState) => void;
  readonly initialViewState?: Partial<KnowledgeGraphViewState>;
  readonly activeTopicId?: string;
  readonly sessionId?: string | null;
  readonly embedded?: boolean;
  readonly isExpanded?: boolean;
  readonly onToggleExpand?: () => void;
  readonly onPopOut?: (state: KnowledgeGraphViewState) => void;
  readonly returnChapterLabel?: string;
  readonly onReturnToChapter?: () => void;
  readonly onOpenBookChapter?: (bookId: string, pageIndex?: number) => void;
  readonly onSendToTutor?: (prompt: string) => Promise<void> | void;
  readonly onOpenLearningDashboard?: () => void;
  readonly study?: StudyContext;
  readonly getConversationExcerpt?: () => Promise<string> | string;
}

export class KnowledgeGraphPanel {
  private activeGraphId: string | null = null;
  private selectedNodeId: string | null = null;
  private searchQuery = '';
  private relationFilter: KnowledgeRelationType | 'all' = 'all';
  private focusPrereqIds = new Set<string>();
  private zoom = 1;
  private panX = 0;
  private panY = 0;
  private detailTab: NodeDetailTab = 'understand';
  private showGenerator = false;
  private pendingDraft: KnowledgeGraphDraft | null = null;
  private pendingProposal: AiGraphCollaborationProposal | null = null;
  private pendingSync: EcosystemSyncPreview | null = null;
  private confirmDeleteNodeId: string | null = null;
  private statusMessage = '';
  private busy = false;
  private abortController = new AbortController();
  private quizCleanup?: () => void;
  private gesture?: AbortController;
  private unsubscribe?: () => void;
  private profile = '';
  private lastSelection = '';
  private lastActiveNodeKey = '';
  private renderEpoch = 0;

  constructor(
    private readonly app: App,
    private readonly services: TutorRuntimeServices,
    private readonly contentEl: HTMLElement,
    private options: KnowledgeGraphPanelOptions = {},
  ) {
    this.applyInitialViewState(options.initialViewState);
  }

  private applyInitialViewState(state?: Partial<KnowledgeGraphViewState>): void {
    if (!state) return;
    if (state.activeGraphId !== undefined) this.activeGraphId = state.activeGraphId;
    if (state.selectedNodeId !== undefined) this.selectedNodeId = state.selectedNodeId;
    if (typeof state.zoom === 'number' && Number.isFinite(state.zoom)) this.zoom = Math.max(0.4, Math.min(2.5, state.zoom));
    if (typeof state.panX === 'number' && Number.isFinite(state.panX)) this.panX = state.panX;
    if (typeof state.panY === 'number' && Number.isFinite(state.panY)) this.panY = state.panY;
    if (typeof state.searchQuery === 'string') this.searchQuery = state.searchQuery;
    if (state.relationFilter) this.relationFilter = state.relationFilter;
    if (Array.isArray(state.focusPrereqIds)) this.focusPrereqIds = new Set(state.focusPrereqIds);
    if (state.detailTab) this.detailTab = state.detailTab;
  }

  getViewState(): KnowledgeGraphViewState {
    return {
      activeGraphId: this.activeGraphId,
      selectedNodeId: this.selectedNodeId,
      zoom: this.zoom,
      panX: this.panX,
      panY: this.panY,
      searchQuery: this.searchQuery,
      relationFilter: this.relationFilter,
      focusPrereqIds: [...this.focusPrereqIds],
      detailTab: this.detailTab,
    };
  }

  private emitViewState(): void {
    this.options.onViewStateChange?.(this.getViewState());
  }

  mount(): void {
    if (this.unsubscribe) return;
    if (!this.services.knowledgeGraph) {
      this.contentEl.createEl('p', { text: 'Knowledge graph service is not initialized.' });
      return;
    }
    this.abortController = new AbortController();
    this.profile = this.getProfileId();
    this.unsubscribe = this.services.knowledgeGraph.subscribe(() => this.refresh());
    this.contentEl.addEventListener('keydown', this.handleShortcut);
    this.render();
  }

  setContext(options: KnowledgeGraphPanelOptions): void {
    this.dispose();
    this.options = options;
    this.applyInitialViewState(options.initialViewState);
    this.mount();
  }

  focusGraph(graphId?: string, nodeId?: string): void {
    const doc = graphId ? this.services.knowledgeGraph?.getGraph(graphId) : undefined;
    if (doc && doc.profileId === this.getProfileId()) {
      const sameGraph = this.activeGraphId === doc.id;
      this.activeGraphId = doc.id;
      this.selectedNodeId = nodeId ?? (sameGraph ? this.selectedNodeId : null);
      if (!sameGraph) this.focusPrereqIds.clear();
      this.pendingProposal = null;
      this.pendingSync = null;
      this.confirmDeleteNodeId = null;
    }
    this.refresh();
  }

  refresh(): void {
    if (this.profile !== this.getProfileId()) {
      this.setContext({ ...this.options, activeTopicId: undefined, sessionId: undefined, initialViewState: undefined });
      return;
    }
    if (this.showGenerator) return;
    this.render();
  }

  updateChrome(patch: Partial<Pick<KnowledgeGraphPanelOptions, 'isExpanded' | 'returnChapterLabel'>>): void {
    this.options = { ...this.options, ...patch };
    if (!this.abortController.signal.aborted && this.unsubscribe) this.render();
  }

  dispose(): void {
    this.quizCleanup?.();
    this.quizCleanup = undefined;
    this.contentEl.removeEventListener('keydown', this.handleShortcut);
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.gesture?.abort();
    this.abortController.abort();
    this.activeGraphId = this.selectedNodeId = null;
    this.pendingDraft = this.pendingProposal = null;
    this.pendingSync = null;
    this.confirmDeleteNodeId = null;
    this.showGenerator = false;
    this.busy = false;
    this.lastSelection = this.lastActiveNodeKey = this.searchQuery = this.statusMessage = '';
    this.relationFilter = 'all';
    this.detailTab = 'understand';
    this.focusPrereqIds.clear();
    this.zoom = 1;
    this.panX = this.panY = 0;
    this.contentEl.empty();
  }

  private readonly handleShortcut = (event: KeyboardEvent): void => {
    const tag = (event.target as HTMLElement | null)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z') {
      event.preventDefault();
      if (event.shiftKey) void this.runRedo();
      else void this.runUndo();
    }
  };

  private publishSelection(): void {
    const key = JSON.stringify([this.activeGraphId, this.selectedNodeId]);
    if (key === this.lastSelection) return;
    this.lastSelection = key;
    this.options.onSelection?.(this.activeGraphId ?? undefined, this.selectedNodeId ?? undefined);
    this.emitViewState();
  }

  private getProfileId(): string {
    return this.services.platformManagement?.getActiveProfile().id ?? 'default';
  }

  private setStatus(msg: string): void {
    this.statusMessage = msg;
    if (this.abortController.signal.aborted) return;
    const statusEl = this.contentEl.querySelector('.st-kg-status');
    if (statusEl) statusEl.setText(msg);
  }

  private getActiveDoc(): KnowledgeGraphDocument | undefined {
    const kg = this.services.knowledgeGraph;
    return kg && this.activeGraphId ? kg.getGraph(this.activeGraphId) : undefined;
  }

  private render(): void {
    if (this.abortController.signal.aborted || this.profile !== this.getProfileId()) return;
    this.renderEpoch += 1;
    this.quizCleanup?.();
    this.quizCleanup = undefined;

    const { contentEl } = this;
    contentEl.empty();
    const kg = this.services.knowledgeGraph;
    if (!kg) return;

    const profileId = this.getProfileId();
    const graphs = kg.listGraphs({ profileId });
    if (!graphs.some(g => g.id === this.activeGraphId)) {
      this.activeGraphId = graphs.find(g => this.options.activeTopicId && g.topicId === this.options.activeTopicId)?.id ?? graphs[0]?.id ?? null;
      this.selectedNodeId = null;
      this.pendingProposal = null;
      this.pendingSync = null;
    }
    const doc = this.getActiveDoc();
    if (!doc?.nodes.some(n => n.id === this.selectedNodeId)) this.selectedNodeId = null;

    // Reset quiz/delete confirm only when selected node changes
    const nodeKey = `${this.activeGraphId ?? ''}:${this.selectedNodeId ?? ''}`;
    if (nodeKey !== this.lastActiveNodeKey) {
      this.lastActiveNodeKey = nodeKey;
      this.confirmDeleteNodeId = null;
    }
    this.publishSelection();

    const addBtn = (host: HTMLElement, text: string, fn: () => void, disabled = false, cls = '') => {
      const b = host.createEl('button', { text, ...(cls ? { cls } : {}), attr: { type: 'button' } });
      b.disabled = disabled;
      b.onclick = fn;
      return b;
    };

    // Return-to-chapter banner when opened from an Interactive Book concept_graph
    if (this.options.returnChapterLabel && this.options.onReturnToChapter) {
      const retBar = contentEl.createDiv({ cls: 'st-kg-return-bar' });
      addBtn(retBar, `← Back to ${this.options.returnChapterLabel}`, () => this.options.onReturnToChapter?.());
    }

    // Top bar: graph selector + create + multi-source AI generate + window controls
    const topBar = contentEl.createDiv({ cls: 'st-kg-toolbar' });
    const select = topBar.createEl('select', { attr: { 'aria-label': 'Select knowledge graph' } });
    if (graphs.length === 0) {
      select.createEl('option', { text: 'No graphs yet — create or generate one', value: '' });
    } else {
      for (const g of graphs) {
        const opt = select.createEl('option', {
          text: `${g.title} (${g.mode === 'mind_map' ? 'Mind Map' : 'Graph'} · v${g.revision})`,
          value: g.id,
        });
        if (g.id === this.activeGraphId) opt.selected = true;
      }
    }
    select.onchange = () => {
      this.activeGraphId = select.value || null;
      this.selectedNodeId = null;
      this.focusPrereqIds.clear();
      this.pendingProposal = null;
      this.pendingSync = null;
      this.render();
    };

    addBtn(topBar, 'New Graph', () => { void this.createBlankGraph('knowledge_graph'); });
    addBtn(topBar, 'New Mind Map', () => { void this.createBlankGraph('mind_map'); });
    addBtn(topBar, this.showGenerator ? 'Hide Generator' : 'AI Multi-Source Generate', () => {
      this.showGenerator = !this.showGenerator;
      this.render();
    }, false, 'mod-cta');
    if (doc) {
      addBtn(topBar, 'Undo', () => { void this.runUndo(); }, !kg.canUndo(doc.id));
      addBtn(topBar, 'Redo', () => { void this.runRedo(); }, !kg.canRedo(doc.id));
    }
    if (this.options.onToggleExpand) {
      addBtn(topBar, this.options.isExpanded ? 'Restore Split' : 'Expand', () => this.options.onToggleExpand?.());
    }
    if (this.options.embedded && this.options.onPopOut) {
      addBtn(topBar, 'Open Window', () => this.options.onPopOut?.(this.getViewState()));
    }

    contentEl.createDiv({ cls: 'st-kg-status', attr: { role: 'status', 'aria-live': 'polite' }, text: this.statusMessage });

    // Multi-Source AI Graph Generator (Slice 5.7.2)
    if (this.showGenerator) {
      const genHost = contentEl.createDiv();
      renderMultiSourceGenerator(genHost, {
        app: this.app,
        services: this.services,
        profileId,
        sessionId: this.options.sessionId,
        activeTopicId: this.options.activeTopicId ?? doc?.topicId,
        study: this.options.study,
        getConversationExcerpt: this.options.getConversationExcerpt,
        onDraftReady: draft => {
          if (this.abortController.signal.aborted || this.getProfileId() !== this.profile) return;
          this.pendingDraft = draft;
          this.showGenerator = false;
          this.render();
        },
        onStatus: msg => this.setStatus(msg),
        onClose: () => { this.showGenerator = false; this.render(); },
      });
    }

    // Pending AI Draft Preview Banner (Slice 5.7.2 — provenance, source verification, explicit fallback)
    if (this.pendingDraft) {
      this.renderDraftBanner(contentEl, kg, this.pendingDraft, addBtn);
    }

    // Pending AI Collaborative Proposal Banner (Slice 5.7.4 — detailed Diff Preview + protected user edits)
    if (this.pendingProposal && doc) {
      this.renderProposalBanner(contentEl, kg, doc, this.pendingProposal, addBtn);
    }

    // Pending Ecosystem Sync Preview Banner (Slice 5.7.5 — conflict check + approved incremental patch)
    if (this.pendingSync && doc) {
      this.renderSyncBanner(contentEl, kg, doc, this.pendingSync, addBtn);
    }

    if (!doc) {
      contentEl.createEl('p', {
        text: 'Create a knowledge graph or mind map, or generate one from notes, documents, books, folders, retrieval queries, learning paths, or conversation.',
      });
      return;
    }

    // Authority & Ecosystem bar (Slice 5.7.5)
    const ecoBar = contentEl.createDiv({ cls: 'st-kg-toolbar st-kg-eco-bar' });
    ecoBar.createEl('small', {
      cls: 'st-kg-authority',
      text: `Authority: ${doc.authority}${doc.linkedFilePath ? ` · Linked: ${doc.linkedFilePath}` : ''}${doc.linkedFileRevision ? ` (${doc.linkedFileRevision.slice(0, 8)})` : ''}`,
    });
    if (doc.linkedFilePath) {
      addBtn(ecoBar, 'Open Linked', () => { void openLinkedGraphFile(this.app, doc); });
    }
    addBtn(ecoBar, doc.linkedFilePath?.endsWith('.canvas') ? 'Sync Canvas' : 'Export Canvas', () => {
      void this.handleCanvasAction(doc);
    });
    addBtn(ecoBar, doc.linkedFilePath?.endsWith('.excalidraw.md') ? 'Sync Excalidraw' : 'Export Excalidraw', () => {
      void this.handleExcalidrawAction(doc);
    });

    // Filter / Search / Zoom bar
    const filterBar = contentEl.createDiv({ cls: 'st-kg-toolbar' });
    const searchInput = filterBar.createEl('input', {
      attr: { type: 'search', placeholder: 'Search nodes...', 'aria-label': 'Search graph nodes' },
    });
    searchInput.value = this.searchQuery;
    searchInput.oninput = () => {
      this.searchQuery = searchInput.value;
      this.emitViewState();
      this.renderCanvasAndDetail(workspaceEl, doc);
    };

    const relSelect = filterBar.createEl('select', { attr: { 'aria-label': 'Filter relation type' } });
    relSelect.createEl('option', { text: 'All relations', value: 'all' });
    for (const rel of KNOWLEDGE_RELATION_TYPES) {
      const opt = relSelect.createEl('option', { text: rel, value: rel });
      if (this.relationFilter === rel) opt.selected = true;
    }
    relSelect.onchange = () => {
      this.relationFilter = relSelect.value as KnowledgeRelationType | 'all';
      this.emitViewState();
      this.renderCanvasAndDetail(workspaceEl, doc);
    };

    addBtn(filterBar, 'Zoom +', () => { this.zoom = Math.min(2.5, Number((this.zoom + 0.2).toFixed(2))); this.emitViewState(); this.renderCanvasAndDetail(workspaceEl, doc); });
    addBtn(filterBar, 'Zoom -', () => { this.zoom = Math.max(0.4, Number((this.zoom - 0.2).toFixed(2))); this.emitViewState(); this.renderCanvasAndDetail(workspaceEl, doc); });
    addBtn(filterBar, 'Reset View', () => { this.zoom = 1; this.panX = 0; this.panY = 0; this.focusPrereqIds.clear(); this.emitViewState(); this.renderCanvasAndDetail(workspaceEl, doc); });

    // AI Collaboration bar (Slice 5.7.4)
    const collabBar = contentEl.createDiv({ cls: 'st-kg-toolbar' });
    addBtn(collabBar, 'AI Decompose', () => { void this.proposeAi(doc, 'decompose_topic', this.selectedNodeId ?? undefined); }, this.busy);
    addBtn(collabBar, 'AI Fill Gaps', () => { void this.proposeAi(doc, 'fill_gaps'); }, this.busy);
    addBtn(collabBar, 'From Mistakes', () => { void this.proposeAi(doc, 'performance_expand'); }, this.busy);
    addBtn(collabBar, 'Suggest Merges', () => { void this.proposeAi(doc, 'suggest_merges'); }, this.busy);
    const continueInput = collabBar.createEl('input', {
      attr: { placeholder: 'Continue with AI (add examples)...', 'aria-label': 'Continue with AI instruction' },
    });
    addBtn(collabBar, 'Continue with AI', () => {
      const instr = continueInput.value.trim();
      void this.proposeAi(doc, this.selectedNodeId ? 'expand_branch' : 'fill_gaps', this.selectedNodeId ?? undefined, undefined, instr || undefined);
    }, this.busy);

    const dups = detectDuplicateNodes(doc.nodes);
    if (dups.length > 0) {
      addBtn(collabBar, `Merge Duplicate (${dups.length})`, () => {
        const first = dups[0];
        void kg.applyPatch(doc.id, {
          expectedRevision: doc.revision,
          operations: [{ type: 'merge_nodes', primaryId: first.primaryId, duplicateId: first.duplicateId }],
        }, 'user')
          .then(() => {
            this.setStatus(`Merged duplicate concept "${first.normalizedLabel}".`);
            this.render();
          })
          .catch((err: unknown) => this.setStatus(err instanceof Error ? err.message : String(err)));
      });
    }

    // Add Node quick form
    const editBar = contentEl.createDiv({ cls: 'st-kg-toolbar' });
    const newLabel = editBar.createEl('input', { attr: { placeholder: 'New node label...', 'aria-label': 'New node label' } });
    const newKind = editBar.createEl('select', { attr: { 'aria-label': 'New node kind' } });
    for (const k of KNOWLEDGE_NODE_KINDS) newKind.createEl('option', { text: k, value: k });
    addBtn(editBar, 'Add Node', () => {
      const label = newLabel.value.trim();
      if (!label) return;
      const idx = doc.nodes.length;
      const activeFile = this.app.workspace.getActiveFile();
      void kg.applyPatch(doc.id, {
        expectedRevision: doc.revision,
        operations: [{
          type: 'add_node',
          node: {
            id: `n_${crypto.randomUUID().slice(0, 8)}`,
            kind: newKind.value as KnowledgeNodeKind,
            label,
            summary: '',
            x: 110 + (idx % 4) * 185,
            y: 80 + Math.floor(idx / 4) * 110,
            ...(doc.topicId ? { topicId: doc.topicId } : {}),
            ...(newKind.value === 'material' && activeFile ? { sourcePath: activeFile.path } : {}),
            provenance: 'user_authored',
            userEdited: true,
          },
        }],
      }, 'user').then(updated => {
        this.selectedNodeId = updated.nodes[updated.nodes.length - 1]?.id ?? null;
        this.setStatus(`Added node "${label}".`);
      }).catch((err: unknown) => this.setStatus(`Add node failed: ${err instanceof Error ? err.message : String(err)}`));
    });

    const workspaceEl = contentEl.createDiv({ cls: 'st-kg-workspace' });
    this.renderCanvasAndDetail(workspaceEl, doc);
  }

  private renderDraftBanner(
    host: HTMLElement,
    kg: NonNullable<TutorRuntimeServices['knowledgeGraph']>,
    draft: KnowledgeGraphDraft,
    addBtn: (el: HTMLElement, text: string, fn: () => void, disabled?: boolean, cls?: string) => HTMLButtonElement,
  ): void {
    const banner = host.createDiv({ cls: `st-kg-banner${draft.aiGenerated ? '' : ' is-warning'}` });
    banner.createEl('strong', {
      text: draft.aiGenerated
        ? `AI Draft Preview: "${draft.graph.title}" — ${draft.graph.nodes.length} nodes, ${draft.graph.edges.length} relations (ai_inferred)`
        : `Deterministic Fallback Draft: "${draft.graph.title}" — ${draft.graph.nodes.length} nodes, ${draft.graph.edges.length} relations`,
    });
    if (!draft.aiGenerated && draft.fallbackReason) {
      banner.createEl('p', { cls: 'st-kg-warning-text', text: `Fallback reason: ${draft.fallbackReason}` });
    }
    if (draft.warnings && draft.warnings.length > 0) {
      const warnList = banner.createEl('ul', { cls: 'st-kg-mini-list' });
      for (const w of draft.warnings) warnList.createEl('li', { text: w });
    }
    if (draft.sourceSummary && draft.sourceSummary.length > 0) {
      const srcRow = banner.createDiv({ cls: 'st-kg-source-chips' });
      for (const s of draft.sourceSummary) {
        srcRow.createSpan({
          cls: `st-kg-badge is-${s.status}`,
          text: `${s.sourceKind}: ${s.title} (${s.status})`,
        });
      }
    }
    if (draft.duplicates.length > 0) {
      banner.createEl('p', { text: `Duplicate candidates: ${draft.duplicates.map(d => d.normalizedLabel).join(', ')}` });
    }
    const preview = banner.createEl('details');
    preview.createEl('summary', { text: 'Inspect extracted nodes & edges' });
    const ul = preview.createEl('ul', { cls: 'st-kg-mini-list' });
    for (const n of draft.graph.nodes) {
      ul.createEl('li', { text: `[${n.provenance}] ${n.label} (${n.kind})${n.sourcePath ? ` — ${n.sourcePath}` : ''}` });
    }
    for (const e of draft.graph.edges) {
      ul.createEl('li', { text: `[${e.provenance}] ${e.from} --${e.relation}--> ${e.to}` });
    }
    const actions = banner.createDiv({ cls: 'st-book-actions' });
    addBtn(actions, 'Approve & Save Graph', () => {
      void kg.commitGraphDraft(draft.draftId).then(saved => {
        this.pendingDraft = null;
        this.activeGraphId = saved.id;
        this.setStatus(`Approved and saved "${saved.title}".`);
        this.render();
      }).catch((err: unknown) => this.setStatus(`Failed to save draft: ${err instanceof Error ? err.message : String(err)}`));
    }, false, 'mod-cta');
    addBtn(actions, 'Discard Draft', () => { this.pendingDraft = null; this.render(); });
  }

  private renderProposalBanner(
    host: HTMLElement,
    kg: NonNullable<TutorRuntimeServices['knowledgeGraph']>,
    doc: KnowledgeGraphDocument,
    prop: AiGraphCollaborationProposal,
    addBtn: (el: HTMLElement, text: string, fn: () => void, disabled?: boolean, cls?: string) => HTMLButtonElement,
  ): void {
    const banner = host.createDiv({ cls: `st-kg-banner${prop.fallbackReason ? ' is-warning' : ''}` });
    banner.createEl('strong', {
      text: `AI Proposal (${prop.action})${prop.aiGenerated === false && prop.fallbackReason ? ' — Fallback' : ''}`,
    });
    if (prop.fallbackReason) banner.createEl('p', { cls: 'st-kg-warning-text', text: `Fallback reason: ${prop.fallbackReason}` });
    if (prop.explanation) banner.createEl('p', { text: prop.explanation });
    if (prop.patch) {
      const revMismatch = prop.patch.expectedRevision !== doc.revision;
      banner.createEl('small', {
        text: `Base revision: v${prop.patch.expectedRevision} (current: v${doc.revision})${revMismatch ? ' — CONFLICT: regenerate proposal' : ''} · User-edited nodes are protected.`,
      });
      if (prop.diffSummary) {
        const diff = prop.diffSummary;
        const ul = banner.createEl('ul', { cls: 'st-kg-mini-list' });
        for (const n of diff.addedNodes) ul.createEl('li', { text: `+ Node: ${n.label} [${n.provenance}]` });
        for (const e of diff.addedEdges) ul.createEl('li', { text: `+ Edge: ${e.from} --${e.relation}--> ${e.to} [${e.provenance}]` });
        for (const m of diff.mergedPairs) ul.createEl('li', { text: `⇄ Merge: ${m.duplicateId} → ${m.primaryId} (${m.normalizedLabel})` });
        if (diff.skippedUserEditedIds.length > 0) {
          ul.createEl('li', { text: `⚠ Protected (skipped user-edited): ${diff.skippedUserEditedIds.join(', ')}` });
        }
      }
      const actions = banner.createDiv({ cls: 'st-book-actions' });
      const actor = prop.action === 'suggest_merges' ? 'user' : 'ai';
      addBtn(actions, 'Approve & Apply Patch', () => {
        void kg.applyPatch(doc.id, prop.patch!, actor)
          .then(() => {
            this.pendingProposal = null;
            this.setStatus('Applied patch in-place while preserving user edits.');
            this.render();
          })
          .catch((err: unknown) => this.setStatus(`Could not apply patch: ${err instanceof Error ? err.message : String(err)}`));
      }, revMismatch, 'mod-cta');
      addBtn(actions, 'Cancel', () => { this.pendingProposal = null; this.render(); });
    } else {
      addBtn(banner, 'Dismiss', () => { this.pendingProposal = null; this.render(); });
    }
  }

  private renderSyncBanner(
    host: HTMLElement,
    kg: NonNullable<TutorRuntimeServices['knowledgeGraph']>,
    doc: KnowledgeGraphDocument,
    preview: EcosystemSyncPreview,
    addBtn: (el: HTMLElement, text: string, fn: () => void, disabled?: boolean, cls?: string) => HTMLButtonElement,
  ): void {
    const banner = host.createDiv({ cls: `st-kg-banner${preview.conflictDetected ? ' is-warning' : ''}` });
    banner.createEl('strong', { text: `${preview.target === 'canvas' ? 'Canvas' : 'Excalidraw'} Sync Preview: ${preview.path}` });
    banner.createEl('p', { text: preview.plan.summary });
    banner.createEl('small', {
      text: `Latest file rev: ${preview.latestRevision.slice(0, 10)}${preview.recordedRevision ? ` · Recorded: ${preview.recordedRevision.slice(0, 10)}` : ''}`,
    });
    if (preview.conflictDetected) {
      banner.createEl('p', {
        cls: 'st-kg-warning-text',
        text: 'External file was modified since last export. Review operations carefully — external elements will be preserved and revision validation will reject concurrent writes.',
      });
    }
    const actions = banner.createDiv({ cls: 'st-book-actions' });
    addBtn(actions, preview.plan.operations.length ? 'Approve & Apply Patch' : 'Acknowledge Current Revision', () => {
      const fn = preview.target === 'canvas' ? applyCanvasSyncPreview : applyExcalidrawSyncPreview;
      void fn(this.app, kg, doc, preview, this.abortController.signal)
        .then(() => {
          this.pendingSync = null;
          this.setStatus(`Synced ${preview.path} successfully.`);
          this.render();
        })
        .catch((err: unknown) => this.setStatus(`Sync rejected: ${err instanceof Error ? err.message : String(err)}`));
    }, false, 'mod-cta');
    addBtn(actions, 'Re-read Latest', () => {
      this.pendingSync = null;
      if (preview.target === 'canvas') void this.handleCanvasAction(doc);
      else void this.handleExcalidrawAction(doc);
    });
    addBtn(actions, 'Cancel', () => { this.pendingSync = null; this.render(); });
  }

  private renderCanvasAndDetail(workspaceEl: HTMLElement, doc: KnowledgeGraphDocument): void {
    this.publishSelection();
    this.gesture?.abort();
    this.quizCleanup?.();
    this.quizCleanup = undefined;
    workspaceEl.empty();
    const kg = this.services.knowledgeGraph!;
    const masteryMap = kg.getMasteryOverlay(doc.id);
    const hidden = getHiddenDescendantIds(doc);
    const q = this.searchQuery.trim().toLowerCase();

    const visibleNodes = doc.nodes.filter(n => !hidden.has(n.id));
    const visibleIds = new Set(visibleNodes.map(n => n.id));
    const visibleEdges = doc.edges.filter(e =>
      visibleIds.has(e.from)
      && visibleIds.has(e.to)
      && (this.relationFilter === 'all' || e.relation === this.relationFilter),
    );

    // Interactive SVG Canvas
    const canvasWrap = workspaceEl.createDiv({ cls: 'st-kg-canvas-wrap' });
    const svg = canvasWrap.ownerDocument.createElementNS(SVG_NS, 'svg');
    const vbW = Math.round(760 / this.zoom);
    const vbH = Math.round(420 / this.zoom);
    svg.setAttribute('viewBox', `${Math.round(this.panX)} ${Math.round(this.panY)} ${vbW} ${vbH}`);
    svg.setAttribute('class', 'st-kg-svg');
    svg.setAttribute('aria-label', 'Interactive knowledge graph canvas');
    canvasWrap.append(svg);

    svg.addEventListener('wheel', event => {
      event.preventDefault();
      const delta = event.deltaY < 0 ? 0.15 : -0.15;
      this.zoom = Math.max(0.4, Math.min(2.5, Number((this.zoom + delta).toFixed(2))));
      this.emitViewState();
      this.renderCanvasAndDetail(workspaceEl, doc);
    }, { passive: false });

    svg.addEventListener('pointerdown', event => {
      if (event.target !== svg) return;
      const startX = event.clientX;
      const startY = event.clientY;
      const origPanX = this.panX;
      const origPanY = this.panY;
      svg.setPointerCapture(event.pointerId);
      const ac = this.gesture = new AbortController();
      svg.addEventListener('pointermove', move => {
        this.panX = origPanX - (move.clientX - startX) / this.zoom;
        this.panY = origPanY - (move.clientY - startY) / this.zoom;
        svg.setAttribute('viewBox', `${Math.round(this.panX)} ${Math.round(this.panY)} ${vbW} ${vbH}`);
      }, { signal: ac.signal });
      const endPan = () => { ac.abort(); this.emitViewState(); };
      svg.addEventListener('pointerup', endPan, { once: true, signal: ac.signal });
      svg.addEventListener('pointercancel', endPan, { once: true, signal: ac.signal });
    });

    const nodeMap = new Map(visibleNodes.map(n => [n.id, n]));
    for (const edge of visibleEdges) {
      const a = nodeMap.get(edge.from);
      const b = nodeMap.get(edge.to);
      if (!a || !b) continue;
      const line = canvasWrap.ownerDocument.createElementNS(SVG_NS, 'line');
      line.setAttribute('x1', String(a.x));
      line.setAttribute('y1', String(a.y));
      line.setAttribute('x2', String(b.x));
      line.setAttribute('y2', String(b.y));
      line.setAttribute('class', `st-kg-edge st-kg-edge-${edge.relation}${edge.provenance === 'ai_inferred' ? ' is-inferred' : ''}`);
      svg.append(line);

      const mid = canvasWrap.ownerDocument.createElementNS(SVG_NS, 'text');
      mid.setAttribute('x', String(Math.round((a.x + b.x) / 2)));
      mid.setAttribute('y', String(Math.round((a.y + b.y) / 2) - 4));
      mid.setAttribute('class', 'st-kg-edge-label');
      mid.textContent = edge.label || edge.relation;
      svg.append(mid);
    }

    for (const node of visibleNodes) {
      const g = canvasWrap.ownerDocument.createElementNS(SVG_NS, 'g');
      const isSelected = node.id === this.selectedNodeId;
      const isSearchMatch = !q || node.label.toLowerCase().includes(q) || node.summary.toLowerCase().includes(q);
      const isPrereqFocus = this.focusPrereqIds.size === 0 || this.focusPrereqIds.has(node.id) || isSelected;
      g.setAttribute('transform', `translate(${node.x} ${node.y})`);
      g.setAttribute('tabindex', '0');
      g.setAttribute('role', 'button');
      g.setAttribute('aria-label', `${node.label} (${node.kind})`);
      g.setAttribute('class', `st-kg-node st-kg-kind-${node.kind} st-kg-prov-${node.provenance}${isSelected ? ' is-selected' : ''}${!isSearchMatch || !isPrereqFocus ? ' is-dimmed' : ''}`);

      const rect = canvasWrap.ownerDocument.createElementNS(SVG_NS, 'rect');
      rect.setAttribute('x', '-72');
      rect.setAttribute('y', '-22');
      rect.setAttribute('width', '144');
      rect.setAttribute('height', '44');
      rect.setAttribute('rx', node.kind === 'term' ? '22' : '8');
      g.append(rect);

      const mastery = masteryMap.get(node.id);
      const badge = mastery
        ? mastery.mastered ? '✓ ' : mastery.eligibleAttempts > 0 ? '◐ ' : '○ '
        : node.collapsed ? '▸ ' : '';
      const text = canvasWrap.ownerDocument.createElementNS(SVG_NS, 'text');
      text.setAttribute('text-anchor', 'middle');
      text.setAttribute('dominant-baseline', 'central');
      const fullLabel = `${badge}${node.label}`;
      text.textContent = fullLabel.length > 20 ? `${fullLabel.slice(0, 19)}…` : fullLabel;
      g.append(text);
      svg.append(g);

      g.addEventListener('keydown', event => {
        const delta = { ArrowLeft: [-16, 0], ArrowRight: [16, 0], ArrowUp: [0, -16], ArrowDown: [0, 16] }[event.key];
        if (delta) {
          event.preventDefault();
          void kg.applyPatch(doc.id, {
            expectedRevision: doc.revision,
            operations: [{ type: 'move_node', id: node.id, x: node.x + delta[0], y: node.y + delta[1] }],
          }, 'user').catch((err: unknown) => this.setStatus(`Move failed: ${err instanceof Error ? err.message : String(err)}`));
        } else if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          this.selectedNodeId = node.id;
          this.renderCanvasAndDetail(workspaceEl, doc);
        }
      });

      g.addEventListener('pointerdown', event => {
        event.stopPropagation();
        const box = svg.getBoundingClientRect();
        const scaleX = vbW / Math.max(1, box.width);
        const scaleY = vbH / Math.max(1, box.height);
        const startX = event.clientX;
        const startY = event.clientY;
        let moved = false;
        g.setPointerCapture(event.pointerId);
        const ac = this.gesture = new AbortController();
        g.addEventListener('pointermove', move => {
          const dx = (move.clientX - startX) * scaleX;
          const dy = (move.clientY - startY) * scaleY;
          if (Math.hypot(dx, dy) > 4) moved = true;
          if (moved) g.setAttribute('transform', `translate(${Math.round(node.x + dx)} ${Math.round(node.y + dy)})`);
        }, { signal: ac.signal });
        g.addEventListener('pointerup', up => {
          ac.abort();
          this.selectedNodeId = node.id;
          if (moved) {
            const dx = (up.clientX - startX) * scaleX;
            const dy = (up.clientY - startY) * scaleY;
            void kg.applyPatch(doc.id, {
              expectedRevision: doc.revision,
              operations: [{ type: 'move_node', id: node.id, x: node.x + dx, y: node.y + dy }],
            }, 'user').catch((err: unknown) => this.setStatus(`Move failed: ${err instanceof Error ? err.message : String(err)}`));
          } else {
            this.renderCanvasAndDetail(workspaceEl, doc);
          }
        }, { once: true, signal: ac.signal });
        g.addEventListener('pointercancel', () => { ac.abort(); this.renderCanvasAndDetail(workspaceEl, doc); }, { once: true, signal: ac.signal });
      });
    }

    // Node Detail Panel (Slice 5.7.3 — Understand / Practice / Diagnose / Manage)
    const detailPanel = workspaceEl.createDiv({ cls: 'st-kg-detail' });
    const selected = this.selectedNodeId ? doc.nodes.find(n => n.id === this.selectedNodeId) : undefined;
    if (!selected) {
      detailPanel.createEl('p', {
        text: `Select any node (${doc.nodes.length} nodes, ${doc.edges.length} edges) to inspect citations, edit relations, diagnose errors, or practice.`,
      });
      return;
    }

    const detail = kg.getNodeLearningDetail(doc.id, selected.id);
    detailPanel.createEl('h4', { text: `${selected.label} [${selected.kind}]` });
    const badgeRow = detailPanel.createDiv({ cls: 'st-kg-source-chips' });
    badgeRow.createSpan({ cls: `st-kg-badge is-${selected.provenance}`, text: selected.provenance });
    if (selected.userEdited) badgeRow.createSpan({ cls: 'st-kg-badge', text: 'user_edited' });
    if (detail?.mastery) {
      badgeRow.createSpan({
        cls: `st-kg-badge${detail.mastery.mastered ? ' is-valid' : ''}`,
        text: `Mastery ${Math.round(detail.mastery.score * 100)}% (${detail.mastery.status})`,
      });
    } else {
      badgeRow.createSpan({ cls: 'st-kg-badge', text: 'unbound KP' });
    }

    const tabs = detailPanel.createDiv({ cls: 'st-kg-tabs', attr: { role: 'tablist' } });
    const mkTab = (id: NodeDetailTab, label: string) => {
      const b = tabs.createEl('button', {
        text: label,
        attr: { type: 'button', role: 'tab', 'aria-selected': String(this.detailTab === id) },
      });
      b.onclick = () => { this.detailTab = id; this.emitViewState(); this.renderCanvasAndDetail(workspaceEl, doc); };
    };
    mkTab('understand', 'Understand');
    mkTab('practice', 'Practice');
    mkTab('diagnose', 'Diagnose');
    mkTab('manage', 'Manage');

    const tabBody = detailPanel.createDiv({ cls: 'st-kg-tab-body' });
    const mkBtn = (host: HTMLElement, text: string, fn: () => void, cls = '') => {
      const b = host.createEl('button', { text, ...(cls ? { cls } : {}), attr: { type: 'button' } });
      b.onclick = fn;
      return b;
    };

    if (this.detailTab === 'understand') {
      this.renderUnderstandTab(tabBody, workspaceEl, doc, selected, detail?.prerequisites ?? [], mkBtn);
    } else if (this.detailTab === 'practice') {
      this.renderPracticeTab(tabBody, doc, selected, detail?.mastery ?? null, mkBtn);
    } else if (this.detailTab === 'diagnose') {
      this.renderDiagnoseTab(tabBody, doc, selected, detail?.mastery ?? null, mkBtn);
    } else {
      this.renderManageTab(tabBody, doc, selected, mkBtn);
    }
  }

  private renderUnderstandTab(
    body: HTMLElement,
    workspaceEl: HTMLElement,
    doc: KnowledgeGraphDocument,
    selected: KnowledgeGraphNode,
    prerequisites: readonly KnowledgeGraphNode[],
    mkBtn: (host: HTMLElement, text: string, fn: () => void, cls?: string) => HTMLButtonElement,
  ): void {
    const kg = this.services.knowledgeGraph!;
    const labelInput = body.createEl('input', { attr: { 'aria-label': 'Edit node label' } });
    labelInput.value = selected.label;
    const summaryInput = body.createEl('textarea', { attr: { 'aria-label': 'Edit node summary', rows: '2', placeholder: 'Concept definition / summary...' } });
    summaryInput.value = selected.summary;
    const sourceInput = body.createEl('input', { attr: { placeholder: 'Linked vault note path (e.g. Notes/topic.md)', 'aria-label': 'Linked vault note path' } });
    sourceInput.value = selected.sourcePath ?? '';

    const editActions = body.createDiv({ cls: 'st-book-actions' });
    mkBtn(editActions, 'Save Node', () => {
      void kg.applyPatch(doc.id, {
        expectedRevision: doc.revision,
        operations: [{
          type: 'update_node',
          id: selected.id,
          label: labelInput.value,
          summary: summaryInput.value,
          sourcePath: sourceInput.value.trim(),
        }],
      }, 'user').then(() => { this.setStatus(`Updated "${labelInput.value}".`); })
        .catch((err: unknown) => this.setStatus(`Update failed: ${err instanceof Error ? err.message : String(err)}`));
    });
    mkBtn(editActions, selected.collapsed ? 'Expand Branch' : 'Collapse Branch', () => {
      void kg.applyPatch(doc.id, {
        expectedRevision: doc.revision,
        operations: [{ type: 'toggle_collapse', id: selected.id }],
      }, 'user').catch((err: unknown) => this.setStatus(`Collapse failed: ${err instanceof Error ? err.message : String(err)}`));
    });
    if (this.confirmDeleteNodeId === selected.id) {
      mkBtn(editActions, 'Confirm Delete', () => {
        void kg.applyPatch(doc.id, {
          expectedRevision: doc.revision,
          operations: [{ type: 'delete_node', id: selected.id }],
        }, 'user').then(() => {
          this.focusPrereqIds.delete(selected.id);
          if (this.focusPrereqIds.size === 0 || !doc.nodes.some(n => n.id !== selected.id && this.focusPrereqIds.has(n.id))) {
            this.focusPrereqIds.clear();
          }
          this.selectedNodeId = null;
          this.confirmDeleteNodeId = null;
        }).catch((err: unknown) => this.setStatus(`Delete failed: ${err instanceof Error ? err.message : String(err)}`));
      }, 'mod-warning');
      mkBtn(editActions, 'Cancel', () => { this.confirmDeleteNodeId = null; this.renderCanvasAndDetail(workspaceEl, doc); });
    } else {
      mkBtn(editActions, 'Delete Node', () => {
        this.confirmDeleteNodeId = selected.id;
        this.renderCanvasAndDetail(workspaceEl, doc);
      });
    }

    // Inline Source Citations & Verification (Slice 5.7.2 & 5.7.3)
    const refs = selected.evidenceRefs ?? [];
    if (selected.sourcePath || refs.length > 0) {
      const srcBox = body.createDiv({ cls: 'st-kg-subbox' });
      srcBox.createEl('strong', { text: 'Sources & evidence' });
      if (selected.sourcePath) {
        mkBtn(srcBox, `Open Source Note (${selected.sourcePath})`, () => {
          void this.app.workspace.openLinkText(selected.sourcePath!, '');
          if (!this.options.embedded) this.options.onClose?.();
        });
      }
      for (const ref of refs) {
        this.renderVerifiedEvidenceRow(srcBox, ref);
      }
    }

    // AI Learning actions
    const aiBar = body.createDiv({ cls: 'st-book-actions' });
    mkBtn(aiBar, 'AI Explain', () => this.sendOrPropose(`Explain "${selected.label}" (${selected.kind}) clearly with intuition and key caveats.${selected.summary ? ` Context: ${selected.summary}` : ''}`, doc, selected.id));
    mkBtn(aiBar, 'Examples', () => this.sendOrPropose(`Give 2 concrete worked examples illustrating "${selected.label}" in practice.`, doc, selected.id));
    mkBtn(aiBar, 'Compare Similar', () => {
      const peers = doc.nodes.filter(n => n.id !== selected.id).slice(0, 4).map(n => n.label).join(', ');
      this.sendOrPropose(`Compare "${selected.label}" with closely related concepts${peers ? ` (${peers})` : ''}. Highlight subtle distinctions.`, doc, selected.id);
    });
    mkBtn(aiBar, 'Trace Prerequisites', () => {
      const ancestors = tracePrerequisiteAncestors(doc, selected.id);
      this.focusPrereqIds = new Set(ancestors.map(a => a.id));
      this.emitViewState();
      this.setStatus(ancestors.length > 0
        ? `Prerequisites for "${selected.label}": ${ancestors.map(a => a.label).join(' -> ')}`
        : `No prerequisite nodes linked to "${selected.label}".`);
      this.renderCanvasAndDetail(workspaceEl, doc);
    });
    mkBtn(aiBar, 'AI Expand Branch', () => { void this.proposeAi(doc, 'expand_branch', selected.id); });

    if (prerequisites.length > 0) {
      const preRow = body.createDiv({ cls: 'st-book-actions' });
      preRow.createEl('small', { text: 'Prerequisites: ' });
      for (const p of prerequisites) {
        mkBtn(preRow, p.label, () => { this.selectedNodeId = p.id; this.renderCanvasAndDetail(workspaceEl, doc); });
      }
    }

    // Relations Manager (Add, Edit, Reverse, Delete, Explain — Slice 5.7.4)
    const relBox = body.createDiv({ cls: 'st-kg-subbox' });
    relBox.createEl('strong', { text: 'Relations' });
    const relRow = relBox.createDiv({ cls: 'st-book-actions' });
    const targetSelect = relRow.createEl('select', { attr: { 'aria-label': 'Target node for relation' } });
    for (const candidate of doc.nodes) {
      if (candidate.id !== selected.id) targetSelect.createEl('option', { text: candidate.label, value: candidate.id });
    }
    const relTypeSelect = relRow.createEl('select', { attr: { 'aria-label': 'Relation type' } });
    for (const r of KNOWLEDGE_RELATION_TYPES) relTypeSelect.createEl('option', { text: r, value: r });
    mkBtn(relRow, 'Add Relation', () => {
      if (!targetSelect.value) return;
      void kg.applyPatch(doc.id, {
        expectedRevision: doc.revision,
        operations: [{
          type: 'add_edge',
          edge: {
            id: `e_${crypto.randomUUID().slice(0, 8)}`,
            from: selected.id,
            to: targetSelect.value,
            relation: relTypeSelect.value as KnowledgeRelationType,
            provenance: 'user_authored',
            userEdited: true,
          },
        }],
      }, 'user')
        .then(() => { this.setStatus('Added relation.'); this.render(); })
        .catch((err: unknown) => this.setStatus(err instanceof Error ? err.message : String(err)));
    });

    const nodeEdges = doc.edges.filter(e => e.from === selected.id || e.to === selected.id);
    const nodeLabels = new Map(doc.nodes.map(n => [n.id, n.label]));
    for (const edge of nodeEdges) {
      const row = relBox.createDiv({ cls: 'st-kg-edge-row' });
      row.createEl('small', {
        text: `${nodeLabels.get(edge.from) ?? edge.from} → ${nodeLabels.get(edge.to) ?? edge.to} [${edge.provenance}]`,
      });
      const editRel = row.createEl('select', { attr: { 'aria-label': `Relation type for ${edge.id}` } });
      for (const r of KNOWLEDGE_RELATION_TYPES) {
        const opt = editRel.createEl('option', { text: r, value: r });
        if (r === edge.relation) opt.selected = true;
      }
      const labelEl = row.createEl('input', { attr: { placeholder: 'Label', 'aria-label': `Relation label for ${edge.id}` } });
      labelEl.value = edge.label ?? '';
      const btns = row.createDiv({ cls: 'st-book-actions' });
      mkBtn(btns, 'Save', () => {
        void kg.applyPatch(doc.id, {
          expectedRevision: doc.revision,
          operations: [{ type: 'update_edge', id: edge.id, relation: editRel.value as KnowledgeRelationType, label: labelEl.value }],
        }, 'user').then(() => { this.setStatus('Updated relation.'); this.render(); })
          .catch((err: unknown) => this.setStatus(err instanceof Error ? err.message : String(err)));
      });
      mkBtn(btns, 'Reverse ↔', () => {
        void kg.applyPatch(doc.id, {
          expectedRevision: doc.revision,
          operations: [
            { type: 'delete_edge', id: edge.id },
            {
              type: 'add_edge',
              edge: {
                id: edge.id,
                from: edge.to,
                to: edge.from,
                relation: editRel.value as KnowledgeRelationType,
                ...(labelEl.value.trim() ? { label: labelEl.value.trim().slice(0, 60) } : {}),
                provenance: 'user_authored',
                userEdited: true,
              },
            },
          ],
        }, 'user').then(() => { this.setStatus('Reversed relation direction (directional evidence cleared).'); })
          .catch((err: unknown) => this.setStatus(err instanceof Error ? err.message : String(err)));
      });
      mkBtn(btns, 'Explain', () => { void this.proposeAi(doc, 'explain_relation', selected.id, edge.id); });
      mkBtn(btns, 'Delete', () => {
        void kg.applyPatch(doc.id, {
          expectedRevision: doc.revision,
          operations: [{ type: 'delete_edge', id: edge.id }],
        }, 'user').then(() => { this.setStatus('Deleted relation.'); this.render(); })
          .catch((err: unknown) => this.setStatus(err instanceof Error ? err.message : String(err)));
      });
      for (const ref of edge.evidenceRefs ?? []) this.renderVerifiedEvidenceRow(row, ref);
    }

    // Manual merge picker
    if (doc.nodes.length > 1) {
      const mergeRow = body.createDiv({ cls: 'st-book-actions' });
      const mergeSelect = mergeRow.createEl('select', { attr: { 'aria-label': 'Merge another node into this node' } });
      for (const candidate of doc.nodes) {
        if (candidate.id !== selected.id) mergeSelect.createEl('option', { text: candidate.label, value: candidate.id });
      }
      mkBtn(mergeRow, 'Merge Selected Into This', () => {
        if (!mergeSelect.value) return;
        void kg.applyPatch(doc.id, {
          expectedRevision: doc.revision,
          operations: [{ type: 'merge_nodes', primaryId: selected.id, duplicateId: mergeSelect.value }],
        }, 'user').then(() => { this.setStatus(`Merged into "${selected.label}".`); this.render(); })
          .catch((err: unknown) => this.setStatus(err instanceof Error ? err.message : String(err)));
      });
    }
  }

  private renderVerifiedEvidenceRow(host: HTMLElement, ref: EvidenceRef): void {
    const row = host.createDiv({ cls: 'st-kg-evidence-row' });
    const btn = row.createEl('button', { text: ref.obsidianLinkText || ref.sourcePath, attr: { type: 'button', title: ref.excerpt } });
    btn.onclick = () => {
      void this.app.workspace.openLinkText(ref.obsidianLinkText || ref.sourcePath, '');
    };
    const badge = row.createSpan({ cls: 'st-kg-badge', text: 'checking…' });
    if (ref.excerpt) row.createEl('blockquote', { text: ref.excerpt.slice(0, 220) });
    const epoch = this.renderEpoch;
    const km = this.services.knowledgeManagement;
    const checkPromise = km?.verifyEvidenceRef
      ? km.verifyEvidenceRef(ref)
      : km?.verifyEvidence(ref.evidenceId);
    if (checkPromise) {
      void checkPromise.then(res => {
        if (epoch !== this.renderEpoch || this.abortController.signal.aborted) return;
        badge.setText(res.status);
        badge.className = `st-kg-badge is-${res.status}`;
        if (res.reason) badge.setAttribute('title', res.reason);
      }).catch(() => {
        if (epoch === this.renderEpoch) badge.setText('Unverifiable');
      });
    } else {
      badge.setText('Unverifiable');
    }
  }

  private renderPracticeTab(
    body: HTMLElement,
    doc: KnowledgeGraphDocument,
    selected: KnowledgeGraphNode,
    mastery: { kpId: string } | null,
    mkBtn: (host: HTMLElement, text: string, fn: () => void, cls?: string) => HTMLButtonElement,
  ): void {
    const lm = this.services.learningManagement;
    const candidateTopicId = selected.topicId ?? doc.topicId;
    const verifiedKpId = selected.kpId && candidateTopicId && lm?.listTopics().some(t => t.id === candidateTopicId && t.modules.some(m => m.objectives.some(o => o.id === selected.kpId)))
      ? selected.kpId
      : mastery?.kpId;
    const isFormallyBound = Boolean(candidateTopicId && verifiedKpId);

    body.createEl('small', {
      text: isFormallyBound
        ? `Bound to formal KP "${verifiedKpId}" in topic "${candidateTopicId}" — graded answers update real MasteryEngine.`
        : 'Unbound concept — quiz runs in temporary mode (does not touch or fabricate mastery or formal SRS records).',
    });

    const bar = body.createDiv({ cls: 'st-book-actions' });
    mkBtn(bar, 'Parametric Simulation', () => this.sendOrPropose(`Create a short interactive parametric simulation surface (\`\`\`super-tutor-surface JSON) to explore "${selected.label}" (${selected.summary || doc.title}).`, doc, selected.id));
    mkBtn(bar, 'Diagram / Whiteboard', () => this.sendOrPropose(`Generate a clean Mermaid diagram (or Excalidraw concept sketch outline) explaining "${selected.label}" and its relations inside "${doc.title}".`, doc, selected.id));

    const quizHost = body.createDiv({ cls: 'st-kg-quiz-host' });
    this.quizCleanup?.();
    this.quizCleanup = mountQuiz(
      quizHost,
      {
        version: 1,
        kind: 'quiz',
        id: `kg_quiz_${selected.id}`,
        title: selected.label,
        subject: `${selected.label}: ${selected.summary || doc.title}`.slice(0, 200),
        ...(isFormallyBound ? { topicId: candidateTopicId, kpId: verifiedKpId } : {}),
      },
      lm,
      { kind: 'quiz' },
      action => {
        if (action.type === 'quiz-progress' && action.progress.feedback) {
          this.contentEl.dispatchEvent(new CustomEvent('st-assessed', { bubbles: true }));
          this.setStatus(`Assessment recorded for "${selected.label}".`);
        }
      },
      () => this.profile === this.getProfileId(),
      () => { this.options.onOpenLearningDashboard?.(); },
      this.options.study,
      async () => selected.evidenceRefs?.[0],
    );
  }

  private renderDiagnoseTab(
    body: HTMLElement,
    doc: KnowledgeGraphDocument,
    selected: KnowledgeGraphNode,
    mastery: { kpId: string; score: number; mastered: boolean; status: string; eligibleAttempts: number } | null,
    mkBtn: (host: HTMLElement, text: string, fn: () => void, cls?: string) => HTMLButtonElement,
  ): void {
    const lm = this.services.learningManagement;
    const topicId = selected.topicId ?? doc.topicId;
    const kpId = selected.kpId ?? mastery?.kpId;
    const diag = topicId && kpId ? lm?.getKpDiagnostics?.(topicId, kpId) ?? null : null;

    if (!diag) {
      body.createEl('p', { text: 'No formal learning-path binding for this concept. Mastery, assessment records, and error logs are intentionally empty.' });
      mkBtn(body, 'AI Diagnose Potential Gaps', () => this.sendOrPropose(`Analyze likely conceptual misconceptions and prerequisite gaps for "${selected.label}" in "${doc.title}".`, doc, selected.id));
      return;
    }

    body.createEl('p', {
      text: `Mastery: ${Math.round((diag.mastery?.score ?? 0) * 100)}% (${diag.mastery?.status ?? 'unstarted'}) · Attempts: ${diag.attempts.length} · Evidence: ${diag.evidenceCount}${diag.nextReviewAtMs ? ` · Next SRS: ${new Date(diag.nextReviewAtMs).toLocaleString()}` : ''}`,
    });

    if (diag.errors.length === 0) {
      body.createEl('small', { text: 'No recorded errors for this objective yet.' });
    } else {
      const list = body.createEl('ul', { cls: 'st-kg-mini-list' });
      for (const err of diag.errors.slice(0, 8)) {
        list.createEl('li', {
          text: `[${err.category}${err.resolved ? ' · resolved' : ''}] Answered "${err.userAnswer.slice(0, 60)}" (ref: "${err.referenceAnswer.slice(0, 60)}")`,
        });
      }
      mkBtn(body, 'Targeted Remediation Practice', () => {
        const errSummary = diag.errors.slice(0, 3).map(e => `${e.category}: "${e.userAnswer.slice(0, 40)}"`).join('; ');
        this.sendOrPropose(`Diagnose my mistakes on "${selected.label}" (${errSummary}) and give me a targeted remediation question.`, doc, selected.id);
      }, 'mod-cta');
    }
    mkBtn(body, 'AI Gap Analysis', () => this.sendOrPropose(`Given mastery ${Math.round((diag.mastery?.score ?? 0) * 100)}% and ${diag.errors.length} error(s) on "${selected.label}", analyze my knowledge gap and recommend the next step.`, doc, selected.id));
  }

  private renderManageTab(
    body: HTMLElement,
    doc: KnowledgeGraphDocument,
    selected: KnowledgeGraphNode,
    mkBtn: (host: HTMLElement, text: string, fn: () => void, cls?: string) => HTMLButtonElement,
  ): void {
    const kg = this.services.knowledgeGraph!;
    const lm = this.services.learningManagement;
    const topics = lm?.listTopics() ?? [];

    // 1. Add to existing Learning Path
    const pathBox = body.createDiv({ cls: 'st-kg-subbox' });
    pathBox.createEl('strong', { text: 'Learning path' });
    if (topics.length > 0 && lm?.addObjectiveToTopic) {
      const topicSelect = pathBox.createEl('select', { attr: { 'aria-label': 'Select learning path' } });
      for (const t of topics) {
        const opt = topicSelect.createEl('option', { text: t.goal.title, value: t.id });
        if (t.id === (selected.topicId ?? doc.topicId)) opt.selected = true;
      }
      const addPathBtn = mkBtn(pathBox, 'Add Node to Learning Path', () => {
        if (!topicSelect.value || addPathBtn.disabled) return;
        addPathBtn.disabled = true;
        void lm.addObjectiveToTopic!(topicSelect.value, {
          title: selected.label,
          description: selected.summary || `Knowledge node from ${doc.title}`,
        }).then(async ({ topic, objective }) => {
          const latest = kg.getGraph(doc.id);
          if (!latest) return;
          try {
            await kg.applyPatch(doc.id, {
              expectedRevision: latest.revision,
              operations: [{ type: 'update_node', id: selected.id, topicId: topic.id, kpId: objective.id, kind: 'knowledge_point' }],
            }, 'user');
            this.setStatus(`Added "${selected.label}" to path "${topic.goal.title}" (kp=${objective.id}).`);
          } catch (patchErr: unknown) {
            this.setStatus(`Added objective "${objective.id}" to "${topic.goal.title}", but linking node failed (${patchErr instanceof Error ? patchErr.message : String(patchErr)}). Save node manually with kpId=${objective.id}.`);
          }
        }).catch((err: unknown) => this.setStatus(`Failed: ${err instanceof Error ? err.message : String(err)}`))
          .finally(() => { addPathBtn.disabled = false; });
      });
    } else {
      pathBox.createEl('small', { text: 'No existing learning paths yet — create a goal below.' });
    }

    // Create new learning goal
    const goalInput = pathBox.createEl('input', { attr: { placeholder: 'New learning goal title...', 'aria-label': 'New learning goal title' } });
    goalInput.value = selected.label;
    mkBtn(pathBox, 'Create Learning Goal', () => {
      if (!lm) return;
      const title = goalInput.value.trim();
      if (!title) return;
      void lm.createCurriculumDraft({
        goal: { id: `goal_${Date.now().toString(36)}`, title, description: selected.summary || title, teachingStrategy: 'teach_first' },
        sources: [],
      }).then(draft => lm.commitCurriculumDraft(draft.draftId, draft.stateDigest))
        .then(topic => {
          this.setStatus(`Created learning goal "${topic.goal.title}".`);
          this.render();
        })
        .catch((err: unknown) => this.setStatus(`Goal creation failed: ${err instanceof Error ? err.message : String(err)}`));
    });

    // 2. Schedule formal review in existing NoteFlashcardSrs
    const srsBox = body.createDiv({ cls: 'st-kg-subbox' });
    srsBox.createEl('strong', { text: 'Formal review (spaced repetition flashcards)' });
    const dueCount = lm?.listNoteFlashcards?.(true).length ?? 0;
    srsBox.createEl('small', { text: `Due flashcards across vault: ${dueCount}` });
    if (lm?.addNoteFlashcard) {
      mkBtn(srsBox, 'Schedule SRS Flashcard', () => {
        void lm.addNoteFlashcard!({
          cardId: `kg_${selected.id}_${Date.now().toString(36)}`,
          notePath: selected.sourcePath ?? `knowledge-graph:${doc.id}`,
          front: `Explain: ${selected.label}`,
          back: selected.summary || `Concept in "${doc.title}".`,
          tags: ['knowledge-graph'],
        }).then(() => {
          this.setStatus(`Scheduled "${selected.label}" in NoteFlashcardSrs.`);
          new Notice(`Added SRS review card for "${selected.label}".`);
          this.render();
        }).catch((err: unknown) => this.setStatus(`SRS error: ${err instanceof Error ? err.message : String(err)}`));
      });
    }

    // 3. Matching Interactive Book Chapters
    const books = this.services.surfacesManagement?.listBooks() ?? [];
    const needle = selected.label.toLowerCase();
    const matches: { bookId: string; title: string; pageIndex: number }[] = [];
    for (const book of books) {
      let pageIndex = 0;
      for (const ch of book.chapters) {
        for (const page of ch.pages) {
          const hit = ch.title.toLowerCase().includes(needle)
            || page.title.toLowerCase().includes(needle)
            || page.blocks.some(b => (b.title ?? '').toLowerCase().includes(needle) || b.content.toLowerCase().includes(needle));
          if (hit) matches.push({ bookId: book.id, title: `${book.title} — ${ch.title} / ${page.title}`, pageIndex });
          pageIndex += 1;
        }
      }
    }
    if (matches.length > 0 && this.options.onOpenBookChapter) {
      const bookBox = body.createDiv({ cls: 'st-kg-subbox' });
      bookBox.createEl('strong', { text: 'Related interactive book chapters' });
      for (const m of matches.slice(0, 4)) {
        mkBtn(bookBox, `Open: ${m.title}`, () => this.options.onOpenBookChapter?.(m.bookId, m.pageIndex));
      }
    }
  }

  private sendOrPropose(prompt: string, doc: KnowledgeGraphDocument, nodeId?: string): void {
    if (this.options.onSendToTutor) {
      void this.options.onSendToTutor(prompt);
      this.setStatus('Sent request to AI Tutor.');
      if (!this.options.embedded) this.options.onClose?.();
    } else {
      void this.proposeAi(doc, 'explain_relation', nodeId);
    }
  }

  private async createBlankGraph(mode: KnowledgeGraphMode): Promise<void> {
    const kg = this.services.knowledgeGraph;
    if (!kg) return;
    const activeFile = this.app.workspace.getActiveFile();
    const doc = await kg.createGraph({
      title: activeFile ? `${activeFile.basename} (${mode === 'mind_map' ? 'Mind Map' : 'Graph'})` : mode === 'mind_map' ? 'Collaborative Mind Map' : 'Knowledge Graph',
      mode,
      profileId: this.getProfileId(),
      sessionId: this.options.sessionId ?? undefined,
      topicId: this.options.activeTopicId || undefined,
    });
    this.activeGraphId = doc.id;
    this.setStatus(`Created "${doc.title}".`);
    this.render();
  }

  private async proposeAi(
    doc: KnowledgeGraphDocument,
    action: AiGraphCollaborationAction,
    targetNodeId?: string,
    targetEdgeId?: string,
    instructions?: string,
  ): Promise<void> {
    const kg = this.services.knowledgeGraph;
    if (!kg || this.busy) return;
    this.busy = true;
    this.setStatus(`Running AI ${action}...`);
    const { signal } = this.abortController;
    try {
      const proposal = await kg.proposeAiCollaboration({
        graphId: doc.id,
        action,
        targetNodeId,
        targetEdgeId,
        instructions,
      }, signal);
      if (signal.aborted || this.getProfileId() !== this.profile) return;
      this.pendingProposal = proposal;
      this.setStatus(proposal.fallbackReason ? `AI ${action} used fallback (${proposal.fallbackReason}).` : `AI ${action} ready for review.`);
      this.render();
    } catch (err: unknown) {
      if (signal.aborted) return;
      this.setStatus(`AI ${action} failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      if (this.abortController.signal === signal) this.busy = false;
    }
  }

  private async runUndo(): Promise<void> {
    const kg = this.services.knowledgeGraph;
    if (!kg || !this.activeGraphId) return;
    try {
      await kg.undo(this.activeGraphId);
    } catch (err: unknown) {
      this.setStatus(`Undo failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private async runRedo(): Promise<void> {
    const kg = this.services.knowledgeGraph;
    if (!kg || !this.activeGraphId) return;
    try {
      await kg.redo(this.activeGraphId);
    } catch (err: unknown) {
      this.setStatus(`Redo failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private async handleCanvasAction(doc: KnowledgeGraphDocument): Promise<void> {
    const kg = this.services.knowledgeGraph;
    if (!kg) return;
    try {
      const res = await exportOrPreviewCanvas(this.app, kg, doc);
      if (res.createdPath) {
        this.setStatus(`Exported to Obsidian Canvas: ${res.createdPath}`);
      } else if (res.preview) {
        this.pendingSync = res.preview;
        this.setStatus(`Loaded Canvas diff preview for ${res.preview.path}.`);
      }
      this.render();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.setStatus(`Canvas sync failed: ${msg}`);
      new Notice(`Canvas sync failed: ${msg}`);
    }
  }

  private async handleExcalidrawAction(doc: KnowledgeGraphDocument): Promise<void> {
    const kg = this.services.knowledgeGraph;
    if (!kg) return;
    try {
      const res = await exportOrPreviewExcalidraw(this.app, kg, doc, this.abortController.signal);
      if (res.unavailableReason) {
        this.setStatus(res.unavailableReason);
        new Notice(res.unavailableReason);
      } else if (res.createdPath) {
        this.setStatus(`Exported to Excalidraw: ${res.createdPath}`);
      } else if (res.preview) {
        this.pendingSync = res.preview;
        this.setStatus(`Loaded Excalidraw diff preview for ${res.preview.path}.`);
      }
      this.render();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.setStatus(`Excalidraw sync unavailable: ${msg}`);
      new Notice(`Excalidraw sync unavailable: ${msg}`);
    }
  }
}
