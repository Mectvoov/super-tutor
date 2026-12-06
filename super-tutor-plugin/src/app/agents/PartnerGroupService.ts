import type {
  SubagentConsultResult,
  SubagentDelegationService,
} from '@/app/agents/SubagentDelegationService';

export interface WhiteboardEntry {
  readonly id: string;
  readonly authorId: string;
  readonly content: string;
  readonly pinnedAt: number;
}

export interface PartnerGroupMember {
  readonly subagentId: string;
  readonly role: string;
}

export interface PartnerGroup {
  readonly id: string;
  readonly name: string;
  readonly requirePeerApproval: boolean;
  readonly members: readonly PartnerGroupMember[];
  readonly whiteboard: readonly WhiteboardEntry[];
}

export type PeerInvocationState =
  | { readonly status: 'pending_approval' }
  | { readonly status: 'approved'; readonly result: SubagentConsultResult }
  | { readonly status: 'rejected'; readonly reason: string };

export interface PeerInvocationRecord {
  readonly id: string;
  readonly groupId: string;
  readonly requesterId: string;
  readonly targetSubagentId: string;
  readonly prompt: string;
  readonly createdAt: number;
  readonly state: PeerInvocationState;
}

export class PartnerGroupService {
  private readonly groups = new Map<string, PartnerGroup>();
  private readonly invocations = new Map<string, PeerInvocationRecord>();
  private readonly activeControllers = new Map<string, Set<AbortController>>();
  private sequence = 0;

  constructor(
    private readonly delegation: SubagentDelegationService,
    private readonly now: () => number = () => Date.now(),
  ) {}

  createGroup(options: {
    readonly id: string;
    readonly name: string;
    readonly members: readonly PartnerGroupMember[];
    readonly requirePeerApproval?: boolean;
  }): PartnerGroup {
    if (!options.id.trim()) {
      throw new Error('Partner group id must be non-empty.');
    }
    if (this.groups.has(options.id)) {
      throw new Error(`Duplicate partner group id: ${options.id}`);
    }
    const group: PartnerGroup = {
      id: options.id,
      name: options.name,
      requirePeerApproval: options.requirePeerApproval ?? true,
      members: [...options.members],
      whiteboard: [],
    };
    this.groups.set(group.id, group);
    return group;
  }

  getGroup(groupId: string): PartnerGroup | undefined {
    return this.groups.get(groupId);
  }

  pinToWhiteboard(groupId: string, authorId: string, content: string): WhiteboardEntry {
    const group = this.requireGroup(groupId);
    const trimmed = content.trim();
    if (!trimmed) {
      throw new Error('Whiteboard entry content must be non-empty.');
    }
    const entry: WhiteboardEntry = {
      id: `wb_${++this.sequence}`,
      authorId,
      content: trimmed,
      pinnedAt: this.now(),
    };
    this.groups.set(groupId, {
      ...group,
      whiteboard: [...group.whiteboard, entry],
    });
    return entry;
  }

  unpinFromWhiteboard(groupId: string, entryId: string): boolean {
    const group = this.requireGroup(groupId);
    const next = group.whiteboard.filter((entry) => entry.id !== entryId);
    if (next.length === group.whiteboard.length) return false;
    this.groups.set(groupId, { ...group, whiteboard: next });
    return true;
  }

  async requestPeerInvocation(options: {
    readonly groupId: string;
    readonly requesterId: string;
    readonly targetSubagentId: string;
    readonly prompt: string;
    readonly signal?: AbortSignal;
  }): Promise<PeerInvocationRecord> {
    const group = this.requireGroup(options.groupId);
    const isMember = group.members.some((m) => m.subagentId === options.targetSubagentId);
    if (!isMember) {
      throw new Error(
        `Subagent "${options.targetSubagentId}" is not a member of group "${options.groupId}".`,
      );
    }

    const id = `peer_${++this.sequence}`;
    const baseRecord: PeerInvocationRecord = {
      id,
      groupId: options.groupId,
      requesterId: options.requesterId,
      targetSubagentId: options.targetSubagentId,
      prompt: options.prompt,
      createdAt: this.now(),
      state: { status: 'pending_approval' },
    };
    this.invocations.set(id, baseRecord);

    if (group.requirePeerApproval) {
      return baseRecord;
    }

    return this.executeInvocation(baseRecord, options.signal);
  }

  async approvePeerInvocation(
    invocationId: string,
    signal?: AbortSignal,
  ): Promise<PeerInvocationRecord> {
    const record = this.invocations.get(invocationId);
    if (!record) {
      throw new Error(`Unknown peer invocation: ${invocationId}`);
    }
    if (record.state.status !== 'pending_approval') {
      return record;
    }
    return this.executeInvocation(record, signal);
  }

  rejectPeerInvocation(invocationId: string, reason: string): PeerInvocationRecord {
    const record = this.invocations.get(invocationId);
    if (!record) {
      throw new Error(`Unknown peer invocation: ${invocationId}`);
    }
    const updated: PeerInvocationRecord = {
      ...record,
      state: { status: 'rejected', reason },
    };
    this.invocations.set(invocationId, updated);
    return updated;
  }

  listPendingInvocations(groupId: string): readonly PeerInvocationRecord[] {
    return [...this.invocations.values()].filter(
      (inv) => inv.groupId === groupId && inv.state.status === 'pending_approval',
    );
  }

  cancelGroup(groupId: string): void {
    const controllers = this.activeControllers.get(groupId);
    if (!controllers) return;
    for (const controller of controllers) {
      controller.abort();
    }
    controllers.clear();
  }

  private async executeInvocation(
    record: PeerInvocationRecord,
    externalSignal?: AbortSignal,
  ): Promise<PeerInvocationRecord> {
    const group = this.requireGroup(record.groupId);
    const controller = new AbortController();
    const onExternalAbort = () => controller.abort();
    externalSignal?.addEventListener('abort', onExternalAbort, { once: true });
    if (externalSignal?.aborted) controller.abort();

    let controllers = this.activeControllers.get(group.id);
    if (!controllers) {
      controllers = new Set();
      this.activeControllers.set(group.id, controllers);
    }
    controllers.add(controller);

    const whiteboardContext = group.whiteboard.length > 0
      ? `Shared whiteboard:\n${group.whiteboard.map((e) => `- [${e.authorId}] ${e.content}`).join('\n')}`
      : undefined;

    try {
      const result = await this.delegation.handoff({
        parentConversationId: `partner-group:${group.id}`,
        subagentId: record.targetSubagentId,
        prompt: record.prompt,
        contextSummary: whiteboardContext,
        signal: controller.signal,
      });
      const updated: PeerInvocationRecord = {
        ...record,
        state: { status: 'approved', result },
      };
      this.invocations.set(record.id, updated);
      return updated;
    } finally {
      externalSignal?.removeEventListener('abort', onExternalAbort);
      controllers.delete(controller);
    }
  }

  private requireGroup(groupId: string): PartnerGroup {
    const group = this.groups.get(groupId);
    if (!group) {
      throw new Error(`Unknown partner group: ${groupId}`);
    }
    return group;
  }
}
