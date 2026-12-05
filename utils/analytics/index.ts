import { createHash, randomUUID } from "crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import path from "path";
import { DATA_DIR } from "../config";
import { db, toDateString } from "../db";
import { logger } from "../logger";
import type {
  AIAnalytics,
  AnalyticsCategory,
  AnalyticsConfig,
  CommandAnalytics,
  EventAnalytics,
  IndexMetadata,
  MessageAnalytics,
  ToolUsageAnalytics,
} from "./types";

const DAY_MS = 24 * 60 * 60 * 1000;
const CONFIG_PATH = path.join(DATA_DIR, "analytics", "config.json");

const DEFAULT_CONFIG: AnalyticsConfig = {
  enabled: true,
  retentionDays: { commands: 90, events: 60, messages: 90, ai: 90 },
  pruneOnStartup: true,
  pruneInterval: "daily",
  anonymizeUserData: false,
};

let cachedConfig: AnalyticsConfig | null = null;

/** Hand-editable settings in data/analytics/config.json (created with defaults). */
export function analyticsConfig(): AnalyticsConfig {
  if (cachedConfig) return cachedConfig;

  let config = DEFAULT_CONFIG;
  try {
    if (existsSync(CONFIG_PATH)) {
      const parsed = JSON.parse(readFileSync(CONFIG_PATH, "utf-8")) as Partial<AnalyticsConfig>;
      config = {
        ...DEFAULT_CONFIG,
        ...parsed,
        retentionDays: { ...DEFAULT_CONFIG.retentionDays, ...parsed.retentionDays },
      };
    } else {
      mkdirSync(path.dirname(CONFIG_PATH), { recursive: true });
      writeFileSync(CONFIG_PATH, JSON.stringify(DEFAULT_CONFIG, null, 2));
    }
  } catch (error) {
    logger.error(`Failed to load analytics config, using defaults: ${error}`);
  }

  cachedConfig = config;
  return config;
}

// ── tracking ────────────────────────────────────────────

function anonymize(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 16);
}

/** Never throws: analytics must not break the bot. */
function record<T extends { id: string; timestamp: number }>(
  category: AnalyticsCategory,
  type: string,
  row: Omit<T, "id" | "timestamp">,
) {
  try {
    const config = analyticsConfig();
    if (!config.enabled) return;

    const full = { id: randomUUID(), timestamp: Date.now(), ...row } as T & {
      userId?: string;
      username?: string;
    };
    if (config.anonymizeUserData) {
      if (full.userId) full.userId = anonymize(full.userId);
      if (full.username) full.username = "anonymous";
    }

    db()
      .query(
        "INSERT INTO analytics (id, category, type, timestamp, date, data) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(
        full.id,
        category,
        type,
        full.timestamp,
        toDateString(full.timestamp),
        JSON.stringify(full),
      );
  } catch (error) {
    logger.error(`Failed to record ${category} analytics: ${error}`);
  }
}

export const analytics = {
  trackCommand(data: Omit<CommandAnalytics, "id" | "timestamp">) {
    record<CommandAnalytics>("commands", data.commandName, data);
  },
  trackEvent(data: Omit<EventAnalytics, "id" | "timestamp">) {
    record<EventAnalytics>("events", data.eventName, data);
  },
  trackMessage(data: Omit<MessageAnalytics, "id" | "timestamp">) {
    record<MessageAnalytics>("messages", data.isDM ? "dm" : "guild", data);
  },
  trackAI(data: Omit<AIAnalytics, "id" | "timestamp">) {
    record<AIAnalytics>("ai", data.modelUsed, data);
  },

  /** Deletes records older than each category's retention period. */
  prune() {
    const { retentionDays } = analyticsConfig();
    const remove = db().query("DELETE FROM analytics WHERE category = ? AND timestamp < ?");
    for (const [category, days] of Object.entries(retentionDays)) {
      const { changes } = remove.run(category, Date.now() - days * DAY_MS);
      if (changes > 0) logger.debug(`[Analytics] Pruned ${changes} old ${category} records`);
    }
  },
};

// ── queries ─────────────────────────────────────────────
// Dates are UTC `YYYY-MM-DD` strings, both ends inclusive.

export function today(): string {
  return toDateString(Date.now());
}

export function daysAgo(days: number): string {
  return toDateString(Date.now() - days * DAY_MS);
}

const rate = (part: number, total: number) => (total > 0 ? part / total : 0);

export function getStats(): Record<AnalyticsCategory, IndexMetadata | null> {
  const summary = db().query<
    { total: number; start: string | null; end: string | null; last: number | null },
    [string]
  >(
    "SELECT COUNT(*) AS total, MIN(date) AS start, MAX(date) AS end, MAX(timestamp) AS last FROM analytics WHERE category = ?",
  );
  const byType = db().query<{ type: string; count: number }, [string]>(
    "SELECT type, COUNT(*) AS count FROM analytics WHERE category = ? GROUP BY type",
  );

  const stats = (category: AnalyticsCategory): IndexMetadata | null => {
    const row = summary.get(category);
    if (!row || row.total === 0 || !row.start || !row.end) return null;
    return {
      totalRecords: row.total,
      dateRange: { start: row.start, end: row.end },
      lastUpdated: row.last ?? 0,
      categories: Object.fromEntries(byType.all(category).map((r) => [r.type, r.count])),
    };
  };

  return {
    commands: stats("commands"),
    events: stats("events"),
    messages: stats("messages"),
    ai: stats("ai"),
  };
}

/** Earliest date with any analytics, or null if there is none. */
export function earliestDate(): string | null {
  return (
    db().query<{ start: string | null }, []>("SELECT MIN(date) AS start FROM analytics").get()
      ?.start ?? null
  );
}

export function getCommandStats(startDate: string, endDate: string) {
  const rows = db()
    .query<
      { type: string; count: number; successes: number; timeSum: number | null; timed: number },
      [string, string]
    >(
      `SELECT type, COUNT(*) AS count,
              SUM(json_extract(data, '$.success') = 1) AS successes,
              SUM(json_extract(data, '$.executionTime')) AS timeSum,
              COUNT(json_extract(data, '$.executionTime')) AS timed
       FROM analytics WHERE category = 'commands' AND date BETWEEN ? AND ?
       GROUP BY type`,
    )
    .all(startDate, endDate);

  let totalCommands = 0;
  let successCount = 0;
  let timeSum = 0;
  let timed = 0;
  const byCommand: Record<string, { count: number; successRate: number }> = {};

  for (const row of rows) {
    totalCommands += row.count;
    successCount += row.successes;
    timeSum += row.timeSum ?? 0;
    timed += row.timed;
    byCommand[row.type] = { count: row.count, successRate: rate(row.successes, row.count) };
  }

  return {
    totalCommands,
    successRate: rate(successCount, totalCommands),
    byCommand,
    avgExecutionTime: timed > 0 ? timeSum / timed : 0,
  };
}

export function getMessageStats(startDate: string, endDate: string) {
  const rows = db()
    .query<
      {
        reason: string;
        count: number;
        processed: number;
        responses: number;
        timeSum: number | null;
        timed: number;
      },
      [string, string]
    >(
      `SELECT json_extract(data, '$.processReason') AS reason, COUNT(*) AS count,
              SUM(json_extract(data, '$.processed') = 1) AS processed,
              SUM(json_extract(data, '$.responseGenerated') = 1) AS responses,
              SUM(json_extract(data, '$.responseTime')) AS timeSum,
              COUNT(json_extract(data, '$.responseTime')) AS timed
       FROM analytics WHERE category = 'messages' AND date BETWEEN ? AND ?
       GROUP BY reason`,
    )
    .all(startDate, endDate);

  let totalMessages = 0;
  let processed = 0;
  let responseGenerated = 0;
  let timeSum = 0;
  let timed = 0;
  const byReason: Record<string, number> = {};

  for (const row of rows) {
    totalMessages += row.count;
    processed += row.processed;
    responseGenerated += row.responses;
    timeSum += row.timeSum ?? 0;
    timed += row.timed;
    byReason[row.reason] = row.count;
  }

  return {
    totalMessages,
    processed,
    responseGenerated,
    byReason,
    avgResponseTime: timed > 0 ? timeSum / timed : 0,
  };
}

export function getAIStats(startDate: string, endDate: string) {
  const records = db()
    .query<{ data: string }, [string, string]>(
      "SELECT data FROM analytics WHERE category = 'ai' AND date BETWEEN ? AND ?",
    )
    .all(startDate, endDate)
    .map((row) => JSON.parse(row.data) as AIAnalytics);

  const toolUsage = new Map<string, ToolUsageAnalytics>();
  const byModel: Record<string, number> = {};
  let successCount = 0;
  let generationTime = 0;
  let totalTokens = 0;

  for (const ai of records) {
    if (ai.success) successCount++;
    generationTime += ai.generationTime;
    totalTokens += ai.totalTokens ?? 0;
    byModel[ai.modelUsed] = (byModel[ai.modelUsed] ?? 0) + 1;

    // Older records only list which tools ran, so fall back to the generation's outcome.
    const calls =
      ai.toolCalls ?? ai.toolsUsed.map((toolName) => ({ toolName, success: ai.success }));
    for (const call of calls) {
      const usage = toolUsage.get(call.toolName) ?? {
        toolName: call.toolName,
        callCount: 0,
        successCount: 0,
        errorCount: 0,
        lastUsed: 0,
      };
      usage.callCount++;
      if (call.success) usage.successCount++;
      else usage.errorCount++;
      usage.lastUsed = Math.max(usage.lastUsed, ai.timestamp);
      toolUsage.set(call.toolName, usage);
    }
  }

  return {
    totalGenerations: records.length,
    successRate: rate(successCount, records.length),
    avgGenerationTime: records.length > 0 ? generationTime / records.length : 0,
    toolUsage: [...toolUsage.values()],
    totalTokens,
    byModel,
  };
}

export function getEventStats(startDate: string, endDate: string) {
  const rows = db()
    .query<{ type: string; count: number }, [string, string]>(
      `SELECT type, COUNT(*) AS count FROM analytics
       WHERE category = 'events' AND date BETWEEN ? AND ? GROUP BY type`,
    )
    .all(startDate, endDate);

  return {
    totalEvents: rows.reduce((sum, row) => sum + row.count, 0),
    byEvent: Object.fromEntries(rows.map((row) => [row.type, row.count])),
  };
}

export function getTopUsers(startDate: string, endDate: string, limit = 10) {
  return db()
    .query<
      { userId: string; messageCount: number; commandCount: number },
      [string, string, number]
    >(
      `SELECT json_extract(data, '$.userId') AS userId,
              SUM(category = 'messages') AS messageCount,
              SUM(category = 'commands') AS commandCount
       FROM analytics
       WHERE category IN ('messages', 'commands') AND date BETWEEN ? AND ? AND userId IS NOT NULL
       GROUP BY userId
       ORDER BY messageCount + commandCount DESC
       LIMIT ?`,
    )
    .all(startDate, endDate, limit);
}
