import {
  ChannelType,
  LabelBuilder,
  MessageFlags,
  ModalBuilder,
  SlashCommandBuilder,
  TextChannel,
  TextInputBuilder,
  TextInputStyle,
  type ModalSubmitInteraction,
} from "discord.js";
import { requireDev } from "../utils/auth/guard";
import { defineCommand } from "../utils/commands";

const MANUAL_MESSAGE_MODAL_ID = "obsidian_quokka_manual_message";
const MESSAGE_INPUT_ID = "manual_message_content";
const REPLY_INPUT_ID = "manual_message_reply_id";
const DENIED = "You are not allowed to use this dispatch.";

// User pings work; @everyone, @here and role pings are blocked.
const ALLOWED_MENTIONS = { parse: ["users" as const], repliedUser: true };

function createManualMessageModal(channelId: string): ModalBuilder {
  const messageInput = new TextInputBuilder()
    .setCustomId(MESSAGE_INPUT_ID)
    .setPlaceholder("Message for CapyBot to send")
    .setStyle(TextInputStyle.Paragraph)
    .setRequired(true)
    .setMaxLength(2000);

  const replyInput = new TextInputBuilder()
    .setCustomId(REPLY_INPUT_ID)
    .setPlaceholder("Optional Discord message ID to reply to")
    .setStyle(TextInputStyle.Short)
    .setRequired(false);

  return new ModalBuilder()
    .setCustomId(`${MANUAL_MESSAGE_MODAL_ID}:${channelId}`)
    .setTitle("Obsidian Quokka Dispatch")
    .addLabelComponents(
      new LabelBuilder().setLabel("Message").setTextInputComponent(messageInput),
      new LabelBuilder()
        .setLabel("Reply to message ID (optional)")
        .setTextInputComponent(replyInput),
    );
}

async function handleManualMessageModal(interaction: ModalSubmitInteraction): Promise<void> {
  if (!(await requireDev(interaction, "manual_message", DENIED))) return;

  const channelId = interaction.customId.slice(`${MANUAL_MESSAGE_MODAL_ID}:`.length);
  const channel = await interaction.client.channels.fetch(channelId).catch(() => null);

  if (!channel || channel.type !== ChannelType.GuildText || !(channel instanceof TextChannel)) {
    await interaction.reply({
      content: "That channel is not a server text channel anymore.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const content = interaction.fields.getTextInputValue(MESSAGE_INPUT_ID).trim();
  const replyId = interaction.fields.getTextInputValue(REPLY_INPUT_ID).trim();

  if (!content) {
    await interaction.reply({ content: "Message cannot be empty.", flags: MessageFlags.Ephemeral });
    return;
  }

  try {
    if (replyId) {
      const replyTarget = await channel.messages.fetch(replyId);
      await replyTarget.reply({ content, allowedMentions: ALLOWED_MENTIONS });
    } else {
      await channel.send({ content, allowedMentions: ALLOWED_MENTIONS });
    }
  } catch {
    await interaction.reply({
      content:
        "Could not send the message. Check that CapyBot can post there and that the reply message ID is valid for that channel.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  await interaction.reply({ content: `Sent to ${channel}.`, flags: MessageFlags.Ephemeral });
}

export default defineCommand({
  data: new SlashCommandBuilder()
    .setName("obsidian_quokka")
    .setDescription("classified quokka dispatch")
    .addChannelOption((option) =>
      option
        .setName("channel")
        .setDescription("Server channel to send from CapyBot")
        .addChannelTypes(ChannelType.GuildText)
        .setRequired(true),
    ),

  modals: { [MANUAL_MESSAGE_MODAL_ID]: handleManualMessageModal },

  async execute(interaction) {
    if (!(await requireDev(interaction, "manual_message", DENIED))) return;

    const channel = interaction.options.getChannel("channel", true, [ChannelType.GuildText]);
    await interaction.showModal(createManualMessageModal(channel.id));
  },
});
