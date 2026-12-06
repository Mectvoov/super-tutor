export type ProviderFailureKind =
  | 'transient'
  | 'rate_limit'
  | 'auth'
  | 'model_missing'
  | 'paused'
  | 'fatal';

export type ProviderAvailability =
  | { status: 'healthy' }
  | { status: 'cooling_down'; untilMs: number; strikeCount: number; lastReason: string }
  | { status: 'disabled'; reason: string };

export interface ProviderHealthKey {
  readonly providerId: string;
  readonly modelId: string;
  readonly profileId?: string;
}

const DEFAULT_COOLDOWN_LADDER_MS: readonly number[] = [
  60_000,
  300_000,
  900_000,
];

function serializeHealthKey(key: ProviderHealthKey): string {
  return `${key.providerId}::${key.profileId ?? 'default'}::${key.modelId}`;
}

/**
 * Enforces the strict no-splice failover rule: once any output chunk has been
 * observed by the user, retries or provider failovers must never splice a
 * second response onto a partial stream.
 */
export function canFailoverAfterError(
  observedOutput: boolean,
  failureKind: ProviderFailureKind,
): boolean {
  if (observedOutput) return false;
  return failureKind !== 'paused';
}

export class ProviderHealthTracker {
  private readonly records = new Map<string, ProviderAvailability>();
  private readonly cooldownLadderMs: readonly number[];
  private readonly now: () => number;

  constructor(options?: {
    readonly cooldownLadderMs?: readonly number[];
    readonly now?: () => number;
  }) {
    this.cooldownLadderMs = options?.cooldownLadderMs ?? DEFAULT_COOLDOWN_LADDER_MS;
    this.now = options?.now ?? (() => Date.now());
  }

  getAvailability(key: ProviderHealthKey): ProviderAvailability {
    const serialized = serializeHealthKey(key);
    const current = this.records.get(serialized);
    if (!current) return { status: 'healthy' };
    if (current.status === 'cooling_down' && this.now() >= current.untilMs) {
      return { status: 'healthy' };
    }
    return current;
  }

  isAvailable(key: ProviderHealthKey): boolean {
    return this.getAvailability(key).status === 'healthy';
  }

  recordSuccess(key: ProviderHealthKey): void {
    this.records.delete(serializeHealthKey(key));
  }

  recordFailure(
    key: ProviderHealthKey,
    failureKind: ProviderFailureKind,
    reason: string,
  ): ProviderAvailability {
    const serialized = serializeHealthKey(key);
    if (failureKind === 'auth' || failureKind === 'model_missing') {
      const state: ProviderAvailability = { status: 'disabled', reason };
      this.records.set(serialized, state);
      return state;
    }

    const prev = this.records.get(serialized);
    const strikeCount = prev?.status === 'cooling_down' ? prev.strikeCount + 1 : 1;
    const ladderIdx = Math.min(strikeCount - 1, this.cooldownLadderMs.length - 1);
    const cooldownMs = this.cooldownLadderMs[ladderIdx] ?? 60_000;
    const state: ProviderAvailability = {
      status: 'cooling_down',
      untilMs: this.now() + cooldownMs,
      strikeCount,
      lastReason: reason,
    };
    this.records.set(serialized, state);
    return state;
  }

  selectFirstAvailable(
    chain: readonly ProviderHealthKey[],
  ): ProviderHealthKey | null {
    for (const candidate of chain) {
      if (this.isAvailable(candidate)) {
        return candidate;
      }
    }
    return null;
  }

  reset(key?: ProviderHealthKey): void {
    if (key) {
      this.records.delete(serializeHealthKey(key));
    } else {
      this.records.clear();
    }
  }
}
