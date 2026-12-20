import type { ConceptGraphModel } from '@/core/interactive/BookBlockBehaviors';
import {
  buildConceptMermaid,
  buildDeepDivePrompt,
  buildErrorRemediationPrompt,
  buildInteractiveSurface,
  checkSequenceOrder,
  ERROR_CAUSE_CATEGORIES,
  type ErrorCauseCategory,
  formatProgressDashboardSummary,
  getConceptNeighbors,
  normalizeConceptGraph,
  normalizeDeepDiveLayers,
  normalizeFlashcards,
  normalizeOutlineItems,
  normalizeTimelineSteps,
  parseErrorDiagnosisState,
  parseFlashcardProgress,
  parseIndexSet,
  type ProgressDashboardSnapshot,
  recordErrorDiagnosis,
  reviewFlashcardItem,
  serializeIndexSet,
  summarizeFlashcardDeck,
  type TopicObjectiveSnapshot,
} from '@/core/interactive/BookBlockBehaviors';
import { guidedMode } from '@/core/interactive/GuidedAssessment';
import { decodeSurface, decodeSurfaceValue, type SurfaceDescription } from '@/core/interactive/SurfaceProtocol';
import type { KnowledgeGraphDocument, NodeMasteryOverlay } from '@/core/knowledge/KnowledgeGraphModels';
import { bookContract } from '@/core/surfaces/BookRegistry';
import type { BookBlock } from '@/core/surfaces/SurfaceModels';

export interface BookGraphControls {
  knowledgeGraph?(id?: string, linkedId?: string): {
    doc: KnowledgeGraphDocument;
    overlay: ReadonlyMap<string, NodeMasteryOverlay>;
    selectedNodeId?: string;
  } | undefined;
  onSelectGraphNode?(graphId: string, nodeId: string): void;
  openInKnowledgeGraph?(options: {
    graphId?: string;
    nodeId?: string;
    seedFromBlock?: ConceptGraphModel & { title: string };
  }): Promise<string | undefined>;
  subscribeGraph?(listener: () => void): void;
}

export interface BookContentControls extends BookGraphControls {
  get(name: string): string | undefined;
  put(name: string, value: string): void;
  mount(el: HTMLElement, surface: SurfaceDescription): void;
  media(path: string): string | undefined;
  progress(): string;
  topic(): string;
  errors?(): readonly string[];
  dashboard?(): ProgressDashboardSnapshot | undefined;
  topicObjectives?(): readonly TopicObjectiveSnapshot[];
  askTutor?(prompt: string): void;
}

const CAUSE_LABELS: Record<ErrorCauseCategory, string> = {
  conceptual_gap: 'Conceptual Gap',
  procedure_error: 'Procedure Error',
  misread_question: 'Misread Question',
  careless_slip: 'Careless Slip',
};

export function renderContent(parent: HTMLElement, block: BookBlock, api: BookContentControls) {
  const spec = bookContract(block.type);
  if (!spec) { parent.createEl('p', { text: 'Unsupported block type' }); return; }
  const data = block.data ?? {};
  const details = parent.createEl('details', { cls: `st-book-block st-book-block-${spec.controller}` });
  details.createEl('summary', { text: block.title || block.type });
  details.open = api.get('open') !== '0' && (block.type !== 'deep_dive' || api.get('open') === '1');
  details.ontoggle = () => api.put('open', details.open ? '1' : '0');
  const el = details.createDiv({ cls: 'st-book-block-body' });
  const content = api.get('body') ?? block.content;
  const action = (host: HTMLElement, name: string, fn: () => void) => {
    const btn = host.createEl('button', { text: name, attr: { type: 'button' } });
    btn.onclick = fn;
    return btn;
  };
  const show = (text: string, host: HTMLElement = el) => host.createEl('p', { text });
  const mount = (value: unknown, host: HTMLElement = el) => {
    const surface = typeof value === 'string' ? decodeSurface(value) : decodeSurfaceValue(value);
    if (guidedMode(block.type)) {
      const base = surface?.kind === 'quiz' ? surface : undefined;
      api.mount(host, {
        version: 1,
        kind: 'quiz',
        id: base?.id ?? `guided_${block.id}`,
        mode: block.type,
        title: base?.title ?? block.title,
        topicId: api.topic() || base?.topicId || undefined,
        subject: base?.subject ?? content.slice(0, 180),
        ...(base?.hints ? { hints: base.hints } : {}),
      });
    } else if (surface) api.mount(host, surface);
    else show('Invalid interactive component — regenerate to repair.', host);
  };
  const asset = (ext: RegExp) => {
    const path = data.path ?? data.filename;
    if (typeof path !== 'string') return;
    return ext.test(path) ? api.media(path) : undefined;
  };

  switch (spec.controller) {
    case 'aside':
    case 'note':
    case 'prose': {
      if (spec.controller === 'aside' && typeof data.variant === 'string' && data.variant.trim()) {
        el.createEl('small', { text: `[${data.variant.trim().toUpperCase()}]` });
      }
      const out = el.createEl(spec.controller === 'aside' ? 'blockquote' : 'p', { text: content });
      if (!spec.editable) break;
      const input = el.createEl('textarea', { attr: { 'aria-label': 'Edit personal version' } });
      input.value = content;
      const status = el.createEl('small');
      const history = [content];
      let cursor = 0;
      const apply = (noteText = '') => {
        input.value = history[cursor];
        out.setText(input.value);
        api.put('body', input.value);
        status.setText(noteText);
      };
      const bar = el.createDiv({ cls: 'st-book-actions' });
      action(bar, 'Save personal version', () => { history.splice(++cursor, Infinity, input.value); apply('Saved'); });
      action(bar, 'Undo', () => { if (cursor) { cursor--; apply('Undone'); } });
      action(bar, 'Redo', () => { if (cursor + 1 < history.length) { cursor++; apply('Redone'); } });
      break;
    }

    case 'source': {
      const lang = typeof data.language === 'string' && data.language.trim() ? data.language.trim() : 'code';
      const lines = content ? content.split('\n').length : 0;
      el.createEl('small', { text: `${lang} · ${lines} lines` });
      el.createEl('pre').createEl('code', { text: content });
      const bar = el.createDiv({ cls: 'st-book-actions' });
      const status = el.createEl('small', { attr: { role: 'status', 'aria-live': 'polite' } });
      action(bar, 'Copy code', () => {
        void navigator.clipboard.writeText(content)
          .then(() => status.setText('Copied'))
          .catch(() => status.setText('Copy failed'));
      });
      if (api.askTutor && content.trim()) {
        action(bar, 'Explain code with Tutor', () => {
          api.askTutor?.(`Explain this ${lang} code step by step and highlight key invariants:\n\`\`\`${lang}\n${content.slice(0, 1500)}\n\`\`\``);
        });
      }
      break;
    }

    case 'video': {
      const src = asset(/\.(mp4|webm|ogv)$/i);
      if (!src) { show(content || 'Local video asset required.'); break; }
      const video = el.createEl('video', { attr: { src, controls: '' } });
      video.onloadedmetadata = () => {
        video.currentTime = Number(api.get('time')) || 0;
        const savedRate = Number(api.get('rate'));
        if (savedRate >= 0.5 && savedRate <= 2) video.playbackRate = savedRate;
      };
      video.onpause = () => api.put('time', String(video.currentTime));
      const bar = el.createDiv({ cls: 'st-book-actions' });
      for (const rate of [0.75, 1, 1.25, 1.5]) {
        action(bar, `${rate}x`, () => { video.playbackRate = rate; api.put('rate', String(rate)); });
      }
      const bookmarkStatus = el.createEl('small', { text: api.get('bookmark') ? `Bookmark: ${api.get('bookmark')}` : '' });
      action(bar, 'Bookmark timestamp', () => {
        const label = `${Math.floor(video.currentTime)}s`;
        api.put('bookmark', label);
        bookmarkStatus.setText(`Bookmark: ${label}`);
      });
      break;
    }

    case 'diagram': {
      const src = asset(/\.(png|jpe?g|webp|gif)$/i);
      if (src) el.createEl('img', { attr: { src, alt: content || block.title || 'Figure' } });
      else mount(data.surface ?? (data.mermaid ? { version: 1, kind: 'mermaid', id: `diagram_${block.id}`, diagram: data.mermaid } : content));
      if (typeof data.caption === 'string' && data.caption.trim()) {
        el.createEl('figcaption', { text: data.caption.trim() });
      }
      break;
    }

    case 'experiment': {
      const surface = buildInteractiveSurface(block.id, block.title, content, data);
      if (surface) api.mount(el, surface);
      else show('Invalid simulation payload — regenerate to repair.');
      const labNotes = el.createDiv({ cls: 'st-book-lab-log' });
      const hypothesis = labNotes.createEl('input', {
        attr: { placeholder: 'Prediction / hypothesis before running...', 'aria-label': 'Simulation hypothesis' },
      });
      hypothesis.value = api.get('hypothesis') ?? '';
      hypothesis.oninput = () => api.put('hypothesis', hypothesis.value);
      const observation = labNotes.createEl('textarea', {
        attr: { placeholder: 'Record what changed when you adjusted parameters...', 'aria-label': 'Simulation observation', rows: '2' },
      });
      observation.value = api.get('observation') ?? '';
      observation.oninput = () => api.put('observation', observation.value);
      break;
    }

    case 'progress': {
      const summaryEl = show('');
      summaryEl.setAttribute('role', 'status');
      summaryEl.setAttribute('aria-live', 'polite');
      const listEl = el.createDiv({ cls: 'st-book-progress-list' });
      const renderSnapshot = () => {
        listEl.empty();
        const snapshot = api.dashboard?.();
        if (!snapshot) {
          summaryEl.setText(api.progress() || 'Select a learning path to view live mastery and review progress.');
          return;
        }
        summaryEl.setText(formatProgressDashboardSummary(snapshot));
        for (const row of snapshot.kpRows) {
          const badge = row.status === 'mastered' ? '[MASTERED]' : row.status === 'in_progress' ? '[IN PROGRESS]' : '[NOT STARTED]';
          listEl.createDiv({
            cls: `st-book-progress-row st-book-status-${row.status}`,
            text: `${badge} ${row.title} (${row.knowledgeType}) — ${row.scorePct}%`,
          });
        }
      };
      details.addEventListener('st-book-progress-refresh', renderSnapshot);
      renderSnapshot();
      const bar = el.createDiv({ cls: 'st-book-actions' });
      action(bar, 'Refresh learning evidence', renderSnapshot);
      break;
    }

    case 'correction': {
      const errorList = api.errors?.() ?? [];
      let diagnosisState = parseErrorDiagnosisState(api.get('diagnosis'));
      const errorPanel = el.createDiv({ cls: 'st-book-error-diagnosis' });
      const renderErrors = () => {
        errorPanel.empty();
        const items = errorList.length > 0 ? errorList : content.trim() ? [content.trim()] : [];
        if (items.length === 0) {
          show('No recorded errors for this topic yet. Complete practice or quizzes to populate error diagnosis.', errorPanel);
          return;
        }
        const resolvedCount = items.filter((_, i) => diagnosisState[`err_${i}`]?.resolved).length;
        errorPanel.createEl('small', { text: `Recorded errors: ${items.length} · Diagnosed & resolved: ${resolvedCount}/${items.length}` });
        items.forEach((errText, i) => {
          const errKey = `err_${i}`;
          const saved = diagnosisState[errKey];
          const card = errorPanel.createDiv({ cls: 'st-book-error-item' });
          card.createEl('p', { text: `${saved?.resolved ? '[Resolved] ' : ''}${errText}` });
          const causeSelect = card.createEl('select', { attr: { 'aria-label': 'Error root cause' } });
          for (const cat of ERROR_CAUSE_CATEGORIES) {
            const opt = causeSelect.createEl('option', { text: CAUSE_LABELS[cat], value: cat });
            if ((saved?.cause ?? 'conceptual_gap') === cat) opt.selected = true;
          }
          const reflection = card.createEl('input', {
            attr: { placeholder: 'Why did this mistake happen and how to avoid it?', 'aria-label': 'Error reflection' },
          });
          reflection.value = saved?.reflection ?? '';
          const bar = card.createDiv({ cls: 'st-book-actions' });
          action(bar, 'Save diagnosis', () => {
            diagnosisState = recordErrorDiagnosis(
              diagnosisState,
              errKey,
              causeSelect.value as ErrorCauseCategory,
              reflection.value,
              saved?.resolved ?? false,
            );
            api.put('diagnosis', JSON.stringify(diagnosisState));
            renderErrors();
          });
          action(bar, saved?.resolved ? 'Reopen' : 'Mark resolved', () => {
            diagnosisState = recordErrorDiagnosis(
              diagnosisState,
              errKey,
              causeSelect.value as ErrorCauseCategory,
              reflection.value,
              !(saved?.resolved ?? false),
            );
            api.put('diagnosis', JSON.stringify(diagnosisState));
            renderErrors();
          });
          if (api.askTutor) {
            action(bar, 'Remediate with Tutor', () => {
              api.askTutor?.(buildErrorRemediationPrompt(errText, causeSelect.value as ErrorCauseCategory, reflection.value));
            });
          }
        });
      };
      renderErrors();
      if (data.surface || content.trim()) {
        mount(data.surface ?? {
          version: 1,
          kind: 'quiz',
          id: `correction_${block.id}`,
          subject: content.slice(0, 180) || errorList[0]?.slice(0, 180) || 'Error remediation check',
          topicId: api.topic() || undefined,
        });
      }
      break;
    }

    case 'baseline':
    case 'diagnose':
    case 'check':
    case 'exam':
    case 'recall':
      show(content);
      mount(data.surface ?? {
        version: 1,
        kind: 'quiz',
        id: `quiz_${block.id}`,
        subject: content.slice(0, 180),
        topicId: api.topic() || undefined,
        hints: data.hints,
      });
      break;

    case 'disclosure': {
      const layers = normalizeDeepDiveLayers(content, data);
      if (content && !layers.some(l => l.body === content)) show(content);
      if (layers.length === 0) break;
      let revealed = Math.max(0, Math.min(layers.length, Number(api.get('revealed')) || (api.get('answer') === '1' ? layers.length : 0)));
      const layerHost = el.createDiv({ cls: 'st-book-deep-dive-layers' });
      const statusEl = el.createEl('small', { attr: { role: 'status', 'aria-live': 'polite' } });
      const bar = el.createDiv({ cls: 'st-book-actions' });
      const renderLayers = () => {
        layerHost.empty();
        for (let i = 0; i < revealed; i++) {
          const item = layers[i];
          const section = layerHost.createDiv({ cls: 'st-book-deep-dive-layer' });
          section.createEl('strong', { text: `${i + 1}. ${item.title}` });
          section.createEl('p', { text: item.body });
        }
        const understood = api.get('understood') === '1';
        statusEl.setText(`Revealed ${revealed}/${layers.length}${understood ? ' · Understood' : ''}`);
      };
      action(bar, 'Reveal next step', () => {
        if (revealed < layers.length) {
          revealed++;
          api.put('revealed', String(revealed));
          renderLayers();
        }
      });
      action(bar, 'Reveal all', () => {
        revealed = layers.length;
        api.put('revealed', String(revealed));
        renderLayers();
      });
      action(bar, 'Collapse', () => {
        revealed = 0;
        api.put('revealed', '0');
        renderLayers();
      });
      action(bar, 'Mark understood', () => {
        const next = api.get('understood') === '1' ? '0' : '1';
        api.put('understood', next);
        renderLayers();
      });
      if (api.askTutor) {
        action(bar, 'Socratic follow-up', () => {
          const excerpt = layers[Math.max(0, revealed - 1)]?.body ?? content;
          api.askTutor?.(buildDeepDivePrompt(block.title ?? 'Deep Dive', excerpt));
        });
      }
      renderLayers();
      break;
    }

    case 'cards': {
      const cards = normalizeFlashcards(data);
      if (cards.length === 0) { show(content || 'No flashcards in this block.'); break; }
      let progressMap = parseFlashcardProgress(api.get('card_progress'));
      let filterMissed = api.get('card_missed_only') === '1';
      let currentIdx = Math.max(0, Number(api.get('item')) || 0);
      let flipped = api.get('card_flipped') === '1';
      const deckEl = el.createDiv({ cls: 'st-book-flashcards' });

      const renderDeck = () => {
        deckEl.empty();
        const summary = summarizeFlashcardDeck(cards, progressMap);
        deckEl.createEl('small', {
          attr: { role: 'status', 'aria-live': 'polite' },
          text: `Cards: ${summary.total} · Reviewed: ${summary.reviewed} · Remembered: ${summary.remembered} · Needs review: ${summary.needsReview}`,
        });
        const visible = filterMissed
          ? cards.filter(c => !progressMap[c.id] || progressMap[c.id].needsReview)
          : cards;
        const barTop = deckEl.createDiv({ cls: 'st-book-actions' });
        action(barTop, filterMissed ? 'Show all cards' : 'Review missed only', () => {
          filterMissed = !filterMissed;
          currentIdx = 0;
          flipped = false;
          api.put('card_missed_only', filterMissed ? '1' : '0');
          api.put('item', '0');
          api.put('card_flipped', '0');
          renderDeck();
        });
        if (visible.length === 0) {
          show('All cards remembered in this deck.', deckEl);
          return;
        }
        currentIdx = Math.min(currentIdx, visible.length - 1);
        const card = visible[currentIdx];
        const progress = progressMap[card.id];
        deckEl.createDiv({
          text: `Card ${currentIdx + 1}/${visible.length}${progress ? ` · Self-check streak ${progress.streak} (book-local · not formal SRS)` : ' · New (book-local self-check)'}`,
        });
        const face = deckEl.createDiv({ cls: 'st-book-flashcard-face' });
        face.createEl('strong', { text: card.front });
        if (card.hint && !flipped) {
          const hintEl = face.createEl('small');
          const hintBar = face.createDiv({ cls: 'st-book-actions' });
          action(hintBar, 'Show hint', () => hintEl.setText(`Hint: ${card.hint}`));
        }
        if (flipped) {
          face.createEl('p', { text: card.back });
        }
        const bar = deckEl.createDiv({ cls: 'st-book-actions' });
        action(bar, flipped ? 'Hide answer' : 'Reveal answer', () => {
          flipped = !flipped;
          api.put('card_flipped', flipped ? '1' : '0');
          renderDeck();
        });
        if (flipped) {
          action(bar, 'Needs review', () => {
            progressMap = reviewFlashcardItem(progressMap, card.id, false);
            api.put('card_progress', JSON.stringify(progressMap));
            flipped = false;
            currentIdx = (currentIdx + 1) % visible.length;
            api.put('item', String(currentIdx));
            api.put('card_flipped', '0');
            renderDeck();
          });
          action(bar, 'Remembered', () => {
            progressMap = reviewFlashcardItem(progressMap, card.id, true);
            api.put('card_progress', JSON.stringify(progressMap));
            flipped = false;
            currentIdx = (currentIdx + 1) % visible.length;
            api.put('item', String(currentIdx));
            api.put('card_flipped', '0');
            renderDeck();
          });
        }
        action(bar, 'Prev', () => {
          currentIdx = (currentIdx - 1 + visible.length) % visible.length;
          flipped = false;
          api.put('item', String(currentIdx));
          api.put('card_flipped', '0');
          renderDeck();
        });
        action(bar, 'Next', () => {
          currentIdx = (currentIdx + 1) % visible.length;
          flipped = false;
          api.put('item', String(currentIdx));
          api.put('card_flipped', '0');
          renderDeck();
        });
      };
      renderDeck();
      break;
    }

    case 'sequence': {
      const steps = normalizeTimelineSteps(data);
      if (steps.length === 0) { show(content || 'No timeline steps defined.'); break; }
      const completed = parseIndexSet(api.get('timeline_done'));
      let current = Math.min(Math.max(0, Number(api.get('item')) || 0), steps.length - 1);
      let quizMode = false;
      let quizFeedback = '';
      const host = el.createDiv({ cls: 'st-book-timeline' });

      const renderTimeline = () => {
        host.empty();
        host.createEl('small', { text: `Step ${current + 1}/${steps.length} · Completed ${completed.size}/${steps.length}` });
        const nav = host.createDiv({ cls: 'st-book-actions' });
        steps.forEach((step, idx) => {
          const mark = completed.has(idx) ? '✓ ' : '';
          const btn = action(nav, `${mark}${idx + 1}. ${step.label}`, () => {
            current = idx;
            quizMode = false;
            quizFeedback = '';
            api.put('item', String(current));
            renderTimeline();
          });
          if (idx === current) {
            btn.addClass('is-active');
            btn.setAttribute('aria-current', 'step');
          }
        });
        const step = steps[current];
        host.createEl('strong', { text: step.date ? `${step.date} — ${step.label}` : step.label });
        host.createEl('p', { text: step.detail });
        if (step.takeaway) host.createEl('small', { text: `Takeaway: ${step.takeaway}` });

        const bar = host.createDiv({ cls: 'st-book-actions' });
        const prevBtn = action(bar, 'Previous step', () => {
          if (current > 0) { current--; api.put('item', String(current)); renderTimeline(); }
        });
        prevBtn.disabled = current === 0;
        const nextBtn = action(bar, 'Next step', () => {
          if (current + 1 < steps.length) { current++; api.put('item', String(current)); renderTimeline(); }
        });
        nextBtn.disabled = current + 1 >= steps.length;
        action(bar, completed.has(current) ? 'Mark incomplete' : 'Mark step understood', () => {
          if (completed.has(current)) completed.delete(current);
          else completed.add(current);
          api.put('timeline_done', serializeIndexSet(completed));
          renderTimeline();
        });
        if (current + 1 < steps.length) {
          action(bar, quizMode ? 'Close order check' : 'Quiz: what comes next?', () => {
            quizMode = !quizMode;
            quizFeedback = '';
            renderTimeline();
          });
        }
        if (quizMode && current + 1 < steps.length) {
          const quizBox = host.createDiv({ cls: 'st-book-timeline-quiz' });
          quizBox.createEl('p', { text: `Which step immediately follows "${step.label}"?` });
          const choices = steps
            .map((candidate, idx) => ({ candidate, idx }))
            .filter(({ idx }) => idx !== current);
          for (const { candidate, idx } of choices) {
            action(quizBox, candidate.label, () => {
              const check = checkSequenceOrder(steps, current, idx);
              quizFeedback = check.correct
                ? `Correct! "${check.expectedLabel}" comes next.`
                : `Not quite — after "${step.label}" comes "${check.expectedLabel}".`;
              renderTimeline();
            });
          }
          if (quizFeedback) quizBox.createEl('p', { text: quizFeedback });
        }
      };
      renderTimeline();
      break;
    }

    case 'relations': {
      let inline = false;
      const renderRelations = () => {
        const id = typeof data.graphId === 'string' ? data.graphId : undefined;
        const live = api.knowledgeGraph?.(id, api.get('linked_graph'));
        if (!live && inline) return;
        inline = !live;
        el.empty();
        if (live) {
          const { doc, overlay, selectedNodeId } = live;
          const host = el.createDiv({ cls: 'st-book-concept-graph' });
          host.createEl('strong', { text: doc.title });
          const labels = new Map(doc.nodes.map(node => [node.id, node.label]));
          for (const node of doc.nodes) {
            const row = host.createDiv({ cls: 'st-book-actions' });
            const button = action(row, node.label, () => api.onSelectGraphNode?.(doc.id, node.id));
            button.setAttribute('aria-pressed', String(selectedNodeId === node.id));
            row.createEl('small', { cls: 'st-kg-badge', text: node.provenance });
            const mastery = overlay.get(node.id);
            if (mastery) row.createEl('small', { text: Math.round(mastery.score * 100) + '%' });
            if (selectedNodeId === node.id && node.summary) show(node.summary, row);
          }
          for (const edge of doc.edges) {
            const row = host.createDiv({ text: [labels.get(edge.from), edge.label || edge.relation, labels.get(edge.to)].join(' → ') });
            row.createEl('small', { cls: 'st-kg-badge', text: edge.provenance });
          }
          action(host, 'Open in Knowledge Graph', () => {
            void api.openInKnowledgeGraph?.({ graphId: doc.id, nodeId: selectedNodeId });
          });
          return;
        }
        renderInline();
      };
      const renderInline = () => {
        const graph = normalizeConceptGraph(data, api.topicObjectives?.() ?? []);
        let selectedId = api.get('graph_selected') ?? graph.nodes[0]?.id;
        if (api.openInKnowledgeGraph) {
          const create = action(el, 'Open / Create in Knowledge Graph', () => {
            create.disabled = true;
            void api.openInKnowledgeGraph?.({
              nodeId: selectedId,
              seedFromBlock: { ...graph, title: block.title || 'Concept graph' },
            }).then(id => {
              if (id && el.isConnected) { api.put('linked_graph', id); renderRelations(); }
            }).catch(() => show('Could not create graph. Check the prerequisite links.'))
              .finally(() => { create.disabled = false; });
          });
        }
        if (graph.nodes.length === 0) { show(content || 'No concept graph nodes available.'); return; }
        const visited = parseIndexSet(api.get('graph_visited'));

        if (!graph.nodes.some(n => n.id === selectedId)) selectedId = graph.nodes[0].id;
        let showDiagram = api.get('graph_diagram') === '1';
        let diagramMounted = false;
        const mermaid = buildConceptMermaid(graph);
        const host = el.createDiv({ cls: 'st-book-concept-graph' });
        const diagramHost = el.createDiv({ cls: 'st-book-concept-diagram' });
        const syncDiagram = () => {
          diagramHost.hidden = !showDiagram;
          if (showDiagram && mermaid && !diagramMounted) {
            diagramMounted = true;
            api.mount(diagramHost, { version: 1, kind: 'mermaid', id: `graph_${block.id}`, diagram: mermaid });
          }
        };

        const renderGraph = () => {
          host.empty();
          const selectedIdx = graph.nodes.findIndex(n => n.id === selectedId);
          if (selectedIdx >= 0) {
            visited.add(selectedIdx);
            api.put('graph_visited', serializeIndexSet(visited));
          }
          host.createEl('small', {
            text: `Concepts: ${graph.nodes.length} · Links: ${graph.edges.length} · Explored: ${visited.size}/${graph.nodes.length}`,
          });
          const nodeBar = host.createDiv({ cls: 'st-book-actions' });
          for (const node of graph.nodes) {
            const badge = node.mastery === 'mastered' ? '✓ ' : node.mastery === 'in_progress' ? '◐ ' : '';
            const btn = action(nodeBar, `${badge}${node.label}`, () => {
              selectedId = node.id;
              api.put('graph_selected', selectedId);
              renderGraph();
            });
            const isSelected = node.id === selectedId;
            btn.setAttribute('aria-pressed', isSelected ? 'true' : 'false');
            if (isSelected) btn.addClass('is-active');
          }
          const activeNode = graph.nodes.find(n => n.id === selectedId) ?? graph.nodes[0];
          const detail = host.createDiv({ cls: 'st-book-concept-detail' });
          const scoreSuffix = typeof activeNode.score === 'number' ? ` (${activeNode.score}%)` : '';
          detail.createEl('strong', { text: `${activeNode.label}${scoreSuffix}` });
          if (activeNode.description) detail.createEl('p', { text: activeNode.description });
          const { prerequisites, unlocks } = getConceptNeighbors(graph, activeNode.id);
          if (prerequisites.length > 0) {
            const preBar = detail.createDiv({ cls: 'st-book-actions' });
            preBar.createEl('small', { text: 'Depends on: ' });
            for (const pre of prerequisites) {
              action(preBar, pre.label, () => {
                selectedId = pre.id;
                api.put('graph_selected', selectedId);
                renderGraph();
              });
            }
          }
          if (unlocks.length > 0) {
            const nextBar = detail.createDiv({ cls: 'st-book-actions' });
            nextBar.createEl('small', { text: 'Unlocks: ' });
            for (const next of unlocks) {
              action(nextBar, next.label, () => {
                selectedId = next.id;
                api.put('graph_selected', selectedId);
                renderGraph();
              });
            }
          }
          if (mermaid) {
            action(detail, showDiagram ? 'Hide diagram' : 'Show visual diagram', () => {
              showDiagram = !showDiagram;
              api.put('graph_diagram', showDiagram ? '1' : '0');
              syncDiagram();
              renderGraph();
            });
          }
          syncDiagram();
        };
        renderGraph();
      };
      renderRelations();
      api.subscribeGraph?.(renderRelations);
      break;
    }

    case 'outline': {
      if (content) show(content);
      const items = normalizeOutlineItems(data);
      if (items.length === 0) break;
      const done = parseIndexSet(api.get('outline_done'));
      let current = Math.min(Math.max(0, Number(api.get('item')) || 0), items.length - 1);
      const host = el.createDiv({ cls: 'st-book-outline' });
      const renderOutline = () => {
        host.empty();
        host.createEl('small', { text: `Sections read: ${done.size}/${items.length}` });
        const nav = host.createDiv({ cls: 'st-book-actions' });
        items.forEach((item, i) => {
          const btn = action(nav, `${done.has(i) ? '✓ ' : ''}${item.title}`, () => {
            current = i;
            api.put('item', String(i));
            renderOutline();
          });
          if (i === current) {
            btn.addClass('is-active');
            btn.setAttribute('aria-current', 'page');
          }
        });
        const active = items[current];
        host.createEl('strong', { text: active.title });
        host.createEl('p', { text: active.body });
        action(host, done.has(current) ? 'Mark unread' : 'Mark section read', () => {
          if (done.has(current)) done.delete(current);
          else done.add(current);
          api.put('outline_done', serializeIndexSet(done));
          renderOutline();
        });
      };
      renderOutline();
      break;
    }
  }
}
