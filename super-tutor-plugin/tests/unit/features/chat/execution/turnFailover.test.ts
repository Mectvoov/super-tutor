import { testClock } from '@test/helpers/testClock';
import { describe, expect, it } from 'vitest';

import { ProviderHealthTracker } from '@/core/providers/ProviderHealthTracker';
import {
  selectNextFallbackProvider,
  shouldAttemptProviderFailover,
} from '@/features/chat/execution/turnFailover';

describe('turnFailover', () => {
  it('permits failover only on clean pre-handoff or unaccepted failover-eligible errors', () => {
    expect(
      shouldAttemptProviderFailover({
        currentProviderId: 'claude',
        attemptedProviders: new Set(['claude']),
        maxAttempts: 3,
        aborted: false,
        preHandoffError: true,
      }),
    ).toBe(true);

    expect(
      shouldAttemptProviderFailover({
        currentProviderId: 'claude',
        attemptedProviders: new Set(['claude']),
        maxAttempts: 3,
        aborted: false,
        result: { status: 'error', accepted: false, failoverEligible: true },
      }),
    ).toBe(true);

    // NEVER retry after accepted=true or failoverEligible=false (visible output / partial stream)
    expect(
      shouldAttemptProviderFailover({
        currentProviderId: 'claude',
        attemptedProviders: new Set(['claude']),
        maxAttempts: 3,
        aborted: false,
        result: { status: 'error', accepted: true, failoverEligible: true },
      }),
    ).toBe(false);

    expect(
      shouldAttemptProviderFailover({
        currentProviderId: 'claude',
        attemptedProviders: new Set(['claude']),
        maxAttempts: 3,
        aborted: false,
        result: { status: 'error', accepted: false, failoverEligible: false },
      }),
    ).toBe(false);
  });

  it('selects the next healthy provider skipping attempted and cooling-down providers', () => {
    const clock = testClock();
    const health = new ProviderHealthTracker({ now: () => clock().getTime() });
    health.recordFailure({ providerId: 'codex', modelId: 'gpt-5' }, 'rate_limit', '429');

    const next = selectNextFallbackProvider({
      candidates: [
        { providerId: 'claude', model: 'sonnet' },
        { providerId: 'codex', model: 'gpt-5' },
        { providerId: 'deepseek', model: 'deepseek-chat' },
      ],
      attemptedProviders: new Set(['claude']),
      healthTracker: health,
    });
    expect(next).toEqual({ providerId: 'deepseek', model: 'deepseek-chat' });
  });
});
