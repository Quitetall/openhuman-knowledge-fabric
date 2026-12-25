/**
 * Token buckets, in memory, per key (KF-ADR-0047 decision 6). One process serves the host, so
 * memory is where the count lives; nginx limits each address in front of it as well.
 *
 *   per connection   a person's assistant may make bursts of calls, never a flood
 *   per address      failed authentications: guessing tokens is pointless (256 bits) but noisy
 */

export interface RateLimiter {
  /** Whether one more request under `key` is allowed now; counts it when it is. */
  take(key: string): boolean;
}

export function tokenBuckets(options: {
  /** Requests a key may make at once. */
  readonly burst: number;
  /** Requests a key regains per minute. */
  readonly perMinute: number;
  readonly now?: () => number;
  /** Keys kept at most; the oldest are dropped first (a full bucket is the same as no entry). */
  readonly maxKeys?: number;
}): RateLimiter {
  const now = options.now ?? Date.now;
  const maxKeys = options.maxKeys ?? 10_000;
  const buckets = new Map<string, { tokens: number; at: number }>();
  const rate = options.perMinute / 60_000;
  return {
    take(key) {
      const t = now();
      const bucket = buckets.get(key) ?? { tokens: options.burst, at: t };
      bucket.tokens = Math.min(options.burst, bucket.tokens + (t - bucket.at) * rate);
      bucket.at = t;
      buckets.delete(key);
      buckets.set(key, bucket);
      if (buckets.size > maxKeys) {
        const oldest = buckets.keys().next().value;
        if (oldest !== undefined) buckets.delete(oldest);
      }
      if (bucket.tokens < 1) return false;
      bucket.tokens -= 1;
      return true;
    },
  };
}
