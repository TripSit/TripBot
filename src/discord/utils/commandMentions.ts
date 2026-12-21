import {
  ApplicationCommand,
  ApplicationCommandType,
  Client,
  Collection,
  Guild,
} from 'discord.js';

const F = f(__filename);

// Command ids only change when the bot redeploys its commands, so an hour-old copy is fine
const CACHE_MS = 60 * 60 * 1000;

const cache = new Map<string, { ids: Map<string, string>; fetchedAt: number }>();

// Writes a command as a clickable mention, or as plain `/name` when its id is unknown
export type CommandMention = (command: string) => string;

async function commandIds(
  scope: string,
  fetchCommands: () => Promise<Collection<string, ApplicationCommand>>,
): Promise<Map<string, string>> {
  const cached = cache.get(scope);
  if (cached && Date.now() - cached.fetchedAt < CACHE_MS) return cached.ids;
  try {
    const commands = await fetchCommands();
    const ids = new Map(
      [...commands.values()]
        .filter(command => command.type === ApplicationCommandType.ChatInput)
        .map(command => [command.name, command.id]),
    );
    cache.set(scope, { ids, fetchedAt: Date.now() });
    return ids;
  } catch (error) {
    log.error(F, `Could not fetch the ${scope} commands: ${error}`);
    return new Map();
  }
}

/**
 * Looks up this bot's registered slash commands, globally and in `guild`, and returns a function that writes
 * "name" or "name subcommand" as a mention Discord renders as a clickable command.
 */
export async function commandMentions(client: Client, guild: Guild | null): Promise<CommandMention> {
  const { application } = client;
  const globalIds = application
    ? await commandIds('global', () => application.commands.fetch())
    : new Map<string, string>();
  const guildIds = guild
    ? await commandIds(guild.id, () => guild.commands.fetch())
    : new Map<string, string>();
  return command => {
    const [name] = command.split(' ');
    const id = guildIds.get(name) ?? globalIds.get(name);
    return id ? `</${command}:${id}>` : `\`/${command}\``;
  };
}

// For tests
export function clearCommandMentionCache(): void {
  cache.clear();
}
