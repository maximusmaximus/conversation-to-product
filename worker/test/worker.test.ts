import { beforeAll, describe, expect, it } from "vitest";
import { env } from "cloudflare:workers";
import { applyD1Migrations, createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import worker from "../src/index";
import { signSessionJwt, upsertGoogleUser } from "../src/auth";
import { normalizeTranscript } from "../src/planner";

async function invoke(request: Request): Promise<Response> {
  const ctx = createExecutionContext();
  const res = await worker.fetch(request, env, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

async function makeJwt(sub: string, email: string, role: "admin" | "user"): Promise<string> {
  const secret = (env as unknown as Record<string, string>).SESSION_SECRET;
  return signSessionJwt(
    {
      sub,
      email,
      name: role === "admin" ? "Repo Admin" : email.split("@")[0],
      role,
      exp: Math.floor(Date.now() / 1000) + 3600,
    },
    secret
  );
}

describe("Conversation-to-Product v2.0 Flagship Cloudflare Worker", () => {
  beforeAll(async () => {
    const testEnv = env as typeof env & { TEST_MIGRATIONS: Parameters<typeof applyD1Migrations>[1] };
    await applyD1Migrations(env.DB, testEnv.TEST_MIGRATIONS);
  });

  it("normalizes WebVTT and SRT transcripts with speaker merging", () => {
    const vtt = [
      "WEBVTT",
      "",
      "1",
      "00:00:01.000 --> 00:00:03.200",
      "<v Alice>We must keep projects private by default.</v>",
      "",
      "2",
      "00:00:03.500 --> 00:00:06.000",
      "<v Alice>Let's ship an interactive HTML demo.</v>",
      "",
      "3",
      "00:00:06.100 --> 00:00:08.000",
      "Bob: Should we also upload VTT files?",
    ].join("\n");
    const norm = normalizeTranscript(vtt);
    expect(norm).not.toContain("WEBVTT");
    expect(norm).not.toContain("-->");
    expect(norm).toContain("Alice: We must keep projects private by default. Let's ship an interactive HTML demo.");
    expect(norm).toContain("Bob: Should we also upload VTT files?");
  });

  it("fails closed on public endpoints and omits private project totals from /api/health", async () => {
    const healthRes = await invoke(new Request("https://api.example.com/api/health"));
    expect(healthRes.status).toBe(200);
    const health = (await healthRes.json()) as {
      ok: boolean;
      default_visibility: string;
      access_mode: string;
      counts: { projects?: number; public_projects: number };
    };
    expect(health.ok).toBe(true);
    expect(health.default_visibility).toBe("private");
    expect(health.access_mode).toBe("invite-only-approval-queue");
    expect(health.counts.projects).toBeUndefined();
    expect(health.counts.public_projects).toBe(0);

    // Unauthenticated POST /api/projects must be blocked with 401
    const unauthCreate = await invoke(
      new Request("https://api.example.com/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ transcript: "- Unauthenticated spam attempt" }),
      })
    );
    expect(unauthCreate.status).toBe(401);

    const pairRes = await invoke(new Request("https://api.example.com/api/projects/CTP-1BIT01"));
    expect(pairRes.status).toBe(403);

    const shareRes = await invoke(new Request("https://api.example.com/api/share/1bit-audio-gtm"));
    expect(shareRes.status).toBe(403);
  });

  it("enforces invite-only Google approval queue, cross-creator isolation, publish requests, and public_demos gate", async () => {
    const adminUp = await upsertGoogleUser(env, {
      sub: "g-admin",
      email: "admin@example.com",
      name: "Sole Admin",
    });
    const aliceUp = await upsertGoogleUser(env, {
      sub: "g-alice",
      email: "alice@example.com",
      name: "Alice Creator",
    });
    const bobUp = await upsertGoogleUser(env, {
      sub: "g-bob",
      email: "bob@example.com",
      name: "Bob Creator",
    });

    expect(adminUp.user.role).toBe("admin");
    expect(adminUp.user.approval_status).toBe("approved");
    expect(aliceUp.user.approval_status).toBe("pending");

    const adminJwt = await makeJwt(adminUp.user.id, adminUp.user.email, "admin");
    const aliceJwt = await makeJwt(aliceUp.user.id, aliceUp.user.email, "user");
    const bobJwt = await makeJwt(bobUp.user.id, bobUp.user.email, "user");

    // Pending creator is blocked from creating projects (403) and admin routes (403)
    const pendingCreate = await invoke(
      new Request("https://api.example.com/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${aliceJwt}` },
        body: JSON.stringify({ transcript: "Alice: Build an invite-only creator studio.", use_ai: false }),
      })
    );
    expect(pendingCreate.status).toBe(403);

    const nonAdmin = await invoke(
      new Request("https://api.example.com/api/admin/users", {
        headers: { Authorization: `Bearer ${aliceJwt}` },
      })
    );
    expect(nonAdmin.status).toBe(403);

    // Admin approves Alice and Bob immediately (takes effect without re-issuing JWT)
    for (const uid of [aliceUp.user.id, bobUp.user.id]) {
      const approveRes = await invoke(
        new Request(`https://api.example.com/api/admin/users/${uid}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminJwt}` },
          body: JSON.stringify({ approval_status: "approved" }),
        })
      );
      expect(approveRes.status).toBe(200);
    }

    // Alice creates a private project with synthetic PII/token (must be scrubbed!)
    const syntheticEmail = "secret" + "@" + "privatecorp.io";
    const syntheticToken = "ghp_" + "AbCdEfGhIjKlMnOpQrStUvWxYz9988";
    const createRes = await invoke(
      new Request("https://api.example.com/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${aliceJwt}` },
        body: JSON.stringify({
          title: "Alice Audio Launch",
          deadline: "2026-12-22",
          use_ai: false,
          transcript: `Alice: We decided to ship Cloudflare SDK and MCP tools for ${syntheticEmail}.\nBob: Should we also avoid leaking ${syntheticToken}?\nAlice: "Keep demos crisp and under three buttons."`,
        }),
      })
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      project: {
        pairing_code: string;
        share_id: string;
        visibility: string;
        is_public: boolean;
        demo_html: string;
        plan: { speakers: string[]; decisions: string[]; open_questions: string[] };
      };
    };
    const code = created.project.pairing_code;
    const shareId = created.project.share_id;
    expect(created.project.visibility).toBe("private");
    expect(created.project.demo_html).toContain("<!DOCTYPE html>");
    expect(created.project.plan.speakers).toContain("Alice");
    expect(created.project.plan.open_questions.length).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(created.project)).not.toContain(syntheticEmail);
    expect(JSON.stringify(created.project)).not.toContain(syntheticToken);

    // Alice can inspect & update her own private project; Bob is blocked (403)
    const aliceOwn = await invoke(
      new Request(`https://api.example.com/api/projects/${code}`, {
        headers: { Authorization: `Bearer ${aliceJwt}` },
      })
    );
    expect(aliceOwn.status).toBe(200);

    const bobBlocked = await invoke(
      new Request(`https://api.example.com/api/projects/${code}`, {
        headers: { Authorization: `Bearer ${bobJwt}` },
      })
    );
    expect(bobBlocked.status).toBe(403);

    // Alice submits "Request Public Showcase"
    const reqPub = await invoke(
      new Request(`https://api.example.com/api/projects/${code}/request-public`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${aliceJwt}` },
        body: JSON.stringify({ note: "Ready for community showcase" }),
      })
    );
    expect(reqPub.status).toBe(200);

    // Admin sees request but cannot approve until repo allows it
    const premApprove = await invoke(
      new Request(`https://api.example.com/api/admin/publish-requests/${code}/decision`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminJwt}` },
        body: JSON.stringify({ decision: "approve" }),
      })
    );
    expect(premApprove.status).toBe(403);

    // Repo sync allows `code`, then Admin approves publish request + enables Share ONLY (demos still OFF!)
    const syncRes = await invoke(
      new Request("https://api.example.com/api/admin/visibility/sync-repo", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminJwt}` },
        body: JSON.stringify({ policy: { public_projects: [code] } }),
      })
    );
    expect(syncRes.status).toBe(200);

    const approvePub = await invoke(
      new Request(`https://api.example.com/api/admin/publish-requests/${code}/decision`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminJwt}` },
        body: JSON.stringify({ decision: "approve" }),
      })
    );
    expect(approvePub.status).toBe(200);

    await invoke(
      new Request("https://api.example.com/api/admin/visibility", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminJwt}` },
        body: JSON.stringify({ public_share_enabled: true, public_demos_enabled: false }),
      })
    );

    // Public viewer can read Share View plan, but live demo_html is withheld while public_demos_enabled=false
    const pubShareNoDemo = await invoke(new Request(`https://api.example.com/api/share/${shareId}`));
    expect(pubShareNoDemo.status).toBe(200);
    const noDemoBody = (await pubShareNoDemo.json()) as {
      share: { demo_allowed: boolean; demo_html: string | null };
    };
    expect(noDemoBody.share.demo_allowed).toBe(false);
    expect(noDemoBody.share.demo_html).toBeNull();

    // Turning public_demos_enabled ON reveals demo_html publicly
    await invoke(
      new Request("https://api.example.com/api/admin/visibility", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminJwt}` },
        body: JSON.stringify({ public_demos_enabled: true }),
      })
    );
    const pubShareWithDemo = await invoke(new Request(`https://api.example.com/api/share/${shareId}`));
    const withDemoBody = (await pubShareWithDemo.json()) as {
      share: { demo_allowed: boolean; demo_html: string | null };
    };
    expect(withDemoBody.share.demo_allowed).toBe(true);
    expect(withDemoBody.share.demo_html).toContain("<!DOCTYPE html>");

    // Lockdown hides everything back to private immediately
    await invoke(
      new Request("https://api.example.com/api/admin/visibility", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminJwt}` },
        body: JSON.stringify({ lockdown_all: true }),
      })
    );
    const afterLock = await invoke(new Request(`https://api.example.com/api/share/${shareId}`));
    expect(afterLock.status).toBe(403);
  });

  it("blocks unauthenticated MCP write tools while allowing read-only discovery and operator writes", async () => {
    const opToken = (env as unknown as Record<string, string>).OPERATOR_ADMIN_TOKEN;

    // Read-only tools/list remains open
    const listRes = await invoke(
      new Request("https://api.example.com/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      })
    );
    expect(listRes.status).toBe(200);

    // Unauthenticated write calls must be rejected with HTTP 401
    for (const tool of ["create_plan", "update_status", "scaffold_private_repo", "generate_demo", "report_signal"]) {
      const blocked = await invoke(
        new Request("https://api.example.com/mcp", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: `unauth-${tool}`,
            method: "tools/call",
            params: { name: tool, arguments: { pairing_code: "CTP-1BIT01", status: "complete", progress: 100 } },
          }),
        })
      );
      expect(blocked.status).toBe(401);
    }

    // Operator Bearer token allows report_signal cleanly
    const authed = await invoke(
      new Request("https://api.example.com/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${opToken}` },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: "auth-sig",
          method: "tools/call",
          params: {
            name: "report_signal",
            arguments: { signal_type: "user_suggestion", severity: "suggestion", summary: "Add keyboard navigation" },
          },
        }),
      })
    );
    expect(authed.status).toBe(200);
    const authedBody = (await authed.json()) as { result: { isError: boolean } };
    expect(authedBody.result.isError).toBe(false);
  });

  it("rate-limits per daily-HMAC CF-Connecting-IP independently of User-Agent rotation", async () => {
    const adminJwt = await makeJwt("g-admin", "admin@example.com", "admin");
    const attackerIp = "198.51.100.42";
    const otherUserIp = "198.51.100.99";

    for (let i = 0; i < 12; i++) {
      const res = await invoke(
        new Request("https://api.example.com/api/projects", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${adminJwt}`,
            "CF-Connecting-IP": attackerIp,
            "User-Agent": `RotatingBot/${i}.0`,
          },
          body: JSON.stringify({
            title: `Burst ${i}`,
            use_ai: false,
            transcript: "- Test un-spoofable HMAC IP rate limiting with rotating User-Agent.",
          }),
        })
      );
      expect(res.status).toBe(201);
    }

    // 13th request from same IP with a brand-new User-Agent is blocked (429)
    const blocked = await invoke(
      new Request("https://api.example.com/api/projects", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${adminJwt}`,
          "CF-Connecting-IP": attackerIp,
          "User-Agent": "TotallyNewBrowser/99.0",
        },
        body: JSON.stringify({
          title: "Overflow",
          use_ai: false,
          transcript: "- Must hit 429 regardless of User-Agent header.",
        }),
      })
    );
    expect(blocked.status).toBe(429);

    // Different real IP with identical User-Agent is unaffected (201)
    const separateUser = await invoke(
      new Request("https://api.example.com/api/projects", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${adminJwt}`,
          "CF-Connecting-IP": otherUserIp,
          "User-Agent": "TotallyNewBrowser/99.0",
        },
        body: JSON.stringify({
          title: "Legitimate User",
          use_ai: false,
          transcript: "- Distinct client IP should get its own clean quota bucket.",
        }),
      })
    );
    expect(separateUser.status).toBe(201);
  });
});
