// Loads .env before anything reads process.env. Import this module first.
import "dotenv/config";
import path from "path";

export const DATA_DIR = path.join(process.cwd(), "data");

export const env = {
  get discordToken() {
    return process.env.DISCORD_TOKEN;
  },
  get discordAppId() {
    return process.env.DISCORD_APP_ID;
  },
  get aiApiKey() {
    return process.env.AI_API_KEY;
  },
  get aiBaseUrl() {
    return process.env.AI_BASE_URL || "";
  },
  get aiGlobalModel() {
    return process.env.AI_GLOBAL_MODEL || "gemini-4-hydrogen";
  },
  get aiAttachmentModel() {
    return process.env.AI_ATTACHMENT_MODEL || process.env.AI_GLOBAL_MODEL || "gemini-4-hydrogen";
  },
  /** Optional: none, minimal, low, medium, high or xhigh. Unset uses the model's default. */
  get aiReasoningEffort() {
    return (process.env.AI_REASONING_EFFORT || undefined) as
      | "none"
      | "minimal"
      | "low"
      | "medium"
      | "high"
      | "xhigh"
      | undefined;
  },
  get devAuthSecret() {
    return process.env.DEV_AUTH_SECRET;
  },
  get dashboardPort() {
    return parseInt(process.env.DASHBOARD_PORT || "3000", 10);
  },
};

export const DEVELOPER_ID = "1154823189164199936";
export const CAPYBARA_EMOJI_NAME = "capybara";
export const CAPYBARA_EMOJI_ID = "1515518843420676136";
export const CAPYBARA_EMOJI = `<:${CAPYBARA_EMOJI_NAME}:${CAPYBARA_EMOJI_ID}>`;
