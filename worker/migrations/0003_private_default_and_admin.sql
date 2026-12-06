-- 0003_private_default_and_admin.sql: Private-by-default projects + Repo & Admin visibility controls
-- Every project defaults to PRIVATE (`is_public = 0`, `visibility = 'private'`).
-- Public visibility requires explicit Admin toggle AND (when enabled) repo allowlist approval.

ALTER TABLE projects ADD COLUMN visibility TEXT NOT NULL DEFAULT 'private';
ALTER TABLE projects ADD COLUMN repo_public_allowed INTEGER NOT NULL DEFAULT 0;
ALTER TABLE projects ADD COLUMN admin_public_enabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE projects ADD COLUMN visibility_updated_by TEXT;
ALTER TABLE projects ADD COLUMN visibility_updated_at TEXT;

-- Fail-closed migration: enforce private-by-default on all existing projects until explicitly enabled in Admin
UPDATE projects
SET is_public = 0,
    visibility = 'private',
    repo_public_allowed = 0,
    admin_public_enabled = 0;

CREATE INDEX IF NOT EXISTS idx_projects_visibility
  ON projects(is_public, visibility, admin_public_enabled, repo_public_allowed);

-- Singleton global public visibility configuration (all public surfaces OFF by default)
CREATE TABLE IF NOT EXISTS visibility_settings (
  id TEXT PRIMARY KEY CHECK (id = 'global'),
  default_project_visibility TEXT NOT NULL DEFAULT 'private',
  require_repo_approval INTEGER NOT NULL DEFAULT 1,
  public_history_enabled INTEGER NOT NULL DEFAULT 0,
  public_pair_enabled INTEGER NOT NULL DEFAULT 0,
  public_share_enabled INTEGER NOT NULL DEFAULT 0,
  public_demos_enabled INTEGER NOT NULL DEFAULT 0,
  last_repo_sync_at TEXT,
  updated_by TEXT,
  updated_at TEXT NOT NULL
);

INSERT OR IGNORE INTO visibility_settings (
  id,
  default_project_visibility,
  require_repo_approval,
  public_history_enabled,
  public_pair_enabled,
  public_share_enabled,
  public_demos_enabled,
  updated_at
) VALUES (
  'global',
  'private',
  1,
  0,
  0,
  0,
  0,
  '2026-12-06T00:00:00Z'
);

-- Audit log for every Admin & Repo visibility setting change
CREATE TABLE IF NOT EXISTS visibility_audit_log (
  id TEXT PRIMARY KEY,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  target TEXT NOT NULL,
  details_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_visibility_audit_created ON visibility_audit_log(created_at DESC);
