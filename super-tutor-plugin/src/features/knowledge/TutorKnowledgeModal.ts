import { type App, Modal, Notice } from 'obsidian';

import { RAG_PIPELINE_IDS, type RagPipelineId } from '@/core/knowledge/Bm25RrfRetriever';
import {
  formatEvidenceCitation,
} from '@/core/knowledge/EvidenceRef';
import {
  KNOWLEDGE_BASE_TYPES,
  type KnowledgeBaseType,
} from '@/core/knowledge/KnowledgeBaseTypes';
import type { TutorKnowledgeManagementPort } from '@/features/chat/ChatFeatureHost';

/**
 * Obsidian-native modal for managing Vault Knowledge Scope, Knowledge Bases,
 * all 7 Document Parsers, all 9 RAG Pipelines, and verifiable Source Grounding.
 */
export class TutorKnowledgeModal extends Modal {
  private selectedPipeline: RagPipelineId = 'llamaindex';
  private enableRewrite = false;
  private enableRerank = true;

  constructor(
    app: App,
    private readonly port: TutorKnowledgeManagementPort,
  ) {
    super(app);
  }

  onOpen(): void {
    this.render();
  }

  onClose(): void {
    this.contentEl.empty();
  }

  private render(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl('h2', { text: 'Knowledge bases, retrieval, and source grounding' });

    // 1. Vault Knowledge Scope & Sync
    contentEl.createEl('h3', { text: 'Obsidian vault scope' });
    const scope = this.port.getVaultScope();
    const scopeRow = contentEl.createDiv();
    const foldersInput = scopeRow.createEl('input', {
      attr: {
        type: 'text',
        placeholder: 'Include folders (comma-separated, empty for all)',
        value: (scope.includeFolders ?? []).join(', '),
      },
    });
    const saveScopeBtn = scopeRow.createEl('button', { text: 'Save scope and sync', attr: { type: 'button' } });
    saveScopeBtn.addEventListener('click', () => {
      const includeFolders = foldersInput.value.split(',').map(s => s.trim()).filter(Boolean);
      this.port.updateVaultScope({
        ...scope,
        includeFolders: includeFolders.length > 0 ? includeFolders : undefined,
      });
      void this.port.syncVaultIndex().then(stats => {
        new Notice(`Synced vault: ${stats.indexed} notes, ${stats.chunks} chunks.`);
        this.render();
      });
    });

    // 2. Knowledge Bases (all 9 types)
    contentEl.createEl('h3', { text: 'Knowledge bases' });
    const kbs = this.port.listKnowledgeBases();
    if (kbs.length === 0) {
      contentEl.createEl('p', { text: 'No knowledge bases created yet.' });
    } else {
      const list = contentEl.createEl('ul');
      for (const kb of kbs) {
        list.createEl('li', {
          text: `${kb.name} (${kb.type}, v${kb.indexVersion}, ${Object.keys(kb.documents).length} docs${kb.readOnly ? ', read-only' : ''})`,
        });
      }
    }

    const kbRow = contentEl.createDiv();
    const kbNameInput = kbRow.createEl('input', { attr: { type: 'text', placeholder: 'Knowledge base name' } });
    const kbTypeSelect = kbRow.createEl('select');
    for (const kbType of KNOWLEDGE_BASE_TYPES) {
      kbTypeSelect.createEl('option', { text: kbType, attr: { value: kbType } });
    }
    const createKbBtn = kbRow.createEl('button', { text: 'Create knowledge base', attr: { type: 'button' } });
    createKbBtn.addEventListener('click', () => {
      const name = kbNameInput.value.trim();
      if (!name) return;
      const id = name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-');
      void this.port.createKnowledgeBase({
        id,
        name,
        type: kbTypeSelect.value as KnowledgeBaseType,
      }).then(() => {
        new Notice(`Created knowledge base "${name}".`);
        this.render();
      });
    });

    // 3. Document Parser Engines (all 7)
    contentEl.createEl('h3', { text: 'Document parser engines' });
    const engines = this.port.listParserEngines();
    contentEl.createEl('p', {
      text: engines.map(e => `${e.engine} (${e.available ? 'ready' : e.mode})`).join(' · '),
    });

    // 4. RAG Search & Grounded Citation Verification (all 9 pipelines)
    contentEl.createEl('h3', { text: 'Search and verify sources' });
    const searchRow = contentEl.createDiv();
    const pipeSelect = searchRow.createEl('select');
    for (const p of RAG_PIPELINE_IDS) {
      const opt = pipeSelect.createEl('option', { text: p, attr: { value: p } });
      if (p === this.selectedPipeline) opt.selected = true;
    }
    pipeSelect.addEventListener('change', () => {
      this.selectedPipeline = pipeSelect.value as RagPipelineId;
    });

    const queryInput = searchRow.createEl('input', {
      attr: { type: 'text', placeholder: 'Enter search query' },
    });
    const runSearchBtn = searchRow.createEl('button', { text: 'Search', attr: { type: 'button' } });
    const resultsBox = contentEl.createDiv();

    runSearchBtn.addEventListener('click', () => {
      const q = queryInput.value.trim();
      if (!q) return;
      resultsBox.empty();
      void this.port.searchRag({
        query: q,
        pipeline: this.selectedPipeline,
        enableQueryRewrite: this.enableRewrite,
        enableRerank: this.enableRerank,
      }).then(res => {
        if (res.warning) {
          resultsBox.createEl('p', { text: res.warning });
        }
        if (res.evidence.length === 0) {
          resultsBox.createEl('p', { text: 'No matching grounded sources.' });
          return;
        }
        for (const ev of res.evidence) {
          const item = resultsBox.createDiv();
          item.createEl('p', {
            text: `${formatEvidenceCitation(ev)} — ${ev.excerpt}`,
          });
          const openBtn = item.createEl('button', { text: 'Open source', attr: { type: 'button' } });
          openBtn.addEventListener('click', () => {
            void this.app.workspace.openLinkText(ev.obsidianLinkText, '', false);
          });
          const verifyBtn = item.createEl('button', { text: 'Verify digest', attr: { type: 'button' } });
          verifyBtn.addEventListener('click', () => {
            void this.port.verifyEvidence(ev.evidenceId).then(ver => {
              new Notice(`${ev.sourcePath}: ${ver.status}`);
            });
          });
        }
      });
    });
  }
}
