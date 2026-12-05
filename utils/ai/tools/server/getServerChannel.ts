import { tool } from "ai";
import {
  ChannelType,
  PermissionsBitField,
  type Guild,
  type GuildBasedChannel,
  type ThreadChannel,
  type VoiceChannel,
  type StageChannel,
} from "discord.js";
import { z } from "zod";
import { errorMessage, getViewableChannel, type ServerScope } from "./access";
import {
  serializeChannel,
  type DetailedChannel,
  type SerializedPermissionOverwrite,
} from "./types";

export const createGetServerChannelTool = (scope: ServerScope) =>
  tool({
    description:
      "Get detailed information about a server channel by channel ID, including topic, permission overwrites, and thread or voice details.",
    inputSchema: z.object({
      channelId: z.string().describe("The channel ID of the server channel to inspect"),
    }),
    execute: async ({ channelId }) => {
      try {
        const channel = await getViewableChannel(scope, channelId);
        if (!channel) {
          return { success: false, error: `Channel with ID '${channelId}' not found` };
        }
        return { success: true, result: serializeDetailedChannel(channel, scope.guild) };
      } catch (error) {
        return { success: false, error: errorMessage(error) };
      }
    },
  });

function serializeDetailedChannel(channel: GuildBasedChannel, guild: Guild): DetailedChannel {
  const parent = channel.parentId ? guild.channels.cache.get(channel.parentId) : null;

  const permissionOverwrites: SerializedPermissionOverwrite[] = [];
  if ("permissionOverwrites" in channel) {
    for (const overwrite of channel.permissionOverwrites.cache.values()) {
      const isRole = overwrite.type === 0;
      permissionOverwrites.push({
        id: overwrite.id,
        type: isRole ? "role" : "member",
        name: isRole
          ? (guild.roles.cache.get(overwrite.id)?.name ?? null)
          : (guild.members.cache.get(overwrite.id)?.displayName ?? null),
        allow: new PermissionsBitField(overwrite.allow).toArray(),
        deny: new PermissionsBitField(overwrite.deny).toArray(),
      });
    }
  }

  let threadMetadata: DetailedChannel["threadMetadata"] = null;
  if (channel.isThread()) {
    const thread = channel as ThreadChannel;
    threadMetadata = {
      archived: thread.archived ?? false,
      locked: thread.locked ?? false,
      autoArchiveDuration: thread.autoArchiveDuration ?? null,
      ownerId: thread.ownerId,
      ownerUsername: thread.ownerId
        ? (guild.members.cache.get(thread.ownerId)?.user.username ?? null)
        : null,
      messageCount: thread.messageCount ?? 0,
      memberCount: thread.memberCount ?? 0,
    };
  }

  let voiceInfo: DetailedChannel["voiceInfo"] = null;
  if (channel.type === ChannelType.GuildVoice || channel.type === ChannelType.GuildStageVoice) {
    const voice = channel as VoiceChannel | StageChannel;
    voiceInfo = { bitrate: voice.bitrate, userLimit: voice.userLimit, rtcRegion: voice.rtcRegion };
  }

  return {
    ...serializeChannel(channel, parent && "name" in parent ? parent.name : null),
    nsfw: "nsfw" in channel && typeof channel.nsfw === "boolean" ? channel.nsfw : false,
    rateLimitPerUser:
      "rateLimitPerUser" in channel && typeof channel.rateLimitPerUser === "number"
        ? channel.rateLimitPerUser
        : null,
    lastMessageId: "lastMessageId" in channel ? (channel.lastMessageId ?? null) : null,
    lastMessageTimestamp:
      "lastMessage" in channel && channel.lastMessage
        ? channel.lastMessage.createdAt.toISOString()
        : null,
    createdAt: channel.createdAt?.toISOString() ?? new Date().toISOString(),
    permissionOverwrites,
    threadMetadata,
    voiceInfo,
  };
}
