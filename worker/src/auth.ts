/**
 * auth.ts — Google Identity verification, signed HMAC-SHA256 Admin JWTs, and fail-closed session guards.
 *
 * Sole Admin identity is enforced dynamically against the Cloudflare Worker secret `ADMIN_EMAIL`
 * using constant-time SHA-256 comparison (`timingSafeTokenMatch`). Zero secrets live in source code.
 */

import { timingSafeTokenMatch } from "./sanitize";

export interface SessionClaims {
  sub: string;
  email: string;
  name: string;
  avatar?: string;
  role: "admin" | "user";
  exp: number;
}

export interface AuthContext {
  authenticated: boolean;
  isAdmin: boolean;
  email: string;
  name: string;
  avatar?: string;
  role: "admin" | "user";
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

export async function resolveAuth(request: Request, env: Env): Promise<AuthContext | null> {
  const authHeader = request.headers.get("Authorization") ?? "";
  if (!authHeader.startsWith("Bearer ")) return null;
  const token = authHeader.slice(7).trim();
  if (!token) return null;

  // 1. Check signed Google session JWT
  const sessionSecret = getOptionalSecret(env, "SESSION_SECRET");
  if (sessionSecret) {
    const claims = await verifySessionJwt(token, sessionSecret);
    if (claims) {
      const admin = await isSoleAdminEmail(claims.email, env);
      return {
        authenticated: true,
        isAdmin: admin,
        email: claims.email,
        name: claims.name,
        avatar: claims.avatar,
        role: admin ? "admin" : "user",
        authMethod: "google_jwt",
      };
    }
  }

  // 2. Check optional repo/operator bearer token for CLI/GitHub Actions visibility sync
  const operatorToken = getOptionalSecret(env, "OPERATOR_ADMIN_TOKEN");
  if (operatorToken && (await timingSafeTokenMatch(token, operatorToken))) {
    return {
      authenticated: true,
      isAdmin: true,
      email: "repo-operator",
      name: "Repo Operator",
      role: "admin",
      authMethod: "operator_token",
    };
  }

  return null;
}
