import { type App, Modal } from 'obsidian';

import type { TutorRuntimeServices } from '@/features/chat/ChatFeatureHost';

import { KnowledgeGraphPanel, type KnowledgeGraphPanelOptions } from './KnowledgeGraphPanel';

export type KnowledgeGraphModalOptions = KnowledgeGraphPanelOptions;

export class KnowledgeGraphModal extends Modal {
  private readonly panel: KnowledgeGraphPanel;

  constructor(app: App, services: TutorRuntimeServices, options: KnowledgeGraphModalOptions = {}) {
    super(app);
    this.panel = new KnowledgeGraphPanel(app, services, this.contentEl, { ...options, onClose: () => this.close() });
  }

  onOpen(): void {
    this.modalEl.addClass('st-kg-modal');
    this.titleEl.setText('Knowledge graph & collaborative mind maps');
    this.panel.mount();
  }

  onClose(): void {
    this.panel.dispose();
  }
}
