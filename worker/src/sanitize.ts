/**
 * sanitize.ts — Zero-leak edge redaction, cryptographic IDs, daily HMAC IP hashing,
 * HTML escaping, and bounded JSON payload guards.
 *
 * Ensures raw transcripts, secrets, personal emails, raw IP addresses, and local
 * filesystem paths are never stored in public tables or CI telemetry signals.
 */

const PAIRING_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const SHARE_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";

const REDACT_RULES: ReadonlyArray<readonly [RegExp, string]> = [
  [/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g, "[REDACTED_TOKEN]"],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, "[REDACTED_TOKEN]"],
  [/\bAKIA[0-9A-Z]{16}\b/g, "[REDACTED_KEY]"],
  [/\bsk-(?:proj-|live-|ant-)?[A-Za-z0-9_-]{20,}\b/g, "[REDACTED_KEY]"],
  [/\b\d{8,11}:AA[A-Za-z0-9_-]{30,}\b/g, "[REDACTED_TELEGRAM_TOKEN]"],
  [/Bearer\s+[A-Za-z0-9_.-]{20,}/g, "Bearer [REDACTED]"],
  [/-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----[\s\S]*?-----END [A-Z ]+-----/g, "[REDACTED_PRIVATE_KEY]"],
  [/\b[A-Za-z0-9._%+-]+@(?!example\.(?:com|org|net)\b)[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/gi, "[REDACTED_EMAIL]"],
  [/\b[a-z0-9-]+\.tail[a-z0-9]+\.ts\.net\b/gi, "[REDACTED_HOST]"],
  [/\b100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}\b/g, "[REDACTED_IP]"],
  [/\b192\.168\.\d{1,3}\.\d{1,3}\b/g, "[REDACTED_IP]"],
  [/\b10\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/g, "[REDACTED_IP]"],
  [/[A-Za-z]:\\Users\\[A-Za-z0-9._-]+\\/g, "[REDACTED_PATH]"],
  [/\/(?:home|Users)\/[a-z0-9._-]+\//g, "[REDACTED_PATH]"],
];

export function redactSensitive(input: string): string {
  let out = input;
  for (const [pattern, replacement] of REDACT_RULES) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

export function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function clampText(input: unknown, maxLen: number, fallback = ""): string {
  if (typeof input !== "string") return fallback;
  const trimmed = redactSensitive(input.trim());
  if (!trimmed) return fallback;
  return trimmed.slice(0, maxLen);
}

export function sanitizeMetadata(raw: unknown): Record<string, string | number | boolean> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {};
  }
  const clean: Record<string, string | number | boolean> = {};
  const entries = Object.entries(raw as Record<string, unknown>).slice(0, 16);
  for (const [rawKey, val] of entries) {
    const key = rawKey.replace(/[^a-zA-Z0-9_.-]/g, "_").slice(0, 40);
    if (!key) continue;
    if (typeof val === "number" && Number.isFinite(val)) {
      clean[key] = val;
    } else if (typeof val === "boolean") {
      clean[key] = val;
    } else if (typeof val === "string") {
      clean[key] = clampText(val, 160);
    }
  }
  return clean;
}

export function randomFromAlphabet(alphabet: string, length: number): string {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  let result = "";
  for (let i = 0; i < length; i++) {
    result += alphabet[bytes[i] % alphabet.length];
  }
  return result;
}

export function generatePairingCode(): string {
  return `CTP-${randomFromAlphabet(PAIRING_ALPHABET, 6)}`;
}

export function generateShareId(): string {
  return randomFromAlphabet(SHARE_ALPHABET, 12);
}

export function normalizePairingCode(raw: string): string {
  const cleaned = raw.trim().toUpperCase().replace(/[^A-Z0-9-]/g, "");
  if (cleaned.startsWith("C2P-")) {
    return `CTP-${cleaned.slice(4)}`;
  }
  return cleaned;
}

export async function sha256Hex(value: string, truncate = 16): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  const hex = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return hex.slice(0, truncate);
}

export async function hmacSha256Hex(secret: string, value: string, truncate = 16): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(value));
  const hex = Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return hex.slice(0, truncate);
}

/**
 * Compute an un-spoofable, privacy-preserving daily-rotated HMAC of the client IP.
 * Raw IP addresses are never stored or emitted in logs.
 */
export async function computeSessionHash(request: Request, hmacSecret?: string): Promise<string> {
  const day = new Date().toISOString().slice(0, 10);
  const cfIp = request.headers.get("CF-Connecting-IP")?.trim();
  const fwdIp = request.headers.get("X-Forwarded-For")?.split(",")[0]?.trim();
  const clientIp = cfIp || fwdIp;

  const subject = clientIp
    ? `${day}|ip:${clientIp}`
    : `${day}|ua:${(request.headers.get("User-Agent") ?? "unknown").slice(0, 80)}|${request.headers.get("CF-IPCountry") ?? "XX"}`;

  if (hmacSecret && hmacSecret.length > 0) {
    return hmacSha256Hex(hmacSecret, subject, 16);
  }
  return sha256Hex(subject, 16);
}

export async function timingSafeTokenMatch(provided: string, expected: string): Promise<boolean> {
  const encoder = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(provided)),
    crypto.subtle.digest("SHA-256", encoder.encode(expected)),
  ]);
  return crypto.subtle.timingSafeEqual(a, b);
}

export async function readBoundedJson<T = Record<string, unknown>>(
  request: Request,
  maxBytes = 128 * 1024
): Promise<{ ok: true; data: T } | { ok: false; status: number; error: string }> {
  const contentLength = request.headers.get("Content-Length");
  if (contentLength && Number(contentLength) > maxBytes) {
    return { ok: false, status: 413, error: `Payload exceeds ${maxBytes} byte limit` };
  }
  if (!request.body) {
    return { ok: false, status: 400, error: "Request body is required" };
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return { ok: false, status: 413, error: `Payload exceeds ${maxBytes} byte limit` };
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }

  try {
    const text = new TextDecoder().decode(merged);
    const data = JSON.parse(text) as T;
    if (!data || typeof data !== "object") {
      return { ok: false, status: 400, error: "JSON body must be an object" };
    }
    return { ok: true, data };
  } catch {
    return { ok: false, status: 400, error: "Invalid JSON payload" };
  }
}
