export class SlidingWindowLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly maxHits: number,
    private readonly windowMs: number,
    private readonly clock = Date.now
  ) {}

  consume(key: string): { allowed: boolean; retryAfterSeconds: number } {
    const now = this.clock();
    const cutoff = now - this.windowMs;
    const recent = (this.hits.get(key) ?? []).filter((ts) => ts > cutoff);
    if (recent.length >= this.maxHits) {
      this.hits.set(key, recent);
      const oldest = recent[0] ?? now;
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + this.windowMs - now) / 1000));
      return { allowed: false, retryAfterSeconds };
    }
    recent.push(now);
    this.hits.set(key, recent);
    this.pruneIfNeeded(cutoff);
    return { allowed: true, retryAfterSeconds: 0 };
  }

  isLimited(key: string): { limited: boolean; retryAfterSeconds: number } {
    const now = this.clock();
    const cutoff = now - this.windowMs;
    const recent = (this.hits.get(key) ?? []).filter((ts) => ts > cutoff);
    if (recent.length === 0) {
      this.hits.delete(key);
      return { limited: false, retryAfterSeconds: 0 };
    }
    this.hits.set(key, recent);
    if (recent.length >= this.maxHits) {
      const oldest = recent[0] ?? now;
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + this.windowMs - now) / 1000));
      return { limited: true, retryAfterSeconds };
    }
    return { limited: false, retryAfterSeconds: 0 };
  }

  recordFailure(key: string): void {
    this.consume(key);
  }

  private pruneIfNeeded(cutoff: number): void {
    if (this.hits.size < 1000) return;
    for (const [k, timestamps] of this.hits) {
      const active = timestamps.filter((ts) => ts > cutoff);
      if (active.length === 0) this.hits.delete(k);
      else this.hits.set(k, active);
    }
  }
}
