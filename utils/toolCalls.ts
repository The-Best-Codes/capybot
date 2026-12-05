import { db } from "./db";

/** A tool call CapyBot made while answering a message (kept for 30 days). */
export interface ToolCall {
  toolCallId: string;
  toolName: string;
  input: Record<string, unknown>;
  output?: unknown;
  isError?: boolean;
  error?: unknown;
  stepNumber: number;
  timestamp: number;
}

const RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

export const toolCallStore = {
  save(messageId: string, toolCalls: ToolCall[]) {
    const database = db();
    const insert = database.query(
      "INSERT OR REPLACE INTO tool_calls (message_id, tool_call_id, data, timestamp) VALUES (?, ?, ?, ?)",
    );
    database.transaction(() => {
      for (const call of toolCalls) {
        insert.run(messageId, call.toolCallId, JSON.stringify(call), call.timestamp);
      }
    })();
  },

  get(messageId: string): ToolCall[] {
    return this.getMany([messageId]).get(messageId) ?? [];
  },

  /** Tool calls for several messages in one query. */
  getMany(messageIds: string[]): Map<string, ToolCall[]> {
    const result = new Map<string, ToolCall[]>();
    if (messageIds.length === 0) return result;

    const rows = db()
      .query<{ message_id: string; data: string }, string[]>(
        `SELECT message_id, data FROM tool_calls
         WHERE message_id IN (${messageIds.map(() => "?").join(", ")})
         ORDER BY timestamp, rowid`,
      )
      .all(...messageIds);

    for (const row of rows) {
      const calls = result.get(row.message_id) ?? [];
      calls.push(JSON.parse(row.data) as ToolCall);
      result.set(row.message_id, calls);
    }
    return result;
  },

  prune() {
    db()
      .query("DELETE FROM tool_calls WHERE timestamp < ?")
      .run(Date.now() - RETENTION_MS);
  },
};
