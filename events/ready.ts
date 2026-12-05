import { ActivityType, Client, Events } from "discord.js";
import { analytics } from "../utils/analytics/index";
import { logger } from "../utils/logger";

export default {
  event: Events.ClientReady,
  handler: (client: Client) => {
    analytics.trackEvent({ eventName: Events.ClientReady });

    if (!client.user) {
      logger.error("Client user is not set.");
      return;
    }

    try {
      logger.info("Setting presence...");
      client.user.setPresence({
        activities: [
          { name: "chilling", state: "chillin' like a capybot", type: ActivityType.Custom },
        ],
        status: "online",
      });
      logger.success("Presence set.");
    } catch (err) {
      logger.error("Error setting presence:", err);
    }
  },
};
