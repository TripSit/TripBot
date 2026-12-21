import {
  Colors, EmbedBuilder, Guild, time,
} from 'discord.js';
import { stripIndents } from 'common-tags';
import { werewolf_role, werewolf_team } from '@db/tripbot';
import { WerewolfGameWithPlayers } from '../../../global/utils/werewolf/types';
import { werewolfRoleDef, werewolfRoleRegistry } from '../../../global/utils/werewolf/roles';

function displayName(guild: Guild, discordId: string): string {
  return guild.members.cache.get(discordId)?.displayName ?? discordId;
}

function sortedNames(guild: Guild, discordIds: string[]): string[] {
  return discordIds
    .map(id => displayName(guild, id))
    .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
}

export function lobbyEmbed(game: WerewolfGameWithPlayers, guild: Guild, requiredPlayers: number): EmbedBuilder {
  const players = game.werewolf_players;
  const names = sortedNames(guild, players.map(p => p.discord_id));
  const playersList = names.length > 0 ? `:\n* ${names.join('\n* ')}` : '.';

  const status = players.length >= requiredPlayers
    ? 'You can start the game now!'
    : `You need at least ${requiredPlayers} players to start the game.`;
  const testLine = game.test_role
    ? `\n\nTest game: one townsperson will be the ${werewolfRoleDef(game.test_role).label}.`
    : '';

  return new EmbedBuilder()
    .setTitle('Werewolf Lobby')
    .setColor(Colors.Blurple)
    .setDescription(stripIndents`
      Welcome to the werewolf game lobby.

      There are currently ${players.length} players in the game${playersList}

      ${status}
    ` + testLine);
}

function roleLine(def: (typeof werewolfRoleRegistry)[number]): string {
  const gate = def.role === 'VILLAGER' ? '' : ` (${def.minPlayers}+ players)`;
  return `* **${def.label}**${gate}: ${def.description}`;
}

export function howEmbed(): EmbedBuilder {
  const intro = stripIndents`
    The werewolf game is a game of deception and deduction.
    Secret wolves hide among the town. The game is played in rounds, and each round has a night phase and a day phase.

    During the night, the wolves pick someone to kill, and the game channel goes quiet.
    During the day, the town discusses and then votes on who to hang.

    The town wins when every wolf is dead. The wolves win once they match the town in number.
    Press **My Role** any time to see your role. Roles in this game:
  `;

  // Roles are listed from the registry so this can't drift from what the game actually deals.
  return new EmbedBuilder()
    .setTitle('Werewolf')
    .setColor(Colors.Blurple)
    .setDescription([intro, ...werewolfRoleRegistry.map(roleLine)].join('\n'));
}

export function roleEmbed(game: WerewolfGameWithPlayers, guild: Guild, discordId: string): EmbedBuilder {
  const me = game.werewolf_players.find(p => p.discord_id === discordId);
  if (!me) {
    return new EmbedBuilder()
      .setTitle('Werewolf')
      .setColor(Colors.Blurple)
      .setDescription("You aren't playing in this game.");
  }

  const def = werewolfRoleDef(me.role);
  const sections = [def.description];
  if (me.team === 'WOLVES') {
    const pack = sortedNames(guild, game.werewolf_players
      .filter(p => p.team === 'WOLVES' && p.is_alive && p.discord_id !== discordId)
      .map(p => p.discord_id));
    if (pack.length > 0) sections.push(`Your fellow wolves:\n* ${pack.join('\n* ')}`);
  }
  if (!me.is_alive) sections.push("You're dead, so you can watch but no longer act or vote.");

  return new EmbedBuilder()
    .setTitle(`You are the ${def.label}`)
    .setColor(me.team === 'WOLVES' ? Colors.DarkRed : Colors.Blurple)
    .setDescription(sections.join('\n\n'));
}

export function hunterRevengeEmbed(guild: Guild, hunterDiscordId: string): EmbedBuilder {
  return new EmbedBuilder()
    .setTitle('The Hunter Falls')
    .setColor(Colors.Blurple)
    .setDescription(stripIndents`
      🏹 ${displayName(guild, hunterDiscordId)} was the Hunter! With their last breath, they can
      take one more player down with them.

      Only ${displayName(guild, hunterDiscordId)} can use the button below.
    `);
}

export function nightTownEmbed(game: WerewolfGameWithPlayers): EmbedBuilder {
  return new EmbedBuilder()
    .setTitle('It is now nighttime.')
    .setColor(Colors.Blurple)
    .setDescription(stripIndents`
      The town is now sleeping peacefully.

      You can write in your diary, but otherwise you cannot talk.

      Morning will come ${time(game.phase_end_time as Date, 'R')}.
    `);
}

export function nightWolfEmbed(game: WerewolfGameWithPlayers): EmbedBuilder {
  const wolves = game.werewolf_players.filter(p => p.team === 'WOLVES' && p.is_alive);
  const wolfPack = wolves.length > 1 ? 'wolves' : 'wolf';

  return new EmbedBuilder()
    .setTitle('Wolf Den')
    .setColor(Colors.Blurple)
    .setDescription(stripIndents`
      You are the ${wolfPack}.
      You can talk in this channel with other wolves.
      Use the buttons below to decide who to kill.
      Only the player with the most votes will be killed.
      If there is a tie, or there are no votes, no one is killed.

      Morning will come ${time(game.phase_end_time as Date, 'R')}.
    `);
}

export function morningEmbed(
  game: WerewolfGameWithPlayers,
  guild: Guild,
  victimDiscordId: string | null,
  victimDiary: string[],
  wasProtected: boolean,
): EmbedBuilder {
  let victimLine: string;
  if (victimDiscordId) {
    victimLine = `The town awakens to find that ${displayName(guild, victimDiscordId)} was killed in the night.`;
  } else if (wasProtected) {
    victimLine = 'The town awakens to find that someone was attacked in the night, but survived!';
  } else {
    victimLine = 'The town awakens to find that no one was killed in the night.';
  }

  const diaryLine = victimDiscordId && victimDiary.length > 0
    ? stripIndents`

      Their diary contained:
      * ${victimDiary.join('\n* ')}
    `
    : '';

  return new EmbedBuilder()
    .setTitle('Morning')
    .setColor(Colors.Blurple)
    .setDescription(stripIndents`
      ${victimLine}
      ${diaryLine}

      Discuss among the town who you think the wolf is.

      Voting opens ${time(game.phase_end_time as Date, 'R')}.
    `);
}

export function afternoonEmbed(game: WerewolfGameWithPlayers): EmbedBuilder {
  return new EmbedBuilder()
    .setTitle('Afternoon')
    .setColor(Colors.Blurple)
    .setDescription(stripIndents`
      The sun is high - it's time to vote.

      Use the buttons below to vote on who to hang.

      Voting will end ${time(game.phase_end_time as Date, 'R')}.

      If there is no agreement, the player with the most votes will be hung.
      If there is a tie, or there are no votes, no one will be hung.
    `);
}

export function eveningEmbed(
  game: WerewolfGameWithPlayers,
  guild: Guild,
  suspectDiscordId: string | null,
  suspectRole: werewolf_role | null,
  suspectDiary: string[],
): EmbedBuilder {
  const reveal = suspectRole === 'WOLF' ? 'They were a wolf!' : 'They were not a wolf.';
  const suspectLine = suspectDiscordId
    ? stripIndents`
      The town solemnly takes ${displayName(guild, suspectDiscordId)} to the gallows.

      ${reveal}
    `
    : 'No agreement was reached - no one is hung today.';

  const diaryLine = suspectDiscordId && suspectDiary.length > 0
    ? stripIndents`

      Their diary contained:
      * ${suspectDiary.join('\n* ')}
    `
    : '';

  return new EmbedBuilder()
    .setTitle('Evening')
    .setColor(Colors.Blurple)
    .setDescription(stripIndents`
      ${suspectLine}
      ${diaryLine}

      Night will come ${time(game.phase_end_time as Date, 'R')}.
    `);
}

export function endEmbed(
  guild: Guild,
  // Null when the game was called off for going too long without a death.
  winningTeam: werewolf_team | null,
  players: WerewolfGameWithPlayers['werewolf_players'],
  // Set when the game ends immediately off a night kill, skipping the morning reveal entirely -
  // this keeps that context (who died, their diary) from being lost.
  finalVictim?: { discordId: string; diary: string[] },
): EmbedBuilder {
  const winners = sortedNames(guild, players.filter(p => p.team === winningTeam).map(p => p.discord_id));
  const wolves = sortedNames(guild, players.filter(p => p.team === 'WOLVES').map(p => p.discord_id));

  // Built as separate sections joined with a blank line, rather than one big template, so the
  // gap between each part (victim/diary, result, winners) is never at the mercy of exactly how
  // much trailing whitespace a nested stripIndents call happens to leave behind.
  const sections: string[] = [];

  if (finalVictim) {
    let victimSection = `${displayName(guild, finalVictim.discordId)} was killed in the night.`;
    if (finalVictim.diary.length > 0) {
      victimSection += `\n\nTheir diary contained:\n* ${finalVictim.diary.join('\n* ')}`;
    }
    sections.push(victimSection);
  }

  if (winningTeam) {
    sections.push(`The game has ended! ${winningTeam === 'WOLVES' ? 'The wolves win!' : 'The town wins!'}`);
    sections.push(`Winning team:\n* ${winners.join('\n* ')}`);
  } else {
    sections.push('Nobody has died in a while, so the game has been called off. Nobody wins.');
    sections.push(`The wolves were:\n* ${wolves.join('\n* ')}`);
  }
  sections.push('Run `/werewolf` again to start a new game.');

  return new EmbedBuilder()
    .setTitle('Werewolf - Game Over')
    .setColor(Colors.Blurple)
    .setDescription(sections.join('\n\n'));
}
