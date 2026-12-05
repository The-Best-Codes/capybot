import {
  ChannelType,
  type Attachment,
  type Channel,
  type GuildMember,
  type Message,
  type Role,
  type User,
} from "discord.js";
import { toolCallStore } from "../../toolCalls";

const HISTORY_LIMIT = 50;

interface SerializedMessage {
  id: string;
  author_id: string;
  content: string;
  timestamp: string;
  referenced_message_id: string | null;
  attachments?: ReturnType<typeof serializeAttachment>[];
}

function serializeAttachment(attachment: Attachment) {
  return {
    id: attachment.id,
    name: attachment.name,
    url: attachment.url,
    mime_type: attachment.contentType || null,
    size: attachment.size,
    width: attachment.width || null,
    height: attachment.height || null,
  };
}

/** Collects the users, channels and roles a context refers to, so each is described once. */
class Dictionary {
  users = new Map<string, User | GuildMember>();
  channels = new Map<string, Channel>();
  roles = new Map<string, Role>();
  referencedMessages = new Map<string, SerializedMessage>();

  addMessage(msg: Message): SerializedMessage {
    const author = msg.member || msg.author;
    if (!this.users.has(author.id)) this.users.set(author.id, author);
    msg.mentions.users.forEach((u) => this.users.has(u.id) || this.users.set(u.id, u));
    msg.mentions.channels.forEach((c) => this.channels.has(c.id) || this.channels.set(c.id, c));
    msg.mentions.roles.forEach((r) => this.roles.has(r.id) || this.roles.set(r.id, r));

    const attachments = msg.attachments.map(serializeAttachment);
    return {
      id: msg.id,
      author_id: msg.author.id,
      content: msg.content,
      timestamp: new Date(msg.createdTimestamp).toUTCString(),
      referenced_message_id: msg.reference?.messageId || null,
      ...(attachments.length > 0 && { attachments }),
    };
  }

  toJSON() {
    const users: Record<string, { username: string; display_name: string; is_bot: boolean }> = {};
    for (const [id, entity] of this.users) {
      const user = "user" in entity ? entity.user : entity;
      users[id] = {
        username: user.username,
        display_name: entity.displayName || user.displayName,
        is_bot: user.bot,
      };
    }

    const channels: Record<string, { name: string; type: string }> = {};
    for (const [id, channel] of this.channels) {
      channels[id] = {
        name: "name" in channel && channel.name ? channel.name : "dm-channel",
        type: ChannelType[channel.type] ?? "Unknown",
      };
    }

    const roles: Record<string, { name: string }> = {};
    for (const [id, role] of this.roles) roles[id] = { name: role.name };

    return {
      users,
      channels,
      roles,
      referenced_messages: Object.fromEntries(this.referencedMessages),
    };
  }
}

/** Builds the JSON context CapyBot sees for a message: recent history, references, tool calls. */
export async function buildContext(message: Message): Promise<string> {
  const dictionary = new Dictionary();
  const { guild, channel } = message;

  const currentMessage = { ...dictionary.addMessage(message), channel_id: channel.id };

  const fetched = await channel.messages.fetch({ limit: HISTORY_LIMIT }).catch(() => null);
  const history = [...(fetched?.values() ?? [])]
    .filter((msg) => !msg.system && msg.id !== message.id)
    .sort((a, b) => a.createdTimestamp - b.createdTimestamp)
    .map((msg) => dictionary.addMessage(msg));

  const toolCalls = toolCallStore.getMany([...history.map((h) => h.id), message.id]);
  const historyWithTools = history.map((msg) => {
    const calls = toolCalls.get(msg.id);
    return calls ? { ...msg, tool_calls: calls } : msg;
  });

  const historyIds = new Set(history.map((h) => h.id));
  const missingReferences = new Set(
    [...history.map((h) => h.referenced_message_id), currentMessage.referenced_message_id].filter(
      (id): id is string => !!id && !historyIds.has(id),
    ),
  );
  const referenced = await Promise.all(
    [...missingReferences].map((id) => channel.messages.fetch(id).catch(() => null)),
  );
  for (const msg of referenced) {
    if (msg) dictionary.referencedMessages.set(msg.id, dictionary.addMessage(msg));
  }

  const currentToolCalls = toolCalls.get(message.id);

  return JSON.stringify({
    dictionary: dictionary.toJSON(),
    current_guild: guild
      ? { id: guild.id, name: guild.name, member_count: guild.memberCount }
      : null,
    current_channel: {
      id: channel.id,
      name: "name" in channel ? channel.name : "dm-channel",
      type: ChannelType[channel.type] || "Unknown",
      topic: "topic" in channel ? channel.topic : null,
    },
    message_history: historyWithTools,
    current_message: currentMessage,
    ...(currentToolCalls && { tool_calls: currentToolCalls }),
  });
}
