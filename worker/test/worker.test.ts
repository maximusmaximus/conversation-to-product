import { beforeAll, describe, expect, it } from "vitest";
import { env } from "cloudflare:workers";
import { applyD1Migrations, createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import worker from "../src/index";
import { signSessionJwt } from "../src/auth";

async function invoke(request: Request): Promise<Response> {
  const ctx = createExecutionContext();
  const res = await worker.fetch(request, env, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

async function makeJwt(email: string, role: "admin" | "user"): Promise<string> {
  const secret = (env as unknown as Record<string, string>).SESSION_SECRET;
  return signSessionJwt(
    {
      sub: `sub-${email}`,
      email,
      name: role === "admin" ? "Repo Admin" : "Regular User",
      role,
      exp: Math.floor(Date.now() / 1000) + 3600,
    },
    secret
  );
}

describe("Conversation-to-Product Cloudflare Worker", () => {
  beforeAll(async () => {
    const testEnv = env as typeof env & { TEST_MIGRATIONS: Parameters<typeof applyD1Migrations>[1] };
    await applyD1Migrations(env.DB, testEnv.TEST_MIGRATIONS);
  });

  it("defaults all projects to private and fails closed on public endpoints", async () => {
    const healthRes = await invoke(new Request("https://api.example.com/api/health"));
    expect(healthRes.status).toBe(200);
    const health = (await healthRes.json()) as {
      ok: boolean;
      pr_policy: string;
      default_visibility: string;
      visibility_policy: { require_repo_approval: boolean; public_history_enabled: boolean };
    };
    expect(health.ok).toBe(true);
    expect(health.pr_policy).toBe("pr-only-review-required");
    expect(health.default_visibility).toBe("private");
    expect(health.visibility_policy.require_repo_approval).toBe(true);
    expect(health.visibility_policy.public_history_enabled).toBe(false);

    // Public list must return empty when public_history_enabled is OFF
    const listRes = await invoke(new Request("https://api.example.com/api/projects"));
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as { public_enabled: boolean; projects: unknown[] };
    expect(listBody.public_enabled).toBe(false);
    expect(listBody.projects).toHaveLength(0);

    // Unauthenticated Pair & Share lookups of private seed must fail closed with 403 (zero leakage)
    const pairRes = await invoke(new Request("https://api.example.com/api/projects/CTP-1BIT01"));
    expect(pairRes.status).toBe(403);
    const pairBody = (await pairRes.json()) as { ok: boolean; private: boolean; project?: unknown };
    expect(pairBody.ok).toBe(false);
    expect(pairBody.private).toBe(true);
    expect(pairBody.project).toBeUndefined();

    const shareRes = await invoke(new Request("https://api.example.com/api/share/1bit-audio-gtm"));
    expect(shareRes.status).toBe(403);
  });

  it("creates private projects with secret/PII redaction and enforces Repo + Admin dual-gate visibility", async () => {
    const adminJwt = await makeJwt("admin@example.com", "admin");
    const userJwt = await makeJwt("outsider@example.com", "user");

    // Unauthenticated & non-admin callers are rejected from Admin routes
    const unauthAdmin = await invoke(new Request("https://api.example.com/api/admin/overview"));
    expect(unauthAdmin.status).toBe(401);

    const nonAdmin = await invoke(
      new Request("https://api.example.com/api/admin/overview", {
        headers: { Authorization: `Bearer ${userJwt}` },
      })
    );
    expect(nonAdmin.status).toBe(403);

    // Create a new project -> must default strictly to private and redact sensitive patterns
    const syntheticEmail = "founder" + "@" + "privatecorp.io";
    const syntheticToken = "ghp_" + "AbCdEfGhIjKlMnOpQrStUvWxYz9988";
    const createRes = await invoke(
      new Request("https://api.example.com/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: "Edge Private Product",
          deadline: "2026-12-22",
          transcript: `# Edge Private\n- Build Cloudflare Worker for ${syntheticEmail}\n- Never expose ${syntheticToken}`,
        }),
      })
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      project: { pairing_code: string; share_id: string; visibility: string; is_public: boolean };
    };
    expect(created.project.visibility).toBe("private");
    expect(created.project.is_public).toBe(false);
    expect(JSON.stringify(created.project)).not.toContain(syntheticEmail);
    expect(JSON.stringify(created.project)).not.toContain(syntheticToken);

    const code = created.project.pairing_code;
    const shareId = created.project.share_id;

    // Even Admin cannot toggle public before the repository approves it while require_repo_approval=true
    const blockedToggle = await invoke(
      new Request(`https://api.example.com/api/admin/projects/${code}/visibility`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminJwt}` },
        body: JSON.stringify({ public: true }),
      })
    );
    expect(blockedToggle.status).toBe(403);

    // Repo sync authorizes this project in config/public-visibility.json
    const syncRes = await invoke(
      new Request("https://api.example.com/api/admin/visibility/sync-repo", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminJwt}` },
        body: JSON.stringify({ policy: { public_projects: [code] } }),
      })
    );
    expect(syncRes.status).toBe(200);

    // Still private publicly until explicitly turned ON in Admin view!
    const stillPrivate = await invoke(new Request(`https://api.example.com/api/share/${shareId}`));
    expect(stillPrivate.status).toBe(403);

    // Admin explicitly enables project + global surfaces
    const enableProj = await invoke(
      new Request(`https://api.example.com/api/admin/projects/${code}/visibility`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminJwt}` },
        body: JSON.stringify({ public: true }),
      })
    );
    expect(enableProj.status).toBe(200);

    const enableGlobal = await invoke(
      new Request("https://api.example.com/api/admin/visibility", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminJwt}` },
        body: JSON.stringify({
          public_history_enabled: true,
          public_pair_enabled: true,
          public_share_enabled: true,
          public_demos_enabled: true,
        }),
      })
    );
    expect(enableGlobal.status).toBe(200);

    // Now publicly visible across History, Pair, and Share
    const pubList = await invoke(new Request("https://api.example.com/api/projects"));
    expect(pubList.status).toBe(200);
    const pubListData = (await pubList.json()) as { projects: Array<{ pairing_code: string }> };
    expect(pubListData.projects.some((p) => p.pairing_code === code)).toBe(true);

    const pubShare = await invoke(new Request(`https://api.example.com/api/share/${shareId}`));
    expect(pubShare.status).toBe(200);

    // Admin 1-click lockdown hides everything back to private immediately
    const lockRes = await invoke(
      new Request("https://api.example.com/api/admin/visibility", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminJwt}` },
        body: JSON.stringify({ lockdown_all: true }),
      })
    );
    expect(lockRes.status).toBe(200);

    const afterLockShare = await invoke(new Request(`https://api.example.com/api/share/${shareId}`));
    expect(afterLockShare.status).toBe(403);
  });

  it("records pairing miss friction and promotes actionable signals into CI digest proposals", async () => {
    const missRes = await invoke(new Request("https://api.example.com/api/projects/C2P-999999"));
    expect(missRes.status).toBe(404);

    const sigRes = await invoke(
      new Request("https://api.example.com/api/signals", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          signal_type: "user_suggestion",
          surface: "pair",
          severity: "suggestion",
          category: "ui",
          summary: "Add one-click copy pairing code button in Pair View",
        }),
      })
    );
    expect(sigRes.status).toBe(201);
    const sig = (await sigRes.json()) as { ok: boolean; promoted_to_proposal: boolean };
    expect(sig.ok).toBe(true);
    expect(sig.promoted_to_proposal).toBe(true);

    const digestRes = await invoke(new Request("https://api.example.com/api/ci/digest"));
    expect(digestRes.status).toBe(200);
    const digest = (await digestRes.json()) as {
      ok: boolean;
      pr_policy: string;
      metrics: { total_signals: number };
      proposals: Array<{ title: string; status: string }>;
    };
    expect(digest.ok).toBe(true);
    expect(digest.pr_policy).toBe("pr-only-review-required");
    expect(digest.metrics.total_signals).toBeGreaterThanOrEqual(2);
    expect(digest.proposals.some((p) => p.title.includes("pairing code"))).toBe(true);
  });

  it("serves MCP JSON-RPC tools/list and respects private-by-default in list_history", async () => {
    const listRes = await invoke(
      new Request("https://api.example.com/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      })
    );
    expect(listRes.status).toBe(200);
    const listed = (await listRes.json()) as { result: { tools: Array<{ name: string }> } };
    const names = listed.result.tools.map((t) => t.name);
    expect(names).toContain("create_plan");
    expect(names).toContain("report_signal");
    expect(names).toContain("get_ci_digest");

    const callRes = await invoke(
      new Request("https://api.example.com/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "list_history", arguments: { limit: 5 } },
        }),
      })
    );
    expect(callRes.status).toBe(200);
    const called = (await callRes.json()) as {
      result: { isError: boolean; content: Array<{ text: string }> };
    };
    expect(called.result.isError).toBe(false);
    const parsed = JSON.parse(called.result.content[0].text) as {
      default_visibility: string;
      projects: unknown[];
    };
    expect(parsed.default_visibility).toBe("private");
    expect(parsed.projects).toHaveLength(0);
  });

  it("enforces per-session edge rate limits on POST /api/projects and emits rate-limit headers", async () => {
    const headers = {
      "Content-Type": "application/json",
      "User-Agent": "rate-limit-test-agent/1.0",
    };
    let lastRes: Response | null = null;
    for (let i = 0; i < 12; i++) {
      lastRes = await invoke(
        new Request("https://api.example.com/api/projects", {
          method: "POST",
          headers,
          body: JSON.stringify({
            title: `Burst Test ${i}`,
            transcript: "- Must validate per-session edge rate limiting cleanly on Cloudflare D1.",
          }),
        })
      );
      expect(lastRes.status).toBe(201);
      expect(lastRes.headers.get("X-RateLimit-Limit")).toBe("12");
    }
    expect(lastRes?.headers.get("X-RateLimit-Remaining")).toBe("0");

    const blocked = await invoke(
      new Request("https://api.example.com/api/projects", {
        method: "POST",
        headers,
        body: JSON.stringify({
          title: "Burst Test Overflow",
          transcript: "- Must be blocked by 429 rate limit guard.",
        }),
      })
    );
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("Retry-After"))).toBeGreaterThanOrEqual(1);
  });
});
