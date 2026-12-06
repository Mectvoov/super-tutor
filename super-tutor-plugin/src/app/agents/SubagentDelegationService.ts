import {
  canFailoverAfterError,
  type ProviderFailureKind,
  type ProviderHealthTracker,
} from '@/core/providers/ProviderHealthTracker';
import type { ProviderId } from '@/core/providers/types';

export interface SubagentDescriptor {
  readonly id: string;
  readonly name: string;
  readonly providerId: ProviderId;
  readonly modelId: string;
  readonly systemInstructions?: string;
  readonly maxConsultsPerTurn?: number;
}

export interface SubagentExecutionInput {
  readonly subagent: SubagentDescriptor;
  readonly prompt: string;
  readonly existingSessionId?: string;
  readonly contextSummary?: string;
  readonly delegationChain?: readonly string[];
  readonly signal?: AbortSignal;
}

export interface SubagentExecutionOutput {
  readonly text: string;
  readonly sessionId: string;
  readonly observedOutput?: boolean;
}

export interface SubagentExecutionPort {
  runSubagentTurn(input: SubagentExecutionInput): Promise<SubagentExecutionOutput>;
}

export interface SubagentConsultRequest {
  readonly parentConversationId: string;
  readonly turnId: string;
  readonly subagentId: string;
  readonly prompt: string;
  readonly contextSummary?: string;
  readonly delegationChain?: readonly string[];
  readonly signal?: AbortSignal;
}

export interface SubagentConsultResult {
  readonly status: 'completed' | 'cancelled' | 'budget_exceeded' | 'unavailable' | 'error';
  readonly subagentId: string;
  readonly text?: string;
  readonly sessionId?: string;
  readonly consultsRemaining?: number;
  readonly errorMessage?: string;
  readonly failoverEligible?: boolean;
}

export interface SubagentHandoffRequest {
  readonly parentConversationId: string;
  readonly subagentId: string;
  readonly prompt: string;
  readonly contextSummary?: string;
  readonly delegationChain?: readonly string[];
  readonly signal?: AbortSignal;
}

export interface SubagentPersistedSnapshot {
  readonly descriptors: readonly SubagentDescriptor[];
  readonly sessions: Readonly<Record<string, string>>;
}

export interface SubagentDelegationOptions {
  readonly maxDelegationDepth?: number;
  readonly onStateChanged?: (snapshot: SubagentPersistedSnapshot) => void | Promise<void>;
}

export class SubagentDelegationService {
  private readonly descriptors = new Map<string, SubagentDescriptor>();
  private readonly sessions = new Map<string, string>();
  private readonly turnConsultCounts = new Map<string, number>();
  private readonly maxDelegationDepth: number;
  private readonly onStateChanged?: (snapshot: SubagentPersistedSnapshot) => void | Promise<void>;

  constructor(
    private readonly port: SubagentExecutionPort,
    private readonly healthTracker?: ProviderHealthTracker,
    options?: SubagentDelegationOptions,
  ) {
    this.maxDelegationDepth = Math.max(1, options?.maxDelegationDepth ?? 3);
    this.onStateChanged = options?.onStateChanged;
  }

  hydrateState(snapshot: SubagentPersistedSnapshot): void {
    this.descriptors.clear();
    this.sessions.clear();
    for (const descriptor of snapshot.descriptors) {
      if (descriptor.id.trim()) {
        this.descriptors.set(descriptor.id, descriptor);
      }
    }
    for (const [key, sessionId] of Object.entries(snapshot.sessions)) {
      if (sessionId) this.sessions.set(key, sessionId);
    }
  }

  exportState(): SubagentPersistedSnapshot {
    const sessions: Record<string, string> = {};
    for (const [key, value] of this.sessions.entries()) {
      sessions[key] = value;
    }
    return {
      descriptors: [...this.descriptors.values()],
      sessions,
    };
  }

  registerSubagent(descriptor: SubagentDescriptor): void {
    if (!descriptor.id.trim()) {
      throw new Error('Subagent id must be non-empty.');
    }
    this.descriptors.set(descriptor.id, descriptor);
    this.notifyStateChanged();
  }

  getSubagent(id: string): SubagentDescriptor | undefined {
    return this.descriptors.get(id);
  }

  listSubagents(): readonly SubagentDescriptor[] {
    return [...this.descriptors.values()];
  }

  getBoundSessionId(parentConversationId: string, subagentId: string): string | undefined {
    return this.sessions.get(this.sessionKey(parentConversationId, subagentId));
  }

  clearTurnBudget(parentConversationId: string, turnId: string): void {
    const prefix = `${parentConversationId}::${turnId}::`;
    for (const key of this.turnConsultCounts.keys()) {
      if (key.startsWith(prefix)) {
        this.turnConsultCounts.delete(key);
      }
    }
  }

  async consult(request: SubagentConsultRequest): Promise<SubagentConsultResult> {
    const subagent = this.descriptors.get(request.subagentId);
    if (!subagent) {
      return {
        status: 'unavailable',
        subagentId: request.subagentId,
        errorMessage: `Unknown subagent "${request.subagentId}".`,
      };
    }

    const recursionError = this.checkRecursion(request.subagentId, request.delegationChain);
    if (recursionError) {
      return {
        status: 'error',
        subagentId: request.subagentId,
        errorMessage: recursionError,
        failoverEligible: false,
      };
    }

    const maxConsults = Math.max(1, subagent.maxConsultsPerTurn ?? 3);
    const budgetKey = `${request.parentConversationId}::${request.turnId}::${request.subagentId}`;
    // Reserve budget slot synchronously BEFORE awaiting so concurrent calls cannot bypass maxConsults.
    const used = this.turnConsultCounts.get(budgetKey) ?? 0;
    if (used >= maxConsults) {
      return {
        status: 'budget_exceeded',
        subagentId: request.subagentId,
        consultsRemaining: 0,
        errorMessage: `Subagent "${request.subagentId}" exceeded per-turn consult budget (${maxConsults}).`,
      };
    }
    this.turnConsultCounts.set(budgetKey, used + 1);

    const nextChain = [...(request.delegationChain ?? []), request.subagentId];
    const outcome = await this.executeDelegation(
      request.parentConversationId,
      subagent,
      request.prompt,
      request.contextSummary,
      nextChain,
      request.signal,
    );

    if (outcome.status !== 'completed') {
      const current = this.turnConsultCounts.get(budgetKey) ?? 1;
      this.turnConsultCounts.set(budgetKey, Math.max(0, current - 1));
    }

    const finalUsed = this.turnConsultCounts.get(budgetKey) ?? 0;
    return {
      ...outcome,
      consultsRemaining: Math.max(0, maxConsults - finalUsed),
    };
  }

  async handoff(request: SubagentHandoffRequest): Promise<SubagentConsultResult> {
    const subagent = this.descriptors.get(request.subagentId);
    if (!subagent) {
      return {
        status: 'unavailable',
        subagentId: request.subagentId,
        errorMessage: `Unknown subagent "${request.subagentId}".`,
      };
    }

    const recursionError = this.checkRecursion(request.subagentId, request.delegationChain);
    if (recursionError) {
      return {
        status: 'error',
        subagentId: request.subagentId,
        errorMessage: recursionError,
        failoverEligible: false,
      };
    }

    const nextChain = [...(request.delegationChain ?? []), request.subagentId];
    return this.executeDelegation(
      request.parentConversationId,
      subagent,
      request.prompt,
      request.contextSummary,
      nextChain,
      request.signal,
    );
  }

  private checkRecursion(
    subagentId: string,
    delegationChain?: readonly string[],
  ): string | null {
    const chain = delegationChain ?? [];
    if (chain.includes(subagentId)) {
      return `Recursive subagent delegation blocked: ${[...chain, subagentId].join(' -> ')}`;
    }
    if (chain.length >= this.maxDelegationDepth) {
      return `Subagent delegation depth limit (${this.maxDelegationDepth}) exceeded.`;
    }
    return null;
  }

  private async executeDelegation(
    parentConversationId: string,
    subagent: SubagentDescriptor,
    prompt: string,
    contextSummary: string | undefined,
    delegationChain: readonly string[],
    signal?: AbortSignal,
  ): Promise<SubagentConsultResult> {
    if (signal?.aborted) {
      return { status: 'cancelled', subagentId: subagent.id };
    }

    const healthKey = {
      providerId: subagent.providerId,
      modelId: subagent.modelId,
      profileId: subagent.id,
    };
    if (this.healthTracker && !this.healthTracker.isAvailable(healthKey)) {
      return {
        status: 'unavailable',
        subagentId: subagent.id,
        errorMessage: `Provider "${subagent.providerId}" (${subagent.modelId}) is currently unavailable.`,
        failoverEligible: true,
      };
    }

    const sKey = this.sessionKey(parentConversationId, subagent.id);
    const existingSessionId = this.sessions.get(sKey);

    try {
      const result = await this.port.runSubagentTurn({
        subagent,
        prompt,
        existingSessionId,
        contextSummary,
        delegationChain,
        signal,
      });
      if (signal?.aborted) {
        return { status: 'cancelled', subagentId: subagent.id };
      }
      if (this.sessions.get(sKey) !== result.sessionId) {
        this.sessions.set(sKey, result.sessionId);
        this.notifyStateChanged();
      }
      this.healthTracker?.recordSuccess(healthKey);
      return {
        status: 'completed',
        subagentId: subagent.id,
        text: result.text,
        sessionId: result.sessionId,
      };
    } catch (error) {
      if (signal?.aborted) {
        return { status: 'cancelled', subagentId: subagent.id };
      }
      const message = error instanceof Error ? error.message : String(error);
      const failureKind: ProviderFailureKind = classifySubagentFailure(message);
      this.healthTracker?.recordFailure(healthKey, failureKind, message);
      return {
        status: 'error',
        subagentId: subagent.id,
        errorMessage: message,
        failoverEligible: canFailoverAfterError(false, failureKind),
      };
    }
  }

  private notifyStateChanged(): void {
    if (!this.onStateChanged) return;
    void Promise.resolve(this.onStateChanged(this.exportState())).catch(() => undefined);
  }

  private sessionKey(parentConversationId: string, subagentId: string): string {
    return `${parentConversationId}::${subagentId}`;
  }
}

function classifySubagentFailure(message: string): ProviderFailureKind {
  const lower = message.toLowerCase();
  if (lower.includes('401') || lower.includes('unauthorized') || lower.includes('invalid api key')) {
    return 'auth';
  }
  if (lower.includes('429') || lower.includes('rate limit')) {
    return 'rate_limit';
  }
  return 'transient';
}
