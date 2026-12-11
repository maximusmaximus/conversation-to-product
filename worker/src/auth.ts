/**
 * auth.ts — Google Identity verification, invite-only approval queue lookup,
 * signed HMAC-SHA256 session JWTs, and fail-closed role/ownership resolution.
 *
 * Sole Admin identity is enforced dynamically against Cloudflare secret `ADMIN_EMAIL`
 * using constant-time SHA-256 comparison (`timingSafeTokenMatch`).
 */

import { timingSafeTokenMatch } from "./sanitize";

export type ApprovalStatus = "pending" | "approved" | "rejected";
export type UserRole = "admin" | "user";

export interface SessionClaims {
  sub: string;
  email: string;
  name: string;
  avatar?: string;
  role: UserRole;
  exp: number;
}

export interface UserRecord {
  id: string;
  google_sub: string;
  email: string;
  display_name: string;
  avatar_url: string | null;
  role: UserRole;
  approval_status: ApprovalStatus;
  reviewed_by: string | null;
  reviewed_at: string | null;
  created_at: string;
  updated_at: string;
  last_login_at: string | null;
}

export interface AuthContext {
  authenticated: boolean;
  isAdmin: boolean;
  isApproved: boolean;
  userId: string;
  email: string;
  name: string;
  avatar?: string;
  role: UserRole;
  approvalStatus: ApprovalStatus;
  authMethod: "google_jwt" | "operator_token";
}

export function getOptionalSecret(env: Env, key: string): string | undefined {
  const val = (env as unknown as Record<string, unknown>)[key];
  return typeof val === "string" && val.trim().length > 0 ? val.trim() : undefined;
}

function b64urlEncode(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 1) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64urlDecode(str: string): Uint8Array {
  const padded = str.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((str.length + 3) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

export async function signSessionJwt(claims: SessionClaims, secret: string): Promise<string> {
  const enc = new TextEncoder();
  const header = b64urlEncode(enc.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const payload = b64urlEncode(enc.encode(JSON.stringify(claims)));
  const signingInput = `${header}.${payload}`;
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(signingInput)));
  return `${signingInput}.${b64urlEncode(sig)}`;
}

export async function verifySessionJwt(token: string, secret: string): Promise<SessionClaims | null> {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  try {
    const enc = new TextEncoder();
    const key = await crypto.subtle.importKey(
      "raw",
      enc.encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["verify"]
    );
    const valid = await crypto.subtle.verify(
      "HMAC",
      key,
      b64urlDecode(parts[2]),
      enc.encode(`${parts[0]}.${parts[1]}`)
    );
    if (!valid) return null;
    const claims = JSON.parse(new TextDecoder().decode(b64urlDecode(parts[1]))) as SessionClaims;
    if (!claims.exp || claims.exp < Math.floor(Date.now() / 1000)) return null;
    if (!claims.sub || !claims.email) return null;
    return claims;
  } catch {
    return null;
  }
}

export async function isSoleAdminEmail(email: string, env: Env): Promise<boolean> {
  const expected = getOptionalSecret(env, "ADMIN_EMAIL");
  if (!expected) return false;
  return timingSafeTokenMatch(email.trim().toLowerCase(), expected.toLowerCase());
}

export async function verifyGoogleIdToken(
  idToken: string,
  expectedClientId: string
): Promise<{ sub: string; email: string; name: string; picture?: string } | null> {
  const url = `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(idToken)}`;
  const resp = await fetch(url);
  if (!resp.ok) return null;
  const data = (await resp.json()) as Record<string, string>;
  if (data.aud !== expectedClientId) return null;
  if (data.email_verified !== "true") return null;
  if (!data.sub || !data.email) return null;
  return {
    sub: data.sub,
    email: data.email.trim().toLowerCase(),
    name: data.name || data.email.split("@")[0],
    picture: data.picture,
  };
}

/**
 * Create or update a Google-authenticated user in D1.
 * New non-admin users always start as `approval_status = 'pending'`.
 * Verified `ADMIN_EMAIL` is automatically promoted to `admin` + `approved`.
 */
export async function upsertGoogleUser(
  env: Env,
  googleUser: { sub: string; email: string; name: string; picture?: string }
): Promise<{ user: UserRecord; isNew: boolean }> {
  const now = new Date().toISOString();
  const adminMatch = await isSoleAdminEmail(googleUser.email, env);
  const role: UserRole = adminMatch ? "admin" : "user";

  const existing = await env.DB.prepare(
    `SELECT id, google_sub, email, display_name, avatar_url, role, approval_status,
            reviewed_by, reviewed_at, created_at, updated_at, last_login_at
     FROM users
     WHERE google_sub = ? OR LOWER(email) = LOWER(?)`
  )
    .bind(googleUser.sub, googleUser.email)
    .first<UserRecord>();

  if (existing) {
    const approvalStatus: ApprovalStatus = adminMatch ? "approved" : existing.approval_status;
    await env.DB.prepare(
      `UPDATE users
       SET google_sub = ?, email = ?, display_name = ?, avatar_url = ?, role = ?,
           approval_status = ?, last_login_at = ?, updated_at = ?
       WHERE id = ?`
    )
      .bind(
        googleUser.sub,
        googleUser.email,
        googleUser.name.slice(0, 120),
        googleUser.picture ?? null,
        role,
        approvalStatus,
        now,
        now,
        existing.id
      )
      .run();

    return {
      isNew: false,
      user: {
        ...existing,
        google_sub: googleUser.sub,
        email: googleUser.email,
        display_name: googleUser.name.slice(0, 120),
        avatar_url: googleUser.picture ?? null,
        role,
        approval_status: approvalStatus,
        last_login_at: now,
        updated_at: now,
      },
    };
  }

  const id = crypto.randomUUID();
  const approvalStatus: ApprovalStatus = adminMatch ? "approved" : "pending";
  await env.DB.prepare(
    `INSERT INTO users (
       id, google_sub, email, display_name, avatar_url, role, approval_status,
       reviewed_by, reviewed_at, created_at, updated_at, last_login_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      id,
      googleUser.sub,
      googleUser.email,
      googleUser.name.slice(0, 120),
      googleUser.picture ?? null,
      role,
      approvalStatus,
      adminMatch ? googleUser.email : null,
      adminMatch ? now : null,
      now,
      now,
      now
    )
    .run();

  return {
    isNew: true,
    user: {
      id,
      google_sub: googleUser.sub,
      email: googleUser.email,
      display_name: googleUser.name.slice(0, 120),
      avatar_url: googleUser.picture ?? null,
      role,
      approval_status: approvalStatus,
      reviewed_by: adminMatch ? googleUser.email : null,
      reviewed_at: adminMatch ? now : null,
      created_at: now,
      updated_at: now,
      last_login_at: now,
    },
  };
}

export async function resolveAuth(request: Request, env: Env): Promise<AuthContext | null> {
  const authHeader = request.headers.get("Authorization") ?? "";
  if (!authHeader.startsWith("Bearer ")) return null;
  const token = authHeader.slice(7).trim();
  if (!token) return null;

  // 1. Check signed Google session JWT and fetch live approval_status from D1
  const sessionSecret = getOptionalSecret(env, "SESSION_SECRET");
  if (sessionSecret) {
    const claims = await verifySessionJwt(token, sessionSecret);
    if (claims) {
      const admin = await isSoleAdminEmail(claims.email, env);
      const dbUser = await env.DB.prepare(
        `SELECT id, email, display_name, avatar_url, approval_status
         FROM users
         WHERE id = ? OR google_sub = ? OR LOWER(email) = LOWER(?)`
      )
        .bind(claims.sub, claims.sub, claims.email)
        .first<{
          id: string;
          email: string;
          display_name: string;
          avatar_url: string | null;
          approval_status: ApprovalStatus;
        }>();

      const approvalStatus: ApprovalStatus = admin
        ? "approved"
        : dbUser?.approval_status ?? "pending";

      return {
        authenticated: true,
        isAdmin: admin,
        isApproved: admin || approvalStatus === "approved",
        userId: dbUser?.id ?? claims.sub,
        email: dbUser?.email ?? claims.email,
        name: dbUser?.display_name ?? claims.name,
        avatar: dbUser?.avatar_url ?? claims.avatar,
        role: admin ? "admin" : "user",
        approvalStatus,
        authMethod: "google_jwt",
      };
    }
  }

  // 2. Check optional repo/operator bearer token for CI sync & automated agent MCP calls
  const operatorToken = getOptionalSecret(env, "OPERATOR_ADMIN_TOKEN");
  if (operatorToken && (await timingSafeTokenMatch(token, operatorToken))) {
    return {
      authenticated: true,
      isAdmin: true,
      isApproved: true,
      userId: "operator",
      email: "repo-operator",
      name: "Repo Operator",
      role: "admin",
      approvalStatus: "approved",
      authMethod: "operator_token",
    };
  }

  return null;
}

export function isProjectOwner(
  auth: AuthContext | null,
  ownerUserId: string | null | undefined,
  ownerEmail?: string | null
): boolean {
  if (!auth || !auth.authenticated) return false;
  if (auth.isAdmin) return true;
  if (ownerUserId && auth.userId === ownerUserId) return true;
  if (ownerEmail && auth.email && ownerEmail.toLowerCase() === auth.email.toLowerCase()) return true;
  return false;
}
