import type { Tool } from "ai";
import type { TextBasedChannel } from "discord.js";
import { resolveToolInput, type ContextRefs } from "../context";
import { createAddReactionsTool } from "./addReactions";
import { createBrowseWebTool } from "./browseWeb";
import { createGenerateImageTool } from "./generateImage";
import { createGetAttachmentDescriptionTool } from "./getAttachmentDescription";
import { createSearchWebTool } from "./searchWeb";
import type { ServerScope } from "./server/access";
import { createGetServerChannelTool } from "./server/getServerChannel";
import { createGetServerMessageTool } from "./server/getServerMessage";
import { createGetServerUserTool } from "./server/getServerUser";
import { createSearchServerChannelsTool } from "./server/searchServerChannels";
import { createSearchServerMessagesTool } from "./server/searchServerMessages";
import { createSearchServerUsersTool } from "./server/searchServerUsers";

/** Drops null, false and empty values from a tool's output (keeping `success`) to save tokens. */
const prune = (output: unknown) =>
  JSON.parse(
    JSON.stringify(output ?? null, (key, v) =>
      key !== "success" && (v == null || v === false || v === "" || v?.length === 0)
        ? undefined
        : v,
    ),
  );

/**
 * Tools available while answering a message. Server lookup tools are only
 * offered inside a server, scoped to what the triggering member can see. Refs (m12, a3) resolve first.
 */
export function createTools(
  channel: TextBasedChannel,
  scope: ServerScope | null,
  refs: ContextRefs,
): Record<string, Tool> {
  const tools: Record<string, Tool> = {
    addReactions: createAddReactionsTool(channel),
    browseWeb: createBrowseWebTool(),
    getAttachmentDescription: createGetAttachmentDescriptionTool(),
    generateImage: createGenerateImageTool(),
    searchWeb: createSearchWebTool(),
    ...(scope && {
      getServerChannel: createGetServerChannelTool(scope),
      searchServerChannels: createSearchServerChannelsTool(scope),
      getServerMessage: createGetServerMessageTool(scope),
      searchServerMessages: createSearchServerMessagesTool(scope),
      getServerUser: createGetServerUserTool(scope),
      searchServerUsers: createSearchServerUsersTool(scope),
    }),
  };
  for (const t of Object.values(tools)) {
    const execute = t.execute;
    if (execute) {
      t.execute = async (input, options) =>
        prune(await execute(resolveToolInput(input, refs), options));
    }
  }
  return tools;
}
