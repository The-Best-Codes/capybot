import { ChannelType, MessageFlags, SlashCommandBuilder } from "discord.js";
import { buildContext } from "../utils/ai/context/index";
import { requireDev } from "../utils/auth/guard";
import { defineCommand, parseMessageId } from "../utils/commands";

export default defineCommand({
  data: new SlashCommandBuilder()
    .setName("dev_context")
    .setDescription("Get the full AI context for a message")
    .addStringOption((option) =>
      option
        .setName("message_id")
        .setDescription("The message ID to get context for (optional, defaults to latest message)")
        .setRequired(false),
    ),

  async execute(interaction) {
    if (!(await requireDev(interaction))) return;
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const { channel } = interaction;
    if (!channel || channel.type === ChannelType.DM || channel.type === ChannelType.GroupDM) {
      await interaction.editReply("This command can only be used in servers.");
      return;
    }

    const raw = interaction.options.getString("message_id");
    const messageId = raw
      ? parseMessageId(raw)
      : (await channel.messages.fetch({ limit: 1 }).catch(() => null))?.first()?.id;

    if (!messageId) {
      await interaction.editReply("Could not determine message ID.");
      return;
    }

    try {
      const message = await channel.messages.fetch(messageId);
      const { text: context } = await buildContext(message);

      await interaction.editReply({
        content: "Context retrieved successfully.",
        files: [{ attachment: Buffer.from(context, "utf-8"), name: `context_${messageId}.txt` }],
      });
    } catch (error) {
      await interaction.editReply(
        `Failed to fetch message or build context: ${error instanceof Error ? error.message : "Unknown error"}`,
      );
    }
  },
});
