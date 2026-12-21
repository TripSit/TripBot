/* eslint-disable @stylistic/max-len */
import {
  time,
  Colors,
  ActionRowBuilder,
  ButtonBuilder,
  EmbedBuilder,
  Guild,
  GuildMember,
  TextChannel,
  Role,
  InteractionReplyOptions,
  ChatInputCommandInteraction,
} from 'discord.js';
import {
  ButtonStyle,
} from 'discord-api-types/v10';

import { stripIndents } from 'common-tags';
import { embedTemplate } from '../../discord/utils/embedTemplate';
import commandContext from '../../discord/utils/context';
import { getOrCreateGuild, getOrCreateUser } from '../utils/dbRecords';

const F = f(__filename);

type GuildActionType = 'BOTKICK' | 'BOTBAN' | 'UNBOTBAN' | 'BOTWARNING' | 'BOTNOTE' | 'BOTINFO';
type UserActionType = 'BOTBAN' | 'UNBOTBAN';

const embedVariables = {
  BOTKICK: {
    embedColor: Colors.Orange,
    embedTitle: 'Left!',
    verb: 'made me leave',
  },
  BOTBAN: {
    embedColor: Colors.Red,
    embedTitle: 'Banned!',
    verb: 'bot banned',
  },
  UNBOTBAN: {
    embedColor: Colors.Green,
    embedTitle: 'Un-banned!',
    verb: 'bot un-banned',
  },
  BOTWARNING: {
    embedColor: Colors.Yellow,
    embedTitle: 'Warned!',
    verb: 'bot warned',
  },
  BOTNOTE: {
    embedColor: Colors.Yellow,
    embedTitle: 'Note!',
    verb: 'bot noted',
  },
  BOTINFO: {
    embedColor: Colors.Green,
    embedTitle: 'Info!',
    verb: 'got info on',
  },
};

const warnButtons = new ActionRowBuilder<ButtonBuilder>().addComponents(
  new ButtonBuilder()
    .setCustomId('acknowledgeButton')
    .setLabel('I understand, it wont happen again!')
    .setStyle(ButtonStyle.Primary),
  new ButtonBuilder()
    .setCustomId('refusalButton')
    .setLabel('Nah, I do what I want!')
    .setStyle(ButtonStyle.Danger),
);

export default botmod;

async function botmodUser(
  interaction:ChatInputCommandInteraction,
  actor: GuildMember,
  command: UserActionType,
  target: string,
  privReason: string | null,
  pubReason: string | null,
):Promise<InteractionReplyOptions> {
  const targetUser = await interaction.client.users.fetch(target);
  const userData = await getOrCreateUser(targetUser.id);

  if (command === 'BOTBAN' && userData.discord_bot_ban) {
    const embed = embedTemplate()
      .setColor(Colors.Green)
      .setTitle('User Already Banned')
      .addFields(
        { name: 'User ID', value: target },
      );
    return { embeds: [embed] };
  }

  if (command === 'UNBOTBAN' && !userData.discord_bot_ban) {
    const embed = embedTemplate()
      .setColor(Colors.Green)
      .setTitle('User Not Banned')
      .addFields(
        { name: 'User ID', value: target },
      );
    return { embeds: [embed] };
  }

  // Perform actions
  if (command === 'BOTBAN') {
    userData.discord_bot_ban = true;
  } else if (command === 'UNBOTBAN') {
    userData.discord_bot_ban = false;
  }

  await db.users.update({
    where: {
      discord_id: targetUser.id,
    },
    data: {
      discord_bot_ban: userData.discord_bot_ban,
    },
  });

  const noReason = 'No reason provided';
  const modlogEmbed = embedTemplate()
    .setColor(embedVariables[command as keyof typeof embedVariables].embedColor)
    .setTitle(`${actor.displayName} ${embedVariables[command as keyof typeof embedVariables].verb} ${targetUser.tag}`)
    .setDescription(stripIndents`
    **PrivReason:** ${privReason ?? noReason}
    ${pubReason ? `**PubReason:** ${pubReason}` : ''}
    `);

  // Send the message to the mod channel
  const modChan = await global.discordClient.channels.fetch(env.CHANNEL_MODERATORS) as TextChannel;
  // We must send the mention outside of the embed, cuz mentions don't work in embeds
  const tripsitGuild = await global.discordClient.guilds.fetch(env.DISCORD_GUILD_ID);
  const roleModerator = await tripsitGuild.roles.fetch(env.ROLE_MODERATOR) as Role;
  await modChan.send({ content: `Hey ${roleModerator}`, embeds: [modlogEmbed] });
  const modlog = await global.discordClient.channels.fetch(env.CHANNEL_MODLOG) as TextChannel;
  modlog.send({ embeds: [modlogEmbed] });

  // Return a message to the user confirming the user was acted on
  const desc = `${targetUser.tag} has been ${embedVariables[command as keyof typeof embedVariables].verb}!`;
  const response = embedTemplate()
    .setColor(Colors.Yellow)
    .setDescription(desc);
  log.info(F, desc);
  return { embeds: [response] };
}

type GuildRecord = Awaited<ReturnType<typeof getOrCreateGuild>>;

/** A no-op request (banning a banned guild, unbanning a guild that isn't banned) is answered without acting. */
function guildStateReply(command: GuildActionType, guildData: GuildRecord, target: string): InteractionReplyOptions | undefined {
  let title: string | undefined;
  if (command === 'BOTBAN' && guildData.is_banned) title = 'Guild Already Banned';
  if (command === 'UNBOTBAN' && !guildData.is_banned) title = 'Guild Not Banned';
  if (!title) return undefined;
  const embed = embedTemplate()
    .setColor(Colors.Green)
    .setTitle(title)
    .addFields(
      { name: 'Guild ID', value: target },
    );
  return { embeds: [embed] };
}

async function notifyGuildOwner(
  command: GuildActionType,
  targetGuildOwner: GuildMember,
  pubReason: string | null,
): Promise<void> {
  const variables = embedVariables[command as keyof typeof embedVariables];
  const warnEmbed = embedTemplate()
    .setColor(variables.embedColor)
    .setTitle(variables.embedTitle)
    .setDescription(stripIndents`
    Hey ${targetGuildOwner}, your guild has been ${variables.verb} by Team TripSit:

    ${pubReason}

    **Do not message a moderator to talk about this!**

    ${command !== 'BOTBAN' && command !== 'BOTKICK'
      ? 'You can respond to this bot and it will allow you to talk to the team privately!'
      : 'You can send an email to appeals@tripsit.me to appeal this ban!'}
    Please read the rules and be respectful of them.

    https://tripsit.me/rules
    `);
  try {
    await targetGuildOwner.send(command === 'BOTWARNING'
      ? { embeds: [warnEmbed], components: [warnButtons] }
      : { embeds: [warnEmbed] });
  } catch (error) {
    log.debug(F, `Could not DM guild owner ${targetGuildOwner.id}, they may have DMs disabled: ${error}`);
  }
}

async function alertModerators(modlogEmbed: EmbedBuilder): Promise<void> {
  const modChan = await global.discordClient.channels.fetch(env.CHANNEL_MODERATORS) as TextChannel;
  // We must send the mention outside of the embed, cuz mentions don't work in embeds
  const tripsitGuild = await global.discordClient.guilds.fetch(env.DISCORD_GUILD_ID);
  const roleModerator = await tripsitGuild.roles.fetch(env.ROLE_MODERATOR) as Role;
  await modChan.send({ content: `Hey ${roleModerator}`, embeds: [modlogEmbed] });
  const modlog = await global.discordClient.channels.fetch(env.CHANNEL_MODLOG) as TextChannel;
  modlog.send({ embeds: [modlogEmbed] });
}

function addGuildInfoFields(
  modlogEmbed: EmbedBuilder,
  targetGuild: Guild,
  targetGuildOwner: GuildMember,
  guildData: GuildRecord,
): EmbedBuilder {
  return modlogEmbed
    .addFields(
      { name: 'Name', value: `${targetGuild.name}`, inline: true },
      { name: 'Acronym', value: `${targetGuild.nameAcronym}`, inline: true },
      { name: 'ID', value: `${targetGuild.id}`, inline: true },
    )
    .addFields(
      { name: 'Created', value: `${time(targetGuild.createdAt, 'R')}`, inline: true },
      { name: 'Joined', value: `${time(targetGuild.joinedAt, 'R')}`, inline: true },
      { name: 'Description', value: `${targetGuild.description}`, inline: true },
    )
    .addFields(
      { name: 'Members', value: `${targetGuild.memberCount}`, inline: true },
      { name: 'Owner ID', value: `${targetGuild.ownerId}`, inline: true },
      { name: 'Owner Name', value: `${targetGuildOwner.user.tag}`, inline: true },
    )
    .addFields(
      { name: 'Banned', value: `${guildData.is_banned}`, inline: true },
      { name: 'Large', value: `${targetGuild.large}`, inline: true },
      { name: 'NSFW', value: `${targetGuild.nsfwLevel}`, inline: true },
    )
    .addFields(
      { name: 'Partner', value: `${targetGuild.partnered}`, inline: true },
      { name: 'Locale', value: `${targetGuild.preferredLocale}`, inline: true },
    );
}

async function botmodGuild(
  interaction:ChatInputCommandInteraction,
  actor: GuildMember,
  command: GuildActionType,
  target: string,
  privReason: string | null,
  pubReason: string | null,
):Promise<InteractionReplyOptions> {
  const targetGuild = await interaction.client.guilds.fetch(target);
  const targetGuildOwner = await targetGuild.members.fetch(targetGuild.ownerId);
  const guildData = await getOrCreateGuild(targetGuild.id);

  const stateReply = guildStateReply(command, guildData, target);
  if (stateReply) return stateReply;

  // Send a message to the user
  if (command !== 'BOTNOTE' && command !== 'BOTINFO') {
    await notifyGuildOwner(command, targetGuildOwner, pubReason);
  }

  // Perform actions
  if (command === 'BOTBAN') {
    guildData.is_banned = true;
    targetGuild.leave();
  } else if (command === 'UNBOTBAN') {
    guildData.is_banned = false;
  } else if (command === 'BOTKICK') {
    targetGuild.leave();
  }

  if (command !== 'BOTINFO') {
    await db.discord_guilds.update({
      where: {
        id: targetGuild.id,
      },
      data: {
        is_banned: guildData.is_banned,
      },
    });
  }

  const noReason = 'No reason provided';
  const modlogEmbed = embedTemplate()
    .setColor(embedVariables[command].embedColor)
    .setTitle(`${actor.displayName} ${embedVariables[command].verb} ${targetGuild.name}`)
    .setDescription(stripIndents`
    **PrivReason:** ${privReason ?? noReason}
    ${pubReason ? `**PubReason:** ${pubReason}` : ''}
    `);

  // If this is the info command then return with info
  if (command === 'BOTINFO') {
    return { embeds: [addGuildInfoFields(modlogEmbed, targetGuild, targetGuildOwner, guildData)] };
  }

  // Send the message to the mod channel
  await alertModerators(modlogEmbed);

  // Return a message to the user confirming the user was acted on
  const desc = `${targetGuild.name} has been ${embedVariables[command as keyof typeof embedVariables].verb}!`;
  const response = embedTemplate()
    .setColor(Colors.Yellow)
    .setDescription(desc);
  log.info(F, desc);
  return { embeds: [response] };
}

/**
 * Takes a user and performs a moderation action on them
 * @param {GuildMember} actor
 * @param {string} command
 * @param {GuildMember} target
 * @param {string | null} privReason
 * @param {string | null} pubReason
 * @param {number | null} duration
 */
export async function botmod(
  interaction:ChatInputCommandInteraction,
  group: 'user' | 'guild',
  actor: GuildMember,
  command: UserActionType | GuildActionType,
  target: string,
  privReason: string | null,
  pubReason: string | null,
):Promise<InteractionReplyOptions> {
  log.info(F, await commandContext(interaction));
  let response = {} as InteractionReplyOptions;
  if (group === 'user') {
    response = await botmodUser(interaction, actor, (command as UserActionType), target, privReason, pubReason);
  }
  if (group === 'guild') {
    response = await botmodGuild(interaction, actor, (command), target, privReason, pubReason);
  }
  return response;
}
