-- 0001_init.sql: Conversation-to-Product D1 Schema
-- Stores sanitized public project plans, live pairing status timelines,
-- anonymized user usage/friction telemetry signals, and deduplicated CI proposals.
-- ZERO raw transcripts, secrets, emails, or personal IPs are persisted.

CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  pairing_code TEXT NOT NULL UNIQUE,
  share_id TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  deadline TEXT NOT NULL DEFAULT 'TBD',
  status TEXT NOT NULL DEFAULT 'planning',
  progress INTEGER NOT NULL DEFAULT 15,
  source TEXT NOT NULL DEFAULT 'portal',
  summary TEXT NOT NULL,
  plan_json TEXT NOT NULL,
  is_public INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_projects_pairing_code ON projects(pairing_code);
CREATE INDEX IF NOT EXISTS idx_projects_share_id ON projects(share_id);
CREATE INDEX IF NOT EXISTS idx_projects_updated_at ON projects(updated_at DESC);

CREATE TABLE IF NOT EXISTS status_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  pairing_code TEXT NOT NULL,
  status TEXT NOT NULL,
  progress INTEGER NOT NULL,
  message TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_status_events_code ON status_events(pairing_code, id DESC);

CREATE TABLE IF NOT EXISTS usage_signals (
  id TEXT PRIMARY KEY,
  fingerprint TEXT NOT NULL,
  signal_type TEXT NOT NULL,
  surface TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'info',
  category TEXT NOT NULL DEFAULT 'usage',
  summary TEXT NOT NULL,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  session_hash TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_usage_signals_created ON usage_signals(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_usage_signals_fingerprint ON usage_signals(fingerprint);
CREATE INDEX IF NOT EXISTS idx_usage_signals_surface ON usage_signals(surface, signal_type);

CREATE TABLE IF NOT EXISTS ci_proposals (
  fingerprint TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  category TEXT NOT NULL,
  surface TEXT NOT NULL,
  severity TEXT NOT NULL,
  signal_count INTEGER NOT NULL DEFAULT 1,
  recommendation TEXT NOT NULL,
  target_files_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'queued',
  pr_url TEXT,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ci_proposals_status ON ci_proposals(status, signal_count DESC);

-- Seed canonical worked example project so Portal, Pair View, History, and Share View work immediately
INSERT OR IGNORE INTO projects (
  id, pairing_code, share_id, title, deadline, status, progress, source, summary, plan_json, is_public, created_at, updated_at
) VALUES (
  '00000000-0000-4000-8000-000000000001',
  'CTP-1BIT01',
  '1bit-audio-gtm',
  '1-Bit Audio Format GTM',
  '2026-12-19',
  'complete',
  100,
  'dogfood',
  'Canonical seed project from conversation-to-plan + conversation-to-ship: OSS core, commercial SDK, flagship player, MCP server, Hermes skill, and interactive public benchmark demos.',
  '{"workstreams":[{"priority":"P0","title":"OSS core decoder & deterministic benchmark harness","outcome":"Verified reference codec with reproducible A/B quality benchmarks"},{"priority":"P0","title":"MCP server, Hermes skill & Grokbot GTM automation","outcome":"Agent-first workflow with live pairing progress and zero-leak checks"},{"priority":"P1","title":"Interactive public GitHub Pages showcase (<3 buttons)","outcome":"Instant browser audio comparison demo without exposing private SDK code"}],"agenda":[{"phase":"Phase 1","target":"Dec 5-8","deliverable":"Structured GTM plan, priorities, quotes, and zero-leak contracts"},{"phase":"Phase 2","target":"Dec 9-12","deliverable":"Scaffold private OSS/SDK/MCP repositories and CI gates"},{"phase":"Phase 3","target":"Dec 13-16","deliverable":"Launch interactive benchmark demos and pairing portal"},{"phase":"Phase 4","target":"Dec 17-19","deliverable":"Run continuous dogfooding and review all workflow PRs"}],"key_quotes":["Plan first, then ship — private repos for tooling internals, public GitHub Pages for live working demos."],"private_tooling_repos":[{"name":"1bit-audio-core-sdk","visibility":"private","description":"Core 1-bit audio codec and commercial SDK implementation"},{"name":"1bit-audio-mcp-server","visibility":"private","description":"MCP tool layer and Hermes skill routines for automated rendering"}],"public_demos":[{"name":"1bit-audio-benchmark-demo","headline":"1-Bit vs PCM Blind A/B Player","maxButtons":3,"interactiveGoal":"Compare compressed 1-bit streams interactively in the browser"}],"agent_prompts":{"hermes":"Run conversation-to-product on the 1-Bit Audio transcript (code CTP-1BIT01) and track status live.","grokbot":"Call create_plan, scaffold_private_repo, generate_demo, update_status(CTP-1BIT01), and report_signal."}}',
  1,
  '2026-12-05T21:58:28Z',
  '2026-12-05T22:22:00Z'
);

INSERT OR IGNORE INTO status_events (id, pairing_code, status, progress, message, created_at) VALUES
  (1, 'CTP-1BIT01', 'planning', 20, 'Structured GTM plan extracted with priorities and quotes.', '2026-12-05T21:59:00Z'),
  (2, 'CTP-1BIT01', 'scaffolding', 55, 'Private tooling repo blueprints generated (SDK + MCP).', '2026-12-05T22:05:00Z'),
  (3, 'CTP-1BIT01', 'demos', 85, 'Public-safe benchmark demo specification published.', '2026-12-05T22:15:00Z'),
  (4, 'CTP-1BIT01', 'complete', 100, 'Zero-leak smoke checks passed; shareable summary ready.', '2026-12-05T22:22:00Z');
