import { randomBytes } from "crypto";
import { db } from "../db";
import { getKeyInfo } from "./devAuth";
import type { DevPermission } from "./permissions";

export const DASHBOARD_SESSION_TTL_SECONDS = 24 * 60 * 60;

export interface DashboardSession {
  id: string;
  key: string;
  username: string;
  permissions: DevPermission[];
}

export function createDashboardSession(
  key: string,
  username: string,
  permissions: DevPermission[],
): DashboardSession {
  const id = randomBytes(32).toString("hex");
  db()
    .query(
      "INSERT INTO dash_sessions (id, key, username, permissions, expires_at) VALUES (?, ?, ?, ?, ?)",
    )
    .run(
      id,
      key,
      username,
      JSON.stringify(permissions),
      Date.now() + DASHBOARD_SESSION_TTL_SECONDS * 1000,
    );
  return { id, key, username, permissions };
}

/** Returns the session if it exists, hasn't expired, and its key is still valid. */
export function getDashboardSession(id: string): DashboardSession | null {
  const row = db()
    .query<{ key: string; username: string; permissions: string; expires_at: number }, [string]>(
      "SELECT key, username, permissions, expires_at FROM dash_sessions WHERE id = ?",
    )
    .get(id);
  if (!row) return null;

  if (row.expires_at <= Date.now() || !getKeyInfo(row.key).valid) {
    deleteDashboardSession(id);
    return null;
  }

  return {
    id,
    key: row.key,
    username: row.username,
    permissions: JSON.parse(row.permissions) as DevPermission[],
  };
}

export function deleteDashboardSession(id: string): void {
  db().query("DELETE FROM dash_sessions WHERE id = ?").run(id);
}

export function pruneDashboardSessions(): void {
  db().query("DELETE FROM dash_sessions WHERE expires_at <= ?").run(Date.now());
}
