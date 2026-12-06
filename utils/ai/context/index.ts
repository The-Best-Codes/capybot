import { ChannelType, type Channel, type Message, type User } from "discord.js";
import { toolCallStore, type ToolCall } from "../../toolCalls";

const HISTORY_LIMIT = 50;

/** Short refs ("m12", "a3") the context uses in place of message IDs and attachment URLs. */
export class ContextRefs {
  private map = new Map<string, string>(); // both directions: ref -> value and value -> ref
  private count = { m: 0, a: 0 };

  add(prefix: "m" | "a", value: string): string {
    if (!this.map.has(value)) {
      const ref = `${prefix}${++this.count[prefix]}`;
      this.map.set(ref, value).set(value, ref);
    }
    return this.map.get(value)!;
  }

  /** The value behind a ref, or the input unchanged. */
  resolve = (ref: string) => (/^[ma]\d+$/.test(ref.trim()) && this.map.get(ref.trim())) || ref;
  /** The ref for a value in the context, or the value unchanged. */
  shorten = (value: string) => (/^[ma]\d+$/.test(value) ? value : (this.map.get(value) ?? value));
}

/** Replaces refs in tool arguments that may hold one. */
export function resolveToolInput<T>(input: T, refs: ContextRefs): T {
  const resolved = { ...input } as Record<string, unknown>;
  for (const key of ["messageId", "url"]) {
    if (typeof resolved[key] === "string") resolved[key] = refs.resolve(resolved[key]);
  }
  return resolved as T;
}

const clip = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max)}…(+${text.length - max} chars)` : text;

/** A past tool call on one line. Outputs are cut down; CapyBot can rerun a tool for more. */
function summarizeToolCall(call: ToolCall, refs: ContextRefs): string {
  const args = Object.entries(call.input ?? {})
    .map(([k, v]) => `${k}=${JSON.stringify(typeof v === "string" ? refs.shorten(v) : v)}`)
    .join(" ");
  const out = (call.output ?? null) as Record<string, any> | null;
  if (call.isError || out?.success === false) {
    return `${call.toolName}(${args}) ✗ ${clip(String(call.error ?? out?.error ?? out?.message), 150)}`;
  }
  const summary =
    call.toolName === "getAttachmentDescription"
      ? clip(String(out?.summary ?? ""), 400)
      : call.toolName === "browseWeb"
        ? `${clip(String(out?.content ?? ""), 300)} [page is ${out?.metadata?.totalLength} chars]`
        : call.toolName === "searchWeb"
          ? (out?.results ?? []).map((r: { url: string }) => r.url).join(", ")
          : clip(JSON.stringify(out), 200);
  return `${call.toolName}(${args}) → ${summary.replace(/\s+/g, " ")}`;
}

const channelName = (channel: Channel) =>
  "name" in channel && channel.name ? channel.name : "dm-channel";

/**
 * Builds the transcript CapyBot reads for a message: recent history, older messages it
 * replies to, and tool calls made while answering them. IDs are swapped for short refs.
 */
export async function buildContext(message: Message): Promise<{ text: string; refs: ContextRefs }> {
  const { guild, channel, client } = message;
  const refs = new ContextRefs();
  const users = new Map<string, { handle: string; line: string }>();

  const fetched = await channel.messages.fetch({ limit: HISTORY_LIMIT }).catch(() => null);
  const conversation = [...(fetched?.values() ?? [])]
    .filter((msg) => !msg.system && msg.id !== message.id)
    .sort((a, b) => a.createdTimestamp - b.createdTimestamp)
    .concat(message);

  const ids = new Set(conversation.map((msg) => msg.id));
  const missing = new Set(
    conversation.map((msg) => msg.reference?.messageId).filter((id) => !!id && !ids.has(id)),
  );
  const older = (
    await Promise.all([...missing].map((id) => channel.messages.fetch(id!).catch(() => null)))
  )
    .filter((msg): msg is Message => !!msg)
    .sort((a, b) => a.createdTimestamp - b.createdTimestamp);
  for (const msg of [...older, ...conversation]) refs.add("m", msg.id);

  const toolCalls = toolCallStore.getMany([...ids]);

  // Webhooks and bots can reuse any name (and proxy bots share one ID), so each
  // id+name pair gets a unique handle: a second "bestcodes" becomes "bestcodes#2".
  const addUser = (user: User, displayName = user.displayName) => {
    const key = `${user.id}:${user.username}`;
    if (!users.has(key)) {
      const taken = new Set([...users.values()].map((u) => u.handle));
      let handle = user.username;
      for (let i = 2; taken.has(handle); i++) handle = `${user.username}#${i}`;
      const display = displayName.toLowerCase() !== user.username ? ` "${displayName}"` : "";
      const tag = user.id === client.user.id ? " [you]" : user.bot ? " [bot]" : "";
      users.set(key, { handle, line: `${handle}${display}${tag} id:${user.id}` });
    }
    return users.get(key)!.handle;
  };

  // Mention markup becomes names (channels keep their ID); custom emoji stay as-is so
  // CapyBot keeps writing them in a form Discord renders.
  const content = (msg: Message) =>
    msg.content
      .replace(/<@!?(\d+)>/g, (raw, id) => {
        const user = msg.mentions.users.get(id);
        return user ? `@${addUser(user, msg.mentions.members?.get(id)?.displayName)}` : raw;
      })
      .replace(/<@&(\d+)>/g, (raw, id) => {
        const role = msg.mentions.roles.get(id);
        return role ? `@${role.name}` : raw;
      })
      .replace(/<#(\d+)>/g, (raw, id) => {
        const mentioned = msg.mentions.channels.get(id);
        return mentioned ? `#${channelName(mentioned)} (id:${id})` : raw;
      })
      // Marked so message content can never pass for a transcript or tool line.
      .replace(/\n/g, "\n    | ");

  let day = "";
  const lines = [...older, ...conversation].flatMap((msg) => {
    const date = new Date(msg.createdTimestamp);
    const lines = msg === conversation[0] && older.length > 0 ? ["(…)"] : [];
    if (date.toUTCString().slice(0, 16) !== day) {
      day = date.toUTCString().slice(0, 16);
      lines.push(`-- ${day} --`);
    }
    const reply = msg.reference?.messageId ? ` ↩${refs.shorten(msg.reference.messageId)}` : "";
    const attachments = msg.attachments.map((a) => {
      const size = a.width ? `, ${a.width}x${a.height}` : "";
      return ` [${refs.add("a", a.url)}: ${a.name} (${a.contentType ?? "unknown"}${size})]`;
    });
    const author = addUser(msg.author, msg.member?.displayName);
    lines.push(
      `${msg === message ? ">> " : ""}${refs.shorten(msg.id)} ${date.toISOString().slice(11, 16)} ${author}${reply}: ${content(msg)}${attachments.join("")}`,
      ...(toolCalls.get(msg.id) ?? []).map((call) => `    ⚙ ${summarizeToolCall(call, refs)}`),
    );
    return lines;
  });

  const where = guild
    ? `server: ${guild.name} (${guild.memberCount} members) | channel: #${channelName(channel)}`
    : "direct messages | channel:";
  const topic = "topic" in channel && channel.topic ? `\ntopic: ${channel.topic}` : "";

  return {
    refs,
    text: [
      `${where} (${ChannelType[channel.type] ?? "Unknown"}) id:${channel.id}${topic}`,
      `users:\n${[...users.values()].map((u) => u.line).join("\n")}`,
      `messages (times UTC):\n${lines.join("\n")}`,
    ].join("\n\n"),
  };
}
