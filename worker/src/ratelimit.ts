/**
 * ratelimit.ts — Zero-PII per-session edge rate limiter backed by Cloudflare D1.
 *
 * Uses a single atomic INSERT ... ON CONFLICT DO UPDATE ... RETURNING statement
 * keyed by the daily rotating anonymous sessionHash (never raw IP addresses).
 */

export interface RateLimitPolicy {
  routeKey: string;
  limit: number;
  windowSeconds: number;
}

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetAt: number;
  retryAfterSeconds: number;
  headers: Record<string, string>;
}

export const RATE_LIMIT_POLICIES = {
  createProject: { routeKey: "post_projects", limit: 12, windowSeconds: 600 },
  ingestSignal: { routeKey: "post_signals", limit: 60, windowSeconds: 600 },
  mcpRpc: { routeKey: "post_mcp", limit: 120, windowSeconds: 600 },
} as const satisfies Record<string, RateLimitPolicy>;

export async function checkRateLimit(
  db: D1Database,
  ctx: ExecutionContext,
  sessionHash: string,
  policy: RateLimitPolicy
): Promise<RateLimitResult> {
  const nowSec = Math.floor(Date.now() / 1000);
  const windowStart = Math.floor(nowSec / policy.windowSeconds) * policy.windowSeconds;
  const resetAt = windowStart + policy.windowSeconds;
  const retryAfterSeconds = Math.max(1, resetAt - nowSec);

  const row = await db
    .prepare(
      `INSERT INTO rate_limits (session_hash, route_key, window_start, hit_count)
       VALUES (?, ?, ?, 1)
       ON CONFLICT(session_hash, route_key, window_start)
       DO UPDATE SET hit_count = rate_limits.hit_count + 1
       RETURNING hit_count`
    )
    .bind(sessionHash, policy.routeKey, windowStart)
    .first<{ hit_count: number }>();

  const hits = row?.hit_count ?? 1;

  // Opportunistically prune expired buckets on the first hit of a new window
  if (hits === 1) {
    const staleCutoff = windowStart - policy.windowSeconds * 2;
    ctx.waitUntil(
      db.prepare(`DELETE FROM rate_limits WHERE window_start < ?`).bind(staleCutoff).run()
    );
  }

  const allowed = hits <= policy.limit;
  const remaining = Math.max(0, policy.limit - hits);
  const headers: Record<string, string> = {
    "X-RateLimit-Limit": String(policy.limit),
    "X-RateLimit-Remaining": String(remaining),
    "X-RateLimit-Reset": String(resetAt),
  };
  if (!allowed) {
    headers["Retry-After"] = String(retryAfterSeconds);
  }

  return {
    allowed,
    limit: policy.limit,
    remaining,
    resetAt,
    retryAfterSeconds,
    headers,
  };
}

export async function pruneExpiredRateLimits(db: D1Database, olderThanSeconds = 3600): Promise<void> {
  const cutoff = Math.floor(Date.now() / 1000) - olderThanSeconds;
  await db.prepare(`DELETE FROM rate_limits WHERE window_start < ?`).bind(cutoff).run();
}
