import { beforeAll, describe, expect, it } from "vitest";
import { env } from "cloudflare:workers";
import { applyD1Migrations, createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import worker from "../src/index";

async function invoke(request: Request): Promise<Response> {
  const ctx = createExecutionContext();
  const res = await worker.fetch(request, env, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

describe("Conversation-to-Product Cloudflare Worker", () => {
  beforeAll(async () => {
    const testEnv = env as typeof env & { TEST_MIGRATIONS: Parameters<typeof applyD1Migrations>[1] };
    await applyD1Migrations(env.DB, testEnv.TEST_MIGRATIONS);
  });

  it("returns health metadata and seeded canonical project", async () => {
    const healthRes = await invoke(new Request("https://api.example.com/api/health"));
    expect(healthRes.status).toBe(200);
    const health = (await healthRes.json()) as { ok: boolean; pr_policy: string; counts: { projects: number } };
    expect(health.ok).toBe(true);
    expect(health.pr_policy).toBe("pr-only-review-required");
    expect(health.counts.projects).toBeGreaterThanOrEqual(1);

    const seedRes = await invoke(new Request("https://api.example.com/api/projects/CTP-1BIT01"));
    expect(seedRes.status).toBe(200);
    const seed = (await seedRes.json()) as { project: { title: string; share_id: string }; events: unknown[] };
    expect(seed.project.title).toContain("1-Bit Audio");
    expect(seed.project.share_id).toBe("1bit-audio-gtm");
    expect(seed.events.length).toBeGreaterThanOrEqual(4);
  });

  it("creates a project, redacts secrets/PII, updates status, and serves public share view", async () => {
    const syntheticEmail = "founder" + "@" + "privatecorp.io";
    const syntheticToken = "ghp_" + "AbCdEfGhIjKlMnOpQrStUvWxYz9988";
    const createRes = await invoke(
      new Request("https://api.example.com/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: "Edge CI Product",
          deadline: "2026-12-22",
          transcript: `# Edge CI\n- Build Cloudflare Worker and MCP server for ${syntheticEmail}\n- Never expose ${syntheticToken}\n- "Every user session should make CI smarter via PRs"`,
        }),
      })
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      ok: boolean;
      project: { pairing_code: string; share_id: string; summary: string; plan: unknown };
    };
    expect(created.ok).toBe(true);
    expect(created.project.pairing_code).toMatch(/^CTP-[A-Z0-9]{6}$/);

    const serialized = JSON.stringify(created.project);
    expect(serialized).not.toContain(syntheticEmail);
    expect(serialized).not.toContain(syntheticToken);

    // Update status
    const patchRes = await invoke(
      new Request(`https://api.example.com/api/projects/${created.project.pairing_code}/status`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "demos", progress: 80, message: "Public demo built" }),
      })
    );
    expect(patchRes.status).toBe(200);

    // Verify Share View returns public-safe data
    const shareRes = await invoke(
      new Request(`https://api.example.com/api/share/${created.project.share_id}`)
    );
    expect(shareRes.status).toBe(200);
    const share = (await shareRes.json()) as { share: { public_safe: boolean; progress: number } };
    expect(share.share.public_safe).toBe(true);
    expect(share.share.progress).toBe(80);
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

  it("serves MCP JSON-RPC tools/list and tools/call with automatic telemetry", async () => {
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
    const called = (await callRes.json()) as { result: { isError: boolean; content: Array<{ text: string }> } };
    expect(called.result.isError).toBe(false);
    expect(called.result.content[0].text).toContain("CTP-1BIT01");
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

    // 13th request in the same 10-minute window must return 429 Too Many Requests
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
    const body = (await blocked.json()) as { ok: boolean; error: string };
    expect(body.ok).toBe(false);
    expect(body.error.toLowerCase()).toContain("rate limit");
  });
});
