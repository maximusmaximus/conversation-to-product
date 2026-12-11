-- 0004_users_ai_and_publish_requests.sql
-- Adds invite-only Google users with Admin approval queue, strict per-creator project
-- ownership, Workers AI engine metadata, generated interactive demo HTML storage,
-- and creator "Request Public Showcase" workflow columns.

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  google_sub TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  avatar_url TEXT,
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('admin', 'user')),
  approval_status TEXT NOT NULL DEFAULT 'pending' CHECK (approval_status IN ('pending', 'approved', 'rejected')),
  reviewed_by TEXT,
  reviewed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_login_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_users_approval ON users(approval_status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);

-- Per-creator ownership, synthesis engine provenance, demo artifact, and publish requests
ALTER TABLE projects ADD COLUMN owner_user_id TEXT;
ALTER TABLE projects ADD COLUMN owner_email TEXT;
ALTER TABLE projects ADD COLUMN owner_name TEXT;
ALTER TABLE projects ADD COLUMN ai_engine TEXT NOT NULL DEFAULT 'deterministic';
ALTER TABLE projects ADD COLUMN ai_model TEXT;
ALTER TABLE projects ADD COLUMN demo_html TEXT;
ALTER TABLE projects ADD COLUMN publish_request_status TEXT NOT NULL DEFAULT 'none';
ALTER TABLE projects ADD COLUMN publish_request_note TEXT;
ALTER TABLE projects ADD COLUMN publish_requested_at TEXT;
ALTER TABLE projects ADD COLUMN publish_reviewed_by TEXT;
ALTER TABLE projects ADD COLUMN publish_reviewed_at TEXT;

CREATE INDEX IF NOT EXISTS idx_projects_owner ON projects(owner_user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_projects_publish_req ON projects(publish_request_status, publish_requested_at DESC);
