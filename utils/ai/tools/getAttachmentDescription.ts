import { generateText, tool } from "ai";
import { z } from "zod";
import { attachmentModel } from "../../../clients/ai";
import { logger } from "../../logger";
import { readLimited, safeFetch } from "./safeFetch";

const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;

const DEFAULT_PROMPT =
  "Give a very verbose description of this attachment. Describe all visible elements, content, and any other notable details.";

const EXTENSION_MEDIA_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  svg: "image/svg+xml",
  pdf: "application/pdf",
  txt: "text/plain",
  md: "text/markdown",
  json: "application/json",
  xml: "application/xml",
  mp4: "video/mp4",
  webm: "video/webm",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  ogg: "audio/ogg",
};

function usable(mediaType: string | null | undefined): string | undefined {
  const base = mediaType?.split(";")[0]?.trim().toLowerCase();
  return base && base !== "application/octet-stream" ? base : undefined;
}

/** Caller's hint, then the server's Content-Type, then the URL's extension, then image/png. */
function detectMediaType(url: string, provided?: string, served?: string | null): string {
  const extension = new URL(url).pathname.split(".").pop()?.toLowerCase() ?? "";
  return usable(provided) ?? usable(served) ?? EXTENSION_MEDIA_TYPES[extension] ?? "image/png";
}

export const createGetAttachmentDescriptionTool = () =>
  tool({
    description:
      "Get a summary/description of an attachment from a URL. Fetches the file and uses AI to analyze it.",
    inputSchema: z.object({
      url: z.string().describe("The URL of the attachment to describe"),
      mediaType: z
        .string()
        .optional()
        .describe("The MIME type of the file (e.g., 'image/png', 'application/pdf')"),
      customPrompt: z
        .string()
        .optional()
        .describe(
          "Optional custom prompt to use when describing the attachment. If not provided, uses a default verbose description prompt.",
        ),
    }),
    execute: async ({ url, mediaType, customPrompt }) => {
      try {
        const response = await safeFetch(url, { signal: AbortSignal.timeout(30000) });
        if (!response.ok) {
          await response.body?.cancel();
          return { success: false, error: `HTTP ${response.status} ${response.statusText}` };
        }
        const data = await readLimited(response, MAX_ATTACHMENT_BYTES);

        const result = await generateText({
          model: attachmentModel,
          messages: [
            {
              role: "user",
              content: [
                { type: "text", text: customPrompt || DEFAULT_PROMPT },
                {
                  type: "file",
                  data,
                  mediaType: detectMediaType(url, mediaType, response.headers.get("content-type")),
                },
              ],
            },
          ],
          maxOutputTokens: 2048,
        });

        return { success: true, summary: result.text };
      } catch (error) {
        logger.error("Error generating attachment description:", error);
        return {
          success: false,
          error: error instanceof Error ? error.message : "Unknown error",
        };
      }
    },
  });
