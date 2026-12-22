import {
  ChannelType, Guild, ThreadAutoArchiveDuration, ThreadChannel,
} from 'discord.js';
import { gameSetWolfdenThreadId } from '../../../global/commands/g.werewolf';
import { WerewolfGameWithPlayers } from '../../../global/utils/werewolf/types';

const F = f(__filename);

// The wolves talk in a private thread under the game channel instead of a channel of their own, so
// the game never has to edit a den's permission overwrites: who's in the den is thread membership.
// Members with Manage Threads (and Administrators) can still see every private thread.
export async function getWolfden(guild: Guild, game: WerewolfGameWithPlayers): Promise<ThreadChannel | null> {
  if (!game.wolfden_thread_id) return null;
  const thread = await guild.channels.fetch(game.wolfden_thread_id).catch(() => null);
  return thread?.isThread() ? thread : null;
}

// Opens the den on the first night (or again, if someone deleted it mid-game), then makes its
// membership the living wolves: a wolf who has died is removed so they can't keep advising the pack.
export async function openWolfden(guild: Guild, game: WerewolfGameWithPlayers): Promise<ThreadChannel | null> {
  let den = await getWolfden(guild, game);
  if (!den) {
    const town = await guild.channels.fetch(game.channel_id).catch(() => null);
    if (town?.type !== ChannelType.GuildText) {
      log.warn(F, `Werewolf game ${game.id} can't open a wolf den: its channel is gone or isn't a text channel.`);
      return null;
    }
    den = await town.threads.create({
      name: 'Wolf den',
      type: ChannelType.PrivateThread,
      invitable: false,
      autoArchiveDuration: ThreadAutoArchiveDuration.OneWeek,
      reason: 'Werewolf: private channel for this game\'s wolves',
    });
    await gameSetWolfdenThreadId(game.id, den.id);
  } else if (den.archived) {
    await den.setArchived(false);
  }

  const thread = den;
  const wolves = game.werewolf_players.filter(p => p.team === 'WOLVES');
  await Promise.all(wolves.map(wolf => (wolf.is_alive
    ? thread.members.add(wolf.discord_id)
    : thread.members.remove(wolf.discord_id)
  ).catch(() => null)));
  return thread;
}

// The den is deleted when the game ends: nothing from a game is kept afterwards.
export async function deleteWolfden(guild: Guild, game: WerewolfGameWithPlayers): Promise<void> {
  const den = await getWolfden(guild, game);
  await den?.delete('Werewolf game over').catch(() => null);
}
