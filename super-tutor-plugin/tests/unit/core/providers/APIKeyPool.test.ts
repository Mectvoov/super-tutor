import { testClock } from '@test/helpers/testClock';
import { describe, expect, it } from 'vitest';

import { APIKeyPool } from '@/core/providers/APIKeyPool';

describe('APIKeyPool', () => {
  it('rotates keys round-robin, cools down after 2 rate-limit strikes, and recovers', () => {
    const clock = testClock();
    const pool = new APIKeyPool(['key-a', 'key-b'], {
      cooldownMs: 60_000,
      strikesBeforeCooldown: 2,
      now: () => clock().getTime(),
    });

    expect(pool.acquire()).toBe('key-a');
    expect(pool.acquire()).toBe('key-b');

    pool.recordRateLimit('key-a');
    expect(pool.isCoolingDown('key-a')).toBe(false);
    pool.recordRateLimit('key-a');
    expect(pool.isCoolingDown('key-a')).toBe(true);

    expect(pool.acquire()).toBe('key-b');
    expect(pool.acquire()).toBe('key-b');

    // If all keys cool down, selects the soonest-recovering key gracefully.
    clock.advance({ seconds: 10 });
    pool.recordRateLimit('key-b');
    pool.recordRateLimit('key-b');
    expect(pool.isCoolingDown('key-b')).toBe(true);
    expect(pool.acquire()).toBe('key-a');

    // After cooldown expires, key-a is healthy again.
    clock.advance({ seconds: 51 });
    expect(pool.isCoolingDown('key-a')).toBe(false);
    pool.recordSuccess('key-a');
    expect(pool.acquire()).toBe('key-a');
  });
});
