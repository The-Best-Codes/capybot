import { EmbedBuilder, MessageFlags, SlashCommandBuilder } from "discord.js";
import {
  daysAgo,
  getAIStats,
  getCommandStats,
  getEventStats,
  getMessageStats,
  getTopUsers,
  today,
} from "../utils/analytics/index";
import { requireDev } from "../utils/auth/guard";
import { defineCommand } from "../utils/commands";

const PERIOD_DAYS: Record<string, number> = { today: 0, "7days": 7, "30days": 30, "90days": 90 };
const EMBED_FIELD_LIMIT = 1024;

const pct = (rate: number, digits = 1) => `${(rate * 100).toFixed(digits)}%`;
const secs = (ms: number) => `${(ms / 1000).toFixed(1)}s`;

/** Embed field values must be 1–1024 characters. */
function fieldValue(lines: string[], empty = "No data"): string {
  const value = lines.join("\n") || empty;
  return value.length > EMBED_FIELD_LIMIT ? `${value.slice(0, EMBED_FIELD_LIMIT - 1)}…` : value;
}

function topEntries(record: Record<string, number>, limit: number) {
  return Object.entries(record)
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit);
}

export default defineCommand({
  data: new SlashCommandBuilder()
    .setName("dev_analytics")
    .setDescription("View bot analytics and statistics")
    .addStringOption((option) =>
      option
        .setName("period")
        .setDescription("Time period to analyze")
        .addChoices(
          { name: "Today", value: "today" },
          { name: "Last 7 days", value: "7days" },
          { name: "Last 30 days", value: "30days" },
          { name: "Last 90 days", value: "90days" },
        )
        .setRequired(false),
    )
    .addStringOption((option) =>
      option
        .setName("category")
        .setDescription("Category to view")
        .addChoices(
          { name: "Overview", value: "overview" },
          { name: "Commands", value: "commands" },
          { name: "Messages", value: "messages" },
          { name: "AI Usage", value: "ai" },
          { name: "Events", value: "events" },
          { name: "Top Users", value: "users" },
        )
        .setRequired(false),
    ),

  async execute(interaction) {
    if (!(await requireDev(interaction))) return;
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const period = interaction.options.getString("period") || "7days";
    const category = interaction.options.getString("category") || "overview";
    const endDate = today();
    const startDate = daysAgo(PERIOD_DAYS[period] ?? 7);

    try {
      const embed = new EmbedBuilder()
        .setTitle("CapyBot Analytics")
        .setColor(0x5865f2)
        .setTimestamp();

      if (category === "overview") {
        const commands = getCommandStats(startDate, endDate);
        const messages = getMessageStats(startDate, endDate);
        const ai = getAIStats(startDate, endDate);
        const events = getEventStats(startDate, endDate);

        embed.setDescription(
          `Analytics overview for **${period === "today" ? "today" : `the last ${period.replace("days", " days")}`}**`,
        );
        embed.addFields(
          {
            name: "Commands",
            value: `Total: ${commands.totalCommands}\nSuccess Rate: ${pct(commands.successRate)}\nAvg Time: ${commands.avgExecutionTime.toFixed(0)}ms`,
            inline: true,
          },
          {
            name: "Messages",
            value: `Total: ${messages.totalMessages}\nProcessed: ${messages.processed}\nAvg Response: ${secs(messages.avgResponseTime)}`,
            inline: true,
          },
          {
            name: "AI",
            value: `Generations: ${ai.totalGenerations}\nSuccess Rate: ${pct(ai.successRate)}\nAvg Time: ${secs(ai.avgGenerationTime)}`,
            inline: true,
          },
          { name: "Events", value: `Total Events: ${events.totalEvents}`, inline: true },
          { name: "Tokens Used", value: ai.totalTokens.toLocaleString(), inline: true },
        );
      } else if (category === "commands") {
        const stats = getCommandStats(startDate, endDate);
        embed.setDescription("Command statistics");
        embed.addFields({
          name: "Summary",
          value: `Total Commands: ${stats.totalCommands}\nSuccess Rate: ${pct(stats.successRate)}\nAvg Execution Time: ${stats.avgExecutionTime.toFixed(0)}ms`,
        });

        const top = Object.entries(stats.byCommand)
          .sort((a, b) => b[1].count - a[1].count)
          .slice(0, 10);
        if (top.length > 0) {
          embed.addFields({
            name: "Top Commands",
            value: fieldValue(
              top.map(([cmd, d]) => `\`${cmd}\`: ${d.count} (${pct(d.successRate, 0)} success)`),
            ),
          });
        }
      } else if (category === "messages") {
        const stats = getMessageStats(startDate, endDate);
        const responseRate =
          stats.totalMessages > 0 ? stats.responseGenerated / stats.totalMessages : 0;
        embed.setDescription("Message processing statistics");
        embed.addFields(
          {
            name: "Summary",
            value: `Total Messages: ${stats.totalMessages}\nProcessed: ${stats.processed}\nResponse Rate: ${pct(responseRate)}\nAvg Response Time: ${secs(stats.avgResponseTime)}`,
          },
          {
            name: "By Reason",
            value: fieldValue(
              topEntries(stats.byReason, 10).map(([reason, count]) => `\`${reason}\`: ${count}`),
            ),
          },
        );
      } else if (category === "ai") {
        const stats = getAIStats(startDate, endDate);
        embed.setDescription("AI usage statistics");
        embed.addFields(
          {
            name: "Summary",
            value: `Total Generations: ${stats.totalGenerations}\nSuccess Rate: ${pct(stats.successRate)}\nAvg Generation Time: ${secs(stats.avgGenerationTime)}\nTotal Tokens: ${stats.totalTokens.toLocaleString()}`,
          },
          {
            name: "Models Used",
            value: fieldValue(
              Object.entries(stats.byModel).map(([model, count]) => `\`${model}\`: ${count}`),
            ),
          },
        );

        const topTools = stats.toolUsage.sort((a, b) => b.callCount - a.callCount).slice(0, 10);
        if (topTools.length > 0) {
          embed.addFields({
            name: "Tool Usage",
            value: fieldValue(
              topTools.map(
                (t) =>
                  `\`${t.toolName}\`: ${t.callCount} calls (${t.successCount} success, ${t.errorCount} errors)`,
              ),
            ),
          });
        }
      } else if (category === "events") {
        const stats = getEventStats(startDate, endDate);
        embed.setDescription("Event statistics");
        embed.addFields({ name: "Total Events", value: stats.totalEvents.toString() });

        const top = topEntries(stats.byEvent, 15);
        if (top.length > 0) {
          embed.addFields({
            name: "By Event Type",
            value: fieldValue(top.map(([event, count]) => `\`${event}\`: ${count}`)),
          });
        }
      } else if (category === "users") {
        const topUsers = getTopUsers(startDate, endDate, 10);
        if (topUsers.length > 0) {
          embed.setDescription("Top active users");
          embed.addFields({
            name: "Most Active",
            value: fieldValue(
              topUsers.map(
                (u, i) =>
                  `${i + 1}. <@${u.userId}>: ${u.messageCount} msgs, ${u.commandCount} cmds`,
              ),
            ),
          });
        } else {
          embed.setDescription("No user activity data available");
        }
      }

      await interaction.editReply({ embeds: [embed] });
    } catch (error) {
      await interaction.editReply(
        `Failed to fetch analytics: ${error instanceof Error ? error.message : "Unknown error"}`,
      );
    }
  },
});
