import { type App, Modal, Notice } from 'obsidian';

import type { TutorAgentsManagementPort } from '@/features/chat/ChatFeatureHost';

/**
 * Unified Obsidian management modal for Super Tutor subagents, delegated tasks,
 * MultiAgentOrchestrator pipelines, and Partner Groups (members, whiteboards,
 * and peer invocation approvals).
 */
export class TutorAgentsModal extends Modal {
  private lastOutput = '';

  constructor(
    app: App,
    private readonly port: TutorAgentsManagementPort,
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
    contentEl.createEl('h2', { text: 'Subagents, pipelines, and partner groups' });

    this.renderSubagentsSection(contentEl);
    this.renderPipelineSection(contentEl);
    this.renderPartnerGroupsSection(contentEl);

    if (this.lastOutput) {
      const outputBox = contentEl.createDiv({ cls: 'super-tutor-agents-output' });
      outputBox.createEl('h4', { text: 'Latest execution output' });
      outputBox.createEl('pre', { text: this.lastOutput });
    }
  }

  private renderSubagentsSection(container: HTMLElement): void {
    const section = container.createDiv({ cls: 'super-tutor-agents-section' });
    section.createEl('h3', { text: 'Subagents and delegation' });

    const subagents = this.port.listSubagents();
    for (const sub of subagents) {
      const row = section.createDiv({ cls: 'super-tutor-subagent-row' });
      row.createSpan({
        text: `${sub.name} (${sub.id}) — ${sub.providerId} / ${sub.modelId} [budget ${sub.maxConsultsPerTurn ?? 3}]`,
      });
    }

    const form = section.createDiv({ cls: 'super-tutor-subagent-form' });
    const idInput = form.createEl('input', { attr: { type: 'text', placeholder: 'Subagent ID', 'aria-label': 'Subagent ID' } });
    const nameInput = form.createEl('input', { attr: { type: 'text', placeholder: 'Display name', 'aria-label': 'Display name' } });
    const providerSelect = form.createEl('select', { attr: { 'aria-label': 'Subagent provider' } });
    for (const pid of this.port.listAvailableProviderIds()) {
      providerSelect.createEl('option', { value: pid, text: pid });
    }
    const modelInput = form.createEl('input', { attr: { type: 'text', placeholder: 'Model ID', 'aria-label': 'Subagent model ID' } });
    const addBtn = form.createEl('button', { text: 'Save subagent', attr: { type: 'button' } });
    addBtn.addEventListener('click', () => {
      const id = idInput.value.trim();
      const name = nameInput.value.trim() || id;
      const modelId = modelInput.value.trim() || 'default';
      if (!id) {
        new Notice('Subagent ID is required.');
        return;
      }
      this.port.registerSubagent({
        id,
        name,
        providerId: providerSelect.value,
        modelId,
        maxConsultsPerTurn: 3,
      });
      new Notice(`Saved subagent ${name}.`);
      this.render();
    });

    if (subagents.length > 0) {
      const delegateRow = section.createDiv({ cls: 'super-tutor-delegate-row' });
      const targetSelect = delegateRow.createEl('select', { attr: { 'aria-label': 'Target subagent' } });
      for (const sub of subagents) {
        targetSelect.createEl('option', { value: sub.id, text: `${sub.name} (${sub.id})` });
      }
      const promptInput = delegateRow.createEl('input', {
        attr: { type: 'text', placeholder: 'Delegated task prompt', 'aria-label': 'Delegated task prompt' },
      });
      const runBtn = delegateRow.createEl('button', { text: 'Run delegated task', attr: { type: 'button' } });
      runBtn.addEventListener('click', () => {
        const prompt = promptInput.value.trim();
        if (!prompt) return;
        runBtn.disabled = true;
        void this.port.runDelegatedTask(targetSelect.value, prompt)
          .then((result) => {
            this.lastOutput = result.text ?? result.errorMessage ?? `Status: ${result.status}`;
            this.render();
          })
          .finally(() => { runBtn.disabled = false; });
      });
    }
  }

  private renderPipelineSection(container: HTMLElement): void {
    const subagents = this.port.listSubagents();
    if (subagents.length === 0) return;

    const section = container.createDiv({ cls: 'super-tutor-pipeline-section' });
    section.createEl('h3', { text: 'Multi-agent orchestrator pipeline' });
    const goalInput = section.createEl('input', {
      attr: { type: 'text', placeholder: 'Pipeline goal (runs registered subagents sequentially)', 'aria-label': 'Pipeline goal' },
    });
    const runBtn = section.createEl('button', { text: 'Run pipeline', attr: { type: 'button' } });
    runBtn.addEventListener('click', () => {
      const goal = goalInput.value.trim();
      if (!goal) return;
      runBtn.disabled = true;
      const stageIds = subagents.map(s => s.id);
      void this.port.runOrchestratedPipeline(goal, stageIds)
        .then((outputs) => {
          this.lastOutput = JSON.stringify(outputs, null, 2);
          this.render();
        })
        .finally(() => { runBtn.disabled = false; });
    });
  }

  private renderPartnerGroupsSection(container: HTMLElement): void {
    const section = container.createDiv({ cls: 'super-tutor-partner-groups-section' });
    section.createEl('h3', { text: 'Partner groups and shared whiteboards' });

    const subagents = this.port.listSubagents();
    const createRow = section.createDiv({ cls: 'super-tutor-group-create-row' });
    const groupIdInput = createRow.createEl('input', { attr: { type: 'text', placeholder: 'Group ID', 'aria-label': 'Group ID' } });
    const groupNameInput = createRow.createEl('input', { attr: { type: 'text', placeholder: 'Group name', 'aria-label': 'Group name' } });
    const createBtn = createRow.createEl('button', { text: 'Create group with all subagents', attr: { type: 'button' } });
    createBtn.addEventListener('click', () => {
      const id = groupIdInput.value.trim();
      if (!id || subagents.length === 0) {
        new Notice('Provide a group ID and register at least one subagent first.');
        return;
      }
      this.port.createPartnerGroup({
        id,
        name: groupNameInput.value.trim() || id,
        memberSubagentIds: subagents.map(s => s.id),
        requirePeerApproval: true,
      });
      new Notice(`Created partner group ${id}.`);
      this.render();
    });

    for (const group of this.port.listPartnerGroups()) {
      const card = section.createDiv({ cls: 'super-tutor-partner-group-card' });
      card.createEl('h4', { text: `${group.name} (${group.id}) — ${group.members.length} member(s)` });

      const wbList = card.createDiv({ cls: 'super-tutor-whiteboard-list' });
      for (const entry of group.whiteboard) {
        const row = wbList.createDiv();
        row.createSpan({ text: `[${entry.authorId}] ${entry.content} ` });
        const unpinBtn = row.createEl('button', { text: 'Unpin', attr: { type: 'button' } });
        unpinBtn.addEventListener('click', () => {
          this.port.unpinWhiteboard(group.id, entry.id);
          this.render();
        });
      }

      const pinRow = card.createDiv();
      const pinInput = pinRow.createEl('input', { attr: { type: 'text', placeholder: 'Pin note to whiteboard', 'aria-label': 'Pin note to whiteboard' } });
      const pinBtn = pinRow.createEl('button', { text: 'Pin', attr: { type: 'button' } });
      pinBtn.addEventListener('click', () => {
        const text = pinInput.value.trim();
        if (!text) return;
        this.port.pinWhiteboard(group.id, 'user', text);
        this.render();
      });

      if (group.members.length > 0) {
        const invokeRow = card.createDiv();
        const targetSelect = invokeRow.createEl('select', { attr: { 'aria-label': 'Peer target subagent' } });
        for (const member of group.members) {
          targetSelect.createEl('option', { value: member.subagentId, text: member.subagentId });
        }
        const peerPrompt = invokeRow.createEl('input', { attr: { type: 'text', placeholder: 'Peer invocation prompt', 'aria-label': 'Peer invocation prompt' } });
        const reqBtn = invokeRow.createEl('button', { text: 'Request peer invocation', attr: { type: 'button' } });
        reqBtn.addEventListener('click', () => {
          const text = peerPrompt.value.trim();
          if (!text) return;
          void this.port.requestPeerInvocation(group.id, 'user', targetSelect.value, text)
            .then(() => {
              new Notice('Peer invocation queued for approval.');
              this.render();
            });
        });
      }
    }

    const pending = this.port.listPendingApprovals();
    if (pending.length > 0) {
      section.createEl('h4', { text: `Pending peer approvals (${pending.length})` });
      for (const item of pending) {
        const row = section.createDiv();
        row.createSpan({ text: `${item.groupName}: ${item.requesterId} -> ${item.targetSubagentId}: ${item.prompt} ` });
        const approveBtn = row.createEl('button', { text: 'Approve', attr: { type: 'button' } });
        const rejectBtn = row.createEl('button', { text: 'Reject', attr: { type: 'button' } });
        approveBtn.addEventListener('click', () => {
          approveBtn.disabled = true;
          rejectBtn.disabled = true;
          void this.port.approveInvocation(item.invocationId).finally(() => this.render());
        });
        rejectBtn.addEventListener('click', () => {
          this.port.rejectInvocation(item.invocationId, 'Rejected by user');
          this.render();
        });
      }
    }
  }
}
