import type {
  ChatInputCommandInteraction,
  ModalSubmitInteraction,
  SlashCommandBuilder,
  SlashCommandOptionsOnlyBuilder,
} from "discord.js";
import { analytics } from "./analytics";

type ModalHandler = (interaction: ModalSubmitInteraction) => Promise<void>;

/** Modal handlers keyed by the part of the custom ID before the first ":". */
const modalHandlers = new Map<string, ModalHandler>();

export function getModalHandler(customId: string): ModalHandler | undefined {
  return modalHandlers.get(customId.split(":")[0] ?? customId);
}

interface CommandDefinition {
  data: SlashCommandBuilder | SlashCommandOptionsOnlyBuilder;
  execute: (interaction: ChatInputCommandInteraction) => Promise<void>;
  /** Modal submit handlers owned by this command, keyed by custom ID prefix. */
  modals?: Record<string, ModalHandler>;
}

/**
 * Wraps a slash command in the shape discraft expects and records its
 * outcome and duration. Errors are re-thrown so discraft still replies.
 */
export function defineCommand({ data, execute, modals }: CommandDefinition) {
  for (const [prefix, handler] of Object.entries(modals ?? {})) {
    modalHandlers.set(prefix, handler);
  }

  return {
    data,
    async execute({ interaction }: { interaction: ChatInputCommandInteraction }) {
      const start = Date.now();
      let error: unknown;
      try {
        await execute(interaction);
      } catch (err) {
        error = err;
        throw err;
      } finally {
        const options = Object.fromEntries(
          interaction.options.data.map((option) => [option.name, option.value]),
        );
        analytics.trackCommand({
          commandName: interaction.commandName,
          userId: interaction.user.id,
          username: interaction.user.username,
          guildId: interaction.guildId,
          channelId: interaction.channelId,
          success: error === undefined,
          ...(error !== undefined && {
            error: error instanceof Error ? error.message : String(error),
          }),
          executionTime: Date.now() - start,
          ...(Object.keys(options).length > 0 && { options }),
        });
      }
    },
  };
}

/** Accepts a message ID or a message link; returns the ID if it looks like a snowflake. */
export function parseMessageId(input: string): string | null {
  const candidate = input.trim().split("/").pop() ?? "";
  return /^\d{17,20}$/.test(candidate) ? candidate : null;
}
