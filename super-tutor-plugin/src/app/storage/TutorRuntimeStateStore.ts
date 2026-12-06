import type { PartnerGroup, PeerInvocationRecord } from '@/app/agents/PartnerGroupService';
import type { SubagentDescriptor } from '@/app/agents/SubagentDelegationService';
import { CLAUDIAN_STORAGE_PATH } from '@/core/bootstrap/storagePaths';
import type { CompactionWatermark, HistorySourceRecord } from '@/core/prompt/ContextCompactor';
import type { VaultFileAdapter } from '@/core/storage/VaultFileAdapter';

export const TUTOR_RUNTIME_STATE_PATH = `${CLAUDIAN_STORAGE_PATH}/runtime-state.json`;

export interface PersistedConversationContext {
  readonly compactionWatermark?: CompactionWatermark | null;
  readonly foldedHistorySources?: readonly HistorySourceRecord[];
  readonly emittedSnapshots?: Readonly<Record<string, string>>;
}

export interface PersistedSubagentState {
  readonly descriptors: readonly SubagentDescriptor[];
  readonly sessions: Readonly<Record<string, string>>;
}

export interface PersistedPartnerGroupState {
  readonly groups: readonly PartnerGroup[];
  readonly invocations: readonly PeerInvocationRecord[];
}

export interface TutorRuntimeStateSnapshot {
  readonly version: 1;
  readonly conversations: Readonly<Record<string, PersistedConversationContext>>;
  readonly subagents: PersistedSubagentState;
  readonly partnerGroups: PersistedPartnerGroupState;
}

const EMPTY_STATE: TutorRuntimeStateSnapshot = {
  version: 1,
  conversations: {},
  subagents: { descriptors: [], sessions: {} },
  partnerGroups: { groups: [], invocations: [] },
};

/**
 * Durable local persistence under `.super-tutor/runtime-state.json` for
 * context compaction watermarks, folded history sources, runtime snapshots,
 * subagent session bindings, and partner group state across Obsidian restarts.
 */
export class TutorRuntimeStateStore {
  private state: TutorRuntimeStateSnapshot = EMPTY_STATE;
  private writeTail: Promise<void> = Promise.resolve();

  constructor(
    private readonly adapter: Pick<VaultFileAdapter, 'exists' | 'read' | 'write'>,
    private readonly filePath: string = TUTOR_RUNTIME_STATE_PATH,
  ) {}

  async load(): Promise<TutorRuntimeStateSnapshot> {
    try {
      if (!(await this.adapter.exists(this.filePath))) {
        this.state = EMPTY_STATE;
        return this.state;
      }
      const raw = await this.adapter.read(this.filePath);
      const parsed = JSON.parse(raw) as Partial<TutorRuntimeStateSnapshot>;
      if (!parsed || typeof parsed !== 'object' || parsed.version !== 1) {
        this.state = EMPTY_STATE;
        return this.state;
      }
      this.state = {
        version: 1,
        conversations: parsed.conversations && typeof parsed.conversations === 'object'
          ? parsed.conversations
          : {},
        subagents: {
          descriptors: Array.isArray(parsed.subagents?.descriptors) ? parsed.subagents.descriptors : [],
          sessions: parsed.subagents?.sessions && typeof parsed.subagents.sessions === 'object'
            ? parsed.subagents.sessions
            : {},
        },
        partnerGroups: {
          groups: Array.isArray(parsed.partnerGroups?.groups) ? parsed.partnerGroups.groups : [],
          invocations: Array.isArray(parsed.partnerGroups?.invocations)
            ? parsed.partnerGroups.invocations
            : [],
        },
      };
      return this.state;
    } catch {
      this.state = EMPTY_STATE;
      return this.state;
    }
  }

  getSnapshot(): TutorRuntimeStateSnapshot {
    return this.state;
  }

  getConversationContext(conversationId: string): PersistedConversationContext | undefined {
    return this.state.conversations[conversationId];
  }

  async updateConversationContext(
    conversationId: string,
    patch: PersistedConversationContext,
  ): Promise<void> {
    const existing = this.state.conversations[conversationId] ?? {};
    const merged: PersistedConversationContext = {
      ...existing,
      ...patch,
    };
    this.state = {
      ...this.state,
      conversations: {
        ...this.state.conversations,
        [conversationId]: merged,
      },
    };
    await this.persist();
  }

  async clearConversationContext(conversationId: string): Promise<void> {
    if (!(conversationId in this.state.conversations)) return;
    const next = { ...this.state.conversations };
    delete next[conversationId];
    this.state = { ...this.state, conversations: next };
    await this.persist();
  }

  async saveSubagentState(subagents: PersistedSubagentState): Promise<void> {
    this.state = { ...this.state, subagents };
    await this.persist();
  }

  async savePartnerGroupState(partnerGroups: PersistedPartnerGroupState): Promise<void> {
    this.state = { ...this.state, partnerGroups };
    await this.persist();
  }

  private persist(): Promise<void> {
    const payload = JSON.stringify(this.state, null, 2);
    this.writeTail = this.writeTail
      .catch(() => undefined)
      .then(() => this.adapter.write(this.filePath, payload));
    return this.writeTail;
  }
}
