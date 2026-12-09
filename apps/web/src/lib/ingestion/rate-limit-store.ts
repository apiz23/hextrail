import "server-only";

import { consumeRateLimit } from "@/lib/db";
import type {
  RateLimitDecision,
  RateLimitStore,
} from "@/lib/ingestion/rate-limit";

/**
 * SQLite-backed rate limit store.
 *
 * Uses an atomic `BEGIN IMMEDIATE` transaction on `hx_rate_limits` so bursts
 * cannot exceed the configured window limit.
 */
export class SqliteRateLimitStore implements RateLimitStore {
  async consume(
    key: string,
    limit: number,
    windowSeconds: number,
  ): Promise<RateLimitDecision> {
    const result = consumeRateLimit(key, limit, windowSeconds);
    return {
      allowed: result.allowed,
      remaining: result.remaining,
      limit,
      retryAfterSeconds: result.resetSeconds,
    };
  }
}

/**
 * In-memory store for unit tests and local development.
 */
export class InMemoryRateLimitStore implements RateLimitStore {
  private readonly buckets = new Map<
    string,
    { count: number; resetAt: number }
  >();

  async consume(
    key: string,
    limit: number,
    windowSeconds: number,
  ): Promise<RateLimitDecision> {
    const now = Date.now();
    const windowMs = windowSeconds * 1000;
    const bucket = this.buckets.get(key);

    if (!bucket || bucket.resetAt <= now) {
      this.buckets.set(key, { count: 1, resetAt: now + windowMs });
      return {
        allowed: true,
        remaining: Math.max(limit - 1, 0),
        limit,
        retryAfterSeconds: windowSeconds,
      };
    }

    bucket.count += 1;
    const allowed = bucket.count <= limit;
    return {
      allowed,
      remaining: Math.max(limit - bucket.count, 0),
      limit,
      retryAfterSeconds: Math.max(Math.ceil((bucket.resetAt - now) / 1000), 1),
    };
  }
}

/**
 * Selects a rate limit store.
 *
 * `HEXTRAIL_RATE_LIMIT_STORE=memory` opts into the in-memory store (useful in
 * isolated unit tests). Otherwise uses the local SQLite store.
 */
export function resolveRateLimitStore(): RateLimitStore {
  if (process.env.HEXTRAIL_RATE_LIMIT_STORE === "memory") {
    return new InMemoryRateLimitStore();
  }
  return new SqliteRateLimitStore();
}
