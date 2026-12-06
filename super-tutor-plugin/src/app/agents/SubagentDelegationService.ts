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
  readonly signal?: AbortSignal;
}

export class SubagentDelegationService {
  private readonly descriptors = new Map<string, SubagentDescriptor>();
  private readonly sessions = new Map<string, string>();
  private readonly turnConsultCounts = new Map<string, number>();

  constructor(
    private readonly port: SubagentExecutionPort,
    private readonly healthTracker?: ProviderHealthTracker,
  ) {}

  registerSubagent(descriptor: SubagentDescriptor): void {
    if (!descriptor.id.trim()) {
      throw new Error('Subagent id must be non-empty.');
    }
    this.descriptors.set(descriptor.id, descriptor);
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

    const maxConsults = Math.max(1, subagent.maxConsultsPerTurn ?? 3);
    const budgetKey = `${request.parentConversationId}::${request.turnId}::${request.subagentId}`;
    const used = this.turnConsultCounts.get(budgetKey) ?? 0;
    if (used >= maxConsults) {
      return {
        status: 'budget_exceeded',
        subagentId: request.subagentId,
        consultsRemaining: 0,
        errorMessage: `Subagent "${request.subagentId}" exceeded per-turn consult budget (${maxConsults}).`,
      };
    }

    const outcome = await this.executeDelegation(
      request.parentConversationId,
      subagent,
      request.prompt,
      request.contextSummary,
      request.signal,
    );

    if (outcome.status === 'completed') {
      const nextUsed = used + 1;
      this.turnConsultCounts.set(budgetKey, nextUsed);
      return {
        ...outcome,
        consultsRemaining: Math.max(0, maxConsults - nextUsed),
      };
    }

    return {
      ...outcome,
      consultsRemaining: Math.max(0, maxConsults - used),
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

    return this.executeDelegation(
      request.parentConversationId,
      subagent,
      request.prompt,
      request.contextSummary,
      request.signal,
    );
  }

  private async executeDelegation(
    parentConversationId: string,
    subagent: SubagentDescriptor,
    prompt: string,
    contextSummary?: string,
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
        signal,
      });
      if (signal?.aborted) {
        return { status: 'cancelled', subagentId: subagent.id };
      }
      this.sessions.set(sKey, result.sessionId);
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
