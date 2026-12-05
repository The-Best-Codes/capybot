import {
  MessageFlags,
  type ChatInputCommandInteraction,
  type ModalSubmitInteraction,
} from "discord.js";
import { checkDevAuth } from "./devAuth";
import { hasPermission, type DevPermission } from "./permissions";

const MISSING_PERMISSION: Record<DevPermission, string> = {
  dm: "Your developer key does not have permission to use DMs. Contact an admin to update your key permissions.",
  dev_slash_commands:
    "Your developer key does not have permission to use developer slash commands. Contact an admin to update your key permissions.",
  manual_message:
    "Your developer key does not have permission to send manual messages. Contact an admin to update your key permissions.",
  summarize:
    "Your developer key does not have permission to summarize conversations. Contact an admin to update your key permissions.",
  view_dashboard:
    "Your developer key does not have permission to view the dashboard. Contact an admin to update your key permissions.",
};

export type DevAuthCheck = { ok: true } | { ok: false; message: string };

/** Is this Discord user a logged-in developer holding `permission`? */
export function checkDevPermission(
  userId: string,
  username: string,
  permission: DevPermission,
): DevAuthCheck {
  const auth = checkDevAuth(userId, username);

  if (!auth.loggedIn) {
    let message = "This command requires developer authentication. Please login first.";
    if (auth.error === "expired") {
      message = "Your developer session has expired. Please login again with a new key.";
    } else if (auth.error === "wrong_user") {
      message = "Your session is invalid (username mismatch). Please login again.";
    }
    return { ok: false, message: `${message}\n\nUse the \`/dev_login\` command to authenticate.` };
  }

  if (!hasPermission(auth.permissions, permission)) {
    return { ok: false, message: MISSING_PERMISSION[permission] };
  }

  return { ok: true };
}

/**
 * Replies with an ephemeral explanation and returns false when the user may
 * not proceed. Pass `deniedMessage` to hide why (e.g. for secret commands).
 */
export async function requireDev(
  interaction: ChatInputCommandInteraction | ModalSubmitInteraction,
  permission: DevPermission = "dev_slash_commands",
  deniedMessage?: string,
): Promise<boolean> {
  const check = checkDevPermission(interaction.user.id, interaction.user.username, permission);
  if (check.ok) return true;

  await interaction.reply({
    content: deniedMessage ?? check.message,
    flags: MessageFlags.Ephemeral,
  });
  return false;
}
