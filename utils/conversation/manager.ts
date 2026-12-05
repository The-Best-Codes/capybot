import { Collection, type Message } from "discord.js";

const CONFIG = {
  HOT_WINDOW_MS: 10 * 1000,
  REACTION_WINDOW_MS: 5 * 1000,
  OVERHEAR_RATE: 0.02,
  TRIGGER_KEYWORDS: [] as string[],
  MAX_MESSAGE_DISTANCE: 5,
};

/** Reasons that mean the message was addressed to CapyBot directly. */
export const EXPLICIT_REASONS = new Set(["explicit_ping", "keyword_trigger"]);

interface ChannelState {
  lastBotMessageTime: number;
  lastRepliedToUserId: string | null;
  /** Generations currently running in this channel. */
  generating: number;
}

class ConversationManager {
  private states = new Collection<string, ChannelState>();

  private state(channelId: string): ChannelState {
    let state = this.states.get(channelId);
    if (!state) {
      state = { lastBotMessageTime: 0, lastRepliedToUserId: null, generating: 0 };
      this.states.set(channelId, state);
    }
    return state;
  }

  public startGenerating(channelId: string) {
    this.state(channelId).generating++;
  }

  public stopGenerating(channelId: string) {
    const state = this.state(channelId);
    state.generating = Math.max(0, state.generating - 1);
  }

  public markInteraction(channelId: string, userId: string) {
    const state = this.state(channelId);
    state.lastBotMessageTime = Date.now();
    state.lastRepliedToUserId = userId;
  }

  public shouldProcess(
    message: Message,
    botId: string,
    isMentioned: boolean,
    isReplyToBot: boolean,
  ): { process: boolean; reason: string } {
    const { channel, author, content } = message;

    // Always process explicit interactions
    if (isMentioned || isReplyToBot) {
      return { process: true, reason: "explicit_ping" };
    }

    const lowerContent = content.toLowerCase();
    if (CONFIG.TRIGGER_KEYWORDS.some((kw) => lowerContent.includes(kw))) {
      return { process: true, reason: "keyword_trigger" };
    }

    // Random chance to "overhear"
    if (content.length > 10 && Math.random() < CONFIG.OVERHEAR_RATE) {
      return { process: true, reason: "random_overhear" };
    }

    const state = this.states.get(channel.id);
    if (!state) return { process: false, reason: "cold_channel" };

    if (state.generating > 0) {
      return { process: false, reason: "busy_generating" };
    }

    const timeSinceLastMsg = Date.now() - state.lastBotMessageTime;
    if (timeSinceLastMsg >= CONFIG.HOT_WINDOW_MS) {
      return { process: false, reason: "cold_channel" };
    }

    // Only continue if the bot spoke within the last few messages
    const botSpokeRecently = channel.messages.cache
      .filter((m) => m.id !== message.id)
      .sort((a, b) => b.createdTimestamp - a.createdTimestamp)
      .first(CONFIG.MAX_MESSAGE_DISTANCE)
      .some((m) => m.author.id === botId);

    if (!botSpokeRecently) {
      return { process: false, reason: "cold_channel_distance" };
    }

    if (state.lastRepliedToUserId === author.id) {
      return { process: true, reason: "direct_followup" };
    }

    if (timeSinceLastMsg < CONFIG.REACTION_WINDOW_MS) {
      return { process: true, reason: "quick_reaction_from_other" };
    }

    return { process: false, reason: "interruption_outside_window" };
  }
}

export const conversationManager = new ConversationManager();
