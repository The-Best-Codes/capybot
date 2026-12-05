import { SlashCommandBuilder } from "discord.js";
import { requireDev } from "../utils/auth/guard";
import { defineCommand } from "../utils/commands";

export default defineCommand({
  data: new SlashCommandBuilder()
    .setName("dev_flex")
    .setDescription("Flex your status as a CapyBot developer"),

  async execute(interaction) {
    if (!(await requireDev(interaction))) return;

    const member = interaction.member;
    const nickname = member && "nickname" in member ? member.nickname : member?.nick;
    const displayName = nickname || interaction.user.displayName || interaction.user.username;

    await interaction.reply(`**${displayName}** has CapyBot developer access. So cool! ✨`);
  },
});
