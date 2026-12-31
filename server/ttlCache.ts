/**
 * Bounded LRU + TTL cache with in-flight Promise coalescing.
 *
 * Prevents thundering-herd fan-out against upstream public market feeds
 * (Binance, Bybit, Yahoo Finance, OKX) when multiple users, tabs, or
 * watchlist scans request the same symbol/timeframe concurrently.
 */

interface CacheEntry<T> {
  value: T;
  expiresAtMs: number;
}

export class TtlCoalescingCache<T> {
  private readonly store = new Map<string, CacheEntry<T>>();
  private readonly inFlight = new Map<string, Promise<T>>();
  private readonly maxEntries: number;
  private readonly nowFn: () => number;

  constructor(maxEntries = 128, nowFn: () => number = () => Date.now()) {
    this.maxEntries = Math.max(4, Math.floor(maxEntries));
    this.nowFn = nowFn;
  }

  public get(key: string): T | undefined {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    if (entry.expiresAtMs <= this.nowFn()) {
      this.store.delete(key);
      return undefined;
    }
    // Refresh LRU order on read
    this.store.delete(key);
    this.store.set(key, entry);
    return entry.value;
  }

  public set(key: string, value: T, ttlMs: number): void {
    const safeTtl = Math.max(100, ttlMs);
    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) {
        this.store.delete(oldestKey);
      }
    }
    this.store.set(key, { value, expiresAtMs: this.nowFn() + safeTtl });
  }

  public delete(key: string): void {
    this.store.delete(key);
  }

  public clear(): void {
    this.store.clear();
    this.inFlight.clear();
  }

  public size(): number {
    return this.store.size;
  }

  /**
   * Returns a cached value if fresh; otherwise coalesces concurrent callers
   * onto a single in-flight upstream fetch and caches successful results.
   * Failed promises are never cached so the next request can recover immediately.
   */
  public async getOrFetch(
    key: string,
    ttlMs: number,
    fetcher: () => Promise<T>,
    shouldCache: (val: T) => boolean = () => true
  ): Promise<{ value: T; cached: boolean }> {
    const hit = this.get(key);
    if (hit !== undefined) {
      return { value: hit, cached: true };
    }

    const existing = this.inFlight.get(key);
    if (existing) {
      const value = await existing;
      return { value, cached: false };
    }

    const promise = (async () => {
      const value = await fetcher();
      if (shouldCache(value)) {
        this.set(key, value, ttlMs);
      }
      return value;
    })();

    this.inFlight.set(key, promise);
    try {
      const value = await promise;
      return { value, cached: false };
    } finally {
      if (this.inFlight.get(key) === promise) {
        this.inFlight.delete(key);
      }
    }
  }
}
