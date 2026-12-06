/**
 * index.ts — Conversation-to-Product Cloudflare Worker API.
 *
 * Provides:
 * - Live Pairing & Status API (`/api/projects`, `/api/projects/:code`, `/api/projects/:code/status`)
 * - Public-Safe Share View API (`/api/share/:shareId`)
 * - Every-User CI Signal Collector & Digest (`/api/signals`, `/api/ci/digest`)
 * - Streamable HTTP JSON-RPC 2.0 MCP Endpoint (`/mcp`)
 * - Scheduled Cron aggregator for PR-only CI workflow dispatch
 */

import { handleMcpRequest } from "./mcp";
import { buildPlanFromTranscript } from "./planner";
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

function getOptionalSecret(env: Env, key: string): string | undefined {
  const val = (env as unknown as Record<string, unknown>)[key];
  return typeof val === "string" && val.length > 0 ? val : undefined;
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

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(request, env) });
    }

    try {
      const sessionHash = await computeSessionHash(request);
      console.log(
        JSON.stringify({
          message: "incoming_request",
          method: request.method,
          path,
          sessionHash,
        })
      );

      // Health & root discovery
      if ((path === "/" || path === "/api/health") && request.method === "GET") {
        const counts = await env.DB.prepare(
          `SELECT
             (SELECT COUNT(*) FROM projects) AS projects,
             (SELECT COUNT(*) FROM usage_signals) AS signals,
             (SELECT COUNT(*) FROM ci_proposals WHERE status = 'queued') AS queued_proposals`
        ).first<{ projects: number; signals: number; queued_proposals: number }>();

        return jsonResponse(
          {
            ok: true,
            service: "conversation-to-product-api",
            version: env.API_VERSION,
            repository: env.GITHUB_REPO,
            portal_url: env.FRONTEND_PORTAL_URL,
            pr_policy: "pr-only-review-required",
            counts: counts ?? { projects: 0, signals: 0, queued_proposals: 0 },
            endpoints: [
              "GET /api/health",
              "GET /api/projects",
              "POST /api/projects",
              "GET /api/projects/:code",
              "PATCH /api/projects/:code/status",
              "GET /api/share/:shareId",
              "POST /api/signals",
              "GET /api/ci/digest",
              "POST /mcp",
            ],
          },
          200,
          request,
          env
        );
      }

      // List public project history
      if (path === "/api/projects" && request.method === "GET") {
        const limitParam = Number(url.searchParams.get("limit") ?? "25");
        const limit = Number.isFinite(limitParam) ? Math.max(1, Math.min(50, Math.round(limitParam))) : 25;
        const rows = await env.DB.prepare(
          `SELECT id, pairing_code, share_id, title, deadline, status, progress, source, summary, created_at, updated_at
           FROM projects
           WHERE is_public = 1
           ORDER BY updated_at DESC
           LIMIT ?`
        )
          .bind(limit)
          .all();

        return jsonResponse(
          {
            ok: true,
            projects: rows.results ?? [],
          },
          200,
          request,
          env
        );
      }

      // Create new project from transcript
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

        const parsed = await readBoundedJson<{
          transcript?: string;
          title?: string;
          deadline?: string;
          source?: string;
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
            env
          );
        }

        const source =
          typeof parsed.data.source === "string" && VALID_SURFACES.has(parsed.data.source)
            ? parsed.data.source
            : "portal";
        const id = crypto.randomUUID();
        const pairingCode = generatePairingCode();
        const shareId = generateShareId();
        const built = buildPlanFromTranscript(
          rawTranscript,
          pairingCode,
          parsed.data.title,
          parsed.data.deadline
        );
        const now = new Date().toISOString();

        await env.DB.batch([
          env.DB.prepare(
            `INSERT INTO projects (
               id, pairing_code, share_id, title, deadline, status, progress, source, summary, plan_json, is_public, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, 'planning', 30, ?, ?, ?, 1, ?, ?)`
          ).bind(
            id,
            pairingCode,
            shareId,
            built.title,
            built.deadline,
            source,
            built.summary,
            JSON.stringify(built.plan),
            now,
            now
          ),
          env.DB.prepare(
            `INSERT INTO status_events (pairing_code, status, progress, message, created_at)
             VALUES (?, 'planning', 30, ?, ?)`
          ).bind(
            pairingCode,
            `Structured plan synthesized (${built.plan.workstreams.length} workstreams, ${built.plan.private_tooling_repos.length} private repo specs, ${built.plan.public_demos.length} demo specs).`,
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
              summary: `New project synthesized via ${source}`,
              metadata: {
                workstreams: built.plan.workstreams.length,
                repos: built.plan.private_tooling_repos.length,
                demos: built.plan.public_demos.length,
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
              status: "planning",
              progress: 30,
              source,
              summary: built.summary,
              plan: built.plan,
              pair_url: `${portalBase}/pair.html?code=${pairingCode}`,
              share_url: `${portalBase}/share.html?id=${shareId}`,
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

      // Fetch project by pairing code (Pair View)
      const projectMatch = path.match(/^\/api\/projects\/([A-Za-z0-9-]+)$/);
      if (projectMatch && request.method === "GET") {
        const rawCode = projectMatch[1];
        const legacyPrefix = rawCode.toUpperCase().startsWith("C2P-");
        const code = normalizePairingCode(rawCode);

        const row = await env.DB.prepare(
          `SELECT id, pairing_code, share_id, title, deadline, status, progress, source, summary, plan_json, created_at, updated_at
           FROM projects WHERE pairing_code = ?`
        )
          .bind(code)
          .first<{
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
            created_at: string;
            updated_at: string;
          }>();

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
          return jsonResponse(
            {
              ok: false,
              error: `Pairing code '${code}' was not found. Check the code (example: CTP-1BIT01) or launch a new project from the Portal.`,
            },
            404,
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
              summary: row.summary,
              plan: safeParseJson(row.plan_json, {}),
              share_url: `${portalBase}/share.html?id=${row.share_id}`,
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

      // Update live project status & progress
      const statusMatch = path.match(/^\/api\/projects\/([A-Za-z0-9-]+)\/status$/);
      if (statusMatch && (request.method === "PATCH" || request.method === "POST")) {
        const code = normalizePairingCode(statusMatch[1]);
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
          `SELECT pairing_code, status, progress FROM projects WHERE pairing_code = ?`
        )
          .bind(code)
          .first<{ pairing_code: string; status: string; progress: number }>();

        if (!existing) {
          return jsonResponse({ ok: false, error: `Unknown pairing code: ${code}` }, 404, request, env);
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

      // Public-safe Share View lookup
      const shareMatch = path.match(/^\/api\/share\/([A-Za-z0-9-]+)$/);
      if (shareMatch && request.method === "GET") {
        const shareId = shareMatch[1];
        const row = await env.DB.prepare(
          `SELECT share_id, title, deadline, status, progress, summary, plan_json, created_at, updated_at
           FROM projects
           WHERE share_id = ? AND is_public = 1`
        )
          .bind(shareId)
          .first<{
            share_id: string;
            title: string;
            deadline: string;
            status: string;
            progress: number;
            summary: string;
            plan_json: string;
            created_at: string;
            updated_at: string;
          }>();

        if (!row) {
          return jsonResponse({ ok: false, error: "Shared project not found" }, 404, request, env);
        }

        ctx.waitUntil(
          recordUsageSignal(
            env.DB,
            {
              signal_type: "share_viewed",
              surface: "share",
              severity: "info",
              category: "usage",
              summary: "Public-safe share view rendered",
              metadata: { status: row.status },
            },
            sessionHash
          )
        );

        return jsonResponse(
          {
            ok: true,
            share: {
              share_id: row.share_id,
              title: row.title,
              deadline: row.deadline,
              status: row.status,
              progress: row.progress,
              summary: row.summary,
              plan: safeParseJson(row.plan_json, {}),
              created_at: row.created_at,
              updated_at: row.updated_at,
              public_safe: true,
            },
          },
          200,
          request,
          env
        );
      }

      // Every-User CI Signal ingestion endpoint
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

      // Public-safe CI intelligence digest (consumed by GitHub Actions dogfood.yml and docs/ci-pulse.html)
      if (path === "/api/ci/digest" && request.method === "GET") {
        const digest = await getCiDigest(env.DB, env.GITHUB_REPO);
        return jsonResponse({ ok: true, ...digest }, 200, request, env);
      }

      // Operator-authenticated CI proposal status update (links PR URLs cleanly)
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

      // Streamable HTTP JSON-RPC 2.0 MCP endpoint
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
        const mcpRes = await handleMcpRequest(parsed.data, env, ctx, sessionHash);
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
