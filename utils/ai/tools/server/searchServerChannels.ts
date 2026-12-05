import { tool } from "ai";
import { z } from "zod";
import { canView, errorMessage, type ServerScope } from "./access";
import { clampLimit, fuzzySearch } from "./fuzzy";
import { serializeChannel } from "./types";

export const createSearchServerChannelsTool = ({ guild, member }: ServerScope) =>
  tool({
    description:
      "List or search server channels by name or topic. Use this to find channel IDs before calling getServerChannel or searchServerMessages.",
    inputSchema: z.object({
      query: z
        .string()
        .optional()
        .describe("Plain text fuzzy search query. If omitted, returns channels in server order."),
      limit: z
        .number()
        .min(1)
        .max(100)
        .optional()
        .describe("Number of results to return (1-100, default 100)"),
    }),
    execute: async ({ query, limit }) => {
      try {
        const max = clampLimit(limit, 100);
        await guild.channels.fetch().catch(() => {});

        const all = [...guild.channels.cache.values()];
        const visible = await Promise.all(all.map((channel) => canView(member, channel)));
        const channels = all
          .filter((_, i) => visible[i])
          .map((channel) => {
            const parent = channel.parentId ? guild.channels.cache.get(channel.parentId) : null;
            return serializeChannel(channel, parent && "name" in parent ? parent.name : null);
          });

        const results = query?.trim()
          ? fuzzySearch(channels, ["name", "topic"], query, max).map((r) => ({
              ...r.item,
              relevanceScore: r.score,
            }))
          : channels
              .sort((a, b) => a.position - b.position)
              .slice(0, max)
              .map((channel) => ({ ...channel, relevanceScore: null }));

        return {
          success: true,
          count: results.length,
          totalChannels: channels.length,
          truncated: channels.length > max,
          results,
        };
      } catch (error) {
        return { success: false, error: errorMessage(error) };
      }
    },
  });
