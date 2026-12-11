/**
 * signals.ts — User-Powered CI Strategy Engine.
 *
 * Every user interaction across Portal, Pair View, History, Share View, MCP, CLI,
 * Telegram, and Dogfood emits anonymized, zero-leak signals here. Friction modes,
 * errors, and user suggestions are fingerprinted, deduplicated, and promoted into
 * concrete CI improvement proposals for PR-only workflow review.
 */

import { clampText, sanitizeMetadata, sha256Hex } from "./sanitize";

export const VALID_SURFACES = new Set([
  "portal",
  "pair",
  "history",
  "share",
  "ci_pulse",
  "mcp",
  "cli",
  "telegram",
  "hermes",
  "grokbot",
  "dogfood",
]);

export const VALID_SEVERITIES = new Set(["info", "warn", "error", "suggestion"]);

export const VALID_CATEGORIES = new Set([
  "usage",
  "friction",
  "bug",
  "prompt",
  "ui",
  "mcp",
  "ci",
  "security",
]);

export interface SignalInput {
  signal_type: string;
  surface: string;
  severity?: string;
  category?: string;
  summary: string;
  metadata?: Record<string, unknown>;
}

interface ProposalBlueprint {
  title: string;
  recommendation: string;
  targetFiles: string[];
  category: string;
}

const ACTIONABLE_TYPES = new Set([
  "pair_not_found",
  "pair_stall",
  "share_feedback_improve",
  "mcp_tool_error",
  "ui_error",
  "user_suggestion",
  "dogfood_failure",
  "api_error",
]);

function deriveProposalBlueprint(
  signalType: string,
  surface: string,
  category: string,
  summary: string
): ProposalBlueprint {
  if (signalType === "pair_not_found") {
    return {
      title: "Reduce pairing code lookup misses in Pair View",
      category: "friction",
      recommendation:
        "Add clearer pairing code formatting hints, auto-trimming, legacy C2P- alias normalization, and inline recovery links when users paste an unknown code.",
      targetFiles: ["docs/pair.html", "worker/src/sanitize.ts", "tests/test_signal_regressions.py"],
    };
  }
  if (signalType === "pair_stall") {
    return {
      title: "Add stalled-session recovery guidance in Pair View",
      category: "friction",
      recommendation:
        "Improve live polling resilience, display last-heartbeat age, and offer a 1-click resume or retry prompt when progress pauses across multiple polls.",
      targetFiles: ["docs/pair.html", "worker/src/index.ts", "hermes/skills/dogfood-repair.md"],
    };
  }
  if (signalType === "mcp_tool_error") {
    return {
      title: `Harden MCP tool schema & error handling (${surface})`,
      category: "mcp",
      recommendation: `Observed MCP tool error: ${summary.slice(0, 160)}. Add stricter input validation, clearer error remediation messages, and a regression test in CI.`,
      targetFiles: ["mcp/tools.json", "worker/src/mcp.ts", "worker/test/worker.test.ts"],
    };
  }
  if (signalType === "share_feedback_improve") {
    return {
      title: "Improve shared plan clarity and public demo usability",
      category: "ui",
      recommendation: `Users flagged shared plan output for improvement: ${summary.slice(0, 160)}. Refine plan summarization structure and Share View readability.`,
      targetFiles: ["docs/share.html", "worker/src/planner.ts", "scripts/pipeline_cli.py"],
    };
  }
  if (signalType === "user_suggestion") {
    return {
      title: `User workflow improvement: ${summary.slice(0, 72)}`,
      category: category === "usage" ? "ui" : category,
      recommendation: `Direct user improvement signal from ${surface}: ${summary.slice(0, 220)}. Evaluate and land as a reviewed PR with automated tests.`,
      targetFiles: [
        surface === "mcp" ? "mcp/tools.json" : `docs/${surface === "ci_pulse" ? "ci-pulse" : "index"}.html`,
        "dogfood/ci-backlog.json",
        "tests/test_signal_regressions.py",
      ],
    };
  }
  return {
    title: `Resolve ${signalType} friction on ${surface}`,
    category: category === "usage" ? "friction" : category,
    recommendation: `Automated CI signal (${signalType} on ${surface}): ${summary.slice(0, 200)}. Add a regression check and fix via PR.`,
    targetFiles: ["scripts/ci_signal_triage.py", "tests/test_signal_regressions.py"],
  };
}

export async function recordUsageSignal(
  db: D1Database,
  input: SignalInput,
  sessionHash: string
): Promise<{ id: string; fingerprint: string; promotedToProposal: boolean }> {
  const signalType = clampText(input.signal_type, 64, "unknown_signal")
    .toLowerCase()
    .replace(/[^a-z0-9_.-]/g, "_");
  const surface = VALID_SURFACES.has(input.surface) ? input.surface : "portal";
  const severity =
    input.severity && VALID_SEVERITIES.has(input.severity) ? input.severity : "info";
  const category =
    input.category && VALID_CATEGORIES.has(input.category)
      ? input.category
      : severity === "error"
      ? "bug"
      : severity === "suggestion"
      ? "ui"
      : ACTIONABLE_TYPES.has(signalType)
      ? "friction"
      : "usage";
  const summary = clampText(input.summary, 320, `${signalType} on ${surface}`);
  const cleanMeta = sanitizeMetadata(input.metadata);

  // Normalize summary stem for clustering identical friction signals across users
  const clusterStem =
    signalType === "user_suggestion"
      ? summary.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().slice(0, 48)
      : String(cleanMeta.code ?? cleanMeta.tool ?? cleanMeta.stage ?? "general");

  const fingerprint = await sha256Hex(`${surface}|${signalType}|${category}|${clusterStem}`, 16);
  const id = crypto.randomUUID();
  const now = new Date().toISOString();

  await db
    .prepare(
      `INSERT INTO usage_signals (
         id, fingerprint, signal_type, surface, severity, category, summary, metadata_json, session_hash, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      id,
      fingerprint,
      signalType,
      surface,
      severity,
      category,
      summary,
      JSON.stringify(cleanMeta),
      sessionHash,
      now
    )
    .run();

  const isActionable =
    severity === "warn" ||
    severity === "error" ||
    severity === "suggestion" ||
    ACTIONABLE_TYPES.has(signalType);

  if (isActionable) {
    const blueprint = deriveProposalBlueprint(signalType, surface, category, summary);
    await db
      .prepare(
        `INSERT INTO ci_proposals (
           fingerprint, title, category, surface, severity, signal_count, recommendation,
           target_files_json, status, first_seen_at, last_seen_at
         ) VALUES (?, ?, ?, ?, ?, 1, ?, ?, 'queued', ?, ?)
         ON CONFLICT(fingerprint) DO UPDATE SET
           signal_count = ci_proposals.signal_count + 1,
           severity = CASE
             WHEN excluded.severity = 'error' THEN 'error'
             WHEN ci_proposals.severity = 'error' THEN 'error'
             ELSE excluded.severity
           END,
           last_seen_at = excluded.last_seen_at`
      )
      .bind(
        fingerprint,
        blueprint.title,
        blueprint.category,
        surface,
        severity,
        blueprint.recommendation,
        JSON.stringify(blueprint.targetFiles),
        now,
        now
      )
      .run();
  }

  return { id, fingerprint, promotedToProposal: isActionable };
}

export async function getCiDigest(db: D1Database, repoName: string) {
  const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

  const [totals, recent24h, bySurface, byType, proposals, projectCount] = await Promise.all([
    db
      .prepare(
        `SELECT COUNT(*) AS total_signals,
                COUNT(DISTINCT session_hash) AS unique_sessions,
                SUM(CASE WHEN severity IN ('warn', 'error', 'suggestion') THEN 1 ELSE 0 END) AS actionable_signals
         FROM usage_signals`
      )
      .first<{ total_signals: number; unique_sessions: number; actionable_signals: number | null }>(),
    db
      .prepare(
        `SELECT COUNT(*) AS signals_24h,
                COUNT(DISTINCT session_hash) AS unique_sessions_24h
         FROM usage_signals
         WHERE created_at >= ?`
      )
      .bind(since24h)
      .first<{ signals_24h: number; unique_sessions_24h: number }>(),
    db
      .prepare(
        `SELECT surface, COUNT(*) AS count
         FROM usage_signals
         GROUP BY surface
         ORDER BY count DESC
         LIMIT 12`
      )
      .all<{ surface: string; count: number }>(),
    db
      .prepare(
        `SELECT signal_type, severity, COUNT(*) AS count
         FROM usage_signals
         GROUP BY signal_type, severity
         ORDER BY count DESC
         LIMIT 15`
      )
      .all<{ signal_type: string; severity: string; count: number }>(),
    db
      .prepare(
        `SELECT fingerprint, title, category, surface, severity, signal_count, recommendation,
                target_files_json, status, pr_url, first_seen_at, last_seen_at
         FROM ci_proposals
         ORDER BY
           CASE status WHEN 'queued' THEN 0 WHEN 'pr_opened' THEN 1 ELSE 2 END,
           signal_count DESC,
           last_seen_at DESC
         LIMIT 25`
      )
      .all<{
        fingerprint: string;
        title: string;
        category: string;
        surface: string;
        severity: string;
        signal_count: number;
        recommendation: string;
        target_files_json: string;
        status: string;
        pr_url: string | null;
        first_seen_at: string;
        last_seen_at: string;
      }>(),
    db
      .prepare(
        `SELECT COUNT(*) AS count FROM projects
         WHERE is_public = 1 AND visibility = 'public' AND admin_public_enabled = 1`
      )
      .first<{ count: number }>(),
  ]);

  return {
    generated_at: new Date().toISOString(),
    repository: repoName,
    pr_policy: "pr-only-review-required",
    zero_leak_guarantee: true,
    metrics: {
      total_projects: projectCount?.count ?? 0,
      total_signals: totals?.total_signals ?? 0,
      actionable_signals: totals?.actionable_signals ?? 0,
      unique_sessions_total: totals?.unique_sessions ?? 0,
      signals_last_24h: recent24h?.signals_24h ?? 0,
      unique_sessions_last_24h: recent24h?.unique_sessions_24h ?? 0,
    },
    surfaces: bySurface.results ?? [],
    signal_breakdown: byType.results ?? [],
    proposals: (proposals.results ?? []).map((p) => ({
      fingerprint: p.fingerprint,
      title: p.title,
      category: p.category,
      surface: p.surface,
      severity: p.severity,
      signal_count: p.signal_count,
      recommendation: p.recommendation,
      target_files: safeJsonArray(p.target_files_json),
      status: p.status,
      pr_url: p.pr_url,
      first_seen_at: p.first_seen_at,
      last_seen_at: p.last_seen_at,
    })),
  };
}

function safeJsonArray(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export async function dispatchCiWorkflowIfConfigured(
  db: D1Database,
  repoName: string,
  dispatchToken?: string
): Promise<{ dispatched: boolean; reason: string; queuedCount: number }> {
  const queued = await db
    .prepare(`SELECT COUNT(*) AS cnt FROM ci_proposals WHERE status = 'queued'`)
    .first<{ cnt: number }>();
  const queuedCount = queued?.cnt ?? 0;

  if (queuedCount === 0) {
    return { dispatched: false, reason: "no_queued_proposals", queuedCount: 0 };
  }
  if (!dispatchToken) {
    return {
      dispatched: false,
      reason: "scheduled_github_actions_pull_mode",
      queuedCount,
    };
  }

  const res = await fetch(`https://api.github.com/repos/${repoName}/dispatches`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${dispatchToken}`,
      Accept: "application/vnd.github+json",
      "Content-Type": "application/json",
      "User-Agent": "conversation-to-product-worker/1.0",
    },
    body: JSON.stringify({
      event_type: "user-signal-threshold",
      client_payload: {
        queued_proposals: queuedCount,
        triggered_at: new Date().toISOString(),
      },
    }),
  });

  if (!res.ok) {
    return {
      dispatched: false,
      reason: `github_dispatch_http_${res.status}`,
      queuedCount,
    };
  }
  return { dispatched: true, reason: "repository_dispatch_sent", queuedCount };
}
