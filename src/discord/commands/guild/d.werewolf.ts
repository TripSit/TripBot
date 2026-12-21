import {
  ButtonInteraction, ChannelType, Guild, InteractionContextType, MessageFlags, ModalSubmitInteraction,
  PermissionFlagsBits, SlashCommandBuilder, StringSelectMenuInteraction,
} from 'discord.js';
import { werewolf_players, werewolf_role } from '@db/tripbot';
import { SlashCommand } from '../../@types/commandDef';
import commandContext from '../../utils/context';
import {
  castVote,
  checkWinCondition,
  diaryAdd,
  gameCreate,
  gameGet,
  gameGetById,
  gameSetMessageId,
  gameStart,
  gameUpdateLobby,
  getNightActionTarget,
  playerJoin,
  playerLeave,
  protectTarget,
  resolveHunterRevenge,
  seerPeek,
  werewolfRequiredPlayers,
  WerewolfTestRole,
  werewolfTestRoles,
} from '../../../global/commands/g.werewolf';
import { werewolfRoleDef } from '../../../global/utils/werewolf/roles';
import { WerewolfGameWithPlayers } from '../../../global/utils/werewolf/types';
import {
  advanceToEnd,
  diaryModal,
  howEmbed,
  isWolfdenVisibleToEveryone,
  peekSelectMenu,
  protectSelectMenu,
  renderLobby,
  renderNightPhase,
  roleEmbed,
  WerewolfModalId,
  WerewolfSelectMenuId,
  werewolfMaxPlayers,
} from '../../utils/werewolf';

const F = f(__filename);

const notAValidTarget = 'That player is no longer a valid target.';

type Answerable = ButtonInteraction | StringSelectMenuInteraction;

async function replyPrivately(interaction: Answerable, content: string): Promise<void> {
  await interaction.reply({ content, flags: MessageFlags.Ephemeral });
}

function livingPlayer(game: WerewolfGameWithPlayers, discordId: string): werewolf_players | undefined {
  return game.werewolf_players.find(p => p.discord_id === discordId && p.is_alive);
}

// The living player with this role, if the person interacting is one.
function livingActor(
  game: WerewolfGameWithPlayers,
  discordId: string,
  role: werewolf_role,
): werewolf_players | undefined {
  const player = livingPlayer(game, discordId);
  return player?.role === role ? player : undefined;
}

function displayName(guild: Guild, discordId: string): string {
  return guild.members.cache.get(discordId)?.displayName ?? discordId;
}

function teamLabel(team: string | undefined): string {
  return team === 'WOLVES' ? 'Wolves' : 'Town';
}

// Join and Leave answer problems privately, rather than writing them over the shared lobby message.
async function openLobby(interaction: ButtonInteraction, guild: Guild, verb: string) {
  const game = await gameGet(guild.id);
  if (game?.phase !== 'LOBBY') {
    await replyPrivately(interaction, `There is no open lobby to ${verb} right now.`);
    return null;
  }
  return game;
}

export async function werewolfJoin(interaction: ButtonInteraction): Promise<void> {
  log.debug(F, 'werewolfJoin');
  const { guild } = interaction;
  if (!guild) return;

  const game = await openLobby(interaction, guild, 'join');
  if (!game) return;

  const alreadyIn = game.werewolf_players.some(p => p.discord_id === interaction.user.id);
  if (!alreadyIn && game.werewolf_players.length >= werewolfMaxPlayers) {
    await replyPrivately(interaction, `The lobby is full - a game can have at most ${werewolfMaxPlayers} players.`);
    return;
  }

  await interaction.deferUpdate();
  await playerJoin(game.id, interaction.user.id);
  await interaction.editReply(renderLobby(await gameGetById(game.id), guild));
}

export async function werewolfLeave(interaction: ButtonInteraction): Promise<void> {
  log.debug(F, 'werewolfLeave');
  const { guild } = interaction;
  if (!guild) return;

  const game = await openLobby(interaction, guild, 'leave');
  if (!game) return;

  await interaction.deferUpdate();
  await playerLeave(game.id, interaction.user.id);
  await interaction.editReply(renderLobby(await gameGetById(game.id), guild));
}

export async function werewolfHow(interaction: ButtonInteraction): Promise<void> {
  log.debug(F, 'werewolfHow');
  await interaction.reply({ embeds: [howEmbed()], flags: MessageFlags.Ephemeral });
}

export async function werewolfRole(interaction: ButtonInteraction): Promise<void> {
  log.debug(F, 'werewolfRole');
  const { guild } = interaction;
  if (!guild) return;

  const game = await gameGet(guild.id);
  if (!game || game.phase === 'LOBBY') {
    await replyPrivately(interaction, 'Roles are dealt when the game starts.');
    return;
  }

  await interaction.reply({ embeds: [roleEmbed(game, guild, interaction.user.id)], flags: MessageFlags.Ephemeral });
}

export async function werewolfStart(interaction: ButtonInteraction): Promise<void> {
  log.debug(F, 'werewolfStart');
  const { guild } = interaction;
  if (!guild) return;

  const game = await openLobby(interaction, guild, 'start');
  if (!game) return;
  if (game.werewolf_players.length < werewolfRequiredPlayers) {
    await replyPrivately(interaction, `You need at least ${werewolfRequiredPlayers} players to start the game.`);
    return;
  }

  await interaction.deferUpdate();
  // Null when a second click got there first; that click is already rendering the night.
  if (!await gameStart(game.id)) return;

  try {
    await renderNightPhase(game.id, guild);
  } catch (err) {
    log.error(F, `Failed to render the night phase for werewolf game ${game.id}: ${err}`);
    await interaction.followUp({
      content: 'Something went wrong starting the game - check the bot has permission to manage '
        + 'the town and wolf den channels. The game will keep trying to advance on its own, but a '
        + 'moderator may need to fix permissions before it can render correctly.',
      flags: MessageFlags.Ephemeral,
    }).catch(() => null);
  }
}

export async function werewolfKill(interaction: ButtonInteraction): Promise<void> {
  log.debug(F, 'werewolfKill');
  if (!interaction.guild) return;
  const targetId = interaction.customId.split('~')[1];

  const game = await gameGet(interaction.guild.id);
  if (game?.phase !== 'NIGHT') {
    await replyPrivately(interaction, 'Voting is not currently open.');
    return;
  }

  const voter = livingPlayer(game, interaction.user.id);
  if (voter?.team !== 'WOLVES') {
    await replyPrivately(interaction, 'Only living wolves can vote to kill.');
    return;
  }

  const target = livingPlayer(game, targetId);
  if (!target || target.team === 'WOLVES') {
    await replyPrivately(interaction, notAValidTarget);
    return;
  }

  await castVote(game.id, game.day, 'NIGHT', interaction.user.id, targetId);
  await replyPrivately(interaction, 'Your vote has been recorded.');
}

export async function werewolfHang(interaction: ButtonInteraction): Promise<void> {
  log.debug(F, 'werewolfHang');
  if (!interaction.guild) return;
  const targetId = interaction.customId.split('~')[1];

  const game = await gameGet(interaction.guild.id);
  if (game?.phase !== 'AFTERNOON') {
    await replyPrivately(interaction, 'Voting is not currently open.');
    return;
  }

  if (!livingPlayer(game, interaction.user.id)) {
    await replyPrivately(interaction, 'Only living players can vote.');
    return;
  }

  if (!livingPlayer(game, targetId)) {
    await replyPrivately(interaction, notAValidTarget);
    return;
  }

  await castVote(game.id, game.day, 'AFTERNOON', interaction.user.id, targetId);
  await replyPrivately(interaction, 'Your vote has been recorded.');
}

export async function werewolfPeek(interaction: ButtonInteraction): Promise<void> {
  log.debug(F, 'werewolfPeek');
  if (!interaction.guild) return;
  const { guild } = interaction;

  const game = await gameGet(guild.id);
  if (game?.phase !== 'NIGHT') {
    await replyPrivately(interaction, 'Peeking is only available at night.');
    return;
  }

  if (!livingActor(game, interaction.user.id, 'SEER')) {
    await replyPrivately(interaction, 'Only the living Seer can do that.');
    return;
  }

  // One peek a night: repeat tonight's answer instead of offering another.
  const peekedId = await getNightActionTarget(game.id, game.day, 'PEEK', interaction.user.id);
  if (peekedId) {
    const peeked = game.werewolf_players.find(p => p.discord_id === peekedId);
    await replyPrivately(
      interaction,
      `You've already peeked tonight: ${displayName(guild, peekedId)} is on the **${teamLabel(peeked?.team)}** team.`,
    );
    return;
  }

  const targets = game.werewolf_players
    .filter(p => p.is_alive && p.discord_id !== interaction.user.id)
    .map(p => ({ discordId: p.discord_id, label: displayName(guild, p.discord_id) }));

  if (targets.length === 0) {
    await replyPrivately(interaction, 'There is no one left to peek at.');
    return;
  }

  await interaction.reply({
    content: 'Who would you like to peek at?',
    components: [peekSelectMenu(interaction.user.id, targets)],
    flags: MessageFlags.Ephemeral,
  });
}

export async function werewolfPeekSelect(interaction: StringSelectMenuInteraction): Promise<void> {
  log.debug(F, 'werewolfPeekSelect');
  if (!interaction.guild) return;

  const game = await gameGet(interaction.guild.id);
  if (game?.phase !== 'NIGHT' || !livingActor(game, interaction.user.id, 'SEER')) {
    await interaction.update({ content: 'Peeking is no longer available.', components: [] });
    return;
  }

  const targetId = interaction.values[0];
  const team = await seerPeek(game.id, game.day, interaction.user.id, targetId);
  if (!team) {
    await interaction.update({ content: "You've already used your peek tonight.", components: [] });
    return;
  }

  await interaction.update({
    content: `🔮 ${displayName(interaction.guild, targetId)} is on the **${teamLabel(team)}** team.`,
    components: [],
  });
}

export async function werewolfProtect(interaction: ButtonInteraction): Promise<void> {
  log.debug(F, 'werewolfProtect');
  if (!interaction.guild) return;
  const { guild } = interaction;

  const game = await gameGet(guild.id);
  if (game?.phase !== 'NIGHT') {
    await replyPrivately(interaction, 'Protecting is only available at night.');
    return;
  }

  if (!livingActor(game, interaction.user.id, 'DOCTOR')) {
    await replyPrivately(interaction, 'Only the living Doctor can do that.');
    return;
  }

  const targets = game.werewolf_players
    .filter(p => p.is_alive)
    .map(p => ({ discordId: p.discord_id, label: displayName(guild, p.discord_id) }));

  await interaction.reply({
    content: 'Who would you like to protect tonight?',
    components: [protectSelectMenu(interaction.user.id, targets)],
    flags: MessageFlags.Ephemeral,
  });
}

export async function werewolfProtectSelect(interaction: StringSelectMenuInteraction): Promise<void> {
  log.debug(F, 'werewolfProtectSelect');
  if (!interaction.guild) return;

  const game = await gameGet(interaction.guild.id);
  if (game?.phase !== 'NIGHT' || !livingActor(game, interaction.user.id, 'DOCTOR')) {
    await interaction.update({ content: 'Protecting is no longer available.', components: [] });
    return;
  }

  const targetId = interaction.values[0];
  if (!livingPlayer(game, targetId)) {
    await interaction.update({ content: notAValidTarget, components: [] });
    return;
  }

  await protectTarget(game.id, game.day, interaction.user.id, targetId);
  await interaction.update({
    content: `💉 You will protect ${displayName(interaction.guild, targetId)} tonight.`,
    components: [],
  });
}

export async function werewolfRevenge(interaction: ButtonInteraction): Promise<void> {
  log.debug(F, 'werewolfRevenge');
  if (!interaction.guild) return;
  const { guild } = interaction;
  const [, hunterDiscordId, targetId] = interaction.customId.split('~');

  if (interaction.user.id !== hunterDiscordId) {
    await replyPrivately(interaction, 'Only the Hunter who died can use this.');
    return;
  }

  const game = await gameGet(guild.id);
  if (!game) {
    await replyPrivately(interaction, 'This game has already ended.');
    return;
  }

  await interaction.deferUpdate();

  const resolved = await resolveHunterRevenge(game.id, game.day, hunterDiscordId, targetId);
  if (!resolved) {
    await interaction.followUp({
      content: "That revenge kill couldn't be resolved - it may already have been used, or that player is "
        + 'already dead.',
      flags: MessageFlags.Ephemeral,
    }).catch(() => null);
    return;
  }

  await interaction.editReply({
    content: `🏹 With their dying breath, the Hunter took ${displayName(guild, targetId)} down with them!`,
    embeds: [],
    components: [],
  });

  const winningTeam = await checkWinCondition(game.id);
  if (winningTeam) {
    const updatedGame = await gameGetById(game.id);
    await advanceToEnd(updatedGame, guild, winningTeam);
  }
}

export async function werewolfDiary(interaction: ButtonInteraction): Promise<void> {
  log.debug(F, 'werewolfDiary');
  if (!interaction.guild) return;

  const game = await gameGet(interaction.guild.id);
  if (game?.phase !== 'NIGHT') {
    await replyPrivately(interaction, 'The diary is only available at night.');
    return;
  }

  // Diaries are read out when their writer dies, so only someone who can still die writes one.
  if (!livingPlayer(game, interaction.user.id)) {
    await replyPrivately(interaction, 'Only living players can write in a diary.');
    return;
  }

  await interaction.showModal(diaryModal(game.day, interaction.id));

  const filter = (i: ModalSubmitInteraction) => i.customId === `${WerewolfModalId.DIARY}~${interaction.id}`;
  interaction.awaitModalSubmit({ filter, time: 5 * 60 * 1000 })
    .then(async i => {
      try {
        const entry = i.fields.getTextInputValue(WerewolfModalId.DIARY_ENTRY);
        await diaryAdd(game.id, interaction.user.id, game.day, entry);
        await i.reply({
          content: 'You have written in your diary - others will be able to read it if something happens to you.',
          flags: MessageFlags.Ephemeral,
        });
      } catch (err) {
        log.error(F, `Failed to save werewolf diary entry for game ${game.id}: ${err}`);
        await i.reply({
          content: 'Something went wrong saving your diary entry - please try again.',
          flags: MessageFlags.Ephemeral,
        }).catch(() => null);
      }
    })
    .catch(() => null); // benign: the modal was never submitted within the timeout window
}

const werewolfButtonHandlers: Record<string, (interaction: ButtonInteraction) => Promise<void>> = {
  werewolfJoin,
  werewolfLeave,
  werewolfHow,
  werewolfRole,
  werewolfDiary,
  werewolfStart,
  werewolfKill,
  werewolfHang,
  werewolfPeek,
  werewolfProtect,
  werewolfRevenge,
};

// Single entry point for every werewolf button; the action is the custom id up to the first '~'.
export async function werewolfButton(interaction: ButtonInteraction): Promise<void> {
  const handler = werewolfButtonHandlers[interaction.customId.split('~')[0]];
  if (handler) await handler(interaction);
}

// The acting player's id is embedded in each select menu's custom id, so anyone else is ignored.
export async function werewolfSelect(interaction: StringSelectMenuInteraction): Promise<void> {
  const [menuId, actorId] = interaction.customId.split('~');
  if (actorId !== interaction.user.id) {
    log.debug(F, 'Werewolf select menu used by someone other than the authorized player');
    return;
  }
  if (menuId === WerewolfSelectMenuId.PEEK_SELECT) await werewolfPeekSelect(interaction);
  else if (menuId === WerewolfSelectMenuId.PROTECT_SELECT) await werewolfProtectSelect(interaction);
}

// No `ephemeral` option: the lobby has to be public for anyone to see it and press Join, and the game
// later edits that message by id from the channel, which an ephemeral reply can't support.
const isTestEnvironment = env.NODE_ENV !== 'production';

type WerewolfCommandInteraction = Parameters<SlashCommand['execute']>[0];

const werewolfData = new SlashCommandBuilder()
  .setName('werewolf')
  .setDescription('Werewolf game!')
  .setContexts(InteractionContextType.Guild);

// Testing aids, never registered in production. `den` lets a tester run a game in any channel they
// manage without configuring channel IDs. `test_role` matters because a 2-player game has one
// townsperson, who would otherwise always be a Villager, so it lets a tester try the special roles.
if (isTestEnvironment) {
  werewolfData
    .addChannelOption(option => option
      .setName('den')
      .setDescription('Testing only: the private text channel the wolves talk in')
      .addChannelTypes(ChannelType.GuildText))
    .addStringOption(option => option
      .setName('test_role')
      .setDescription('Testing only: give the town this special role, even in a tiny game')
      .addChoices(werewolfTestRoles.map(role => ({ name: werewolfRoleDef(role).label, value: role }))));
}

function testRoleOption(interaction: WerewolfCommandInteraction): WerewolfTestRole | null {
  if (!isTestEnvironment) return null;
  const value = interaction.options.getString('test_role');
  return werewolfTestRoles.find(role => role === value) ?? null;
}

// The game mutes @everyone in its channel at night, hides the den from everyone but the wolves, and
// clears those overwrites when it ends. A test game can run anywhere, so only someone who could make
// those permission changes themselves may point it at a channel, and the bot has to be able to as well.
async function testChannelProblem(
  interaction: WerewolfCommandInteraction,
  guild: Guild,
  wolfdenId: string,
): Promise<string | null> {
  if (wolfdenId === interaction.channelId) return 'The wolf den has to be a different channel from the game.';
  const [town, den] = await Promise.all([interaction.channelId, wolfdenId]
    .map(id => guild.channels.fetch(id).catch(() => null)));
  if (town?.type !== ChannelType.GuildText) return 'Werewolf has to be played in a text channel.';
  if (den?.type !== ChannelType.GuildText) return 'The wolf den has to be a text channel in this server.';

  const me = guild.members.me ?? await guild.members.fetchMe().catch(() => null);
  const userCantManage = [town, den]
    .find(c => !c.permissionsFor(interaction.user)?.has(PermissionFlagsBits.ManageChannels));
  if (userCantManage) {
    return `You need Manage Channels in <#${userCantManage.id}> to run a test game there, `
      + 'because the game changes its permissions.';
  }
  const botCantManage = [town, den].find(c => !me || !c.permissionsFor(me)?.has(PermissionFlagsBits.ManageRoles));
  if (botCantManage) return `I need Manage Permissions in <#${botCantManage.id}> to run the game there.`;
  return null;
}

// Production is pinned to the configured channels. Outside production the game runs wherever the
// command was used, with the den from the `den` option, then the open lobby's den, then the config.
async function chooseWolfden(
  interaction: WerewolfCommandInteraction,
  guild: Guild,
  lobby: WerewolfGameWithPlayers | null,
): Promise<{ wolfdenId: string } | { error: string }> {
  if (!isTestEnvironment) {
    if (!env.CHANNEL_WOLFGAME || !env.CHANNEL_WOLFDEN) return { error: "Werewolf isn't set up on this server yet." };
    if (interaction.channelId !== env.CHANNEL_WOLFGAME) {
      return { error: `Werewolf can only be played in <#${env.CHANNEL_WOLFGAME}>.` };
    }
    return { wolfdenId: env.CHANNEL_WOLFDEN };
  }

  const wolfdenId = interaction.options.getChannel('den')?.id
    ?? lobby?.wolfden_channel_id
    ?? (env.CHANNEL_WOLFDEN || null);
  if (!wolfdenId) return { error: 'Pick a wolf den with the `den` option: a private text channel for the wolves.' };
  const problem = await testChannelProblem(interaction, guild, wolfdenId);
  return problem ? { error: problem } : { wolfdenId };
}

// Returns the open lobby in this channel (creating it if there's no game), or why there can't be one.
async function lobbyFor(
  interaction: WerewolfCommandInteraction,
  guild: Guild,
): Promise<{ game: WerewolfGameWithPlayers; wolfdenId: string } | { error: string }> {
  const existing = await gameGet(guild.id);
  if (existing && existing.phase !== 'LOBBY') return { error: 'A game is already in progress!' };
  if (existing && existing.channel_id !== interaction.channelId) {
    return { error: `A Werewolf lobby is already open in <#${existing.channel_id}>.` };
  }

  const choice = await chooseWolfden(interaction, guild, existing);
  if ('error' in choice) return choice;
  const testRole = testRoleOption(interaction);

  if (existing) {
    if (isTestEnvironment) await gameUpdateLobby(existing.id, { testRole, wolfdenChannelId: choice.wolfdenId });
  } else if (!await gameCreate(guild.id, interaction.channelId, choice.wolfdenId, testRole)) {
    return { error: 'A game is already in progress in this server!' };
  }

  const game = await gameGet(guild.id);
  if (game?.phase !== 'LOBBY') return { error: 'A game is already in progress!' };
  return { game, wolfdenId: choice.wolfdenId };
}

export const werewolf: SlashCommand = {
  data: werewolfData,
  async execute(interaction) {
    log.info(F, await commandContext(interaction));
    if (!interaction.guild || !interaction.channel) {
      await interaction.reply({
        content: 'This command must be used in a server text channel.',
        flags: MessageFlags.Ephemeral,
      });
      return false;
    }

    const lobby = await lobbyFor(interaction, interaction.guild);
    if ('error' in lobby) {
      await interaction.reply({ content: lobby.error, flags: MessageFlags.Ephemeral });
      return false;
    }

    await interaction.deferReply();
    await interaction.editReply(renderLobby(lobby.game, interaction.guild));
    const reply = await interaction.fetchReply();
    await gameSetMessageId(lobby.game.id, reply.id);

    const wolfdenExposed = await isWolfdenVisibleToEveryone(interaction.guild, lobby.wolfdenId);
    if (wolfdenExposed) {
      await interaction.followUp({
        content: '⚠️ The wolf den channel currently appears visible to @everyone - non-wolves may be '
          + 'able to see it. Check the bot\'s permission overwrites on that channel. (Note: this check '
          + "can't detect the server owner or Administrator-permission members, who can always see "
          + 'every channel regardless of overwrites.)',
        flags: MessageFlags.Ephemeral,
      }).catch(() => null);
    }

    return true;
  },
};

export default werewolf;
