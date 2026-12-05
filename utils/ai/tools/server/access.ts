import {
  ChannelType,
  PermissionFlagsBits,
  type AnyThreadChannel,
  type Guild,
  type GuildBasedChannel,
  type GuildMember,
  type NewsChannel,
  type TextChannel,
} from "discord.js";

export type TextBasedGuildChannel = TextChannel | NewsChannel | AnyThreadChannel;

/** The guild plus the member who triggered CapyBot; lookups are limited to what they can see. */
export interface ServerScope {
  guild: Guild;
  member: GuildMember;
}

const TEXT_BASED_CHANNEL_TYPES = new Set<ChannelType>([
  ChannelType.GuildText,
  ChannelType.GuildAnnouncement,
  ChannelType.PublicThread,
  ChannelType.PrivateThread,
  ChannelType.AnnouncementThread,
]);

export function isTextBasedChannel(channel: GuildBasedChannel): channel is TextBasedGuildChannel {
  return TEXT_BASED_CHANNEL_TYPES.has(channel.type);
}

/** Can the member see this channel (and, for text channels, read its history)? */
export async function canView(member: GuildMember, channel: GuildBasedChannel): Promise<boolean> {
  const permissions = channel.permissionsFor(member);
  if (!permissions?.has(PermissionFlagsBits.ViewChannel)) return false;
  if (isTextBasedChannel(channel) && !permissions.has(PermissionFlagsBits.ReadMessageHistory)) {
    return false;
  }

  if (channel.type === ChannelType.PrivateThread) {
    if (permissions.has(PermissionFlagsBits.ManageThreads)) return true;
    if (channel.members.cache.has(member.id)) return true;
    return channel.members
      .fetch({ member: member.id })
      .then(() => true)
      .catch(() => false);
  }

  return true;
}

/** Fetches a channel by ID, returning it only if the member may view it. */
export async function getViewableChannel(
  { guild, member }: ServerScope,
  channelId: string,
): Promise<GuildBasedChannel | null> {
  const channel =
    guild.channels.cache.get(channelId) ??
    (await guild.channels.fetch(channelId).catch(() => null));
  if (!channel) return null;
  return (await canView(member, channel)) ? channel : null;
}

/** All text-based channels the member may read. */
export async function getViewableTextChannels({
  guild,
  member,
}: ServerScope): Promise<TextBasedGuildChannel[]> {
  const channels = [...guild.channels.cache.values()].filter((channel) =>
    isTextBasedChannel(channel),
  );
  const visible = await Promise.all(channels.map((channel) => canView(member, channel)));
  return channels.filter((_, i) => visible[i]);
}

/** Runs `fn` over `items` with at most `limit` in flight. */
export async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index]!);
    }
  });
  await Promise.all(workers);
  return results;
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Unknown error occurred";
}
