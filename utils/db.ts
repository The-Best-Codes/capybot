import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "fs";
import path from "path";
import { DATA_DIR } from "./config";
import { logger } from "./logger";

/**
 * One SQLite file holds everything CapyBot persists: developer sessions,
 * revoked keys, dashboard sessions, tool call logs and analytics.
 * WAL mode lets the bot and the dashboard (separate processes) share it.
 */

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS dev_sessions (
  user_id TEXT PRIMARY KEY,
  key TEXT NOT NULL,
  login_time INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS revoked_keys (
  key TEXT PRIMARY KEY,
  revoked_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS dash_sessions (
  id TEXT PRIMARY KEY,
  key TEXT NOT NULL,
  username TEXT NOT NULL,
  permissions TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS tool_calls (
  message_id TEXT NOT NULL,
  tool_call_id TEXT NOT NULL,
  data TEXT NOT NULL,
  timestamp INTEGER NOT NULL,
  PRIMARY KEY (message_id, tool_call_id)
);
CREATE INDEX IF NOT EXISTS tool_calls_timestamp ON tool_calls (timestamp);

CREATE TABLE IF NOT EXISTS analytics (
  id TEXT PRIMARY KEY,
  category TEXT NOT NULL,
  type TEXT NOT NULL,
  timestamp INTEGER NOT NULL,
  date TEXT NOT NULL,
  data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS analytics_category_timestamp ON analytics (category, timestamp);
`;

let instance: Database | null = null;

export function db(): Database {
  if (instance) return instance;

  mkdirSync(DATA_DIR, { recursive: true });
  const database = new Database(path.join(DATA_DIR, "capybot.db"), { create: true, strict: true });
  database.exec("PRAGMA journal_mode = WAL;");
  // Safe with WAL (no corruption on crash) and avoids an fsync per analytics insert.
  database.exec("PRAGMA synchronous = NORMAL;");
  database.exec("PRAGMA busy_timeout = 5000;");
  database.exec(SCHEMA);

  instance = database;
  importLegacyJson(database);
  return database;
}

export function toDateString(timestamp: number): string {
  return new Date(timestamp).toISOString().slice(0, 10);
}

// ── one-time import of the old JSON files ───────────────

function readJson<T>(filePath: string): T | null {
  try {
    return JSON.parse(readFileSync(filePath, "utf-8")) as T;
  } catch {
    return null;
  }
}

const LEGACY_ANALYTICS_TYPE: Record<string, (r: Record<string, unknown>) => string> = {
  commands: (r) => String(r.commandName ?? "unknown"),
  events: (r) => String(r.eventName ?? "unknown"),
  messages: (r) => (r.isDM ? "dm" : "guild"),
  ai: (r) => String(r.modelUsed ?? "unknown"),
};

// Reasons for which the old code went on to generate a response.
const LEGACY_PROCESSED_REASONS = new Set([
  "explicit_ping",
  "keyword_trigger",
  "random_overhear",
  "direct_followup",
  "quick_reaction_from_other",
]);

function importLegacyJson(database: Database) {
  const run = database.transaction(() => {
    const done = database.query("SELECT value FROM meta WHERE key = 'legacy_import'").get();
    if (done) return null;

    const counts = { sessions: 0, revoked: 0, toolCalls: 0, analytics: 0 };

    const sessions = readJson<Record<string, { key: string; loginTime: number }>>(
      path.join(DATA_DIR, "dev_sessions.json"),
    );
    const insertSession = database.query(
      "INSERT OR IGNORE INTO dev_sessions (user_id, key, login_time) VALUES (?, ?, ?)",
    );
    for (const [userId, session] of Object.entries(sessions ?? {})) {
      if (session?.key) {
        insertSession.run(userId, session.key, session.loginTime ?? Date.now());
        counts.sessions++;
      }
    }

    const revoked = readJson<{ keys: string[] }>(path.join(DATA_DIR, "dev_revoked_keys.json"));
    const insertRevoked = database.query(
      "INSERT OR IGNORE INTO revoked_keys (key, revoked_at) VALUES (?, ?)",
    );
    for (const key of revoked?.keys ?? []) {
      insertRevoked.run(key, Date.now());
      counts.revoked++;
    }

    const toolCallsDir = path.join(DATA_DIR, "tool_calls");
    if (existsSync(toolCallsDir)) {
      const insertToolCall = database.query(
        "INSERT OR IGNORE INTO tool_calls (message_id, tool_call_id, data, timestamp) VALUES (?, ?, ?, ?)",
      );
      for (const file of readdirSync(toolCallsDir)) {
        if (!file.endsWith(".json")) continue;
        const record = readJson<{ messageId?: string; toolCalls?: Record<string, unknown>[] }>(
          path.join(toolCallsDir, file),
        );
        const messageId = record?.messageId ?? file.slice(0, -".json".length);
        for (const [i, call] of (record?.toolCalls ?? []).entries()) {
          insertToolCall.run(
            messageId,
            String(call.toolCallId ?? `legacy-${i}`),
            JSON.stringify(call),
            Number(call.timestamp ?? Date.now()),
          );
          counts.toolCalls++;
        }
      }
    }

    const insertAnalytics = database.query(
      "INSERT OR IGNORE INTO analytics (id, category, type, timestamp, date, data) VALUES (?, ?, ?, ?, ?, ?)",
    );
    for (const [category, getType] of Object.entries(LEGACY_ANALYTICS_TYPE)) {
      const byDateDir = path.join(DATA_DIR, "analytics", category, "by-date");
      if (!existsSync(byDateDir)) continue;
      for (const file of readdirSync(byDateDir)) {
        if (!file.endsWith(".json")) continue;
        const records = readJson<Record<string, unknown>[]>(path.join(byDateDir, file));
        if (!Array.isArray(records)) continue;
        for (const record of records) {
          if (typeof record?.id !== "string" || typeof record.timestamp !== "number") continue;
          if (category === "messages" && record.processed === undefined) {
            record.processed =
              LEGACY_PROCESSED_REASONS.has(String(record.processReason)) ||
              record.responseGenerated === true;
          }
          insertAnalytics.run(
            record.id,
            category,
            getType(record),
            record.timestamp,
            toDateString(record.timestamp),
            JSON.stringify(record),
          );
          counts.analytics++;
        }
      }
    }

    database
      .query("INSERT INTO meta (key, value) VALUES ('legacy_import', ?)")
      .run(new Date().toISOString());
    return counts;
  });

  try {
    const counts = run.immediate();
    if (counts && Object.values(counts).some((n) => n > 0)) {
      logger.success(
        `Imported legacy JSON data into SQLite: ${counts.sessions} dev sessions, ${counts.revoked} revoked keys, ${counts.toolCalls} tool calls, ${counts.analytics} analytics records. The old files in data/ were left untouched and can be deleted.`,
      );
    }
  } catch (error) {
    logger.error("Failed to import legacy JSON data into SQLite.");
    logger.verbose(error);
  }
}
