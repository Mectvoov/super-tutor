import { type App, Modal, Notice, TFile } from 'obsidian';

import {
  type AiGraphCollaborationProposal,
  detectDuplicateNodes,
  getHiddenDescendantIds,
  KNOWLEDGE_NODE_KINDS,
  KNOWLEDGE_RELATION_TYPES,
  type KnowledgeGraphDocument,
  type KnowledgeGraphDraft,
  type KnowledgeGraphMode,
  type KnowledgeNodeKind,
  type KnowledgeRelationType,
  toEcosystemOperations,
  tracePrerequisiteAncestors,
} from '@/core/knowledge/KnowledgeGraphModels';
import type { TutorRuntimeServices } from '@/features/chat/ChatFeatureHost';
import { CanvasIntegration } from '@/features/ecosystem/CanvasIntegration';
import { revisionOf } from '@/features/ecosystem/EcosystemRevision';
import { ExcalidrawIntegration } from '@/features/ecosystem/ExcalidrawIntegration';

const SVG_NS = 'http://www.w3.org/2000/svg';

export interface KnowledgeGraphModalOptions {
  readonly activeTopicId?: string;
  readonly sessionId?: string | null;
  readonly onSendToTutor?: (prompt: string) => Promise<void> | void;
  readonly onOpenLearningDashboard?: () => void;
}

export class KnowledgeGraphModal extends Modal {
  private activeGraphId: string | null = null;
  private selectedNodeId: string | null = null;
  private searchQuery = '';
  private relationFilter: KnowledgeRelationType | 'all' = 'all';
  private focusPrereqIds = new Set<string>();
  private zoom = 1;
  private panX = 0;
  private panY = 0;
  private pendingDraft: KnowledgeGraphDraft | null = null;
  private pendingProposal: AiGraphCollaborationProposal | null = null;
  private statusMessage = '';
  private abortController = new AbortController();

  constructor(
    app: App,
    private readonly services: TutorRuntimeServices,
    private readonly options: KnowledgeGraphModalOptions = {},
  ) {
    super(app);
  }

  onOpen(): void {
    this.modalEl.addClass('st-kg-modal');
    this.titleEl.setText('Knowledge graph & collaborative mind maps');
    const kg = this.services.knowledgeGraph;
    if (!kg) {
      this.contentEl.createEl('p', { text: 'Knowledge graph service is not initialized.' });
      return;
    }
    const profileId = this.services.platformManagement?.getActiveProfile().id ?? 'default';
    const existing = kg.listGraphs({ profileId });
    this.activeGraphId = existing[0]?.id ?? null;
    this.render();
  }

  onClose(): void {
    this.abortController.abort();
    this.contentEl.empty();
  }

  private getProfileId(): string {
    return this.services.platformManagement?.getActiveProfile().id ?? 'default';
  }

  private setStatus(msg: string): void {
    this.statusMessage = msg;
    const statusEl = this.contentEl.querySelector('.st-kg-status');
    if (statusEl) statusEl.setText(msg);
  }

  private getActiveDoc(): KnowledgeGraphDocument | undefined {
    const kg = this.services.knowledgeGraph;
    return kg && this.activeGraphId ? kg.getGraph(this.activeGraphId) : undefined;
  }

  private render(): void {
    const { contentEl } = this;
    contentEl.empty();
    const kg = this.services.knowledgeGraph;
    if (!kg) return;

    const profileId = this.getProfileId();
    const graphs = kg.listGraphs({ profileId });
    if (this.activeGraphId && !graphs.some(g => g.id === this.activeGraphId)) {
      this.activeGraphId = graphs[0]?.id ?? null;
    }
    const doc = this.getActiveDoc();

    // Top bar: graph selector + create + AI generate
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
      this.render();
    };

    const addBtn = (host: HTMLElement, text: string, fn: () => void, disabled = false) => {
      const b = host.createEl('button', { text, attr: { type: 'button' } });
      b.disabled = disabled;
      b.onclick = fn;
      return b;
    };

    addBtn(topBar, 'New Graph', () => { void this.createBlankGraph('knowledge_graph'); });
    addBtn(topBar, 'New Mind Map', () => { void this.createBlankGraph('mind_map'); });
    addBtn(topBar, 'AI Generate from Note/Path', () => { void this.generateDraftFromContext(); });
    if (doc) {
      addBtn(topBar, 'Undo', () => { void this.runUndo(); }, !kg.canUndo(doc.id));
      addBtn(topBar, 'Redo', () => { void this.runRedo(); }, !kg.canRedo(doc.id));
      addBtn(topBar, 'Export Canvas', () => { void this.exportToCanvas(doc); });
      addBtn(topBar, 'Export Excalidraw', () => { void this.exportToExcalidraw(doc); });
    }

    contentEl.createDiv({ cls: 'st-kg-status', attr: { role: 'status', 'aria-live': 'polite' }, text: this.statusMessage });

    // Pending AI Draft Preview Banner (Slice 5.3 approval gate)
    if (this.pendingDraft) {
      const draft = this.pendingDraft;
      const banner = contentEl.createDiv({ cls: 'st-kg-banner' });
      banner.createEl('strong', {
        text: `AI draft preview: "${draft.graph.title}" — ${draft.graph.nodes.length} nodes, ${draft.graph.edges.length} relations (AI-inferred)`,
      });
      if (draft.duplicates.length > 0) {
        banner.createEl('p', { text: `Duplicate candidates detected: ${draft.duplicates.map(d => d.normalizedLabel).join(', ')}` });
      }
      const actions = banner.createDiv({ cls: 'st-book-actions' });
      addBtn(actions, 'Approve & Save Graph', () => {
        void kg.commitGraphDraft(draft.draftId).then(saved => {
          this.pendingDraft = null;
          this.activeGraphId = saved.id;
          this.setStatus(`Approved and saved "${saved.title}".`);
          this.render();
        });
      });
      addBtn(actions, 'Discard Draft', () => {
        this.pendingDraft = null;
        this.render();
      });
    }

    // Pending AI Collaborative Proposal Banner (Slice 5.4 in-place update preserving user edits)
    if (this.pendingProposal && doc) {
      const prop = this.pendingProposal;
      const banner = contentEl.createDiv({ cls: 'st-kg-banner' });
      banner.createEl('strong', { text: `AI Collaboration Proposal (${prop.action})` });
      if (prop.explanation) banner.createEl('p', { text: prop.explanation });
      if (prop.patch) {
        banner.createEl('p', { text: `${prop.patch.summary ?? 'In-place graph patch'} — preserves all manually edited nodes.` });
        const actions = banner.createDiv({ cls: 'st-book-actions' });
        addBtn(actions, 'Apply Patch In-Place', () => {
          void kg.applyPatch(doc.id, prop.patch!, 'ai')
            .then(() => {
              this.pendingProposal = null;
              this.setStatus('Applied AI patch in-place while preserving user edits.');
              this.render();
            })
            .catch((err: unknown) => {
              this.setStatus(`Could not apply patch: ${err instanceof Error ? err.message : String(err)}`);
            });
        });
        addBtn(actions, 'Cancel', () => { this.pendingProposal = null; this.render(); });
      } else {
        addBtn(banner, 'Dismiss', () => { this.pendingProposal = null; this.render(); });
      }
    }

    if (!doc) {
      contentEl.createEl('p', { text: 'Create a knowledge graph / mind map or generate one from your active note or learning path.' });
      return;
    }

    // Filter / Search / Zoom bar
    const filterBar = contentEl.createDiv({ cls: 'st-kg-toolbar' });
    const searchInput = filterBar.createEl('input', {
      attr: { type: 'search', placeholder: 'Search nodes...', 'aria-label': 'Search graph nodes' },
    });
    searchInput.value = this.searchQuery;
    searchInput.oninput = () => { this.searchQuery = searchInput.value; this.renderCanvasAndDetail(workspaceEl, doc); };

    const relSelect = filterBar.createEl('select', { attr: { 'aria-label': 'Filter relation type' } });
    relSelect.createEl('option', { text: 'All relations', value: 'all' });
    for (const rel of KNOWLEDGE_RELATION_TYPES) {
      const opt = relSelect.createEl('option', { text: rel, value: rel });
      if (this.relationFilter === rel) opt.selected = true;
    }
    relSelect.onchange = () => {
      this.relationFilter = relSelect.value as KnowledgeRelationType | 'all';
      this.renderCanvasAndDetail(workspaceEl, doc);
    };

    addBtn(filterBar, 'Zoom +', () => { this.zoom = Math.min(2.5, Number((this.zoom + 0.2).toFixed(2))); this.renderCanvasAndDetail(workspaceEl, doc); });
    addBtn(filterBar, 'Zoom -', () => { this.zoom = Math.max(0.4, Number((this.zoom - 0.2).toFixed(2))); this.renderCanvasAndDetail(workspaceEl, doc); });
    addBtn(filterBar, 'Reset View', () => { this.zoom = 1; this.panX = 0; this.panY = 0; this.focusPrereqIds.clear(); this.renderCanvasAndDetail(workspaceEl, doc); });
    addBtn(filterBar, 'AI Fill Gaps', () => { void this.proposeAi(doc, 'fill_gaps'); });

    const dups = detectDuplicateNodes(doc.nodes);
    if (dups.length > 0) {
      addBtn(filterBar, `Merge Duplicate (${dups.length})`, () => {
        const first = dups[0];
        void kg.applyPatch(doc.id, {
          expectedRevision: doc.revision,
          operations: [{ type: 'merge_nodes', primaryId: first.primaryId, duplicateId: first.duplicateId }],
        }, 'user')
          .then(() => {
            this.setStatus(`Merged duplicate concept "${first.normalizedLabel}".`);
            this.render();
          })
          .catch((err: unknown) => {
            this.setStatus(err instanceof Error ? err.message : String(err));
          });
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
            x: 110 + (idx % 4) * 180,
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
        this.render();
      });
    });

    const workspaceEl = contentEl.createDiv({ cls: 'st-kg-workspace' });
    this.renderCanvasAndDetail(workspaceEl, doc);
  }

  private renderCanvasAndDetail(workspaceEl: HTMLElement, doc: KnowledgeGraphDocument): void {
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
    const svg = canvasWrap.doc.createElementNS(SVG_NS, 'svg');
    const vbW = Math.round(760 / this.zoom);
    const vbH = Math.round(420 / this.zoom);
    svg.setAttribute('viewBox', `${Math.round(this.panX)} ${Math.round(this.panY)} ${vbW} ${vbH}`);
    svg.setAttribute('class', 'st-kg-svg');
    svg.setAttribute('aria-label', 'Interactive knowledge graph canvas');
    canvasWrap.append(svg);

    // Wheel zoom
    svg.addEventListener('wheel', event => {
      event.preventDefault();
      const delta = event.deltaY < 0 ? 0.15 : -0.15;
      this.zoom = Math.max(0.4, Math.min(2.5, Number((this.zoom + delta).toFixed(2))));
      this.renderCanvasAndDetail(workspaceEl, doc);
    }, { passive: false });

    // Background pan
    svg.addEventListener('pointerdown', event => {
      if (event.target !== svg) return;
      const startX = event.clientX;
      const startY = event.clientY;
      const origPanX = this.panX;
      const origPanY = this.panY;
      svg.setPointerCapture(event.pointerId);
      const ac = new AbortController();
      svg.addEventListener('pointermove', move => {
        this.panX = origPanX - (move.clientX - startX) / this.zoom;
        this.panY = origPanY - (move.clientY - startY) / this.zoom;
        svg.setAttribute('viewBox', `${Math.round(this.panX)} ${Math.round(this.panY)} ${vbW} ${vbH}`);
      }, { signal: ac.signal });
      svg.addEventListener('pointerup', () => ac.abort(), { once: true, signal: ac.signal });
      svg.addEventListener('pointercancel', () => ac.abort(), { once: true, signal: ac.signal });
    });

    const nodeMap = new Map(visibleNodes.map(n => [n.id, n]));

    // Render edges
    for (const edge of visibleEdges) {
      const a = nodeMap.get(edge.from);
      const b = nodeMap.get(edge.to);
      if (!a || !b) continue;
      const line = canvasWrap.doc.createElementNS(SVG_NS, 'line');
      line.setAttribute('x1', String(a.x));
      line.setAttribute('y1', String(a.y));
      line.setAttribute('x2', String(b.x));
      line.setAttribute('y2', String(b.y));
      line.setAttribute('class', `st-kg-edge st-kg-edge-${edge.relation}`);
      svg.append(line);

      const mid = canvasWrap.doc.createElementNS(SVG_NS, 'text');
      mid.setAttribute('x', String(Math.round((a.x + b.x) / 2)));
      mid.setAttribute('y', String(Math.round((a.y + b.y) / 2) - 4));
      mid.setAttribute('class', 'st-kg-edge-label');
      mid.textContent = edge.label || edge.relation;
      svg.append(mid);
    }

    // Render draggable nodes
    for (const node of visibleNodes) {
      const g = canvasWrap.doc.createElementNS(SVG_NS, 'g');
      const isSelected = node.id === this.selectedNodeId;
      const isSearchMatch = !q || node.label.toLowerCase().includes(q) || node.summary.toLowerCase().includes(q);
      const isPrereqFocus = this.focusPrereqIds.size === 0 || this.focusPrereqIds.has(node.id) || isSelected;
      g.setAttribute('transform', `translate(${node.x} ${node.y})`);
      g.setAttribute('tabindex', '0');
      g.setAttribute('role', 'button');
      g.setAttribute('aria-label', `${node.label} (${node.kind})`);
      g.setAttribute('class', `st-kg-node st-kg-kind-${node.kind}${isSelected ? ' is-selected' : ''}${!isSearchMatch || !isPrereqFocus ? ' is-dimmed' : ''}`);

      const rect = canvasWrap.doc.createElementNS(SVG_NS, 'rect');
      rect.setAttribute('x', '-72');
      rect.setAttribute('y', '-22');
      rect.setAttribute('width', '144');
      rect.setAttribute('height', '44');
      rect.setAttribute('rx', node.kind === 'term' ? '22' : '8');
      g.append(rect);

      const mastery = masteryMap.get(node.id);
      const badge = mastery
        ? mastery.mastered
          ? '✓ '
          : mastery.eligibleAttempts > 0
            ? '◐ '
            : '○ '
        : node.collapsed
          ? '▸ '
          : '';
      const text = canvasWrap.doc.createElementNS(SVG_NS, 'text');
      text.setAttribute('text-anchor', 'middle');
      text.setAttribute('dominant-baseline', 'central');
      const fullLabel = `${badge}${node.label}`;
      text.textContent = fullLabel.length > 20 ? `${fullLabel.slice(0, 19)}…` : fullLabel;
      g.append(text);
      svg.append(g);

      // Keyboard arrow nudge + Enter select
      g.addEventListener('keydown', event => {
        const delta = { ArrowLeft: [-16, 0], ArrowRight: [16, 0], ArrowUp: [0, -16], ArrowDown: [0, 16] }[event.key];
        if (delta) {
          event.preventDefault();
          void kg.applyPatch(doc.id, {
            expectedRevision: doc.revision,
            operations: [{ type: 'move_node', id: node.id, x: node.x + delta[0], y: node.y + delta[1] }],
          }, 'user').then(() => this.render());
        } else if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          this.selectedNodeId = node.id;
          this.renderCanvasAndDetail(workspaceEl, doc);
        }
      });

      // Pointer drag & click selection
      g.addEventListener('pointerdown', event => {
        event.stopPropagation();
        const box = svg.getBoundingClientRect();
        const scaleX = vbW / Math.max(1, box.width);
        const scaleY = vbH / Math.max(1, box.height);
        const startX = event.clientX;
        const startY = event.clientY;
        let moved = false;
        g.setPointerCapture(event.pointerId);
        const ac = new AbortController();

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
            }, 'user').then(() => this.render());
          } else {
            this.renderCanvasAndDetail(workspaceEl, doc);
          }
        }, { once: true, signal: ac.signal });

        g.addEventListener('pointercancel', () => { ac.abort(); this.renderCanvasAndDetail(workspaceEl, doc); }, { once: true, signal: ac.signal });
      });
    }

    // Node Detail & Graph-Based Learning Panel (Slice 5.2 & 5.5)
    const detailPanel = workspaceEl.createDiv({ cls: 'st-kg-detail' });
    const selected = this.selectedNodeId ? doc.nodes.find(n => n.id === this.selectedNodeId) : undefined;
    if (!selected) {
      detailPanel.createEl('p', { text: `Click any node (${doc.nodes.length} nodes, ${doc.edges.length} edges) to inspect details, edit relations, or start graph-based learning.` });
      return;
    }

    const detail = kg.getNodeLearningDetail(doc.id, selected.id);
    detailPanel.createEl('h4', { text: `${selected.label} [${selected.kind}]` });
    detailPanel.createEl('small', {
      text: `Provenance: ${selected.provenance}${selected.userEdited ? ' · User edited' : ''}${detail?.mastery ? ` · Mastery: ${Math.round(detail.mastery.score * 100)}% (${detail.mastery.mastered ? 'Mastered' : detail.mastery.status})` : ''}`,
    });

    // Edit Node fields
    const labelInput = detailPanel.createEl('input', { attr: { 'aria-label': 'Edit node label' } });
    labelInput.value = selected.label;
    const summaryInput = detailPanel.createEl('textarea', { attr: { 'aria-label': 'Edit node summary', rows: '2' } });
    summaryInput.value = selected.summary;
    const sourceInput = detailPanel.createEl('input', { attr: { placeholder: 'Linked vault note path (e.g. Notes/topic.md)', 'aria-label': 'Linked vault note path' } });
    sourceInput.value = selected.sourcePath ?? '';

    const editActions = detailPanel.createDiv({ cls: 'st-book-actions' });
    const mkBtn = (host: HTMLElement, text: string, fn: () => void) => {
      const b = host.createEl('button', { text, attr: { type: 'button' } });
      b.onclick = fn;
      return b;
    };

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
      }, 'user').then(() => { this.setStatus(`Updated "${labelInput.value}".`); this.render(); });
    });

    mkBtn(editActions, selected.collapsed ? 'Expand Branch' : 'Collapse Branch', () => {
      void kg.applyPatch(doc.id, {
        expectedRevision: doc.revision,
        operations: [{ type: 'toggle_collapse', id: selected.id }],
      }, 'user').then(() => this.render());
    });

    mkBtn(editActions, 'Delete Node', () => {
      void kg.applyPatch(doc.id, {
        expectedRevision: doc.revision,
        operations: [{ type: 'delete_node', id: selected.id }],
      }, 'user').then(() => { this.selectedNodeId = null; this.render(); });
    });

    // Add Relation from selected node
    const relRow = detailPanel.createDiv({ cls: 'st-book-actions' });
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
        .catch((err: unknown) => { this.setStatus(err instanceof Error ? err.message : String(err)); });
    });

    // Graph-Based Learning Actions (Slice 5.5 — never mutates MasteryEngine on browse/edit)
    const learnBar = detailPanel.createDiv({ cls: 'st-book-actions' });
    if (selected.sourcePath) {
      mkBtn(learnBar, 'Open Source Note', () => {
        void this.app.workspace.openLinkText(selected.sourcePath!, '');
        this.close();
      });
    }
    mkBtn(learnBar, 'Trace Prerequisites', () => {
      const ancestors = tracePrerequisiteAncestors(doc, selected.id);
      this.focusPrereqIds = new Set(ancestors.map(a => a.id));
      this.setStatus(ancestors.length > 0
        ? `Prerequisites for "${selected.label}": ${ancestors.map(a => a.label).join(' -> ')}`
        : `No prerequisite nodes linked to "${selected.label}".`);
      this.renderCanvasAndDetail(workspaceEl, doc);
    });
    mkBtn(learnBar, 'AI Expand Branch', () => { void this.proposeAi(doc, 'expand_branch', selected.id); });
    mkBtn(learnBar, 'Explain with AI', () => {
      const prompt = `Explain the concept "${selected.label}" (${selected.kind}) in the context of "${doc.title}".${selected.summary ? ` Notes: ${selected.summary}` : ''}${selected.sourcePath ? ` Source: ${selected.sourcePath}` : ''}`;
      if (this.options.onSendToTutor) {
        void this.options.onSendToTutor(prompt);
        this.close();
      } else {
        void this.proposeAi(doc, 'explain_relation', selected.id);
      }
    });
    mkBtn(learnBar, 'Practice Quiz', () => {
      if (this.options.onOpenLearningDashboard) {
        this.options.onOpenLearningDashboard();
        this.close();
      } else {
        this.setStatus('Open Learning Dashboard to launch assessment for this node.');
      }
    });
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

  private async generateDraftFromContext(): Promise<void> {
    const kg = this.services.knowledgeGraph;
    if (!kg) return;
    this.setStatus('Generating AI Knowledge Graph draft...');
    const activeFile = this.app.workspace.getActiveFile();
    const sources = [];
    if (activeFile && activeFile.extension === 'md') {
      const content = await this.app.vault.cachedRead(activeFile);
      sources.push({ title: activeFile.basename, path: activeFile.path, content: content.slice(0, 3000) });
    }
    const draft = await kg.generateGraphDraft({
      title: activeFile ? `${activeFile.basename} Knowledge Graph` : 'Learning Path Knowledge Graph',
      mode: 'knowledge_graph',
      profileId: this.getProfileId(),
      sessionId: this.options.sessionId ?? undefined,
      topicId: this.options.activeTopicId || undefined,
      sources,
    }, this.abortController.signal);
    if (this.abortController.signal.aborted) return;
    this.pendingDraft = draft;
    this.setStatus(`Draft ready (${draft.graph.nodes.length} nodes). Review and approve to save.`);
    this.render();
  }

  private async proposeAi(
    doc: KnowledgeGraphDocument,
    action: 'expand_branch' | 'fill_gaps' | 'explain_relation',
    targetNodeId?: string,
  ): Promise<void> {
    const kg = this.services.knowledgeGraph;
    if (!kg) return;
    this.setStatus(`Running AI ${action}...`);
    const proposal = await kg.proposeAiCollaboration({
      graphId: doc.id,
      action,
      targetNodeId,
    }, this.abortController.signal);
    if (this.abortController.signal.aborted) return;
    this.pendingProposal = proposal;
    this.setStatus(`AI ${action} ready for review.`);
    this.render();
  }

  private async runUndo(): Promise<void> {
    const kg = this.services.knowledgeGraph;
    if (!kg || !this.activeGraphId) return;
    await kg.undo(this.activeGraphId);
    this.render();
  }

  private async runRedo(): Promise<void> {
    const kg = this.services.knowledgeGraph;
    if (!kg || !this.activeGraphId) return;
    await kg.redo(this.activeGraphId);
    this.render();
  }

  private async exportToCanvas(doc: KnowledgeGraphDocument): Promise<void> {
    const kg = this.services.knowledgeGraph;
    if (!kg) return;
    const safeName = doc.title.replace(/[\\/:*?"<>|]/g, '-').slice(0, 60) || doc.id;
    const path = `${safeName}.canvas`;
    const canvas = new CanvasIntegration(this.app);
    const ops = toEcosystemOperations(doc, 'canvas');
    const existing = this.app.vault.getAbstractFileByPath(path);
    if (existing instanceof TFile) {
      new Notice(`Canvas "${path}" already exists. Rename graph or remove existing file before exporting.`);
      return;
    }
    const created = await canvas.create(path, ops);
    const raw = await this.app.vault.read(created);
    await kg.recordLinkedExport(doc.id, 'canvas_linked', created.path, revisionOf(raw));
    new Notice(`Exported Knowledge Graph to ${created.path}`);
    this.setStatus(`Exported to Obsidian Canvas: ${created.path}`);
  }

  private async exportToExcalidraw(doc: KnowledgeGraphDocument): Promise<void> {
    const kg = this.services.knowledgeGraph;
    if (!kg) return;
    const safeName = doc.title.replace(/[\\/:*?"<>|]/g, '-').slice(0, 60) || doc.id;
    const excalidraw = new ExcalidrawIntegration(this.app);
    const ops = toEcosystemOperations(doc, 'excalidraw');
    try {
      const result = await excalidraw.create(`${safeName}.excalidraw.md`, ops, this.abortController.signal);
      const createdFile = this.app.vault.getAbstractFileByPath(result.path);
      const rev = createdFile instanceof TFile ? revisionOf(await this.app.vault.read(createdFile)) : undefined;
      await kg.recordLinkedExport(doc.id, 'excalidraw_linked', result.path, rev);
      new Notice(`Exported Knowledge Graph to Excalidraw: ${result.path}`);
      this.setStatus(`Exported to Excalidraw: ${result.path}`);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      new Notice(`Excalidraw export unavailable: ${msg}`);
      this.setStatus(`Excalidraw export unavailable: ${msg}`);
    }
  }
}
