import { tool } from "ai";
import type { Message } from "discord.js";
import { z } from "zod";
import {
  errorMessage,
  getViewableChannel,
  getViewableTextChannels,
  isTextBasedChannel,
  type ServerScope,
} from "./access";
import { serializeMessage, type DetailedMessage } from "./types";

export const createGetServerMessageTool = (scope: ServerScope) =>
  tool({
    description:
      "Get detailed information about a message by message ID. Provide channelId whenever possible for faster lookup.",
    inputSchema: z.object({
      messageId: z.string().describe("The message ref (e.g. m12) or ID to fetch"),
      channelId: z
        .string()
        .optional()
        .describe("The channel ID containing the message. Strongly recommended for faster lookup."),
    }),
    execute: async ({ messageId, channelId }) => {
      try {
        const { message, warning } = await findMessage(scope, messageId, channelId);
        if (!message) {
          return { success: false, error: `Message with ID '${messageId}' not found`, warning };
        }
        return { success: true, result: serializeDetailedMessage(message), warning };
      } catch (error) {
        return { success: false, error: errorMessage(error) };
      }
    },
  });

async function findMessage(
  scope: ServerScope,
  messageId: string,
  channelId?: string,
): Promise<{ message: Message | null; warning?: string }> {
  if (channelId) {
    const channel = await getViewableChannel(scope, channelId);
    if (!channel || !isTextBasedChannel(channel)) return { message: null };
    return { message: await channel.messages.fetch(messageId).catch(() => null) };
  }

  const channels = await getViewableTextChannels(scope);
  for (const [index, channel] of channels.entries()) {
    const message = await channel.messages.fetch(messageId).catch(() => null);
    if (message) {
      return {
        message,
        warning: `Found after searching ${index + 1}/${channels.length} channels. Provide channelId for faster lookups.`,
      };
    }
  }

  return {
    message: null,
    warning: `No channelId provided. Searching ${channels.length} channels sequentially (slow, may hit rate limits). Provide channelId for faster lookup.`,
  };
}

function serializeDetailedMessage(msg: Message): DetailedMessage {
  const channelName = ("name" in msg.channel ? msg.channel.name : null) ?? "unknown";
  const repliedMessage = msg.reference?.messageId
    ? msg.channel.messages.cache.get(msg.reference.messageId)
    : undefined;

  return {
    ...serializeMessage(msg, channelName),
    editedTimestamp: msg.editedAt?.toISOString() ?? null,
    isPinned: msg.pinned,
    reactions: msg.reactions.cache.map((reaction) => ({
      emoji: reaction.emoji.name ?? "unknown",
      emojiId: reaction.emoji.id,
      count: reaction.count,
      me: reaction.me,
    })),
    embeds: msg.embeds.map((embed) => ({
      title: embed.title,
      description: embed.description,
      url: embed.url,
      color: embed.color,
      timestamp: embed.timestamp,
      footer: embed.footer?.text ?? null,
      imageUrl: embed.image?.url ?? null,
      thumbnailUrl: embed.thumbnail?.url ?? null,
      authorName: embed.author?.name ?? null,
      fields: embed.fields.map((f) => ({
        name: f.name,
        value: f.value,
        inline: f.inline ?? false,
      })),
    })),
    attachments: msg.attachments.map((att) => ({
      id: att.id,
      name: att.name,
      url: att.url,
      size: att.size,
      contentType: att.contentType,
      width: att.width,
      height: att.height,
    })),
    stickers: msg.stickers.map((sticker) => ({
      id: sticker.id,
      name: sticker.name,
      formatType: sticker.format.toString(),
    })),
    mentions: {
      users: msg.mentions.users.map((u) => ({ id: u.id, username: u.username })),
      roles: msg.mentions.roles.map((r) => ({ id: r.id, name: r.name })),
      channels: msg.mentions.channels.map((c) => ({
        id: c.id,
        name: "name" in c && c.name ? c.name : "unknown",
      })),
      everyone: msg.mentions.everyone,
    },
    replyTo:
      msg.reference?.messageId && msg.mentions.repliedUser
        ? {
            messageId: msg.reference.messageId,
            authorId: msg.mentions.repliedUser.id,
            authorUsername: msg.mentions.repliedUser.username,
            contentPreview: repliedMessage?.content.slice(0, 100) ?? "[Content unavailable]",
          }
        : null,
    thread: msg.thread
      ? { id: msg.thread.id, name: msg.thread.name, messageCount: msg.thread.messageCount ?? 0 }
      : null,
    type: msg.type.toString(),
    url: msg.url,
  };
}
