import type { ProviderHealthTracker } from '@/core/providers/ProviderHealthTracker';
import type { ProviderId } from '@/core/providers/types';
import type { ChatExecutionResult } from '@/features/chat/execution/ChatExecutionCoordinator';

export interface FallbackProviderCandidate {
  readonly providerId: ProviderId;
  readonly model?: string;
}

export interface FailoverEligibilityInput {
  readonly currentProviderId: ProviderId;
  readonly attemptedProviders: ReadonlySet<ProviderId>;
  readonly maxAttempts: number;
  readonly aborted: boolean;
  readonly result?: ChatExecutionResult;
  readonly preHandoffError?: boolean;
}

/**
 * Strict safety gate for automatic provider failover:
 * - Never retries after cancellation or once maxAttempts is reached.
 * - Allows failover on clean pre-handoff rejection (e.g. provider cooling down).
 * - On execution error, allows failover ONLY when `accepted === false` AND
 *   `failoverEligible === true` (zero visible output, zero irreversible tool side effects).
 */
export function shouldAttemptProviderFailover(input: FailoverEligibilityInput): boolean {
  if (input.aborted) return false;
  if (input.attemptedProviders.size >= input.maxAttempts) return false;
  if (input.preHandoffError) return true;
  if (!input.result) return false;
  return (
    input.result.status === 'error'
    && input.result.accepted === false
    && input.result.failoverEligible === true
  );
}

export function selectNextFallbackProvider(options: {
  readonly candidates: readonly FallbackProviderCandidate[];
  readonly attemptedProviders: ReadonlySet<ProviderId>;
  readonly healthTracker?: ProviderHealthTracker;
}): FallbackProviderCandidate | null {
  for (const candidate of options.candidates) {
    if (options.attemptedProviders.has(candidate.providerId)) continue;
    const key = {
      providerId: candidate.providerId,
      modelId: candidate.model ?? 'default',
    };
    if (options.healthTracker && !options.healthTracker.isAvailable(key)) {
      continue;
    }
    return candidate;
  }
  return null;
}
