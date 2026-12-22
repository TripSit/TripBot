import { Guild, TextChannel } from 'discord.js';

const F = f(__filename);

async function getChannel(
  guild: Guild,
  channelId: string | null | undefined,
  label: string,
): Promise<TextChannel | null> {
  if (!channelId) {
    log.warn(F, `No ${label} channel configured for this game - skipping permission update.`);
    return null;
  }
  return await guild.channels.fetch(channelId).catch(() => null) as TextChannel | null;
}

// Silence #town for everyone - called at the start of the night phase.
export async function muteTown(guild: Guild, townChannelId: string): Promise<void> {
  const townChannel = await getChannel(guild, townChannelId, 'town');
  if (!townChannel) return;

  await townChannel.permissionOverwrites.edit(guild.roles.everyone, { SendMessages: false });
}

// Let living players talk in #town again, keeping dead players muted - called at the start of a day phase.
export async function unmuteTown(guild: Guild, townChannelId: string, deadDiscordIds: string[]): Promise<void> {
  const townChannel = await getChannel(guild, townChannelId, 'town');
  if (!townChannel) return;

  await townChannel.permissionOverwrites.edit(guild.roles.everyone, { SendMessages: true });

  await Promise.all(deadDiscordIds.map(discordId => townChannel.permissionOverwrites.edit(
    discordId,
    { SendMessages: false },
  )));
}

// Clear the game's permission overwrites from #town - called when a game ends.
export async function resetTownChannel(guild: Guild, townChannelId: string, playerDiscordIds: string[]): Promise<void> {
  const townChannel = await getChannel(guild, townChannelId, 'town');
  if (!townChannel) return;

  await townChannel.permissionOverwrites.edit(guild.roles.everyone, { SendMessages: null });
  await Promise.all(playerDiscordIds.map(
    discordId => townChannel.permissionOverwrites.delete(discordId).catch(() => null),
  ));
}
