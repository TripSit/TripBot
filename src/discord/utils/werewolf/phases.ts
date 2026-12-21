import {
  ActionRowBuilder, ButtonBuilder, Guild, InteractionEditReplyOptions, TextChannel,
} from 'discord.js';
import { werewolf_team } from '@db/tripbot';
import {
  gameAdvancePhase,
  gameEnd,
  gameGetById,
  gameSetWolfMessageId,
  diaryGet,
  isGameIdle,
  resolveDayHang,
  resolveNightKill,
  checkWinCondition,
  werewolfRequiredPlayers,
} from '../../../global/commands/g.werewolf';
import { WerewolfGameWithPlayers } from '../../../global/utils/werewolf/types';
import { buttonRows, WerewolfButton } from './buttons';
import {
  afternoonEmbed,
  endEmbed,
  eveningEmbed,
  hunterRevengeEmbed,
  lobbyEmbed,
  morningEmbed,
  nightTownEmbed,
  nightWolfEmbed,
} from './embeds';
import {
  muteTown, restrictWolfden, resetWerewolfChannels, unmuteTown,
} from './permissions';

const F = f(__filename);

// The town channel is wherever /werewolf was actually invoked (game.channel_id), not a fixed env
// constant - a guild could plausibly run the game in more than one channel over time.
async function getTownChannel(guild: Guild, game: WerewolfGameWithPlayers): Promise<TextChannel | null> {
  return await guild.channels.fetch(game.channel_id).catch(() => null) as TextChannel | null;
}

// The wolf den is captured on the game row when the lobby opens: the configured channel in production,
// or the one chosen with /werewolf's `den` option elsewhere.
async function getWolfdenChannel(guild: Guild, game: WerewolfGameWithPlayers): Promise<TextChannel | null> {
  if (!game.wolfden_channel_id) {
    log.warn(F, `Werewolf game ${game.id} has no wolfden_channel_id configured - skipping wolf den update.`);
    return null;
  }
  return await guild.channels.fetch(game.wolfden_channel_id).catch(() => null) as TextChannel | null;
}

function roleRow(): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(WerewolfButton.role);
}

async function hunterCanStillShoot(gameId: string, deadDiscordId: string | null): Promise<boolean> {
  if (!deadDiscordId) return false;
  const game = await gameGetById(gameId);
  const dead = game.werewolf_players.find(p => p.discord_id === deadDiscordId);
  return dead?.role === 'HUNTER' && game.werewolf_players.some(p => p.is_alive);
}

async function editGameMessage(
  guild: Guild,
  game: WerewolfGameWithPlayers,
  payload: InteractionEditReplyOptions,
): Promise<void> {
  if (!game.message_id) return;
  const townChannel = await getTownChannel(guild, game);
  if (!townChannel) return;
  const message = await townChannel.messages.fetch(game.message_id).catch(() => null);
  if (!message) return;
  await message.edit(payload);
}

export function renderLobby(game: WerewolfGameWithPlayers, guild: Guild): InteractionEditReplyOptions {
  const buttons = new ActionRowBuilder<ButtonBuilder>()
    .addComponents(WerewolfButton.join, WerewolfButton.leave, WerewolfButton.how);

  if (game.werewolf_players.length >= werewolfRequiredPlayers) {
    buttons.addComponents(WerewolfButton.start);
  }

  return {
    embeds: [lobbyEmbed(game, guild, werewolfRequiredPlayers)],
    components: [buttons],
  };
}

// Renders the night phase: mutes #town, restricts #wolves to living wolves, posts the kill-vote message.
// Assumes the game's phase/phase_end_time have already been set to NIGHT by the caller.
export async function renderNightPhase(gameId: string, guild: Guild): Promise<void> {
  const game = await gameGetById(gameId);

  await muteTown(guild, game.channel_id);

  const wolves = game.werewolf_players.filter(p => p.team === 'WOLVES');
  const aliveWolves = wolves.filter(p => p.is_alive);
  await restrictWolfden(guild, game.wolfden_channel_id, wolves);

  const townButtons = new ActionRowBuilder<ButtonBuilder>().addComponents(WerewolfButton.role, WerewolfButton.diary);
  if (game.werewolf_players.some(p => p.role === 'SEER' && p.is_alive)) {
    townButtons.addComponents(WerewolfButton.peek);
  }
  if (game.werewolf_players.some(p => p.role === 'DOCTOR' && p.is_alive)) {
    townButtons.addComponents(WerewolfButton.protect);
  }

  await editGameMessage(guild, game, {
    embeds: [nightTownEmbed(game)],
    components: [townButtons],
  });

  const aliveTownsfolk = game.werewolf_players.filter(p => p.team !== 'WOLVES' && p.is_alive);
  const killButtons = aliveTownsfolk.map(player => WerewolfButton.kill(
    player.discord_id,
    guild.members.cache.get(player.discord_id)?.displayName ?? player.discord_id,
  ));

  const wolfdenChannel = await getWolfdenChannel(guild, game);
  if (!wolfdenChannel) return;

  const wolfMentions = aliveWolves.map(p => `<@${p.discord_id}>`).join(' ');
  const wolfMessage = await wolfdenChannel.send({
    content: wolfMentions,
    embeds: [nightWolfEmbed(game)],
    components: buttonRows(killButtons),
  });
  await gameSetWolfMessageId(gameId, wolfMessage.id);
}

// Posts the revenge prompt if the player who just died was the Hunter. `game` must reflect the
// post-death state (fetched after the kill/hang was applied) so "other living players" is accurate.
async function maybePostHunterRevenge(
  guild: Guild,
  game: WerewolfGameWithPlayers,
  deadDiscordId: string,
): Promise<void> {
  const deadPlayer = game.werewolf_players.find(p => p.discord_id === deadDiscordId);
  if (deadPlayer?.role !== 'HUNTER') return;

  const townChannel = await getTownChannel(guild, game);
  if (!townChannel) return;

  const targets = game.werewolf_players.filter(p => p.is_alive && p.discord_id !== deadDiscordId);
  if (targets.length === 0) return;

  const revengeButtons = targets.map(target => WerewolfButton.revenge(
    deadDiscordId,
    target.discord_id,
    guild.members.cache.get(target.discord_id)?.displayName ?? target.discord_id,
  ));

  await townChannel.send({
    embeds: [hunterRevengeEmbed(guild, deadDiscordId)],
    components: buttonRows(revengeButtons),
  });
}

// A null winningTeam means the game was called off for going too long without a death.
export async function advanceToEnd(
  game: WerewolfGameWithPlayers,
  guild: Guild,
  winningTeam: werewolf_team | null,
  finalVictim?: { discordId: string; diary: string[] },
): Promise<void> {
  await editGameMessage(guild, game, {
    embeds: [endEmbed(guild, winningTeam, game.werewolf_players, finalVictim)],
    components: [],
  });

  await resetWerewolfChannels(
    guild,
    game.channel_id,
    game.wolfden_channel_id,
    game.werewolf_players.map(p => p.discord_id),
  );
  await gameEnd(game.id);
}

async function advanceToMorning(game: WerewolfGameWithPlayers, guild: Guild): Promise<void> {
  const { victimId, wasProtected } = await resolveNightKill(game.id, game.day);
  const victimDiary = victimId ? await diaryGet(game.id, victimId, game.day) : [];

  // A Hunter killed in the night still gets their shot, and it can change the outcome, so the game
  // carries on into the day for them. The revenge handler and the evening both re-check the win.
  const winningTeam = await checkWinCondition(game.id);
  if (winningTeam && !(await hunterCanStillShoot(game.id, victimId))) {
    // The night kill already decided it - skip the discussion/vote phases entirely instead of
    // making everyone sit through a pointless day cycle before the bot admits the game is over.
    const updatedGame = await gameGetById(game.id);
    await advanceToEnd(
      updatedGame,
      guild,
      winningTeam,
      victimId ? { discordId: victimId, diary: victimDiary } : undefined,
    );
    return;
  }

  await gameAdvancePhase(game.id, 'MORNING');
  const updatedGame = await gameGetById(game.id);

  const deadIds = updatedGame.werewolf_players.filter(p => !p.is_alive).map(p => p.discord_id);
  await unmuteTown(guild, updatedGame.channel_id, deadIds);

  await editGameMessage(guild, updatedGame, {
    embeds: [morningEmbed(updatedGame, guild, victimId, victimDiary, wasProtected)],
    components: [roleRow()],
  });

  if (updatedGame.wolf_message_id) {
    const wolfdenChannel = await getWolfdenChannel(guild, updatedGame);
    const wolfMessage = await wolfdenChannel?.messages.fetch(updatedGame.wolf_message_id).catch(() => null);
    await wolfMessage?.edit({ content: '', components: [] });
  }

  if (victimId) {
    await maybePostHunterRevenge(guild, updatedGame, victimId);
  }
}

async function advanceToAfternoon(game: WerewolfGameWithPlayers, guild: Guild): Promise<void> {
  await gameAdvancePhase(game.id, 'AFTERNOON');
  const updatedGame = await gameGetById(game.id);

  const hangButtons = updatedGame.werewolf_players.filter(p => p.is_alive).map(player => WerewolfButton.hang(
    player.discord_id,
    guild.members.cache.get(player.discord_id)?.displayName ?? player.discord_id,
  ));

  await editGameMessage(guild, updatedGame, {
    embeds: [afternoonEmbed(updatedGame)],
    components: [...buttonRows(hangButtons), roleRow()],
  });
}

async function advanceToEvening(game: WerewolfGameWithPlayers, guild: Guild): Promise<void> {
  const suspectId = await resolveDayHang(game.id, game.day);
  const suspectDiary = suspectId ? await diaryGet(game.id, suspectId, game.day) : [];

  await gameAdvancePhase(game.id, 'EVENING');
  const updatedGame = await gameGetById(game.id);

  const suspectPlayer = suspectId ? updatedGame.werewolf_players.find(p => p.discord_id === suspectId) ?? null : null;

  await editGameMessage(guild, updatedGame, {
    embeds: [eveningEmbed(updatedGame, guild, suspectId, suspectPlayer?.role ?? null, suspectDiary)],
    components: [roleRow()],
  });

  if (suspectId) {
    await maybePostHunterRevenge(guild, updatedGame, suspectId);
  }
}

async function advanceFromEvening(game: WerewolfGameWithPlayers, guild: Guild): Promise<void> {
  // Checked now rather than when the hanging happened, so a hung Hunter's revenge is counted.
  const winningTeam = await checkWinCondition(game.id);
  if (winningTeam || isGameIdle(game)) {
    await advanceToEnd(game, guild, winningTeam);
    return;
  }

  await gameAdvancePhase(game.id, 'NIGHT', { incrementDay: true });
  await renderNightPhase(game.id, guild);
}

// Single dispatcher the timer poller uses to advance a game whose phase_end_time has passed.
export async function werewolfAdvancePhase(game: WerewolfGameWithPlayers, guild: Guild): Promise<void> {
  log.debug(F, `Advancing werewolf game ${game.id} (guild ${game.guild_id}) out of ${game.phase}`);

  switch (game.phase) {
    case 'NIGHT':
      await advanceToMorning(game, guild);
      break;
    case 'MORNING':
      await advanceToAfternoon(game, guild);
      break;
    case 'AFTERNOON':
      await advanceToEvening(game, guild);
      break;
    case 'EVENING':
      await advanceFromEvening(game, guild);
      break;
    default:
      break;
  }
}
