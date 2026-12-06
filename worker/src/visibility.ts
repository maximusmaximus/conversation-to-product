/**
 * visibility.ts — Private-by-default & Repo + Admin Public Visibility Governance.
 *
 * Rules:
 * 1. Every project is created PRIVATE (`is_public = 0`, `visibility = 'private'`, `admin_public_enabled = 0`).
 * 2. When `require_repo_approval` is ON (default), ONLY projects explicitly listed in the repo's
 *    `config/public-visibility.json` (`repo_public_allowed = 1`) may be switched public.
 * 3. Even when repo-approved, projects are ONLY publicly visible when explicitly turned ON in Admin
 *    (`admin_public_enabled = 1`) AND the corresponding global public surface switch is ON.
 */

import { clampText, normalizePairingCode } from "./sanitize";

export interface GlobalVisibilitySettings {
  default_project_visibility: "private";
  require_repo_approval: boolean;
  public_history_enabled: boolean;
  public_pair_enabled: boolean;
  public_share_enabled: boolean;
  public_demos_enabled: boolean;
  last_repo_sync_at: string | null;
  updated_by: string | null;
  updated_at: string;
}

export interface ProjectVisibilityFlags {
  pairing_code: string;
  share_id: string;
  visibility: string;
  is_public: number;
  repo_public_allowed: number;
  admin_public_enabled: number;
}

export interface RepoVisibilityPolicy {
  schema_version?: number;
  default_project_visibility?: string;
  require_repo_approval?: boolean;
  public_projects?: string[];
  public_surfaces?: {
    history?: boolean;
    pair?: boolean;
    share?: boolean;
    demos?: boolean;
  };
}

export type PublicSurface = "history" | "pair" | "share" | "demos";

interface SettingsRow {
  default_project_visibility: string;
  require_repo_approval: number;
  public_history_enabled: number;
  public_pair_enabled: number;
  public_share_enabled: number;
  public_demos_enabled: number;
  last_repo_sync_at: string | null;
  updated_by: string | null;
  updated_at: string;
}

const FAIL_CLOSED_SETTINGS: GlobalVisibilitySettings = {
  default_project_visibility: "private",
  require_repo_approval: true,
  public_history_enabled: false,
  public_pair_enabled: false,
  public_share_enabled: false,
  public_demos_enabled: false,
  last_repo_sync_at: null,
  updated_by: null,
  updated_at: "2026-12-06T00:00:00Z",
};

export async function getGlobalVisibilitySettings(db: D1Database): Promise<GlobalVisibilitySettings> {
  const row = await db
    .prepare(
      `SELECT default_project_visibility, require_repo_approval,
              public_history_enabled, public_pair_enabled,
              public_share_enabled, public_demos_enabled,
              last_repo_sync_at, updated_by, updated_at
       FROM visibility_settings
       WHERE id = 'global'`
    )
    .first<SettingsRow>();

  if (!row) return { ...FAIL_CLOSED_SETTINGS };

  return {
    default_project_visibility: "private",
    require_repo_approval: row.require_repo_approval === 1,
    public_history_enabled: row.public_history_enabled === 1,
    public_pair_enabled: row.public_pair_enabled === 1,
    public_share_enabled: row.public_share_enabled === 1,
    public_demos_enabled: row.public_demos_enabled === 1,
    last_repo_sync_at: row.last_repo_sync_at,
    updated_by: row.updated_by,
    updated_at: row.updated_at,
  };
}

export function isProjectEffectivelyPublic(
  project: ProjectVisibilityFlags,
  settings: GlobalVisibilitySettings,
  surface: PublicSurface
): boolean {
  if (project.is_public !== 1 || project.visibility !== "public" || project.admin_public_enabled !== 1) {
    return false;
  }
  if (settings.require_repo_approval && project.repo_public_allowed !== 1) {
    return false;
  }
  if (surface === "history") return settings.public_history_enabled;
  if (surface === "pair") return settings.public_pair_enabled;
  if (surface === "share") return settings.public_share_enabled;
  if (surface === "demos") return settings.public_demos_enabled;
  return false;
}

export async function recordVisibilityAudit(
  db: D1Database,
  actor: string,
  action: string,
  target: string,
  details: Record<string, unknown>
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO visibility_audit_log (id, actor, action, target, details_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .bind(
      crypto.randomUUID(),
      clampText(actor, 120, "admin"),
      clampText(action, 64, "visibility_update"),
      clampText(target, 64, "global"),
      JSON.stringify(details),
      new Date().toISOString()
    )
    .run();
}

export async function updateGlobalVisibilitySettings(
  db: D1Database,
  actor: string,
  patch: Partial<{
    require_repo_approval: boolean;
    public_history_enabled: boolean;
    public_pair_enabled: boolean;
    public_share_enabled: boolean;
    public_demos_enabled: boolean;
  }>
): Promise<GlobalVisibilitySettings> {
  const current = await getGlobalVisibilitySettings(db);
  const next: GlobalVisibilitySettings = {
    ...current,
    require_repo_approval:
      typeof patch.require_repo_approval === "boolean"
        ? patch.require_repo_approval
        : current.require_repo_approval,
    public_history_enabled:
      typeof patch.public_history_enabled === "boolean"
        ? patch.public_history_enabled
        : current.public_history_enabled,
    public_pair_enabled:
      typeof patch.public_pair_enabled === "boolean"
        ? patch.public_pair_enabled
        : current.public_pair_enabled,
    public_share_enabled:
      typeof patch.public_share_enabled === "boolean"
        ? patch.public_share_enabled
        : current.public_share_enabled,
    public_demos_enabled:
      typeof patch.public_demos_enabled === "boolean"
        ? patch.public_demos_enabled
        : current.public_demos_enabled,
    updated_by: actor,
    updated_at: new Date().toISOString(),
  };

  await db
    .prepare(
      `INSERT INTO visibility_settings (
         id, default_project_visibility, require_repo_approval,
         public_history_enabled, public_pair_enabled,
         public_share_enabled, public_demos_enabled,
         last_repo_sync_at, updated_by, updated_at
       ) VALUES ('global', 'private', ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         require_repo_approval = excluded.require_repo_approval,
         public_history_enabled = excluded.public_history_enabled,
         public_pair_enabled = excluded.public_pair_enabled,
         public_share_enabled = excluded.public_share_enabled,
         public_demos_enabled = excluded.public_demos_enabled,
         updated_by = excluded.updated_by,
         updated_at = excluded.updated_at`
    )
    .bind(
      next.require_repo_approval ? 1 : 0,
      next.public_history_enabled ? 1 : 0,
      next.public_pair_enabled ? 1 : 0,
      next.public_share_enabled ? 1 : 0,
      next.public_demos_enabled ? 1 : 0,
      next.last_repo_sync_at,
      actor,
      next.updated_at
    )
    .run();

  // If require_repo_approval was turned ON, immediately fail-closed any project not approved by repo
  if (next.require_repo_approval) {
    await db
      .prepare(
        `UPDATE projects
         SET is_public = 0, visibility = 'private', admin_public_enabled = 0,
             visibility_updated_by = ?, visibility_updated_at = ?
         WHERE repo_public_allowed = 0 AND (is_public = 1 OR visibility = 'public' OR admin_public_enabled = 1)`
      )
      .bind(actor, next.updated_at)
      .run();
  }

  await recordVisibilityAudit(db, actor, "global_settings_updated", "global", {
    require_repo_approval: next.require_repo_approval,
    public_history_enabled: next.public_history_enabled,
    public_pair_enabled: next.public_pair_enabled,
    public_share_enabled: next.public_share_enabled,
    public_demos_enabled: next.public_demos_enabled,
  });

  return next;
}

export async function setProjectVisibilityByAdmin(
  db: D1Database,
  actor: string,
  rawCode: string,
  enablePublic: boolean
): Promise<
  | {
      ok: true;
      project: {
        pairing_code: string;
        visibility: "public" | "private";
        is_public: number;
        repo_public_allowed: number;
        admin_public_enabled: number;
      };
    }
  | { ok: false; status: number; error: string }
> {
  const code = normalizePairingCode(rawCode);
  const settings = await getGlobalVisibilitySettings(db);
  const row = await db
    .prepare(
      `SELECT pairing_code, share_id, visibility, is_public, repo_public_allowed, admin_public_enabled
       FROM projects WHERE pairing_code = ?`
    )
    .bind(code)
    .first<ProjectVisibilityFlags>();

  if (!row) {
    return { ok: false, status: 404, error: `Project '${code}' not found` };
  }

  if (enablePublic && settings.require_repo_approval && row.repo_public_allowed !== 1) {
    return {
      ok: false,
      status: 403,
      error: `Only the repository can authorize '${code}' for public visibility. Add '${code}' to config/public-visibility.json via PR (python scripts/visibility_cli.py allow --code ${code}), merge it, and click Sync Repo Policy — or disable 'Require Repo PR Approval' in Admin.`,
    };
  }

  const now = new Date().toISOString();
  const isPub = enablePublic ? 1 : 0;
  const vis: "public" | "private" = enablePublic ? "public" : "private";

  await db
    .prepare(
      `UPDATE projects
       SET is_public = ?, visibility = ?, admin_public_enabled = ?,
           visibility_updated_by = ?, visibility_updated_at = ?, updated_at = ?
       WHERE pairing_code = ?`
    )
    .bind(isPub, vis, isPub, actor, now, now, code)
    .run();

  await recordVisibilityAudit(db, actor, enablePublic ? "project_made_public" : "project_made_private", code, {
    visibility: vis,
    repo_public_allowed: row.repo_public_allowed === 1,
  });

  return {
    ok: true,
    project: {
      pairing_code: code,
      visibility: vis,
      is_public: isPub,
      repo_public_allowed: row.repo_public_allowed,
      admin_public_enabled: isPub,
    },
  };
}

export async function applyRepoVisibilityPolicy(
  db: D1Database,
  actor: string,
  policy: RepoVisibilityPolicy
): Promise<{
  approvedIdentifiers: string[];
  updatedApprovedCount: number;
  revokedCount: number;
  syncedAt: string;
}> {
  const rawList = Array.isArray(policy.public_projects) ? policy.public_projects : [];
  const normalizedSet = new Set<string>();
  for (const item of rawList) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed) continue;
    normalizedSet.add(trimmed.toLowerCase());
    normalizedSet.add(normalizePairingCode(trimmed).toLowerCase());
  }

  const allProjects = await db
    .prepare(
      `SELECT pairing_code, share_id, repo_public_allowed, admin_public_enabled, is_public
       FROM projects`
    )
    .all<{
      pairing_code: string;
      share_id: string;
      repo_public_allowed: number;
      admin_public_enabled: number;
      is_public: number;
    }>();

  const settings = await getGlobalVisibilitySettings(db);
  const now = new Date().toISOString();
  let updatedApprovedCount = 0;
  let revokedCount = 0;

  for (const proj of allProjects.results ?? []) {
    const allowed =
      normalizedSet.has(proj.pairing_code.toLowerCase()) ||
      normalizedSet.has(proj.share_id.toLowerCase());

    if (allowed) {
      if (proj.repo_public_allowed !== 1) {
        await db
          .prepare(
            `UPDATE projects SET repo_public_allowed = 1, visibility_updated_by = ?, visibility_updated_at = ?
             WHERE pairing_code = ?`
          )
          .bind(actor, now, proj.pairing_code)
          .run();
        updatedApprovedCount += 1;
      }
    } else if (proj.repo_public_allowed === 1 || (settings.require_repo_approval && proj.is_public === 1)) {
      // Revoking repo approval immediately reverts project back to PRIVATE
      await db
        .prepare(
          `UPDATE projects
           SET repo_public_allowed = 0,
               is_public = CASE WHEN ? = 1 THEN 0 ELSE is_public END,
               visibility = CASE WHEN ? = 1 THEN 'private' ELSE visibility END,
               admin_public_enabled = CASE WHEN ? = 1 THEN 0 ELSE admin_public_enabled END,
               visibility_updated_by = ?,
               visibility_updated_at = ?
           WHERE pairing_code = ?`
        )
        .bind(
          settings.require_repo_approval ? 1 : 0,
          settings.require_repo_approval ? 1 : 0,
          settings.require_repo_approval ? 1 : 0,
          actor,
          now,
          proj.pairing_code
        )
        .run();
      revokedCount += 1;
    }
  }

  await db
    .prepare(`UPDATE visibility_settings SET last_repo_sync_at = ?, updated_by = ?, updated_at = ? WHERE id = 'global'`)
    .bind(now, actor, now)
    .run();

  const approvedIdentifiers = rawList.filter((x): x is string => typeof x === "string" && x.trim().length > 0);
  await recordVisibilityAudit(db, actor, "repo_policy_synced", "global", {
    approved_count: approvedIdentifiers.length,
    updated_approved_count: updatedApprovedCount,
    revoked_count: revokedCount,
  });

  return {
    approvedIdentifiers,
    updatedApprovedCount,
    revokedCount,
    syncedAt: now,
  };
}

export async function fetchRepoVisibilityPolicyFromGitHub(
  repoName: string
): Promise<{ ok: true; policy: RepoVisibilityPolicy } | { ok: false; error: string }> {
  const url = `https://raw.githubusercontent.com/${repoName}/main/config/public-visibility.json?t=${Date.now()}`;
  const res = await fetch(url, {
    headers: {
      Accept: "application/json",
      "User-Agent": "conversation-to-product-worker/1.0",
    },
  });
  if (!res.ok) {
    return {
      ok: false,
      error: `Could not fetch config/public-visibility.json from GitHub main (HTTP ${res.status})`,
    };
  }
  const text = await res.text();
  if (text.length > 64 * 1024) {
    return { ok: false, error: "Repo visibility policy file exceeds 64 KB safety cap" };
  }
  try {
    const policy = JSON.parse(text) as RepoVisibilityPolicy;
    return { ok: true, policy };
  } catch {
    return { ok: false, error: "Invalid JSON in config/public-visibility.json on GitHub main" };
  }
}
