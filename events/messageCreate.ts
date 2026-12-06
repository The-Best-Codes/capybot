import { APICallError } from "ai";
import { ChannelType, Client, Events, type Message } from "discord.js";
import { respond } from "../utils/ai/respond";
import { analytics } from "../utils/analytics/index";
import { checkDevAuth } from "../utils/auth/devAuth";
import { hasPermission } from "../utils/auth/permissions";
import { conversationManager, EXPLICIT_REASONS } from "../utils/conversation/manager";
import { logger } from "../utils/logger";

/** DMs are limited to logged-in developers with the `dm` permission. */
async function allowDM(message: Message): Promise<boolean> {
  const auth = checkDevAuth(message.author.id, message.author.username);
  if (!auth.loggedIn) {
    await message.reply(
      "Sign in as a CapyBot developer to use CapyBot in DMs. Use `/dev_login` in a server first.",
    );
    return false;
  }
  if (!hasPermission(auth.permissions, "dm")) {
    await message.reply(
      "Your developer key does not have permission to use DMs. Contact an admin to update your key permissions.",
    );
    return false;
  }
  logger.debug(`Dev DM from ${message.author.username}: ${message.id}`);
  return true;
}

async function isReplyTo(message: Message, userId: string): Promise<boolean> {
  const referenceId = message.reference?.messageId;
  if (!referenceId) return false;
  const replied =
    message.channel.messages.cache.get(referenceId) ??
    (await message.channel.messages.fetch(referenceId).catch(() => null));
  return replied?.author.id === userId;
}

export default {
  event: Events.MessageCreate,
  handler: async (client: Client, message: Message) => {
    analytics.trackEvent({ eventName: Events.MessageCreate });

    if (message.author.bot) return;

    const botId = client.user!.id;
    const isDM = message.channel.type === ChannelType.DM;
    if (isDM && !(await allowDM(message))) return;

    const isMentioned = message.mentions.has(botId);
    const isReplyToBot = isDM || (await isReplyTo(message, botId));
    const decision = conversationManager.shouldProcess(message, botId, isMentioned, isReplyToBot);

    const base = {
      messageId: message.id,
      userId: message.author.id,
      channelId: message.channelId,
      guildId: message.guildId,
      isDM,
      isMentioned,
      isReply: isReplyToBot,
      processReason: decision.reason,
      processed: decision.process,
      messageLength: message.content.length,
      hasAttachments: message.attachments.size > 0,
      attachmentCount: message.attachments.size,
    };

    if (!decision.process) {
      analytics.trackMessage({ ...base, responseGenerated: false });
      return;
    }

    const start = Date.now();
    conversationManager.startGenerating(message.channelId);
    try {
      const result = await respond(message, decision.reason, EXPLICIT_REASONS.has(decision.reason));
      if (!result.ignored)
        conversationManager.markInteraction(message.channelId, message.author.id);
      analytics.trackMessage({
        ...base,
        responseGenerated: result.responded,
        responseTime: Date.now() - start,
      });
    } catch (error) {
      const body = APICallError.isInstance(error) ? `\n${error.responseBody}` : "";
      logger.error(`Error generating AI response: ${error}${body}`);
      analytics.trackMessage({
        ...base,
        responseGenerated: false,
        responseTime: Date.now() - start,
        error: error instanceof Error ? error.message : String(error),
      });
    } finally {
      conversationManager.stopGenerating(message.channelId);
    }
  },
};
