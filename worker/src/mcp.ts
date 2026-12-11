/**
 * mcp.ts — Streamable HTTP JSON-RPC 2.0 MCP Server endpoint (`POST /mcp`).
 *
 * Security model (fail-closed):
 * - Read-only discovery (`initialize`, `notifications/initialized`, `ping`, `tools/list`,
 *   `get_ci_digest`, and public-only `list_history`) stays open.
 * - ALL write tools (`create_plan`, `scaffold_private_repo`, `generate_demo`,
 *   `update_status`, `report_signal`) require Bearer authentication (Admin JWT,
 *   `OPERATOR_ADMIN_TOKEN`, or an approved creator JWT scoped strictly to their own projects).
 */

import { type AuthContext, isProjectOwner } from "./auth";
import { synthesizePlanWithAi } from "./planner";
import {
  clampText,
  generatePairingCode,
  generateShareId,
  normalizePairingCode,
  redactSensitive,
} from "./sanitize";
import { getCiDigest, recordUsageSignal } from "./signals";
import { getGlobalVisibilitySettings } from "./visibility";

const WRITE_TOOLS = new Set([
  "create_plan",
  "scaffold_private_repo",
  "generate_demo",
  "update_status",
  "report_signal",
]);

export const MCP_TOOLS = [
  {
    name: "create_plan",
    description:
      "[Auth required] Synthesize a zero-leak private structured plan (Workers AI with deterministic fallback), interactive HTML demo, and CTP-XXXXXX pairing code.",
    inputSchema: {
      type: "object",
      required: ["transcript"],
      properties: {
        transcript: { type: "string", description: "Raw or VTT/SRT planning conversation" },
        title: { type: "string", description: "Optional explicit project title" },
        deadline: { type: "string", description: "Optional target deadline (e.g. 2026-12-19)" },
      },
    },
  },
  {
    name: "scaffold_private_repo",
    description:
      "[Auth required] Record a private tooling repository blueprint and update the owner's project status for PR-reviewed execution.",
    inputSchema: {
      type: "object",
      required: ["name", "description"],
      properties: {
        name: { type: "string" },
        description: { type: "string" },
        pairing_code: { type: "string" },
      },
    },
  },
  {
    name: "generate_demo",
    description:
      "[Auth required] Record a public-safe GitHub Pages demo specification (<=3 buttons) for an owned component.",
    inputSchema: {
      type: "object",
      required: ["component", "content"],
      properties: {
        component: { type: "string" },
        content: { type: "string" },
        pairing_code: { type: "string" },
      },
    },
  },
  {
    name: "update_status",
    description:
      "[Auth required] Update live project status and progress percentage for the Pair View (owner or Admin only).",
    inputSchema: {
      type: "object",
      required: ["pairing_code", "status", "progress"],
      properties: {
        pairing_code: { type: "string" },
        status: { type: "string" },
        progress: { type: "number" },
        message: { type: "string" },
      },
    },
  },
  {
    name: "list_history",
    description: "List publicly enabled projects (plus the authenticated creator's private projects).",
    inputSchema: {
      type: "object",
      properties: {
        limit: { type: "number" },
      },
    },
  },
  {
    name: "report_signal",
    description:
      "[Auth required] Submit an anonymized usage, friction, or improvement signal to fuel PR-only CI updates.",
    inputSchema: {
      type: "object",
      required: ["signal_type", "summary"],
      properties: {
        signal_type: { type: "string" },
        surface: { type: "string" },
        severity: { type: "string", enum: ["info", "warn", "error", "suggestion"] },
        category: { type: "string" },
        summary: { type: "string" },
      },
    },
  },
  {
    name: "get_ci_digest",
    description:
      "Retrieve the live anonymized user-signal CI digest and queued workflow improvement proposals.",
    inputSchema: {
      type: "object",
      properties: {},
    },
  },
] as const;

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

function rpcResult(id: string | number | null | undefined, result: unknown) {
  return { jsonrpc: "2.0", id: id ?? null, result };
}

function rpcError(id: string | number | null | undefined, code: number, message: string) {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message } };
}

async function assertCanMutateProject(
  db: D1Database,
  code: string,
  auth: AuthContext
): Promise<{ pairing_code: string }> {
  const existing = await db
    .prepare(`SELECT pairing_code, owner_user_id, owner_email FROM projects WHERE pairing_code = ?`)
    .bind(code)
    .first<{ pairing_code: string; owner_user_id: string | null; owner_email: string | null }>();

  if (!existing) {
    throw new Error(`Unknown pairing_code: ${code}`);
  }
  if (!isProjectOwner(auth, existing.owner_user_id, existing.owner_email)) {
    throw new Error(`Forbidden: you do not have write permission for project '${code}'`);
  }
  return { pairing_code: existing.pairing_code };
}

export async function handleMcpRequest(
  rpc: JsonRpcRequest,
  env: Env,
  ctx: ExecutionContext,
  sessionHash: string,
  auth: AuthContext | null
): Promise<{ status: number; body: unknown }> {
  const method = rpc.method;
  if (!method || typeof method !== "string") {
    return { status: 400, body: rpcError(rpc.id, -32600, "Invalid JSON-RPC request: missing method") };
  }

  if (method === "initialize") {
    return {
      status: 200,
      body: rpcResult(rpc.id, {
        protocolVersion: "2025-03-26",
        capabilities: { tools: {} },
        serverInfo: {
          name: "conversation-to-product-mcp",
          version: env.API_VERSION,
        },
      }),
    };
  }

  if (method === "notifications/initialized" || method === "ping") {
    return { status: 200, body: rpcResult(rpc.id, {}) };
  }

  if (method === "tools/list") {
    return { status: 200, body: rpcResult(rpc.id, { tools: MCP_TOOLS }) };
  }

  if (method !== "tools/call") {
    return { status: 404, body: rpcError(rpc.id, -32601, `Method not found: ${method}`) };
  }

  const params = (rpc.params ?? {}) as { name?: string; arguments?: Record<string, unknown> };
  const toolName = params.name ?? "";
  const args = (params.arguments ?? {}) as Record<string, unknown>;
  const portalUrl = env.FRONTEND_PORTAL_URL.replace(/\/$/, "");

  // Enforce Bearer authentication on ALL write tools
  if (WRITE_TOOLS.has(toolName)) {
    if (!auth || !auth.authenticated) {
      return {
        status: 401,
        body: rpcError(
          rpc.id,
          -32001,
          `Authentication required for MCP write tool '${toolName}'. Pass Authorization: Bearer <token>.`
        ),
      };
    }
    if (!auth.isApproved) {
      return {
        status: 403,
        body: rpcError(
          rpc.id,
          -32003,
          `Account pending Admin approval. Write tool '${toolName}' is restricted to approved creators and admins.`
        ),
      };
    }
  }

  try {
    let payload: unknown;

    if (toolName === "create_plan") {
      const caller = auth as AuthContext;
      const transcript = typeof args.transcript === "string" ? args.transcript : "";
      if (transcript.trim().length < 12) {
        throw new Error("transcript argument is required (minimum 12 characters)");
      }
      const id = crypto.randomUUID();
      const pairingCode = generatePairingCode();
      const shareId = generateShareId();
      const built = await synthesizePlanWithAi(transcript, pairingCode, env, {
        title: typeof args.title === "string" ? args.title : undefined,
        deadline: typeof args.deadline === "string" ? args.deadline : undefined,
      });
      const now = new Date().toISOString();

      await env.DB.batch([
        env.DB.prepare(
          `INSERT INTO projects (
             id, pairing_code, share_id, title, deadline, status, progress, source, summary, plan_json,
             is_public, visibility, repo_public_allowed, admin_public_enabled,
             owner_user_id, owner_email, owner_name, ai_engine, ai_model, demo_html,
             publish_request_status, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, 'planning', 25, 'mcp', ?, ?, 0, 'private', 0, 0, ?, ?, ?, ?, ?, ?, 'none', ?, ?)`
        ).bind(
          id,
          pairingCode,
          shareId,
          built.title,
          built.deadline,
          built.summary,
          JSON.stringify(built.plan),
          caller.userId,
          caller.email,
          caller.name,
          built.ai_engine,
          built.ai_model,
          built.demo_html,
          now,
          now
        ),
        env.DB.prepare(
          `INSERT INTO status_events (pairing_code, status, progress, message, created_at)
           VALUES (?, 'planning', 25, ?, ?)`
        ).bind(pairingCode, `Private project plan synthesized via MCP (${built.ai_engine}).`, now),
      ]);

      payload = {
        pairing_code: pairingCode,
        share_id: shareId,
        visibility: "private",
        is_public: false,
        ai_engine: built.ai_engine,
        ai_model: built.ai_model,
        pair_url: `${portalUrl}/pair.html?code=${pairingCode}`,
        share_url: `${portalUrl}/share.html?id=${shareId}`,
        admin_url: `${portalUrl}/admin.html?code=${pairingCode}`,
        title: built.title,
        deadline: built.deadline,
        summary: built.summary,
        plan: built.plan,
      };
    } else if (toolName === "scaffold_private_repo") {
      const caller = auth as AuthContext;
      const name = clampText(args.name, 80);
      const description = clampText(args.description, 240);
      if (!name || !description) {
        throw new Error("name and description arguments are required");
      }
      const code =
        typeof args.pairing_code === "string" ? normalizePairingCode(args.pairing_code) : "";
      const slug = name.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "");
      if (code) {
        await assertCanMutateProject(env.DB, code, caller);
        const now = new Date().toISOString();
        await env.DB.batch([
          env.DB.prepare(
            `UPDATE projects SET status = 'scaffolding', progress = MAX(progress, 55), updated_at = ? WHERE pairing_code = ?`
          ).bind(now, code),
          env.DB.prepare(
            `INSERT INTO status_events (pairing_code, status, progress, message, created_at) VALUES (?, 'scaffolding', 55, ?, ?)`
          ).bind(code, `Private tooling repo blueprint prepared: ${slug}`, now),
        ]);
      }
      payload = {
        repo_name: slug,
        visibility: "private",
        description,
        pr_workflow_required: true,
        suggested_gh_command: `gh repo create ${slug} --private --description "${description.replace(/"/g, "'")}"`,
      };
    } else if (toolName === "generate_demo") {
      const caller = auth as AuthContext;
      const component = clampText(args.component, 80);
      const content = redactSensitive(clampText(args.content, 2000));
      if (!component) {
        throw new Error("component argument is required");
      }
      const code =
        typeof args.pairing_code === "string" ? normalizePairingCode(args.pairing_code) : "";
      if (code) {
        await assertCanMutateProject(env.DB, code, caller);
        const now = new Date().toISOString();
        await env.DB.batch([
          env.DB.prepare(
            `UPDATE projects SET status = 'demos', progress = MAX(progress, 80), updated_at = ? WHERE pairing_code = ?`
          ).bind(now, code),
          env.DB.prepare(
            `INSERT INTO status_events (pairing_code, status, progress, message, created_at) VALUES (?, 'demos', 80, ?, ?)`
          ).bind(code, `Public-safe interactive demo spec generated for ${component}.`, now),
        ]);
      }
      payload = {
        component,
        max_buttons: 3,
        public_safe: true,
        summary: content.slice(0, 300),
        demo_target: `${portalUrl}/`,
      };
    } else if (toolName === "update_status") {
      const caller = auth as AuthContext;
      const code = normalizePairingCode(typeof args.pairing_code === "string" ? args.pairing_code : "");
      const status = clampText(args.status, 32, "planning").toLowerCase();
      const rawProgress = Number(args.progress ?? 0);
      const progress = Number.isFinite(rawProgress) ? Math.max(0, Math.min(100, Math.round(rawProgress))) : 0;
      const message = clampText(args.message, 240, `Status updated to ${status} (${progress}%)`);
      if (!code) throw new Error("pairing_code is required");

      await assertCanMutateProject(env.DB, code, caller);
      const now = new Date().toISOString();
      await env.DB.batch([
        env.DB.prepare(
          `UPDATE projects SET status = ?, progress = ?, updated_at = ? WHERE pairing_code = ?`
        ).bind(status, progress, now, code),
        env.DB.prepare(
          `INSERT INTO status_events (pairing_code, status, progress, message, created_at) VALUES (?, ?, ?, ?, ?)`
        ).bind(code, status, progress, message, now),
      ]);
      payload = { updated: true, pairing_code: code, status, progress, message };
    } else if (toolName === "list_history") {
      const limit = Math.max(1, Math.min(50, Number(args.limit ?? 15) || 15));
      const settings = await getGlobalVisibilitySettings(env.DB);
      if (auth?.isAdmin) {
        const rows = await env.DB.prepare(
          `SELECT pairing_code, share_id, title, deadline, status, progress, source, summary, visibility, ai_engine, updated_at
           FROM projects
           ORDER BY updated_at DESC
           LIMIT ?`
        )
          .bind(limit)
          .all();
        payload = {
          default_visibility: "private",
          scope: "admin_all",
          public_history_enabled: settings.public_history_enabled,
          projects: rows.results ?? [],
        };
      } else if (auth?.isApproved) {
        const rows = await env.DB.prepare(
          `SELECT pairing_code, share_id, title, deadline, status, progress, source, summary, visibility, ai_engine, updated_at
           FROM projects
           WHERE owner_user_id = ?
              OR (? = 1 AND is_public = 1 AND visibility = 'public' AND admin_public_enabled = 1 AND (? = 0 OR repo_public_allowed = 1))
           ORDER BY updated_at DESC
           LIMIT ?`
        )
          .bind(
            auth.userId,
            settings.public_history_enabled ? 1 : 0,
            settings.require_repo_approval ? 1 : 0,
            limit
          )
          .all();
        payload = {
          default_visibility: "private",
          scope: "owner_and_public",
          public_history_enabled: settings.public_history_enabled,
          projects: rows.results ?? [],
        };
      } else if (!settings.public_history_enabled) {
        payload = {
          default_visibility: "private",
          scope: "public_only",
          public_history_enabled: false,
          projects: [],
        };
      } else {
        const rows = await env.DB.prepare(
          `SELECT pairing_code, share_id, title, deadline, status, progress, source, summary, visibility, ai_engine, updated_at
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
        payload = {
          default_visibility: "private",
          scope: "public_only",
          public_history_enabled: true,
          projects: rows.results ?? [],
        };
      }
    } else if (toolName === "report_signal") {
      const result = await recordUsageSignal(
        env.DB,
        {
          signal_type: typeof args.signal_type === "string" ? args.signal_type : "agent_signal",
          surface: typeof args.surface === "string" ? args.surface : "mcp",
          severity: typeof args.severity === "string" ? args.severity : "info",
          category: typeof args.category === "string" ? args.category : "usage",
          summary: typeof args.summary === "string" ? args.summary : "MCP signal reported",
        },
        sessionHash
      );
      payload = { recorded: true, ...result };
    } else if (toolName === "get_ci_digest") {
      payload = await getCiDigest(env.DB, env.GITHUB_REPO);
    } else {
      throw new Error(`Unknown MCP tool: ${toolName}`);
    }

    if (toolName !== "report_signal") {
      ctx.waitUntil(
        recordUsageSignal(
          env.DB,
          {
            signal_type: "mcp_tool_call",
            surface: "mcp",
            severity: "info",
            category: "mcp",
            summary: `MCP tool '${toolName}' completed cleanly`,
            metadata: { tool: toolName },
          },
          sessionHash
        )
      );
    }

    return {
      status: 200,
      body: rpcResult(rpc.id, {
        content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
        isError: false,
      }),
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Tool execution failed";
    ctx.waitUntil(
      recordUsageSignal(
        env.DB,
        {
          signal_type: "mcp_tool_error",
          surface: "mcp",
          severity: "error",
          category: "mcp",
          summary: `MCP tool '${toolName || "unknown"}' failed: ${message}`,
          metadata: { tool: toolName || "unknown" },
        },
        sessionHash
      )
    );
    return {
      status: 200,
      body: rpcResult(rpc.id, {
        content: [{ type: "text", text: JSON.stringify({ error: message }) }],
        isError: true,
      }),
    };
  }
}
