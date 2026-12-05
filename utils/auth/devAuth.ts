import { createHmac, randomBytes, timingSafeEqual } from "crypto";
import { env } from "../config";
import { db } from "../db";
import type { DevPermission } from "./permissions";

/**
 * Developer keys are `base64url(payload).base64url(hmac)`, where payload is
 * `{ u: username, e: expiresAtMs | 0, n: nonce, p: permissions }`.
 * Logging in stores the key against the Discord user ID; every check
 * re-validates the stored key (signature, revocation, expiry, username).
 */

const DAY_MS = 24 * 60 * 60 * 1000;

export interface KeyValidationResult {
  valid: boolean;
  error?: "invalid_signature" | "expired" | "wrong_user" | "revoked";
  username?: string;
  expiresAt?: number | null;
  daysRemaining?: number | null;
  permissions?: DevPermission[];
}

export interface KeyInfo {
  valid: boolean;
  username?: string;
  expiresAt?: number | null;
  neverExpires?: boolean;
  expired?: boolean;
  revoked?: boolean;
  error?: string;
  permissions?: DevPermission[];
}

interface ParsedKey {
  username: string;
  expiresAt: number | null;
  permissions: DevPermission[];
}

type ParseResult = { ok: true; key: ParsedKey } | { ok: false; error: string };

function normalizeUsername(username: string): string {
  return username.toLowerCase().replace(/^@/, "");
}

function sign(payload: string, secret: string): string {
  return createHmac("sha256", secret).update(payload).digest("base64url");
}

function signaturesMatch(provided: string, expected: string): boolean {
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Checks format and signature only. */
function parseKey(key: string): ParseResult {
  const secret = env.devAuthSecret;
  if (!secret) return { ok: false, error: "DEV_AUTH_SECRET is not set" };

  const parts = key.split(".");
  if (parts.length !== 2) return { ok: false, error: "Invalid key format" };
  const [encoded = "", providedSignature = ""] = parts;

  let payload: string;
  let parsed: { u?: unknown; e?: unknown; p?: unknown };
  try {
    payload = Buffer.from(encoded, "base64url").toString("utf-8");
    parsed = JSON.parse(payload);
  } catch {
    return { ok: false, error: "Invalid key encoding" };
  }

  if (!signaturesMatch(providedSignature, sign(payload, secret))) {
    return { ok: false, error: "Invalid signature" };
  }

  if (typeof parsed.u !== "string" || typeof parsed.e !== "number") {
    return { ok: false, error: "Invalid key encoding" };
  }

  return {
    ok: true,
    key: {
      username: parsed.u,
      expiresAt: parsed.e === 0 ? null : parsed.e,
      permissions: Array.isArray(parsed.p) ? (parsed.p as DevPermission[]) : [],
    },
  };
}

export function isKeyRevoked(key: string): boolean {
  return db().query("SELECT 1 FROM revoked_keys WHERE key = ?").get(key) !== null;
}

export function revokeKey(key: string): boolean {
  const database = db();
  const revoke = database.transaction(() => {
    const result = database
      .query("INSERT OR IGNORE INTO revoked_keys (key, revoked_at) VALUES (?, ?)")
      .run(key, Date.now());
    database.query("DELETE FROM dev_sessions WHERE key = ?").run(key);
    database.query("DELETE FROM dash_sessions WHERE key = ?").run(key);
    return result.changes > 0;
  });
  return revoke();
}

export function revokeUserSessions(username: string): number {
  const target = normalizeUsername(username);
  let count = 0;
  for (const session of listSessions()) {
    const parsed = parseKey(session.key);
    if (parsed.ok && normalizeUsername(parsed.key.username) === target) {
      revokeKey(session.key);
      count++;
    }
  }
  return count;
}

export function generateDevKey(
  username: string,
  expirationDays?: number,
  permissions?: DevPermission[],
): string {
  const secret = env.devAuthSecret;
  if (!secret) throw new Error("DEV_AUTH_SECRET is not set");

  const payload = JSON.stringify({
    u: username,
    e: expirationDays !== undefined ? Date.now() + expirationDays * DAY_MS : 0,
    n: randomBytes(8).toString("base64url"),
    p: permissions || [],
  });

  return `${Buffer.from(payload).toString("base64url")}.${sign(payload, secret)}`;
}

/** Key status without a username check (CLI, dashboard). */
export function getKeyInfo(key: string): KeyInfo {
  const parsed = parseKey(key);
  if (!parsed.ok) return { valid: false, error: parsed.error };

  const { username, expiresAt, permissions } = parsed.key;

  if (isKeyRevoked(key)) {
    return {
      valid: false,
      revoked: true,
      username,
      expiresAt,
      permissions,
      error: "Key has been revoked",
    };
  }

  const expired = expiresAt !== null && Date.now() > expiresAt;
  return {
    valid: !expired,
    username,
    expiresAt,
    neverExpires: expiresAt === null,
    expired,
    revoked: false,
    permissions,
  };
}

/** Full validation for a Discord user logging in with a key. */
export function validateDevKey(key: string, discordUsername: string): KeyValidationResult {
  const parsed = parseKey(key);
  if (!parsed.ok) return { valid: false, error: "invalid_signature" };

  const { username, expiresAt, permissions } = parsed.key;

  if (isKeyRevoked(key)) return { valid: false, error: "revoked", username, permissions };

  if (normalizeUsername(username) !== normalizeUsername(discordUsername)) {
    return { valid: false, error: "wrong_user", username, permissions };
  }

  if (expiresAt !== null && Date.now() > expiresAt) {
    return { valid: false, error: "expired", permissions };
  }

  return {
    valid: true,
    username,
    expiresAt,
    daysRemaining: expiresAt === null ? null : Math.ceil((expiresAt - Date.now()) / DAY_MS),
    permissions,
  };
}

// ── sessions ────────────────────────────────────────────

export interface DevSession {
  userId: string;
  key: string;
  loginTime: number;
}

export function listSessions(): DevSession[] {
  return db()
    .query<{ user_id: string; key: string; login_time: number }, []>(
      "SELECT user_id, key, login_time FROM dev_sessions",
    )
    .all()
    .map((row) => ({ userId: row.user_id, key: row.key, loginTime: row.login_time }));
}

export function saveSession(discordUserId: string, key: string): void {
  db()
    .query("INSERT OR REPLACE INTO dev_sessions (user_id, key, login_time) VALUES (?, ?, ?)")
    .run(discordUserId, key, Date.now());
}

export function getSession(discordUserId: string): DevSession | null {
  const row = db()
    .query<{ key: string; login_time: number }, [string]>(
      "SELECT key, login_time FROM dev_sessions WHERE user_id = ?",
    )
    .get(discordUserId);
  return row ? { userId: discordUserId, key: row.key, loginTime: row.login_time } : null;
}

export function clearSession(discordUserId: string): void {
  db().query("DELETE FROM dev_sessions WHERE user_id = ?").run(discordUserId);
}

export function checkDevAuth(
  discordUserId: string,
  discordUsername: string,
): KeyValidationResult & { loggedIn: boolean } {
  const session = getSession(discordUserId);
  if (!session) return { valid: false, loggedIn: false };

  const result = validateDevKey(session.key, discordUsername);
  if (!result.valid) clearSession(discordUserId);

  return { ...result, loggedIn: result.valid };
}
