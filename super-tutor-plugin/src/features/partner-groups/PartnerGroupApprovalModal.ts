import { type App, Modal, Notice } from 'obsidian';

import type { PartnerGroupApprovalItem, PartnerGroupApprovalPort } from '@/features/chat/ChatFeatureHost';

/**
 * Obsidian modal presenting pending Partner Group peer invocations so the user
 * can explicitly approve or reject each delegated peer request.
 */
export class PartnerGroupApprovalModal extends Modal {
  private readonly busyIds = new Set<string>();

  constructor(
    app: App,
    private readonly port: PartnerGroupApprovalPort,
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
    contentEl.createEl('h2', { text: 'Partner group approvals' });

    const pending = this.port.listPendingApprovals();
    if (pending.length === 0) {
      contentEl.createEl('p', { text: 'No pending partner group peer invocations.' });
      return;
    }

    const listEl = contentEl.createDiv({ cls: 'super-tutor-partner-approvals' });
    for (const item of pending) {
      this.renderItem(listEl, item);
    }
  }

  private renderItem(container: HTMLElement, item: PartnerGroupApprovalItem): void {
    const card = container.createDiv({ cls: 'super-tutor-partner-approval-card' });
    card.createDiv({
      cls: 'super-tutor-partner-approval-header',
      text: `${item.groupName}: ${item.requesterId} -> ${item.targetSubagentId}`,
    });
    card.createEl('p', {
      cls: 'super-tutor-partner-approval-prompt',
      text: item.prompt,
    });

    const actions = card.createDiv({ cls: 'super-tutor-partner-approval-actions' });
    const approveBtn = actions.createEl('button', {
      text: 'Approve',
      attr: { type: 'button' },
    });
    const rejectBtn = actions.createEl('button', {
      text: 'Reject',
      attr: { type: 'button' },
    });

    const isBusy = this.busyIds.has(item.invocationId);
    approveBtn.disabled = isBusy;
    rejectBtn.disabled = isBusy;

    approveBtn.addEventListener('click', () => {
      if (this.busyIds.has(item.invocationId)) return;
      this.busyIds.add(item.invocationId);
      approveBtn.disabled = true;
      rejectBtn.disabled = true;
      void this.port.approveInvocation(item.invocationId)
        .then(() => {
          new Notice(`Approved partner invocation for ${item.targetSubagentId}.`);
        })
        .catch((error: unknown) => {
          new Notice(error instanceof Error ? error.message : 'Partner approval failed.');
        })
        .finally(() => {
          this.busyIds.delete(item.invocationId);
          this.render();
        });
    });

    rejectBtn.addEventListener('click', () => {
      if (this.busyIds.has(item.invocationId)) return;
      this.port.rejectInvocation(item.invocationId, 'Rejected by user');
      new Notice(`Rejected partner invocation for ${item.targetSubagentId}.`);
      this.render();
    });
  }
}
