import { MessageFlags, SlashCommandBuilder } from "discord.js";
import { requireDev } from "../utils/auth/guard";
import { defineCommand, parseMessageId } from "../utils/commands";
import { toolCallStore } from "../utils/toolCalls";

const DISCORD_LIMIT = 1900;

export default defineCommand({
  data: new SlashCommandBuilder()
    .setName("dev_toolcalls")
    .setDescription("Get tool calls for a message")
    .addStringOption((option) =>
      option
        .setName("message_id")
        .setDescription(
          "The message ID to get tool calls for (optional, defaults to latest message)",
        )
        .setRequired(false),
    ),

  async execute(interaction) {
    if (!(await requireDev(interaction))) return;
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const raw = interaction.options.getString("message_id");
    const messageId = raw
      ? parseMessageId(raw)
      : (await interaction.channel?.messages.fetch({ limit: 1 }).catch(() => null))?.first()?.id;

    if (!messageId) {
      await interaction.editReply("Could not determine message ID.");
      return;
    }

    const toolCalls = toolCallStore.get(messageId);
    if (toolCalls.length === 0) {
      await interaction.editReply("No tool calls found for this message.");
      return;
    }

    const json = (value: unknown) => `\`\`\`json\n${JSON.stringify(value, null, 2)}\`\`\``;
    const response = toolCalls
      .map((call, i) => {
        let text = `**${i + 1}. ${call.toolName}**${call.isError ? " ❌" : ""}\n${json(call.input)}`;
        if (call.output) text += `\n**Output:**\n${json(call.output)}`;
        if (call.error) text += `\n**Error:** ${String(call.error)}`;
        return text;
      })
      .join("\n\n");

    if (response.length <= DISCORD_LIMIT) {
      await interaction.editReply(response);
      return;
    }

    let truncated = response.slice(0, DISCORD_LIMIT);
    if ((truncated.match(/```/g) ?? []).length % 2 === 1) truncated += "\n```";
    await interaction.editReply(`${truncated}\n[...truncated]`);
  },
});
