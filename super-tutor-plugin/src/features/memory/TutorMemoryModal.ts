import { type App, Modal, Notice } from 'obsidian';

import {
  type ConsolidationMode,
  L3_MEMORY_SLOTS,
  type L3MemorySlot,
  MEMORY_SURFACES,
  type MemoryExportBundle,
  type MemorySurface,
} from '@/core/memory/MemoryDocument';
import type { TutorMemoryManagementPort } from '@/features/chat/ChatFeatureHost';

/**
 * Obsidian-native modal for browsing, searching, editing, consolidating, auditing,
 * undoing, inspecting provenance, and importing/exporting L1–L3 learner memory.
 */
export class TutorMemoryModal extends Modal {
  private selectedLayer: 'L2' | 'L3' = 'L3';
  private selectedSlot: string = 'preferences';
  private activeRunId: string | null = null;
  private statusText = '';

  constructor(
    app: App,
    private readonly port: TutorMemoryManagementPort,
  ) {
    super(app);
  }

  onOpen(): void {
    void this.render();
  }

  onClose(): void {
    this.contentEl.empty();
  }

  private async render(): Promise<void> {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl('h2', { text: 'Super tutor learner memory' });

    if (this.statusText) {
      contentEl.createEl('p', { text: this.statusText });
    }

    // 1. Consolidation & Undo Controls
    contentEl.createEl('h3', { text: 'Consolidation runs' });
    const runBar = contentEl.createDiv();
    const modes: readonly ConsolidationMode[] = ['update', 'audit', 'dedup', 'merge'];
    for (const mode of modes) {
      const btn = runBar.createEl('button', {
        text: `Run ${mode}`,
        attr: { type: 'button' },
      });
      btn.addEventListener('click', () => {
        void this.port.startConsolidation(mode, (stage, progress) => {
          this.statusText = `${mode}: ${stage} (${progress}%)`;
        }).then(record => {
          this.activeRunId = record.runId;
          this.statusText = `${record.mode} ${record.status}: +${record.stats.entriesAdded} / -${record.stats.entriesRemoved}`;
          new Notice(this.statusText);
          void this.render();
        });
      });
    }

    const runs = this.port.listRuns();
    const latestRun = runs[0];
    if (latestRun?.checkpointId) {
      const undoBtn = runBar.createEl('button', {
        text: 'Undo last run',
        attr: { type: 'button' },
      });
      undoBtn.addEventListener('click', () => {
        void this.port.undoConsolidation(latestRun.runId).then(ok => {
          new Notice(ok ? 'Restored previous memory checkpoint.' : 'Checkpoint not found.');
          void this.render();
        });
      });
    }

    // 2. Quick Preference Entry
    contentEl.createEl('h3', { text: 'Learner preferences' });
    const prefRow = contentEl.createDiv();
    const prefInput = prefRow.createEl('input', {
      attr: { type: 'text', placeholder: 'Add preference (max 240 chars)' },
    });
    const prefBtn = prefRow.createEl('button', { text: 'Save preference', attr: { type: 'button' } });
    prefBtn.addEventListener('click', () => {
      const text = prefInput.value.trim();
      if (!text) return;
      void this.port.addPreference(text).then(res => {
        new Notice(res.message);
        void this.render();
      });
    });

    // 3. Search Memory
    contentEl.createEl('h3', { text: 'Search memory' });
    const searchRow = contentEl.createDiv();
    const searchInput = searchRow.createEl('input', {
      attr: { type: 'text', placeholder: 'Search across l2 and l3 facts' },
    });
    const searchBtn = searchRow.createEl('button', { text: 'Search', attr: { type: 'button' } });
    const searchOut = contentEl.createEl('pre', { text: '' });
    searchBtn.addEventListener('click', () => {
      const q = searchInput.value.trim();
      if (!q) return;
      void this.port.searchMemory(q).then(hits => {
        searchOut.setText(
          hits.length === 0
            ? 'No matching memory entries.'
            : hits.map(h => `[${h.layer}/${h.slotOrSurface}] (${h.entryId}) ${h.text}`).join('\n'),
        );
      });
    });

    // 4. Browse & Edit Slot Markdown
    contentEl.createEl('h3', { text: 'Browse and edit memory' });
    const selectorRow = contentEl.createDiv();
    const slotSelect = selectorRow.createEl('select');
    for (const slot of L3_MEMORY_SLOTS) {
      const opt = slotSelect.createEl('option', { text: `L3 / ${slot}`, attr: { value: `L3:${slot}` } });
      if (this.selectedLayer === 'L3' && this.selectedSlot === slot) opt.selected = true;
    }
    for (const surface of MEMORY_SURFACES) {
      const opt = slotSelect.createEl('option', { text: `L2 / ${surface}`, attr: { value: `L2:${surface}` } });
      if (this.selectedLayer === 'L2' && this.selectedSlot === surface) opt.selected = true;
    }
    slotSelect.addEventListener('change', () => {
      const [layer, name] = slotSelect.value.split(':') as ['L2' | 'L3', L3MemorySlot | MemorySurface];
      this.selectedLayer = layer;
      this.selectedSlot = name;
      void this.render();
    });

    const currentMarkdown = await this.port.readSlotMarkdown(this.selectedLayer, this.selectedSlot);
    const editor = contentEl.createEl('textarea', { attr: { rows: '10', cols: '72' } });
    editor.value = currentMarkdown;

    const editBtns = contentEl.createDiv();
    const saveSlotBtn = editBtns.createEl('button', { text: 'Save Markdown', attr: { type: 'button' } });
    saveSlotBtn.addEventListener('click', () => {
      void this.port.saveSlotMarkdown(this.selectedLayer, this.selectedSlot, editor.value).then(() => {
        new Notice(`Saved ${this.selectedLayer}/${this.selectedSlot}.`);
        void this.render();
      });
    });

    const deleteSlotBtn = editBtns.createEl('button', { text: 'Delete selected slot', attr: { type: 'button' } });
    deleteSlotBtn.addEventListener('click', () => {
      void this.port.deleteTarget({ layer: this.selectedLayer, slotOrSurface: this.selectedSlot }).then(() => {
        new Notice(`Cleared ${this.selectedLayer}/${this.selectedSlot}.`);
        void this.render();
      });
    });

    // 5. Provenance Graph Summary & Import / Export
    contentEl.createEl('h3', { text: 'Provenance graph and backup' });
    const graph = await this.port.buildProvenanceGraph();
    contentEl.createEl('p', {
      text: `Provenance graph: ${graph.nodes.length} nodes, ${graph.edges.length} links (L1 -> L2 -> L3).`,
    });

    const ioRow = contentEl.createDiv();
    const ioArea = contentEl.createEl('textarea', {
      attr: { rows: '5', cols: '72', placeholder: 'Exported or imported JSON bundle' },
    });
    const exportBtn = ioRow.createEl('button', { text: 'Export JSON', attr: { type: 'button' } });
    exportBtn.addEventListener('click', () => {
      void this.port.exportBundle().then(bundle => {
        ioArea.value = JSON.stringify(bundle, null, 2);
        new Notice('Exported memory bundle.');
      });
    });

    const importBtn = ioRow.createEl('button', { text: 'Import JSON (merge)', attr: { type: 'button' } });
    importBtn.addEventListener('click', () => {
      try {
        const parsed = JSON.parse(ioArea.value) as MemoryExportBundle;
        void this.port.importBundle(parsed, 'merge').then(() => {
          new Notice('Imported memory bundle.');
          void this.render();
        });
      } catch {
        new Notice('Invalid JSON memory bundle.');
      }
    });
  }
}
