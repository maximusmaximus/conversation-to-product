-- 0002_rate_limits.sql: Per-session anonymous sliding-bucket edge rate limits
-- Keyed strictly by daily rotating session_hash (never stores raw IP addresses).

CREATE TABLE IF NOT EXISTS rate_limits (
  session_hash TEXT NOT NULL,
  route_key TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  hit_count INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (session_hash, route_key, window_start)
);

CREATE INDEX IF NOT EXISTS idx_rate_limits_window ON rate_limits(window_start);
