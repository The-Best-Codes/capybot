import { Client, Events, type Interaction } from "discord.js";
import { analytics } from "../utils/analytics/index";
import { getModalHandler } from "../utils/commands";

// Slash commands are dispatched (and tracked) by discraft via defineCommand.
export default {
  event: Events.InteractionCreate,
  handler: async (_client: Client, interaction: Interaction) => {
    analytics.trackEvent({ eventName: Events.InteractionCreate });

    if (interaction.isModalSubmit()) {
      await getModalHandler(interaction.customId)?.(interaction);
    }
  },
};
