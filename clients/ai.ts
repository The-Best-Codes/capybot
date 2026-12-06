import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { wrapLanguageModel } from "ai";
import { env } from "../utils/config";

export const aiProvider = createOpenAICompatible({
  name: "openai-compatible",
  apiKey: env.aiApiKey,
  baseURL: env.aiBaseUrl,
  includeUsage: true,
});

/** Applies AI_REASONING_EFFORT when it is set; otherwise the model's default is used. */
function model(id: string) {
  const reasoning = env.aiReasoningEffort;
  const base = aiProvider(id);
  if (!reasoning) return base;
  return wrapLanguageModel({
    model: base,
    middleware: {
      specificationVersion: "v4",
      transformParams: async ({ params }) => ({
        ...params,
        reasoning: params.reasoning ?? reasoning,
      }),
    },
  });
}

export const globalModel = model(env.aiGlobalModel);
export const attachmentModel = model(env.aiAttachmentModel);

/** Strips a leading `<think>…</think>` block some models emit. */
export function stripThinking(text: string): string {
  return text.replace(/^<think>[\s\S]*?<\/think>\s*/, "");
}
