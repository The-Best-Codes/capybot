import { tool } from "ai";
import { ActivityType, type Guild, type GuildMember } from "discord.js";
import { z } from "zod";
import { errorMessage, type ServerScope } from "./access";
import { serializeUser, type DetailedUser } from "./types";

export const createGetServerUserTool = ({ guild }: ServerScope) =>
  tool({
    description:
      "Get detailed information about a server member by user ID, including roles, permissions, presence, and voice state.",
    inputSchema: z.object({
      userId: z.string().describe("The user ID of the server member to inspect"),
    }),
    execute: async ({ userId }) => {
      try {
        const member = await guild.members.fetch(userId).catch(() => null);
        if (!member) return { success: false, error: `User with ID '${userId}' not found` };
        return { success: true, result: serializeDetailedUser(member, guild) };
      } catch (error) {
        return { success: false, error: errorMessage(error) };
      }
    },
  });

function serializeDetailedUser(member: GuildMember, guild: Guild): DetailedUser {
  const { voice, presence, user } = member;
  const voiceChannel = voice.channelId ? guild.channels.cache.get(voice.channelId) : null;

  return {
    ...serializeUser(member),
    avatarUrl: member.displayAvatarURL({ size: 256 }),
    bannerUrl: user.banner ? (user.bannerURL({ size: 256 }) ?? null) : null,
    accentColor: user.accentColor ?? null,
    accountCreatedAt: user.createdAt.toISOString(),
    premiumSince: member.premiumSince?.toISOString() ?? null,
    communicationDisabledUntil: member.communicationDisabledUntil?.toISOString() ?? null,
    pending: member.pending ?? false,
    permissions: member.permissions.has("Administrator")
      ? ["Administrator (all permissions)"]
      : member.permissions.toArray(),
    voiceState: voice.channelId
      ? {
          channelId: voice.channelId,
          channelName: voiceChannel && "name" in voiceChannel ? voiceChannel.name : null,
          selfMute: voice.selfMute ?? false,
          selfDeaf: voice.selfDeaf ?? false,
          serverMute: voice.serverMute ?? false,
          serverDeaf: voice.serverDeaf ?? false,
          streaming: voice.streaming ?? false,
          camera: voice.selfVideo ?? false,
        }
      : null,
    presence: presence
      ? {
          status: presence.status,
          clientStatus: {
            desktop: presence.clientStatus?.desktop ?? null,
            mobile: presence.clientStatus?.mobile ?? null,
            web: presence.clientStatus?.web ?? null,
          },
          activities: presence.activities.map((activity) => ({
            name: activity.name,
            type: ActivityType[activity.type] ?? activity.type.toString(),
            details: activity.details,
            state: activity.state,
          })),
        }
      : null,
  };
}
