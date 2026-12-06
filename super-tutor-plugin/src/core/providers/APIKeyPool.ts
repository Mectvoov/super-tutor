export interface ApiKeyPoolOptions {
  readonly cooldownMs?: number;
  readonly strikesBeforeCooldown?: number;
  readonly now?: () => number;
}

interface KeyEntry {
  readonly key: string;
  strikes: number;
  coolingUntilMs: number;
}

/**
 * Round-robin API key pool with consecutive HTTP 429 cooldowns and graceful
 * fallback to the soonest-recovering key when every key is cooling down.
 */
export class APIKeyPool {
  private readonly entries: KeyEntry[];
  private readonly cooldownMs: number;
  private readonly strikesBeforeCooldown: number;
  private readonly now: () => number;
  private cursor = 0;

  constructor(keys: readonly string[], options?: ApiKeyPoolOptions) {
    const cleaned = keys.map(k => k.trim()).filter(Boolean);
    if (cleaned.length === 0) {
      throw new Error('APIKeyPool requires at least one non-empty API key.');
    }
    this.entries = cleaned.map(key => ({ key, strikes: 0, coolingUntilMs: 0 }));
    this.cooldownMs = Math.max(1_000, options?.cooldownMs ?? 60_000);
    this.strikesBeforeCooldown = Math.max(1, options?.strikesBeforeCooldown ?? 2);
    this.now = options?.now ?? (() => Date.now());
  }

  get size(): number {
    return this.entries.length;
  }

  acquire(): string {
    const currentMs = this.now();
    const count = this.entries.length;

    for (let offset = 0; offset < count; offset += 1) {
      const idx = (this.cursor + offset) % count;
      const entry = this.entries[idx];
      if (entry.coolingUntilMs <= currentMs) {
        this.cursor = (idx + 1) % count;
        return entry.key;
      }
    }

    // All keys are cooling: degrade gracefully to the soonest-recovering key.
    let bestIdx = 0;
    for (let i = 1; i < count; i += 1) {
      if (this.entries[i].coolingUntilMs < this.entries[bestIdx].coolingUntilMs) {
        bestIdx = i;
      }
    }
    this.cursor = (bestIdx + 1) % count;
    return this.entries[bestIdx].key;
  }

  recordSuccess(key: string): void {
    const entry = this.entries.find(item => item.key === key);
    if (!entry) return;
    entry.strikes = 0;
    entry.coolingUntilMs = 0;
  }

  recordRateLimit(key: string): void {
    const entry = this.entries.find(item => item.key === key);
    if (!entry) return;
    entry.strikes += 1;
    if (entry.strikes >= this.strikesBeforeCooldown) {
      entry.coolingUntilMs = this.now() + this.cooldownMs;
    }
  }

  isCoolingDown(key: string): boolean {
    const entry = this.entries.find(item => item.key === key);
    if (!entry) return false;
    return entry.coolingUntilMs > this.now();
  }
}
