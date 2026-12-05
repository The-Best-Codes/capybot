import { generateText } from "ai";
import {
  ChannelType,
  MessageFlags,
  SlashCommandBuilder,
  type Collection,
  type Message,
  type TextBasedChannel,
} from "discord.js";
import { globalModel, stripThinking } from "../clients/ai";
import { requireDev } from "../utils/auth/guard";
import { defineCommand } from "../utils/commands";

const DEFAULT_MESSAGE_COUNT = 50;
const MAX_MESSAGE_COUNT = 250;
const DISCORD_FETCH_LIMIT = 100;
const DISCORD_MESSAGE_LIMIT = 2000;

/** Fetches up to `count` recent messages, paging past Discord's 100-per-request limit. */
async function fetchRecentMessages(channel: TextBasedChannel, count: number): Promise<Message[]> {
  const messages: Message[] = [];
  let before: string | undefined;

  while (messages.length < count) {
    const batch: Collection<string, Message> = await channel.messages.fetch({
      limit: Math.min(DISCORD_FETCH_LIMIT, count - messages.length),
      ...(before && { before }),
    });
    messages.push(...batch.values());
    if (batch.size < DISCORD_FETCH_LIMIT) break;
    before = batch.last()?.id;
  }

  return messages;
}

export default defineCommand({
  data: new SlashCommandBuilder()
    .setName("summary")
    .setDescription("Summarize recent messages in this channel")
    .addIntegerOption((option) =>
      option
        .setName("messages")
        .setDescription(`How many recent messages to summarize (max ${MAX_MESSAGE_COUNT})`)
        .setMinValue(1)
        .setMaxValue(MAX_MESSAGE_COUNT)
        .setRequired(false),
    ),

  async execute(interaction) {
    if (!(await requireDev(interaction, "summarize"))) return;

    const { channel } = interaction;
    if (
      !channel ||
      channel.type === ChannelType.DM ||
      channel.type === ChannelType.GroupDM ||
      !("messages" in channel)
    ) {
      await interaction.reply({
        content: "This command can only summarize server channels.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    try {
      const count = Math.min(
        interaction.options.getInteger("messages") ?? DEFAULT_MESSAGE_COUNT,
        MAX_MESSAGE_COUNT,
      );
      const messages = (await fetchRecentMessages(channel, count))
        .filter((message) => !message.system)
        .sort((a, b) => a.createdTimestamp - b.createdTimestamp);

      if (messages.length === 0) {
        await interaction.editReply("No recent messages found to summarize.");
        return;
      }

      const transcript = messages
        .map((message) => {
          const author = message.author.displayName || message.author.username;
          const content =
            message.content || (message.attachments.size > 0 ? "[attachment]" : "[no text]");
          return `[${new Date(message.createdTimestamp).toUTCString()}] ${author}: ${content}`;
        })
        .join("\n");

      const result = await generateText({
        model: globalModel,
        system:
          "You summarize Discord conversations. Be concise, neutral, and useful. Do not invent details. Mention important decisions, questions, links, or follow-ups if present.",
        prompt: `Summarize these ${messages.length} recent messages from #${"name" in channel ? channel.name : "this-channel"}. Keep it short.\n\n${transcript}`,
      });

      const summary =
        stripThinking(result.text).trim() || "I couldn't generate a summary for those messages.";
      const reply = `**Summary of the last ${messages.length} messages**\n${summary}`;
      await interaction.editReply(
        reply.length > DISCORD_MESSAGE_LIMIT
          ? `${reply.slice(0, DISCORD_MESSAGE_LIMIT - 1)}…`
          : reply,
      );
    } catch (error) {
      await interaction.editReply(
        `Failed to summarize messages: ${error instanceof Error ? error.message : "Unknown error"}`,
      );
    }
  },
});
