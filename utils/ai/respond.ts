import { generateText, stepCountIs, type GenerateTextResult } from "ai";
import type { GuildMember, Message } from "discord.js";
import { globalModel, stripThinking } from "../../clients/ai";
import { analytics } from "../analytics";
import { logger } from "../logger";
import { toolCallStore, type ToolCall } from "../toolCalls";
import { buildContext, resolveToolInput, type ContextRefs } from "./context";
import {
  IGNORE_PHRASE,
  MAX_TOOL_STEPS,
  REPLY_NONE,
  REPLY_PHRASE_REGEX,
  systemInstructions,
} from "./systemPrompt";
import { createTools } from "./tools";

const DISCORD_MESSAGE_LIMIT = 2000;
const TYPING_REFRESH_MS = 8000;

export interface RespondResult {
  /** Whether a text message was sent. */
  responded: boolean;
  /** The model chose [[IGNORE]]. */
  ignored: boolean;
}

/** Splits text into Discord-sized chunks, preferring newline then space boundaries. */
export function splitMessage(text: string, limit = DISCORD_MESSAGE_LIMIT): string[] {
  const chunks: string[] = [];
  let rest = text;
  while (rest.length > limit) {
    let cut = rest.lastIndexOf("\n", limit);
    if (cut < limit / 2) cut = rest.lastIndexOf(" ", limit);
    if (cut < limit / 2) cut = limit;
    chunks.push(rest.slice(0, cut));
    rest = rest.slice(cut).replace(/^[\n ]/, "");
  }
  if (rest) chunks.push(rest);
  return chunks;
}

/** Tool calls from `result`, with short refs in their inputs stored as the real IDs. */
function collectToolCalls(
  result: GenerateTextResult<any, any, any>,
  refs: ContextRefs,
): ToolCall[] {
  const now = Date.now();
  return result.steps.flatMap((step, stepNumber) => {
    const outcomes = new Map<string, { output?: unknown; error?: unknown; isError: boolean }>();
    for (const part of step.content) {
      if (part.type === "tool-result") {
        outcomes.set(part.toolCallId, { output: part.output, isError: false });
      } else if (part.type === "tool-error") {
        outcomes.set(part.toolCallId, { error: String(part.error), isError: true });
      }
    }

    return step.toolCalls.map((call) => {
      const outcome = outcomes.get(call.toolCallId);
      return {
        toolCallId: call.toolCallId,
        toolName: call.toolName,
        input: resolveToolInput(call.input as Record<string, unknown>, refs),
        stepNumber,
        timestamp: now,
        isError: outcome?.isError ?? false,
        ...(outcome?.isError ? { error: outcome.error } : { output: outcome?.output }),
      };
    });
  });
}

/** A tool "succeeded" if it didn't throw and didn't report `success: false`. */
function toolSucceeded(call: ToolCall): boolean {
  if (call.isError) return false;
  const output = call.output as { success?: unknown } | undefined;
  return output?.success !== false;
}

/**
 * Applies an optional [[REPLY:id]] directive. Without one, CapyBot replies to the
 * triggering message, except for randomly overheard ones (as the system prompt says).
 */
async function resolveReplyTarget(
  message: Message,
  text: string,
  reason: string,
  refs: ContextRefs,
): Promise<{ text: string; target: Message | null }> {
  const fallback = reason === "random_overhear" ? null : message;
  const match = text.match(REPLY_PHRASE_REGEX);
  if (!match?.[1]) return { text, target: fallback };

  const replyId = refs.resolve(match[1].trim());
  const stripped = text.replace(REPLY_PHRASE_REGEX, "").trim();

  if (replyId === REPLY_NONE) {
    logger.debug(`AI chose not to reply to any message for ${message.id}`);
    return { text: stripped, target: null };
  }

  const target =
    message.channel.messages.cache.get(replyId) ??
    (await message.channel.messages.fetch(replyId).catch(() => null));
  if (!target) {
    logger.warn(
      `AI specified invalid reply target ${replyId}, falling back to default for ${message.id}`,
    );
    return { text: stripped, target: fallback };
  }

  logger.debug(`AI chose to reply to message ${replyId} instead of ${message.id}`);
  return { text: stripped, target };
}

async function send(message: Message, target: Message | null, text: string) {
  const [first, ...rest] = splitMessage(text);
  if (!first) return;

  if (target) {
    await target.reply({
      content: first,
      allowedMentions: { repliedUser: false, parse: [] },
      failIfNotExists: false,
    });
  } else if ("send" in message.channel) {
    await message.channel.send({ content: first, allowedMentions: { parse: [] } });
  }

  for (const chunk of rest) {
    if ("send" in message.channel) {
      await message.channel.send({ content: chunk, allowedMentions: { parse: [] } });
    }
  }
}

async function getMember(message: Message): Promise<GuildMember | null> {
  if (!message.guild) return null;
  return message.member ?? (await message.guild.members.fetch(message.author.id).catch(() => null));
}

/** Generates CapyBot's answer to `message`, sends it, and records AI analytics and tool calls. */
export async function respond(
  message: Message,
  reason: string,
  explicit: boolean,
): Promise<RespondResult> {
  let typing: ReturnType<typeof setInterval> | undefined;
  if (explicit && "sendTyping" in message.channel) {
    const channel = message.channel;
    channel.sendTyping().catch(() => {});
    typing = setInterval(() => channel.sendTyping().catch(() => {}), TYPING_REFRESH_MS);
  }

  try {
    const { text: context, refs } = await buildContext(message);
    logger.debug(`Processing msg ${message.id}. Reason: ${reason}`);

    const member = await getMember(message);
    const scope = message.guild && member ? { guild: message.guild, member } : null;

    const aiStart = Date.now();
    let result: GenerateTextResult<any, any, any>;
    try {
      result = await generateText({
        model: globalModel,
        prompt: context,
        system: systemInstructions,
        tools: createTools(message.channel, scope, refs),
        stopWhen: stepCountIs(MAX_TOOL_STEPS),
      });
    } catch (error) {
      analytics.trackAI({
        messageId: message.id,
        modelUsed: globalModel.modelId,
        toolCallCount: 0,
        toolsUsed: [],
        stepCount: 0,
        generationTime: Date.now() - aiStart,
        success: false,
        error: error instanceof Error ? error.message : String(error),
        decisionReason: reason,
      });
      throw error;
    }
    const generationTime = Date.now() - aiStart;

    const toolCalls = collectToolCalls(result, refs);
    if (toolCalls.length > 0) {
      try {
        toolCallStore.save(message.id, toolCalls);
      } catch (error) {
        logger.error(`Failed to save tool calls for message ${message.id}: ${error}`);
      }
    }

    let text = stripThinking(result.text);
    const ignored = text.includes(IGNORE_PHRASE);

    analytics.trackAI({
      messageId: message.id,
      modelUsed: globalModel.modelId,
      promptTokens: result.totalUsage.inputTokens,
      completionTokens: result.totalUsage.outputTokens,
      totalTokens: result.totalUsage.totalTokens,
      toolCallCount: toolCalls.length,
      toolsUsed: [...new Set(toolCalls.map((call) => call.toolName))],
      toolCalls: toolCalls.map((call) => ({
        toolName: call.toolName,
        success: toolSucceeded(call),
      })),
      stepCount: result.steps.length,
      generationTime,
      success: true,
      decisionReason: ignored ? "ignored" : reason,
    });

    if (ignored) {
      logger.info(`AI Decided to ignore message: ${message.id}`);
      return { responded: false, ignored: true };
    }

    const reply = await resolveReplyTarget(message, text, reason, refs);
    text = reply.text;

    if (text) {
      await send(message, reply.target, text);
    } else {
      logger.info(`No text generated for message ${message.id}`);
    }

    return { responded: !!text, ignored: false };
  } finally {
    clearInterval(typing);
  }
}
