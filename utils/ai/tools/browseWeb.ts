import { tool } from "ai";
import { z } from "zod";
import TurndownService from "turndown";
import { logger } from "../../logger";
import { readLimited, safeFetch } from "./safeFetch";

const MAX_PAGE_BYTES = 10 * 1024 * 1024;

const turndown = new TurndownService({
  headingStyle: "atx",
  hr: "---",
  bulletListMarker: "-",
  codeBlockStyle: "fenced",
  emDelimiter: "*",
  strongDelimiter: "**",
  linkStyle: "inlined",
  linkReferenceStyle: "full",
});

const browserHeaders = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  Accept:
    "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8",
  "Accept-Language": "en-US,en;q=0.9",
  "Accept-Encoding": "gzip, deflate, br",
  "Cache-Control": "no-cache",
  Pragma: "no-cache",
  "Sec-Fetch-Dest": "document",
  "Sec-Fetch-Mode": "navigate",
  "Sec-Fetch-Site": "none",
  "Sec-Fetch-User": "?1",
  "Upgrade-Insecure-Requests": "1",
};

function htmlToMarkdown(html: string): string {
  let text = html;

  text = text.replace(/<script[^>]*>[\s\S]*?<\/script\s*>/gi, "");
  text = text.replace(/<style[^>]*>[\s\S]*?<\/style\s*>/gi, "");
  text = text.replace(/<noscript[^>]*>[\s\S]*?<\/noscript\s*>/gi, "");
  text = text.replace(/<!--[\s\S]*?-->/g, "");

  text = turndown.turndown(text);

  text = text.replace(/\n{3,}/g, "\n\n");
  text = text.trim();

  return text;
}

export const createBrowseWebTool = () =>
  tool({
    description:
      "Fetches content from a URL and returns it as Markdown (default) or raw HTML. Use this to browse websites, read documentation, check API responses, or look up information online. Results are limited by default but can be paginated with offset/limit parameters.",
    inputSchema: z.object({
      url: z
        .string()
        .describe("The full URL (including protocol) or attachment ref (e.g. a1) to fetch"),
      format: z
        .enum(["markdown", "html"])
        .optional()
        .default("markdown")
        .describe(
          'Output format: "markdown" converts HTML to readable Markdown (best for most sites), "html" returns raw HTML source',
        ),
      limit: z
        .number()
        .min(1)
        .max(25000)
        .optional()
        .default(2000)
        .describe(
          "Maximum number of characters to return (1-25000). Start small to keep responses manageable, then paginate with offset if you need more.",
        ),
      offset: z
        .number()
        .min(0)
        .optional()
        .default(0)
        .describe(
          "Character offset for pagination. Use 0 for the first page, then set to the previous offset + limit to get the next chunk.",
        ),
    }),
    execute: async ({ url, format, limit, offset }) => {
      try {
        const response = await safeFetch(url, {
          headers: browserHeaders,
          signal: AbortSignal.timeout(15000),
        });

        if (!response.ok) {
          return {
            success: false,
            error: `HTTP ${response.status} ${response.statusText}`,
          };
        }

        const contentType = response.headers.get("content-type") || "";
        const rawText = new TextDecoder().decode(await readLimited(response, MAX_PAGE_BYTES));
        const isHtml = contentType.includes("text/html");
        const finalUrl = response.url;

        let content: string;
        if (format === "html") {
          content = rawText;
        } else if (isHtml) {
          content = htmlToMarkdown(rawText);
        } else {
          content = rawText;
        }

        const totalLength = content.length;
        const sliced = content.slice(offset, offset + limit);

        return {
          success: true,
          content: sliced,
          metadata: {
            url: finalUrl,
            contentType,
            totalLength,
            returnedLength: sliced.length,
            offset,
            limit,
            hasMore: offset + limit < totalLength,
          },
        };
      } catch (error) {
        logger.error("Browse web failed:", error);
        return {
          success: false,
          error: error instanceof Error ? error.message : "Failed to fetch URL",
        };
      }
    },
  });
