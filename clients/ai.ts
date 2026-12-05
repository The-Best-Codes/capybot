import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { env } from "../utils/config";

export const aiProvider = createOpenAICompatible({
  name: "openai-compatible",
  apiKey: env.aiApiKey,
  baseURL: env.aiBaseUrl,
  includeUsage: true,
});

export const globalModel = aiProvider(env.aiGlobalModel);
export const attachmentModel = aiProvider(env.aiAttachmentModel);

/** Strips a leading `<think>…</think>` block some models emit. */
export function stripThinking(text: string): string {
  return text.replace(/^<think>[\s\S]*?<\/think>\s*/, "");
}
