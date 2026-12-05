import { tool } from "ai";
import { z } from "zod";
import {
  errorMessage,
  getViewableChannel,
  getViewableTextChannels,
  isTextBasedChannel,
  mapLimit,
  type ServerScope,
  type TextBasedGuildChannel,
} from "./access";
import { clampLimit, fuzzySearch } from "./fuzzy";
import { serializeMessage, type SerializedMessage } from "./types";

const MAX_MESSAGES_PER_CHANNEL = 100;
const FETCH_CONCURRENCY = 5;

async function fetchRecent(
  channel: TextBasedGuildChannel,
  limit: number,
): Promise<SerializedMessage[]> {
  const messages = await channel.messages
    .fetch({ limit: Math.min(limit, MAX_MESSAGES_PER_CHANNEL) })
    .catch(() => null);
  return [...(messages?.values() ?? [])].map((m) => serializeMessage(m, channel.name));
}

export const createSearchServerMessagesTool = (scope: ServerScope) =>
  tool({
    description:
      "Search recent server messages by content or author. Optionally limit the search to a specific channel ID.",
    inputSchema: z.object({
      query: z
        .string()
        .optional()
        .describe(
          "Plain text fuzzy search query. If omitted, returns recent messages instead of searching.",
        ),
      channelId: z
        .string()
        .optional()
        .describe("Optional channel ID to limit the search to a single channel."),
      limit: z
        .number()
        .min(1)
        .max(100)
        .optional()
        .describe("Number of results to return (1-100, default 10)"),
    }),
    execute: async ({ query, channelId, limit }) => {
      try {
        const max = clampLimit(limit, 10);
        let messages: SerializedMessage[];

        if (channelId) {
          const channel = await getViewableChannel(scope, channelId);
          if (!channel || !isTextBasedChannel(channel)) {
            return { success: true, count: 0, totalSearched: 0, truncated: false, results: [] };
          }
          messages = await fetchRecent(channel, max * 5);
        } else {
          const channels = await getViewableTextChannels(scope);
          const perChannel = Math.ceil((max * 3) / channels.length) || 20;
          messages = (
            await mapLimit(channels, FETCH_CONCURRENCY, (channel) =>
              fetchRecent(channel, perChannel),
            )
          ).flat();
        }

        const results = query?.trim()
          ? fuzzySearch(
              messages,
              ["content", "authorUsername", "authorDisplayName"],
              query,
              max,
            ).map((r) => ({ ...r.item, relevanceScore: r.score }))
          : messages
              .sort((a, b) => b.timestamp.localeCompare(a.timestamp))
              .slice(0, max)
              .map((message) => ({ ...message, relevanceScore: null }));

        return {
          success: true,
          count: results.length,
          totalSearched: messages.length,
          truncated: messages.length > max,
          warning:
            `Searched ${messages.length} recent messages (max ${MAX_MESSAGES_PER_CHANNEL}/channel). ` +
            `Older messages are not searchable via this API.`,
          results,
        };
      } catch (error) {
        return { success: false, error: errorMessage(error) };
      }
    },
  });
