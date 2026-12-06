import { testClock } from '@test/helpers/testClock';
import { describe, expect, it } from 'vitest';

import {
  canFailoverAfterError,
  ProviderHealthTracker,
} from '@/core/providers/ProviderHealthTracker';

describe('ProviderHealthTracker', () => {
  it('enforces the no-splice failover rule once output has been observed', () => {
    expect(canFailoverAfterError(false, 'transient')).toBe(true);
    expect(canFailoverAfterError(false, 'rate_limit')).toBe(true);
    expect(canFailoverAfterError(false, 'paused')).toBe(false);
    expect(canFailoverAfterError(true, 'transient')).toBe(false);
    expect(canFailoverAfterError(true, 'rate_limit')).toBe(false);
  });

  it('applies escalating cooldown ladder, auto-recovers after expiry, and disables auth failures', () => {
    const clock = testClock();
    const tracker = new ProviderHealthTracker({ now: () => clock().getTime() });
    const primary = { providerId: 'codex', modelId: 'gpt-5' };
    const fallback = { providerId: 'claude', modelId: 'claude-sonnet' };

    const strike1 = tracker.recordFailure(primary, 'rate_limit', '429');
    expect(strike1.status).toBe('cooling_down');
    expect(tracker.isAvailable(primary)).toBe(false);
    expect(tracker.selectFirstAvailable([primary, fallback])).toEqual(fallback);

    clock.advance({ seconds: 59 });
    expect(tracker.isAvailable(primary)).toBe(false);
    clock.advance({ seconds: 1 });
    expect(tracker.isAvailable(primary)).toBe(true);

    const strike2 = tracker.recordFailure(primary, 'transient', '503');
    expect(strike2).toMatchObject({ status: 'cooling_down', strikeCount: 2 });
    clock.advance({ seconds: 299 });
    expect(tracker.isAvailable(primary)).toBe(false);
    clock.advance({ seconds: 1 });
    expect(tracker.isAvailable(primary)).toBe(true);

    tracker.recordSuccess(primary);
    const disabled = tracker.recordFailure(fallback, 'auth', '401 invalid key');
    expect(disabled).toEqual({ status: 'disabled', reason: '401 invalid key' });
    clock.advance({ days: 7 });
    expect(tracker.isAvailable(fallback)).toBe(false);
  });
});
