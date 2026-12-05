import {
  LabelBuilder,
  MessageFlags,
  ModalBuilder,
  SlashCommandBuilder,
  TextInputBuilder,
  TextInputStyle,
  type ChatInputCommandInteraction,
  type ModalSubmitInteraction,
} from "discord.js";
import {
  checkDevAuth,
  clearSession,
  saveSession,
  validateDevKey,
  type KeyValidationResult,
} from "../utils/auth/devAuth";
import { defineCommand } from "../utils/commands";

const DEV_LOGIN_MODAL_ID = "dev_login_modal";
const DEV_KEY_INPUT_ID = "dev_key_input";

const LOGIN_ERRORS: Record<NonNullable<KeyValidationResult["error"]>, string> = {
  invalid_signature: "Invalid developer key. Please check and try again.",
  expired: "This developer key has expired. Please request a new one.",
  wrong_user: "This key was issued for a different user. Please use your own key.",
  revoked: "This developer key has been revoked. Please request a new one.",
};

function plural(n: number, word: string) {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

function createLoginModal(): ModalBuilder {
  const keyInput = new TextInputBuilder()
    .setCustomId(DEV_KEY_INPUT_ID)
    .setPlaceholder("Enter your CapyBot developer key")
    .setStyle(TextInputStyle.Short)
    .setRequired(true);

  return new ModalBuilder()
    .setCustomId(DEV_LOGIN_MODAL_ID)
    .setTitle("CapyBot Developer Login")
    .addLabelComponents(
      new LabelBuilder().setLabel("Developer Key").setTextInputComponent(keyInput),
    );
}

async function handleLoginModal(interaction: ModalSubmitInteraction): Promise<void> {
  const key = interaction.fields.getTextInputValue(DEV_KEY_INPUT_ID).trim();
  const result = validateDevKey(key, interaction.user.username);

  if (!result.valid) {
    await interaction.reply({
      content: (result.error && LOGIN_ERRORS[result.error]) || "Authentication failed.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  saveSession(interaction.user.id, key);

  const expiry =
    result.daysRemaining != null
      ? `Your session will expire in **${plural(result.daysRemaining, "day")}**.`
      : "Your session won't expire unless manually revoked.";

  await interaction.reply({
    content: `Successfully logged in as a CapyBot developer!\n${expiry}`,
    flags: MessageFlags.Ephemeral,
  });
}

async function showStatus(interaction: ChatInputCommandInteraction): Promise<void> {
  const auth = checkDevAuth(interaction.user.id, interaction.user.username);

  if (!auth.loggedIn) {
    await interaction.reply({
      content: "You are not logged in as a developer.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const expiry =
    auth.daysRemaining != null
      ? `Your session expires in **${plural(auth.daysRemaining, "day")}**.`
      : "Your session **never expires** unless manually revoked.";

  await interaction.reply({
    content: `Logged in as **${auth.username}**.\n${expiry}`,
    flags: MessageFlags.Ephemeral,
  });
}

export default defineCommand({
  data: new SlashCommandBuilder()
    .setName("dev_login")
    .setDescription("Login as a CapyBot developer")
    .addStringOption((option) =>
      option
        .setName("action")
        .setDescription("Login action")
        .setRequired(false)
        .addChoices(
          { name: "Login", value: "login" },
          { name: "Status", value: "status" },
          { name: "Logout", value: "logout" },
        ),
    ),

  modals: { [DEV_LOGIN_MODAL_ID]: handleLoginModal },

  async execute(interaction) {
    const action = interaction.options.getString("action") || "login";

    if (action === "logout") {
      const wasLoggedIn = checkDevAuth(interaction.user.id, interaction.user.username).loggedIn;
      clearSession(interaction.user.id);
      await interaction.reply({
        content: wasLoggedIn ? "Successfully logged out." : "You were not logged in.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (
      action === "status" ||
      checkDevAuth(interaction.user.id, interaction.user.username).loggedIn
    ) {
      await showStatus(interaction);
      return;
    }

    await interaction.showModal(createLoginModal());
  },
});
