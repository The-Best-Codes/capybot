import { tool } from "ai";
import { z } from "zod";
import { errorMessage, type ServerScope } from "./access";
import { clampLimit, fuzzySearch } from "./fuzzy";
import { serializeUser } from "./types";

export const createSearchServerUsersTool = ({ guild }: ServerScope) =>
  tool({
    description:
      "Search server members by username, display name, nickname, or roles. Use this to find a user ID before calling getServerUser.",
    inputSchema: z.object({
      query: z
        .string()
        .optional()
        .describe(
          "Plain text fuzzy search query. If omitted, returns members sorted by display name.",
        ),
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
        const warning = await guild.members
          .fetch()
          .then(() => undefined)
          .catch(
            () =>
              "Could not fetch all members. Results may be incomplete for large guilds (1000+ members).",
          );

        const users = [...guild.members.cache.values()].map(serializeUser);

        const results = query?.trim()
          ? fuzzySearch(
              users,
              ["username", "displayName", "nickname", "rolesString"],
              query,
              max,
            ).map((r) => ({ ...r.item, relevanceScore: r.score }))
          : users
              .sort((a, b) => a.displayName.localeCompare(b.displayName))
              .slice(0, max)
              .map((user) => ({ ...user, relevanceScore: null }));

        return {
          success: true,
          count: results.length,
          totalMembers: users.length,
          truncated: users.length > max,
          warning,
          results,
        };
      } catch (error) {
        return { success: false, error: errorMessage(error) };
      }
    },
  });
