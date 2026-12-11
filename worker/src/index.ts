/**
 * index.ts — Conversation-to-Product v2.0 Flagship Cloudflare Worker API.
 *
 * Security & Product Architecture:
 * - Invite-only Google Sign-In with Admin approval queue (`pending` -> `approved` / `rejected`).
 * - Verified `ADMIN_EMAIL` auto-promoted to sole `admin` (constant-time comparison).
 * - Projects default strictly to PRIVATE (`is_public = 0`, `visibility = 'private'`) with
 *   per-creator ownership (`owner_user_id`).
 * - Cloudflare Workers AI (`env.AI`) synthesizes pre-redacted transcripts (`.vtt`/`.srt`/`.md`/text)
 *   into structured plans + sandboxed interactive HTML demos, with speaker-aware deterministic fallback.
 * - Creators can submit "Request Public Showcase"; public visibility activates ONLY via the
 *   Repo (`config/public-visibility.json`) + Admin dual gate (enforcing History, Pair, Share,
 *   and Demo iframe surfaces independently).
 * - ALL MCP write tools require Bearer auth (Admin JWT, approved creator JWT, or `OPERATOR_ADMIN_TOKEN`).
 * - Edge rate limiting uses daily-rotated HMAC-SHA256 of `CF-Connecting-IP` (zero raw IPs stored).
 */

import {
  type ApprovalStatus,
  getOptionalSecret,
  isProjectOwner,
  resolveAuth,
  signSessionJwt,
  upsertGoogleUser,
  verifyGoogleIdToken,
} from "./auth";
import { handleMcpRequest } from "./mcp";
import { buildInteractiveDemoHtml, type StructuredPlan, synthesizePlanWithAi } from "./planner";
import {
  checkRateLimit,
  pruneExpiredRateLimits,
  RATE_LIMIT_POLICIES,
} from "./ratelimit";
import {
  clampText,
  computeSessionHash,
  generatePairingCode,
  generateShareId,
  normalizePairingCode,
  readBoundedJson,
  timingSafeTokenMatch,
} from "./sanitize";
import {
  dispatchCiWorkflowIfConfigured,
  getCiDigest,
  recordUsageSignal,
  VALID_SURFACES,
} from "./signals";
import {
  applyRepoVisibilityPolicy,
  fetchRepoVisibilityPolicyFromGitHub,
  getGlobalVisibilitySettings,
  isProjectEffectivelyPublic,
  recordVisibilityAudit,
  type RepoVisibilityPolicy,
  setProjectVisibilityByAdmin,
  updateGlobalVisibilitySettings,
} from "./visibility";

const VALID_APPROVAL_STATUSES = new Set<ApprovalStatus>(["pending", "approved", "rejected"]);

interface ProjectRow {
  id: string;
  pairing_code: string;
  share_id: string;
  title: string;
  deadline: string;
  status: string;
  progress: number;
  source: string;
  summary: string;
  plan_json: string;
  visibility: string;
  is_public: number;
  repo_public_allowed: number;
  admin_public_enabled: number;
  owner_user_id: string | null;
  owner_email: string | null;
  owner_name: string | null;
  ai_engine: string | null;
  ai_model: string | null;
  demo_html: string | null;
  publish_request_status: string | null;
  publish_request_note: string | null;
  publish_requested_at: string | null;
  created_at: string;
  updated_at: string;
}

function resolveCorsOrigin(request: Request, env: Env): string {
  const origin = request.headers.get("Origin");
  if (!origin) return env.ALLOWED_ORIGIN;
  if (
    origin === env.ALLOWED_ORIGIN ||
    origin.startsWith("http://localhost:") ||
    origin.startsWith("http://127.0.0.1:")
  ) {
    return origin;
  }
  return env.ALLOWED_ORIGIN;
}

function corsHeaders(request: Request, env: Env): Record<string, string> {
  return {
    "Access-Control-Allow-Origin": resolveCorsOrigin(request, env),
    "Access-Control-Allow-Methods": "GET, POST, PATCH, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, X-C2P-Surface",
    "Access-Control-Expose-Headers":
      "X-RateLimit-Limit, X-RateLimit-Remaining, X-RateLimit-Reset, Retry-After",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}

function jsonResponse(
  body: unknown,
  status: number,
  request: Request,
  env: Env,
  extraHeaders: Record<string, string> = {}
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...corsHeaders(request, env),
      ...extraHeaders,
    },
  });
}

function safeParseJson<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function ensureDemoHtml(row: ProjectRow, plan: StructuredPlan): string {
  if (row.demo_html && row.demo_html.trim().startsWith("<!DOCTYPE html")) {
    return row.demo_html;
  }
  return buildInteractiveDemoHtml({
    title: row.title,
    summary: row.summary,
    pairingCode: row.pairing_code,
    deadline: row.deadline,
    plan: {
      engine: plan.engine ?? "deterministic",
      model: plan.model ?? null,
      speakers: Array.isArray(plan.speakers) ? plan.speakers : [],
      decisions: Array.isArray(plan.decisions) ? plan.decisions : [],
      open_questions: Array.isArray(plan.open_questions) ? plan.open_questions : [],
      workstreams: Array.isArray(plan.workstreams) ? plan.workstreams : [],
      agenda: Array.isArray(plan.agenda) ? plan.agenda : [],
      key_quotes: Array.isArray(plan.key_quotes) ? plan.key_quotes : [],
      private_tooling_repos: Array.isArray(plan.private_tooling_repos) ? plan.private_tooling_repos : [],
      public_demos: Array.isArray(plan.public_demos) ? plan.public_demos : [],
      agent_prompts: plan.agent_prompts ?? { hermes: "", grokbot: "" },
    },
  });
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(request, env) });
    }

    try {
      const hmacSecret = getOptionalSecret(env, "SESSION_SECRET");
      const sessionHash = await computeSessionHash(request, hmacSecret);
      console.log(
        JSON.stringify({
          message: "incoming_request",
          method: request.method,
          path,
          sessionHash,
        })
      );

      // 1. Health & Public Config Discovery (never leaks private project volume to public callers)
      if ((path === "/" || path === "/api/health") && request.method === "GET") {
        const [counts, settings] = await Promise.all([
          env.DB.prepare(
            `SELECT
               (SELECT COUNT(*) FROM projects WHERE is_public = 1 AND visibility = 'public' AND admin_public_enabled = 1) AS public_projects,
               (SELECT COUNT(*) FROM usage_signals) AS signals,
               (SELECT COUNT(*) FROM ci_proposals WHERE status = 'queued') AS queued_proposals`
          ).first<{
            public_projects: number;
            signals: number;
            queued_proposals: number;
          }>(),
          getGlobalVisibilitySettings(env.DB),
        ]);

        return jsonResponse(
          {
            ok: true,
            service: "conversation-to-product-api",
            version: env.API_VERSION,
            repository: env.GITHUB_REPO,
            portal_url: env.FRONTEND_PORTAL_URL,
            pr_policy: "pr-only-review-required",
            default_visibility: "private",
            access_mode: "invite-only-approval-queue",
            workers_ai_enabled: Boolean(env.AI),
            workers_ai_model: env.WORKERS_AI_MODEL,
            google_auth_enabled: Boolean(getOptionalSecret(env, "GOOGLE_CLIENT_ID")),
            visibility_policy: {
              require_repo_approval: settings.require_repo_approval,
              public_history_enabled: settings.public_history_enabled,
              public_pair_enabled: settings.public_pair_enabled,
              public_share_enabled: settings.public_share_enabled,
              public_demos_enabled: settings.public_demos_enabled,
            },
            counts: counts ?? { public_projects: 0, signals: 0, queued_proposals: 0 },
          },
          200,
          request,
          env
        );
      }

      if (path === "/api/public/config" && request.method === "GET") {
        const settings = await getGlobalVisibilitySettings(env.DB);
        const googleClientId = getOptionalSecret(env, "GOOGLE_CLIENT_ID") ?? null;
        return jsonResponse(
          {
            ok: true,
            version: env.API_VERSION,
            accessMode: "invite-only-approval-queue",
            googleAuthEnabled: Boolean(googleClientId),
            googleClientId,
            workersAiEnabled: Boolean(env.AI),
            defaultProjectVisibility: "private",
            requireRepoApproval: settings.require_repo_approval,
            publicSurfaces: {
              history: settings.public_history_enabled,
              pair: settings.public_pair_enabled,
              share: settings.public_share_enabled,
              demos: settings.public_demos_enabled,
            },
            portalUrl: env.FRONTEND_PORTAL_URL,
            githubRepo: env.GITHUB_REPO,
          },
          200,
          request,
          env
        );
      }

      // 2. Google Identity Login & Invite-Only Approval Upsert
      if (path === "/api/auth/google" && request.method === "POST") {
        const googleClientId = getOptionalSecret(env, "GOOGLE_CLIENT_ID");
        const sessionSecret = getOptionalSecret(env, "SESSION_SECRET");
        if (!googleClientId || !sessionSecret) {
          return jsonResponse(
            { ok: false, error: "Google authentication secrets are not configured on this Worker." },
            503,
            request,
            env
          );
        }

        const parsed = await readBoundedJson<{ idToken?: string }>(request, 16 * 1024);
        if (!parsed.ok || !parsed.data.idToken) {
          return jsonResponse({ ok: false, error: "Missing Google idToken" }, 400, request, env);
        }

        const googleUser = await verifyGoogleIdToken(parsed.data.idToken, googleClientId);
        if (!googleUser) {
          return jsonResponse({ ok: false, error: "Invalid or unverified Google ID token" }, 401, request, env);
        }

        const { user, isNew } = await upsertGoogleUser(env, googleUser);
        const isAdmin = user.role === "admin";
        const isApproved = isAdmin || user.approval_status === "approved";
        const exp = Math.floor(Date.now() / 1000) + 60 * 60 * 24 * 7;

        const token = await signSessionJwt(
          {
            sub: user.id,
            email: user.email,
            name: user.display_name,
            avatar: user.avatar_url ?? undefined,
            role: user.role,
            exp,
          },
          sessionSecret
        );

        ctx.waitUntil(
          recordUsageSignal(
            env.DB,
            {
              signal_type: isAdmin ? "admin_signed_in" : isNew ? "creator_access_requested" : "user_signed_in",
              surface: "portal",
              severity: "info",
              category: "usage",
              summary: isAdmin
                ? "Verified Admin signed into portal"
                : isNew
                ? "New creator signed in and queued for Admin approval"
                : `Creator signed in (status: ${user.approval_status})`,
            },
            sessionHash
          )
        );

        return jsonResponse(
          {
            ok: true,
            token,
            user: {
              id: user.id,
              email: user.email,
              name: user.display_name,
              avatar: user.avatar_url,
              role: user.role,
              approvalStatus: user.approval_status,
              isApproved,
              isAdmin,
            },
          },
          200,
          request,
          env
        );
      }

      if (path === "/api/auth/me" && request.method === "GET") {
        const auth = await resolveAuth(request, env);
        if (!auth) {
          return jsonResponse({ ok: false, authenticated: false, isAdmin: false, isApproved: false }, 401, request, env);
        }
        return jsonResponse(
          {
            ok: true,
            authenticated: true,
            isAdmin: auth.isAdmin,
            isApproved: auth.isApproved,
            user: {
              id: auth.userId,
              email: auth.email,
              name: auth.name,
              avatar: auth.avatar ?? null,
              role: auth.role,
              approvalStatus: auth.approvalStatus,
              isApproved: auth.isApproved,
              isAdmin: auth.isAdmin,
            },
          },
          200,
          request,
          env
        );
      }

      // 3. Authenticated Creator's Own Projects Feed (`GET /api/my/projects`)
      if (path === "/api/my/projects" && request.method === "GET") {
        const auth = await resolveAuth(request, env);
        if (!auth) {
          return jsonResponse({ ok: false, error: "Sign-in required" }, 401, request, env);
        }
        if (!auth.isApproved) {
          return jsonResponse(
            {
              ok: false,
              approval_status: auth.approvalStatus,
              error: "Your account is awaiting Admin approval before accessing private workspaces.",
            },
            403,
            request,
            env
          );
        }

        const rows = await env.DB.prepare(
          `SELECT id, pairing_code, share_id, title, deadline, status, progress, source, summary,
                  visibility, is_public, repo_public_allowed, admin_public_enabled,
                  ai_engine, ai_model, publish_request_status, publish_requested_at, created_at, updated_at
           FROM projects
           WHERE owner_user_id = ? OR LOWER(owner_email) = LOWER(?)
           ORDER BY updated_at DESC
           LIMIT 100`
        )
          .bind(auth.userId, auth.email)
          .all();

        return jsonResponse(
          {
            ok: true,
            projects: (rows.results ?? []).map((p: Record<string, unknown>) => ({
              ...p,
              is_public: p.is_public === 1,
              repo_public_allowed: p.repo_public_allowed === 1,
              admin_public_enabled: p.admin_public_enabled === 1,
            })),
          },
          200,
          request,
          env
        );
      }

      // 4. Public History Feed (Fail-Closed: ONLY projects approved by repo & explicitly enabled in Admin)
      if (path === "/api/projects" && request.method === "GET") {
        const settings = await getGlobalVisibilitySettings(env.DB);
        if (!settings.public_history_enabled) {
          return jsonResponse(
            {
              ok: true,
              default_visibility: "private",
              public_enabled: false,
              public_demos_enabled: settings.public_demos_enabled,
              projects: [],
            },
            200,
            request,
            env
          );
        }

        const limitParam = Number(url.searchParams.get("limit") ?? "25");
        const limit = Number.isFinite(limitParam) ? Math.max(1, Math.min(50, Math.round(limitParam))) : 25;
        const rows = await env.DB.prepare(
          `SELECT id, pairing_code, share_id, title, deadline, status, progress, source, summary,
                  visibility, is_public, ai_engine, created_at, updated_at
           FROM projects
           WHERE is_public = 1
             AND visibility = 'public'
             AND admin_public_enabled = 1
             AND (? = 0 OR repo_public_allowed = 1)
           ORDER BY updated_at DESC
           LIMIT ?`
        )
          .bind(settings.require_repo_approval ? 1 : 0, limit)
          .all();

        return jsonResponse(
          {
            ok: true,
            default_visibility: "private",
            public_enabled: true,
            public_demos_enabled: settings.public_demos_enabled,
            projects: rows.results ?? [],
          },
          200,
          request,
          env
        );
      }

      // 5. Create New Private Project (Requires signed-in & Admin-approved creator or Admin)
      if (path === "/api/projects" && request.method === "POST") {
        const rl = await checkRateLimit(env.DB, ctx, sessionHash, RATE_LIMIT_POLICIES.createProject);
        if (!rl.allowed) {
          console.log(
            JSON.stringify({ message: "rate_limit_exceeded", route: "POST /api/projects", sessionHash })
          );
          return jsonResponse(
            {
              ok: false,
              error: `Rate limit exceeded (${rl.limit} project creations per 10 minutes). Please retry later.`,
              retry_after_seconds: rl.retryAfterSeconds,
            },
            429,
            request,
            env,
            rl.headers
          );
        }

        const auth = await resolveAuth(request, env);
        if (!auth) {
          return jsonResponse(
            {
              ok: false,
              auth_required: true,
              error: "Sign in with Google to create a private project, or use the local Try Sample Preview on the portal.",
            },
            401,
            request,
            env,
            rl.headers
          );
        }
        if (!auth.isApproved) {
          return jsonResponse(
            {
              ok: false,
              approval_status: auth.approvalStatus,
              error:
                auth.approvalStatus === "rejected"
                  ? "Your access request was declined by the repository administrator."
                  : "Your Google account is verified and pending Admin approval. Try the local Sample Preview while waiting.",
            },
            403,
            request,
            env,
            rl.headers
          );
        }

        const parsed = await readBoundedJson<{
          transcript?: string;
          title?: string;
          deadline?: string;
          source?: string;
          use_ai?: boolean;
        }>(request);
        if (!parsed.ok) {
          return jsonResponse({ ok: false, error: parsed.error }, parsed.status, request, env, rl.headers);
        }

        const rawTranscript = typeof parsed.data.transcript === "string" ? parsed.data.transcript : "";
        if (rawTranscript.trim().length < 12) {
          ctx.waitUntil(
            recordUsageSignal(
              env.DB,
              {
                signal_type: "project_create_validation_error",
                surface: "portal",
                severity: "warn",
                category: "friction",
                summary: "Project creation rejected: transcript shorter than 12 characters",
              },
              sessionHash
            )
          );
          return jsonResponse(
            { ok: false, error: "Please provide a conversation transcript (at least 12 characters)." },
            400,
            request,
            env,
            rl.headers
          );
        }

        const source =
          typeof parsed.data.source === "string" && VALID_SURFACES.has(parsed.data.source)
            ? parsed.data.source
            : "portal";
        const id = crypto.randomUUID();
        const pairingCode = generatePairingCode();
        const shareId = generateShareId();
        const built = await synthesizePlanWithAi(rawTranscript, pairingCode, env, {
          title: parsed.data.title,
          deadline: parsed.data.deadline,
          allowAi: parsed.data.use_ai !== false,
        });
        const now = new Date().toISOString();

        await env.DB.batch([
          env.DB.prepare(
            `INSERT INTO projects (
               id, pairing_code, share_id, title, deadline, status, progress, source, summary, plan_json,
               is_public, visibility, repo_public_allowed, admin_public_enabled,
               owner_user_id, owner_email, owner_name, ai_engine, ai_model, demo_html,
               publish_request_status, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, 'demos', 80, ?, ?, ?, 0, 'private', 0, 0, ?, ?, ?, ?, ?, ?, 'none', ?, ?)`
          ).bind(
            id,
            pairingCode,
            shareId,
            built.title,
            built.deadline,
            source,
            built.summary,
            JSON.stringify(built.plan),
            auth.userId,
            auth.email,
            auth.name,
            built.ai_engine,
            built.ai_model,
            built.demo_html,
            now,
            now
          ),
          env.DB.prepare(
            `INSERT INTO status_events (pairing_code, status, progress, message, created_at)
             VALUES (?, 'demos', 80, ?, ?)`
          ).bind(
            pairingCode,
            `Private plan & interactive demo synthesized via ${built.ai_engine} (${built.plan.workstreams.length} workstreams, ${built.plan.decisions.length} decisions).`,
            now
          ),
        ]);

        ctx.waitUntil(
          recordUsageSignal(
            env.DB,
            {
              signal_type: "project_created",
              surface: source,
              severity: "info",
              category: "usage",
              summary: `New private project synthesized via ${built.ai_engine}`,
              metadata: {
                visibility: "private",
                ai_engine: built.ai_engine,
                workstreams: built.plan.workstreams.length,
                decisions: built.plan.decisions.length,
                speakers: built.plan.speakers.length,
              },
            },
            sessionHash
          )
        );

        const portalBase = env.FRONTEND_PORTAL_URL.replace(/\/$/, "");
        return jsonResponse(
          {
            ok: true,
            project: {
              id,
              pairing_code: pairingCode,
              share_id: shareId,
              title: built.title,
              deadline: built.deadline,
              status: "demos",
              progress: 80,
              source,
              visibility: "private",
              is_public: false,
              repo_public_allowed: false,
              admin_public_enabled: false,
              publish_request_status: "none",
              ai_engine: built.ai_engine,
              ai_model: built.ai_model,
              can_manage: true,
              demo_allowed: true,
              summary: built.summary,
              plan: built.plan,
              demo_html: built.demo_html,
              pair_url: `${portalBase}/pair.html?code=${pairingCode}`,
              share_url: `${portalBase}/share.html?id=${shareId}`,
              admin_url: `${portalBase}/admin.html?code=${pairingCode}`,
              created_at: now,
              updated_at: now,
            },
          },
          201,
          request,
          env,
          rl.headers
        );
      }

      // 6. Creator "Request Public Showcase" endpoint (`POST /api/projects/:code/request-public`)
      const reqPubMatch = path.match(/^\/api\/projects\/([A-Za-z0-9-]+)\/request-public$/);
      if (reqPubMatch && request.method === "POST") {
        const auth = await resolveAuth(request, env);
        if (!auth || !auth.isApproved) {
          return jsonResponse({ ok: false, error: "Approved creator sign-in required" }, auth ? 403 : 401, request, env);
        }
        const code = normalizePairingCode(reqPubMatch[1]);
        const row = await env.DB.prepare(
          `SELECT pairing_code, owner_user_id, owner_email, publish_request_status FROM projects WHERE pairing_code = ?`
        )
          .bind(code)
          .first<{
            pairing_code: string;
            owner_user_id: string | null;
            owner_email: string | null;
            publish_request_status: string | null;
          }>();
        if (!row) {
          return jsonResponse({ ok: false, error: `Project '${code}' not found` }, 404, request, env);
        }
        if (!isProjectOwner(auth, row.owner_user_id, row.owner_email)) {
          return jsonResponse({ ok: false, error: "Only the project creator or Admin can request public showcase." }, 403, request, env);
        }

        let note = "";
        let withdraw = false;
        if (request.body) {
          const parsed = await readBoundedJson<{ note?: string; withdraw?: boolean }>(request, 8 * 1024);
          if (parsed.ok) {
            note = clampText(parsed.data.note, 280);
            withdraw = parsed.data.withdraw === true;
          }
        }
        const now = new Date().toISOString();
        const nextStatus = withdraw ? "none" : "requested";

        await env.DB.prepare(
          `UPDATE projects
           SET publish_request_status = ?, publish_request_note = ?, publish_requested_at = ?, updated_at = ?
           WHERE pairing_code = ?`
        )
          .bind(nextStatus, withdraw ? null : note || null, withdraw ? null : now, now, code)
          .run();

        await recordVisibilityAudit(
          env.DB,
          auth.email,
          withdraw ? "publish_request_withdrawn" : "publish_request_submitted",
          code,
          { note }
        );

        return jsonResponse(
          { ok: true, pairing_code: code, publish_request_status: nextStatus },
          200,
          request,
          env
        );
      }

      // 7. Fetch Project by Pairing Code (Owner, Admin, or Public if repo+Admin enabled)
      const projectMatch = path.match(/^\/api\/projects\/([A-Za-z0-9-]+)$/);
      if (projectMatch && request.method === "GET") {
        const rawCode = projectMatch[1];
        const legacyPrefix = rawCode.toUpperCase().startsWith("C2P-");
        const code = normalizePairingCode(rawCode);

        const [row, settings, auth] = await Promise.all([
          env.DB.prepare(
            `SELECT id, pairing_code, share_id, title, deadline, status, progress, source, summary, plan_json,
                    visibility, is_public, repo_public_allowed, admin_public_enabled,
                    owner_user_id, owner_email, owner_name, ai_engine, ai_model, demo_html,
                    publish_request_status, publish_request_note, publish_requested_at, created_at, updated_at
             FROM projects WHERE pairing_code = ?`
          )
            .bind(code)
            .first<ProjectRow>(),
          getGlobalVisibilitySettings(env.DB),
          resolveAuth(request, env),
        ]);

        if (!row) {
          ctx.waitUntil(
            recordUsageSignal(
              env.DB,
              {
                signal_type: "pair_not_found",
                surface: "pair",
                severity: "warn",
                category: "friction",
                summary: legacyPrefix
                  ? "Pairing lookup missed after normalizing legacy C2P- prefix"
                  : "Pairing code lookup returned 404 in Pair View",
                metadata: { legacy_prefix: legacyPrefix, code_len: rawCode.length },
              },
              sessionHash
            )
          );
          return jsonResponse({ ok: false, error: `Pairing code '${code}' was not found.` }, 404, request, env);
        }

        const ownerOrAdmin = isProjectOwner(auth, row.owner_user_id, row.owner_email);
        const isPubliclyVisible = isProjectEffectivelyPublic(row, settings, "pair");
        if (!ownerOrAdmin && !isPubliclyVisible) {
          return jsonResponse(
            {
              ok: false,
              private: true,
              pairing_code: row.pairing_code,
              error:
                "This project is private. Sign in as its approved creator or Admin to view it.",
            },
            403,
            request,
            env
          );
        }

        const events = await env.DB.prepare(
          `SELECT id, status, progress, message, created_at
           FROM status_events
           WHERE pairing_code = ?
           ORDER BY id DESC
           LIMIT 20`
        )
          .bind(code)
          .all();

        const plan = safeParseJson<StructuredPlan>(row.plan_json, {} as StructuredPlan);
        const demoAllowed = ownerOrAdmin || isProjectEffectivelyPublic(row, settings, "demos");
        const portalBase = env.FRONTEND_PORTAL_URL.replace(/\/$/, "");

        return jsonResponse(
          {
            ok: true,
            project: {
              id: row.id,
              pairing_code: row.pairing_code,
              share_id: row.share_id,
              title: row.title,
              deadline: row.deadline,
              status: row.status,
              progress: row.progress,
              source: row.source,
              visibility: row.visibility,
              is_public: row.is_public === 1,
              repo_public_allowed: row.repo_public_allowed === 1,
              admin_public_enabled: row.admin_public_enabled === 1,
              publish_request_status: row.publish_request_status ?? "none",
              ai_engine: row.ai_engine ?? "deterministic",
              ai_model: row.ai_model ?? null,
              can_manage: ownerOrAdmin,
              demo_allowed: demoAllowed,
              summary: row.summary,
              plan,
              demo_html: demoAllowed ? ensureDemoHtml(row, plan) : null,
              share_url: `${portalBase}/share.html?id=${row.share_id}`,
              admin_url: `${portalBase}/admin.html?code=${row.pairing_code}`,
              created_at: row.created_at,
              updated_at: row.updated_at,
            },
            events: events.results ?? [],
          },
          200,
          request,
          env
        );
      }

      // 8. Update Live Project Status (Strictly Owner or Admin)
      const statusMatch = path.match(/^\/api\/projects\/([A-Za-z0-9-]+)\/status$/);
      if (statusMatch && (request.method === "PATCH" || request.method === "POST")) {
        const code = normalizePairingCode(statusMatch[1]);
        const auth = await resolveAuth(request, env);
        if (!auth || !auth.isApproved) {
          return jsonResponse(
            { ok: false, private: true, error: "Approved creator or Admin sign-in is required to update project status." },
            auth ? 403 : 401,
            request,
            env
          );
        }
        const parsed = await readBoundedJson<{
          status?: string;
          progress?: number;
          message?: string;
          surface?: string;
        }>(request);
        if (!parsed.ok) {
          return jsonResponse({ ok: false, error: parsed.error }, parsed.status, request, env);
        }

        const existing = await env.DB.prepare(
          `SELECT pairing_code, status, progress, owner_user_id, owner_email
           FROM projects WHERE pairing_code = ?`
        )
          .bind(code)
          .first<{
            pairing_code: string;
            status: string;
            progress: number;
            owner_user_id: string | null;
            owner_email: string | null;
          }>();

        if (!existing) {
          return jsonResponse({ ok: false, error: `Unknown pairing code: ${code}` }, 404, request, env);
        }
        if (!isProjectOwner(auth, existing.owner_user_id, existing.owner_email)) {
          return jsonResponse(
            { ok: false, private: true, error: "Forbidden: only the project creator or Admin can update this project." },
            403,
            request,
            env
          );
        }

        const status = clampText(parsed.data.status, 32, existing.status).toLowerCase();
        const rawProgress =
          typeof parsed.data.progress === "number" ? parsed.data.progress : existing.progress;
        const progress = Math.max(0, Math.min(100, Math.round(rawProgress)));
        const message = clampText(
          parsed.data.message,
          240,
          `Stage transitioned to ${status} (${progress}%)`
        );
        const now = new Date().toISOString();

        await env.DB.batch([
          env.DB.prepare(
            `UPDATE projects SET status = ?, progress = ?, updated_at = ? WHERE pairing_code = ?`
          ).bind(status, progress, now, code),
          env.DB.prepare(
            `INSERT INTO status_events (pairing_code, status, progress, message, created_at)
             VALUES (?, ?, ?, ?, ?)`
          ).bind(code, status, progress, message, now),
        ]);

        const surface =
          typeof parsed.data.surface === "string" && VALID_SURFACES.has(parsed.data.surface)
            ? parsed.data.surface
            : "pair";
        ctx.waitUntil(
          recordUsageSignal(
            env.DB,
            {
              signal_type: "status_updated",
              surface,
              severity: "info",
              category: "usage",
              summary: `Pipeline stage reached ${status} (${progress}%)`,
              metadata: { stage: status, progress },
            },
            sessionHash
          )
        );

        return jsonResponse(
          { ok: true, pairing_code: code, status, progress, message, updated_at: now },
          200,
          request,
          env
        );
      }

      // 9. Public-Safe Share View Lookup (enforces `public_share_enabled` AND `public_demos_enabled` independently)
      const shareMatch = path.match(/^\/api\/share\/([A-Za-z0-9-]+)$/);
      if (shareMatch && request.method === "GET") {
        const shareId = shareMatch[1];
        const [row, settings, auth] = await Promise.all([
          env.DB.prepare(
            `SELECT id, pairing_code, share_id, title, deadline, status, progress, source, summary, plan_json,
                    visibility, is_public, repo_public_allowed, admin_public_enabled,
                    owner_user_id, owner_email, owner_name, ai_engine, ai_model, demo_html,
                    publish_request_status, publish_request_note, publish_requested_at, created_at, updated_at
             FROM projects WHERE share_id = ?`
          )
            .bind(shareId)
            .first<ProjectRow>(),
          getGlobalVisibilitySettings(env.DB),
          resolveAuth(request, env),
        ]);

        if (!row) {
          return jsonResponse({ ok: false, error: "Shared project not found" }, 404, request, env);
        }

        const ownerOrAdmin = isProjectOwner(auth, row.owner_user_id, row.owner_email);
        const publiclyVisible = isProjectEffectivelyPublic(row, settings, "share");
        if (!ownerOrAdmin && !publiclyVisible) {
          return jsonResponse(
            {
              ok: false,
              private: true,
              error:
                "This project is private or Public Share Links are turned off in Admin. Sign in as its creator or Admin to preview.",
            },
            403,
            request,
            env
          );
        }

        const plan = safeParseJson<StructuredPlan>(row.plan_json, {} as StructuredPlan);
        const demoAllowed = ownerOrAdmin || isProjectEffectivelyPublic(row, settings, "demos");

        ctx.waitUntil(
          recordUsageSignal(
            env.DB,
            {
              signal_type: "share_viewed",
              surface: "share",
              severity: "info",
              category: "usage",
              summary: "Share view rendered",
              metadata: { status: row.status, private_preview: Boolean(ownerOrAdmin && !publiclyVisible) },
            },
            sessionHash
          )
        );

        return jsonResponse(
          {
            ok: true,
            share: {
              pairing_code: row.pairing_code,
              share_id: row.share_id,
              title: row.title,
              deadline: row.deadline,
              status: row.status,
              progress: row.progress,
              visibility: row.visibility,
              is_public: row.is_public === 1,
              ai_engine: row.ai_engine ?? "deterministic",
              ai_model: row.ai_model ?? null,
              publish_request_status: ownerOrAdmin ? row.publish_request_status ?? "none" : undefined,
              can_manage: ownerOrAdmin,
              demo_allowed: demoAllowed,
              summary: row.summary,
              plan,
              demo_html: demoAllowed ? ensureDemoHtml(row, plan) : null,
              created_at: row.created_at,
              updated_at: row.updated_at,
              public_safe: true,
              admin_preview: Boolean(auth?.isAdmin && !publiclyVisible),
              owner_preview: Boolean(ownerOrAdmin && !auth?.isAdmin && !publiclyVisible),
            },
          },
          200,
          request,
          env
        );
      }

      // 10. Admin Control Plane (Strictly Authenticated Sole Admin)
      if (path.startsWith("/api/admin/")) {
        const auth = await resolveAuth(request, env);
        if (!auth) {
          return jsonResponse({ ok: false, error: "Admin sign-in required" }, 401, request, env);
        }
        if (!auth.isAdmin) {
          return jsonResponse(
            { ok: false, error: "Admin access is restricted to the configured repository owner." },
            403,
            request,
            env
          );
        }

        if (path === "/api/admin/overview" && request.method === "GET") {
          const [settings, stats, userStats, audit] = await Promise.all([
            getGlobalVisibilitySettings(env.DB),
            env.DB.prepare(
              `SELECT
                 COUNT(*) AS total_projects,
                 SUM(CASE WHEN visibility = 'public' AND is_public = 1 AND admin_public_enabled = 1 THEN 1 ELSE 0 END) AS public_projects,
                 SUM(CASE WHEN visibility != 'public' OR is_public = 0 OR admin_public_enabled = 0 THEN 1 ELSE 0 END) AS private_projects,
                 SUM(CASE WHEN repo_public_allowed = 1 THEN 1 ELSE 0 END) AS repo_approved_projects,
                 SUM(CASE WHEN publish_request_status = 'requested' THEN 1 ELSE 0 END) AS pending_publish_requests
               FROM projects`
            ).first(),
            env.DB.prepare(
              `SELECT
                 COUNT(*) AS total_users,
                 SUM(CASE WHEN approval_status = 'pending' THEN 1 ELSE 0 END) AS pending_users,
                 SUM(CASE WHEN approval_status = 'approved' THEN 1 ELSE 0 END) AS approved_users,
                 SUM(CASE WHEN approval_status = 'rejected' THEN 1 ELSE 0 END) AS rejected_users
               FROM users`
            ).first(),
            env.DB.prepare(
              `SELECT id, actor, action, target, details_json, created_at
               FROM visibility_audit_log
               ORDER BY created_at DESC
               LIMIT 30`
            ).all(),
          ]);

          return jsonResponse(
            {
              ok: true,
              admin: { email: auth.email, name: auth.name, authMethod: auth.authMethod },
              settings,
              stats: stats ?? {
                total_projects: 0,
                public_projects: 0,
                private_projects: 0,
                repo_approved_projects: 0,
                pending_publish_requests: 0,
              },
              user_stats: userStats ?? {
                total_users: 0,
                pending_users: 0,
                approved_users: 0,
                rejected_users: 0,
              },
              audit_log: (audit.results ?? []).map((r: Record<string, unknown>) => ({
                id: r.id,
                actor: r.actor,
                action: r.action,
                target: r.target,
                details: safeParseJson(String(r.details_json ?? "{}"), {}),
                created_at: r.created_at,
              })),
            },
            200,
            request,
            env
          );
        }

        if (path === "/api/admin/users" && request.method === "GET") {
          const rows = await env.DB.prepare(
            `SELECT u.id, u.email, u.display_name, u.avatar_url, u.role, u.approval_status,
                    u.reviewed_by, u.reviewed_at, u.created_at, u.last_login_at,
                    (SELECT COUNT(*) FROM projects p WHERE p.owner_user_id = u.id) AS project_count
             FROM users u
             ORDER BY
               CASE u.approval_status WHEN 'pending' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END,
               u.created_at DESC
             LIMIT 200`
          ).all();
          return jsonResponse({ ok: true, users: rows.results ?? [] }, 200, request, env);
        }

        const adminUserMatch = path.match(/^\/api\/admin\/users\/([A-Za-z0-9-]+)$/);
        if (adminUserMatch && request.method === "PATCH") {
          const userId = adminUserMatch[1];
          const parsed = await readBoundedJson<{ approval_status?: string }>(request, 4 * 1024);
          const nextStatus = parsed.ok ? (parsed.data.approval_status as ApprovalStatus | undefined) : undefined;
          if (!nextStatus || !VALID_APPROVAL_STATUSES.has(nextStatus)) {
            return jsonResponse(
              { ok: false, error: "approval_status must be 'pending', 'approved', or 'rejected'" },
              400,
              request,
              env
            );
          }
          const targetUser = await env.DB.prepare(`SELECT id, email, role FROM users WHERE id = ?`)
            .bind(userId)
            .first<{ id: string; email: string; role: string }>();
          if (!targetUser) {
            return jsonResponse({ ok: false, error: "User not found" }, 404, request, env);
          }
          if (targetUser.role === "admin" && nextStatus !== "approved") {
            return jsonResponse({ ok: false, error: "Cannot revoke the sole repository admin." }, 400, request, env);
          }
          const now = new Date().toISOString();
          await env.DB.prepare(
            `UPDATE users SET approval_status = ?, reviewed_by = ?, reviewed_at = ?, updated_at = ? WHERE id = ?`
          )
            .bind(nextStatus, auth.email, now, now, userId)
            .run();

          await recordVisibilityAudit(env.DB, auth.email, `user_${nextStatus}`, targetUser.id, {
            approval_status: nextStatus,
          });
          return jsonResponse({ ok: true, id: userId, approval_status: nextStatus }, 200, request, env);
        }

        if (path === "/api/admin/publish-requests" && request.method === "GET") {
          const rows = await env.DB.prepare(
            `SELECT pairing_code, share_id, title, owner_name, owner_email, summary,
                    repo_public_allowed, admin_public_enabled, is_public,
                    publish_request_status, publish_request_note, publish_requested_at
             FROM projects
             WHERE publish_request_status IN ('requested', 'declined', 'approved')
             ORDER BY
               CASE publish_request_status WHEN 'requested' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END,
               publish_requested_at DESC
             LIMIT 100`
          ).all();
          return jsonResponse(
            {
              ok: true,
              requests: (rows.results ?? []).map((r: Record<string, unknown>) => ({
                ...r,
                repo_public_allowed: r.repo_public_allowed === 1,
                admin_public_enabled: r.admin_public_enabled === 1,
                is_public: r.is_public === 1,
              })),
            },
            200,
            request,
            env
          );
        }

        const pubDecMatch = path.match(/^\/api\/admin\/publish-requests\/([A-Za-z0-9-]+)\/decision$/);
        if (pubDecMatch && request.method === "POST") {
          const code = normalizePairingCode(pubDecMatch[1]);
          const parsed = await readBoundedJson<{ decision?: string }>(request, 4 * 1024);
          const decision = parsed.ok ? parsed.data.decision : undefined;
          if (decision !== "approve" && decision !== "decline") {
            return jsonResponse({ ok: false, error: "decision must be 'approve' or 'decline'" }, 400, request, env);
          }

          const now = new Date().toISOString();
          if (decision === "decline") {
            await env.DB.prepare(
              `UPDATE projects
               SET publish_request_status = 'declined', publish_reviewed_by = ?, publish_reviewed_at = ?, updated_at = ?
               WHERE pairing_code = ?`
            )
              .bind(auth.email, now, now, code)
              .run();
            await recordVisibilityAudit(env.DB, auth.email, "publish_request_declined", code, {});
            return jsonResponse({ ok: true, pairing_code: code, publish_request_status: "declined" }, 200, request, env);
          }

          // Approve: attempts to activate visibility (still strictly honoring require_repo_approval!)
          const visResult = await setProjectVisibilityByAdmin(env.DB, auth.email, code, true);
          if (!visResult.ok) {
            return jsonResponse({ ok: false, error: visResult.error }, visResult.status, request, env);
          }
          await env.DB.prepare(
            `UPDATE projects
             SET publish_request_status = 'approved', publish_reviewed_by = ?, publish_reviewed_at = ?, updated_at = ?
             WHERE pairing_code = ?`
          )
            .bind(auth.email, now, now, code)
            .run();
          return jsonResponse(
            { ok: true, pairing_code: code, publish_request_status: "approved", project: visResult.project },
            200,
            request,
            env
          );
        }

        if (path === "/api/admin/projects" && request.method === "GET") {
          const [settings, rows] = await Promise.all([
            getGlobalVisibilitySettings(env.DB),
            env.DB.prepare(
              `SELECT id, pairing_code, share_id, title, deadline, status, progress, source, summary,
                      visibility, is_public, repo_public_allowed, admin_public_enabled,
                      owner_user_id, owner_email, owner_name, ai_engine, ai_model,
                      publish_request_status, publish_request_note, publish_requested_at,
                      visibility_updated_by, visibility_updated_at, created_at, updated_at
               FROM projects
               ORDER BY updated_at DESC
               LIMIT 100`
            ).all<
              Omit<ProjectRow, "plan_json" | "demo_html"> & {
                visibility_updated_by: string | null;
                visibility_updated_at: string | null;
              }
            >(),
          ]);

          const projects = (rows.results ?? []).map((p) => ({
            ...p,
            is_public: p.is_public === 1,
            repo_public_allowed: p.repo_public_allowed === 1,
            admin_public_enabled: p.admin_public_enabled === 1,
            effective_public: {
              history: isProjectEffectivelyPublic(p, settings, "history"),
              pair: isProjectEffectivelyPublic(p, settings, "pair"),
              share: isProjectEffectivelyPublic(p, settings, "share"),
              demos: isProjectEffectivelyPublic(p, settings, "demos"),
            },
          }));

          return jsonResponse({ ok: true, settings, projects }, 200, request, env);
        }

        if (path === "/api/admin/visibility" && request.method === "PATCH") {
          const parsed = await readBoundedJson<{
            lockdown_all?: boolean;
            require_repo_approval?: boolean;
            public_history_enabled?: boolean;
            public_pair_enabled?: boolean;
            public_share_enabled?: boolean;
            public_demos_enabled?: boolean;
          }>(request, 16 * 1024);
          if (!parsed.ok) {
            return jsonResponse({ ok: false, error: parsed.error }, parsed.status, request, env);
          }

          if (parsed.data.lockdown_all === true) {
            const now = new Date().toISOString();
            await env.DB.prepare(
              `UPDATE projects
               SET is_public = 0, visibility = 'private', admin_public_enabled = 0,
                   visibility_updated_by = ?, visibility_updated_at = ?`
            )
              .bind(auth.email, now)
              .run();
            const settings = await updateGlobalVisibilitySettings(env.DB, auth.email, {
              require_repo_approval: true,
              public_history_enabled: false,
              public_pair_enabled: false,
              public_share_enabled: false,
              public_demos_enabled: false,
            });
            await recordVisibilityAudit(env.DB, auth.email, "lockdown_all_private", "global", {
              all_projects_private: true,
            });
            return jsonResponse({ ok: true, lockdown: true, settings }, 200, request, env);
          }

          const settings = await updateGlobalVisibilitySettings(env.DB, auth.email, parsed.data);
          return jsonResponse({ ok: true, settings }, 200, request, env);
        }

        const adminProjVisMatch = path.match(/^\/api\/admin\/projects\/([A-Za-z0-9-]+)\/visibility$/);
        if (adminProjVisMatch && request.method === "PATCH") {
          const parsed = await readBoundedJson<{ public?: boolean }>(request, 8 * 1024);
          if (!parsed.ok || typeof parsed.data.public !== "boolean") {
            return jsonResponse(
              { ok: false, error: "Boolean field 'public' is required" },
              400,
              request,
              env
            );
          }
          const result = await setProjectVisibilityByAdmin(
            env.DB,
            auth.email,
            adminProjVisMatch[1],
            parsed.data.public
          );
          if (!result.ok) {
            return jsonResponse({ ok: false, error: result.error }, result.status, request, env);
          }
          return jsonResponse({ ok: true, project: result.project }, 200, request, env);
        }

        if (path === "/api/admin/visibility/sync-repo" && request.method === "POST") {
          let policy: RepoVisibilityPolicy | null = null;
          if (request.body) {
            const parsed = await readBoundedJson<{ policy?: RepoVisibilityPolicy }>(request, 32 * 1024);
            if (parsed.ok && parsed.data.policy && typeof parsed.data.policy === "object") {
              policy = parsed.data.policy;
            }
          }

          if (!policy) {
            const fetched = await fetchRepoVisibilityPolicyFromGitHub(env.GITHUB_REPO);
            if (!fetched.ok) {
              return jsonResponse({ ok: false, error: fetched.error }, 502, request, env);
            }
            policy = fetched.policy;
          }

          const syncResult = await applyRepoVisibilityPolicy(env.DB, auth.email, policy);
          const settings = await getGlobalVisibilitySettings(env.DB);
          return jsonResponse({ ok: true, sync: syncResult, settings }, 200, request, env);
        }

        return jsonResponse({ ok: false, error: `Unknown admin route: ${path}` }, 404, request, env);
      }

      // 11. Every-User CI Signal Ingestion Endpoint (rate-limited via daily HMAC of CF-Connecting-IP)
      if (path === "/api/signals" && request.method === "POST") {
        const rl = await checkRateLimit(env.DB, ctx, sessionHash, RATE_LIMIT_POLICIES.ingestSignal);
        if (!rl.allowed) {
          console.log(
            JSON.stringify({ message: "rate_limit_exceeded", route: "POST /api/signals", sessionHash })
          );
          return jsonResponse(
            {
              ok: false,
              error: `Signal rate limit exceeded (${rl.limit} signals per 10 minutes). Please retry later.`,
              retry_after_seconds: rl.retryAfterSeconds,
            },
            429,
            request,
            env,
            rl.headers
          );
        }

        const parsed = await readBoundedJson<{
          signal_type?: string;
          surface?: string;
          severity?: string;
          category?: string;
          summary?: string;
          metadata?: Record<string, unknown>;
        }>(request, 32 * 1024);

        if (!parsed.ok) {
          return jsonResponse({ ok: false, error: parsed.error }, parsed.status, request, env, rl.headers);
        }
        if (!parsed.data.signal_type || !parsed.data.summary) {
          return jsonResponse(
            { ok: false, error: "signal_type and summary are required" },
            400,
            request,
            env,
            rl.headers
          );
        }

        const result = await recordUsageSignal(
          env.DB,
          {
            signal_type: parsed.data.signal_type,
            surface: parsed.data.surface ?? request.headers.get("X-C2P-Surface") ?? "portal",
            severity: parsed.data.severity,
            category: parsed.data.category,
            summary: parsed.data.summary,
            metadata: parsed.data.metadata,
          },
          sessionHash
        );

        return jsonResponse(
          {
            ok: true,
            id: result.id,
            fingerprint: result.fingerprint,
            promoted_to_proposal: result.promotedToProposal,
            pr_policy: "pr-only-review-required",
          },
          201,
          request,
          env,
          rl.headers
        );
      }

      // 12. Public-Safe CI Intelligence Digest
      if (path === "/api/ci/digest" && request.method === "GET") {
        const digest = await getCiDigest(env.DB, env.GITHUB_REPO);
        return jsonResponse({ ok: true, ...digest }, 200, request, env);
      }

      // 13. Operator-Authenticated CI Proposal Status Update (closes dogfood PR loop)
      const proposalMatch = path.match(/^\/api\/ci\/proposals\/([a-f0-9]{16})\/status$/);
      if (proposalMatch && request.method === "POST") {
        const expectedToken = getOptionalSecret(env, "OPERATOR_ADMIN_TOKEN");
        if (!expectedToken) {
          return jsonResponse(
            { ok: false, error: "Operator token not configured on Worker" },
            503,
            request,
            env
          );
        }
        const authHeader = request.headers.get("Authorization") ?? "";
        const provided = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
        if (!provided || !(await timingSafeTokenMatch(provided, expectedToken))) {
          return jsonResponse({ ok: false, error: "Unauthorized" }, 401, request, env);
        }

        const parsed = await readBoundedJson<{ status?: string; pr_url?: string }>(request, 8 * 1024);
        if (!parsed.ok) {
          return jsonResponse({ ok: false, error: parsed.error }, parsed.status, request, env);
        }
        const status = clampText(parsed.data.status, 24);
        if (!["queued", "pr_opened", "merged", "dismissed"].includes(status)) {
          return jsonResponse({ ok: false, error: "Invalid proposal status" }, 400, request, env);
        }
        const prUrl = parsed.data.pr_url ? clampText(parsed.data.pr_url, 240) : null;
        await env.DB.prepare(
          `UPDATE ci_proposals SET status = ?, pr_url = COALESCE(?, pr_url), last_seen_at = ? WHERE fingerprint = ?`
        )
          .bind(status, prUrl, new Date().toISOString(), proposalMatch[1])
          .run();

        return jsonResponse(
          { ok: true, fingerprint: proposalMatch[1], status, pr_url: prUrl },
          200,
          request,
          env
        );
      }

      // 14. Streamable HTTP JSON-RPC 2.0 MCP Endpoint (write tools require Bearer auth)
      if (path === "/mcp" && request.method === "POST") {
        const rl = await checkRateLimit(env.DB, ctx, sessionHash, RATE_LIMIT_POLICIES.mcpRpc);
        if (!rl.allowed) {
          return jsonResponse(
            {
              jsonrpc: "2.0",
              id: null,
              error: {
                code: -32029,
                message: `MCP rate limit exceeded (${rl.limit} calls per 10 minutes). Retry in ${rl.retryAfterSeconds}s.`,
              },
            },
            429,
            request,
            env,
            rl.headers
          );
        }
        const parsed = await readBoundedJson<Record<string, unknown>>(request);
        if (!parsed.ok) {
          return jsonResponse(
            { jsonrpc: "2.0", id: null, error: { code: -32700, message: parsed.error } },
            parsed.status,
            request,
            env,
            rl.headers
          );
        }
        const auth = await resolveAuth(request, env);
        const mcpRes = await handleMcpRequest(parsed.data, env, ctx, sessionHash, auth);
        return jsonResponse(mcpRes.body, mcpRes.status, request, env, rl.headers);
      }

      return jsonResponse({ ok: false, error: `Not found: ${request.method} ${path}` }, 404, request, env);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown error";
      console.error(
        JSON.stringify({
          message: "unhandled_worker_error",
          path,
          method: request.method,
          error: message,
        })
      );
      return jsonResponse({ ok: false, error: "Internal server error" }, 500, request, env);
    }
  },

  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(
      (async () => {
        await pruneExpiredRateLimits(env.DB);
        const dispatchToken = getOptionalSecret(env, "GITHUB_DISPATCH_TOKEN");
        const result = await dispatchCiWorkflowIfConfigured(env.DB, env.GITHUB_REPO, dispatchToken);
        console.log(
          JSON.stringify({
            message: "scheduled_ci_digest_check",
            ...result,
          })
        );
      })()
    );
  },
} satisfies ExportedHandler<Env>;
