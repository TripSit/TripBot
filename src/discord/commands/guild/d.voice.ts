/* eslint-disable sonarjs/no-duplicate-string */
import {
  // Guild,
  ChannelType,
  Colors,
  EmbedBuilder,
  GuildMember,
  MessageFlags,
  PermissionsBitField,
  SlashCommandBuilder,
  SlashCommandSubcommandBuilder,
  SlashCommandSubcommandsOnlyBuilder,
  TextChannel,
  VoiceBasedChannel,
} from 'discord.js';
import { bigBrother } from '../../../global/utils/thoughtPolice';
import { SlashCommand } from '../../@types/commandDef';
import commandContext from '../../utils/context';
import { embedTemplate, errorEmbed } from '../../utils/embedTemplate';
import { levelRoles, updateTentStatus } from '../../utils/tents';

const F = f(__filename);

type VoiceActions = 'lock' | 'level' | 'limit' | 'host' | 'add' | 'ban' | 'name' | 'ping';

// Helper function to check if a user has an explicit permission overwrite
function hasExplicitPermission(channel: VoiceBasedChannel, member: GuildMember, permission: bigint): boolean | null {
  const overwrite = channel.permissionOverwrites.cache.get(member.id);
  if (!overwrite) {
    return null; // No explicit permission overwrite
  }
  if (overwrite.allow.has(permission)) {
    return true; // Explicitly allowed
  }
  if (overwrite.deny.has(permission)) {
    return false; // Explicitly denied
  }
  return null; // No explicit permission overwrite for this permission
}

// Discord caps channel names at 100 characters, and the `⛺│` prefix takes two of them. Leaving extra room keeps
// the name valid however Discord counts the emoji.
export const TENT_NAME_MAX_LENGTH = 90;
// Discord allows two renames per channel every 10 minutes, and discord.js holds a rate-limited rename until the
// window opens. Wait this long for the rename before telling the user it is queued instead of leaving them hanging.
export const TENT_RENAME_WAIT_MS = 5000;

type RenameOutcome = 'renamed' | 'queued';

async function renameTent(voiceChannel: VoiceBasedChannel, newName: string): Promise<RenameOutcome> {
  let answered = false;
  let timer: NodeJS.Timeout | undefined;
  const rename = voiceChannel.setName(`⛺│${newName}`).then((): RenameOutcome => 'renamed');
  // A rename that fails after we have already answered must still be handled, or it becomes an unhandled rejection.
  rename.catch(error => {
    if (answered) log.error(F, `Queued tent rename failed: ${(error as Error).message}`);
  });
  const queued = new Promise<RenameOutcome>(resolve => {
    timer = setTimeout(() => resolve('queued'), TENT_RENAME_WAIT_MS);
  });
  try {
    return await Promise.race([rename, queued]);
  } finally {
    answered = true;
    clearTimeout(timer);
  }
}

async function tentName(
  voiceChannel: VoiceBasedChannel,
  rawName: string,
):Promise<EmbedBuilder> {
  const newName = rawName.trim();
  // The option is capped too, but check here as well so an outdated command registration cannot get past it.
  if (newName.length === 0 || newName.length > TENT_NAME_MAX_LENGTH) {
    return errorEmbed(`Tent names must be between 1 and ${TENT_NAME_MAX_LENGTH} characters long.`)
      .setTitle('Tent not renamed');
  }

  // Run the new name through the same keyword automod used on chat messages (bigBrother).
  // If it flags the name, keep the current name and tell the user why.
  const nameCategory = await bigBrother(newName.toLowerCase());
  if (['offensive', 'harm', 'horny', 'pg13'].includes(nameCategory)) {
    return errorEmbed('That name contains banned words or phrases, so your tent was not renamed.')
      .setTitle('Tent not renamed');
  }

  let outcome: RenameOutcome;
  try {
    outcome = await renameTent(voiceChannel, newName);
  } catch (error) {
    log.error(F, `Tent rename failed: ${(error as Error).message}`);
    return errorEmbed('Discord would not accept that name, so your tent was not renamed.')
      .setTitle('Tent not renamed');
  }

  if (outcome === 'queued') {
    return embedTemplate()
      .setTitle('Tent rename queued')
      .setColor(Colors.Yellow)
      .setDescription(`Discord only allows two renames every 10 minutes, so ${voiceChannel} will be renamed to `
        + `"${newName}" when that limit resets.`);
  }

  // Send the tent update message
  const embed = new EmbedBuilder()
    .setTitle('Tent updated')
    .setColor(Colors.Blue)
    .setDescription(`Tent renamed to "${newName}".`);
  await voiceChannel.send({ embeds: [embed] });

  return embedTemplate()
    .setTitle('Tent renamed')
    .setColor(Colors.Green)
    .setDescription(`${voiceChannel} has been renamed to "${newName}"`);
}

async function tentLimit(
  voiceChannel: VoiceBasedChannel,
  limit: number,
):Promise<EmbedBuilder> {
  let title = '';
  let description = '';
  if (limit === 0) {
    voiceChannel.setUserLimit(0);
    title = 'User limit removed';
    description = 'Your tent now has no user limit.';
  } else {
    voiceChannel.setUserLimit(limit);
    title = 'User limit set';
    description = `Your tent now has a user limit of ${limit}.`;
  }
  // Send the tent update message
  const embed = new EmbedBuilder()
    .setTitle('Tent updated')
    .setColor(Colors.Blue)
    .setDescription(limit === 0
      ? 'There is now no user limit.'
      : `The tent now has a max user limit of ${limit}.`);
  await voiceChannel.send({ embeds: [embed] });
  return embedTemplate()
    .setTitle(title)
    .setColor(Colors.Green)
    .setDescription(description);
}

async function tentLevel(
  voiceChannel: VoiceBasedChannel,
  levelNumber: string,
): Promise<EmbedBuilder> {
  const level = parseInt(levelNumber, 10);
  let title = '';
  let description = '';

  if (level === 0) {
    // Iterate over all the level roles and remove their overwrites
    Object.values(levelRoles).forEach(roleId => {
      const role = voiceChannel.guild.roles.cache.get(roleId);
      if (role) {
        voiceChannel.permissionOverwrites.delete(role);
      }
    });
    title = 'Level requirement removed';
    description = 'Your tent now has no level requirement.';
  } else {
    // Add permissions for all roles below the level
    Object.keys(levelRoles).forEach(key => {
      const roleLevel = parseInt(key, 10);
      if (roleLevel < level) {
        const roleId = levelRoles[roleLevel];
        const role = voiceChannel.guild.roles.cache.get(roleId);
        if (role) {
          voiceChannel.permissionOverwrites.edit(role, { Connect: false, ViewChannel: false });
        }
      }
      if (roleLevel >= level) {
        const roleId = levelRoles[roleLevel];
        const role = voiceChannel.guild.roles.cache.get(roleId);
        if (role) {
          voiceChannel.permissionOverwrites.delete(role);
        }
      }
    });
    title = 'Level requirement set';
    description = `Only users level ${level} or higher can join your tent.`;
  }

  // Send the tent update message
  const embed = new EmbedBuilder()
    .setTitle('Tent updated')
    .setColor(Colors.Blue)
    .setDescription(
      level === 0
        ? 'There is now no level requirement to join this tent.'
        : `Only users level ${level} or higher can join this tent.`,
    );
  await voiceChannel.send({ embeds: [embed] });

  return embedTemplate()
    .setTitle(title)
    .setColor(Colors.Green)
    .setDescription(description);
}

async function tentLock(
  voiceChannel: VoiceBasedChannel,
):Promise<EmbedBuilder> {
  let title = '';
  let description = '';
  if (
    voiceChannel
      .permissionsFor(voiceChannel.guild.roles.everyone)
      .has(PermissionsBitField.Flags.Connect) === true
  ) {
    voiceChannel.members.forEach(member => {
      voiceChannel.permissionOverwrites.edit(member, { Connect: true });
    });
    voiceChannel.permissionOverwrites.edit(voiceChannel.guild.roles.everyone, { Connect: false });
    title = 'Locked';
    description = `Currently joined users have been automatically \`/add\`ed and will be able to rejoin if they disconnect.

    Note: Mods can still join locked tents, though only if deemed necessary.`;
  } else {
    voiceChannel.permissionOverwrites.edit(voiceChannel.guild.roles.everyone, { Connect: true });
    title = 'Unlocked';
    description = 'Your tent is now open to everyone not `/tent ban`ned.';
  }
  // log.debug(F, `Channel is now ${verb}`);
  // Send the tent update message
  const embed = new EmbedBuilder()
    .setTitle('Tent updated')
    .setColor(Colors.Blue)
    .setDescription(`
    The tent has been ${title.toLowerCase()}.`);
  await voiceChannel.send({ embeds: [embed] });

  return embedTemplate()
    .setTitle(title)
    .setColor(Colors.Green)
    .setDescription(description);
}

async function tentHost(
  voiceChannel: VoiceBasedChannel,
  newHost: GuildMember,
  oldHost: GuildMember,
):Promise<EmbedBuilder> {
  let title = '';
  let description = '';
  // Add new host permissions
  if (newHost?.voice.channel === voiceChannel) {
    voiceChannel.permissionOverwrites.edit(newHost.id, {
      Connect: true,
      MoveMembers: true,
    });
  } else {
    return errorEmbed(`The new host must be in the tent to be set as the host.
        Please pick a user that is currently in the tent.`)
      .setTitle('User not connected');
  }
  // Remove the host permissions
  if (oldHost) {
    voiceChannel.permissionOverwrites.edit(oldHost.id, {
      Connect: true,
      MoveMembers: null, // Set to neutral
    });
  }
  title = 'Host transferred';
  description = `The new host is ${newHost}.`;
  const embed = new EmbedBuilder()
    .setTitle('Tent updated')
    .setColor(Colors.Blue)
    .setDescription(`
    ${newHost} is now host.
    The host can use \`/tent\` commands.
    `);
  await voiceChannel.send({
    content: `<@${newHost.id}>`,
    embeds: [embed],
  });
  // Rename the channel
  voiceChannel.setName(`⛺│${newHost.displayName}'s tent`);
  return embedTemplate()
    .setTitle(title)
    .setColor(Colors.Green)
    .setDescription(description);
}

async function tentAdd(
  voiceChannel: VoiceBasedChannel,
  target: GuildMember,
):Promise<EmbedBuilder> {
  let title = '';
  let description = '';
  // Check if the user is banned
  if (hasExplicitPermission(voiceChannel, target, PermissionsBitField.Flags.ViewChannel) === false) {
    voiceChannel.permissionOverwrites.create(target, { Connect: true, ViewChannel: true });
    return embedTemplate()
      .setTitle('User unbanned and added')
      .setColor(Colors.Green)
      .setDescription(`${target} has been unbanned and added to the tent.`);
  }
  // Check if the user is a mod
  if (target.roles.cache.has(env.ROLE_MODERATOR) === true) {
    return errorEmbed('Moderators are already able to join all tents.')
      .setTitle('User is a moderator');
  }
  if (hasExplicitPermission(voiceChannel, target, PermissionsBitField.Flags.Connect) === null) {
    voiceChannel.permissionOverwrites.create(target, { Connect: true, ViewChannel: true });
    title = 'User added';
    description = `${target} can now join, regardless of other settings.`;
  } else {
    voiceChannel.permissionOverwrites.delete(target);
    title = 'User un-added';
    description = `${target}'s permissions are reset to default.`;
  }
  return embedTemplate()
    .setTitle(title)
    .setColor(Colors.Green)
    .setDescription(description);
}

async function tentBan(
  voiceChannel: VoiceBasedChannel,
  target: GuildMember,
):Promise<EmbedBuilder> {
  let title = '';
  let description = '';

  // Check if the user is a mod
  if (target.roles.cache.has(env.ROLE_MODERATOR) === true) {
    return errorEmbed('You cannot ban a moderator! They can join all tents.')
      .setTitle('User is a moderator');
  }

  // Check if the user is already banned using the ViewChannel permission and the hasExplicitPermission function
  if (hasExplicitPermission(voiceChannel, target, PermissionsBitField.Flags.ViewChannel) === false) {
    voiceChannel.permissionOverwrites.delete(target);
    title = 'User unbanned';
    description = `${target}'s permissions reset to default.`;
    // Edge case: Check if the user is the host and transfer
  } else if (hasExplicitPermission(voiceChannel, target, PermissionsBitField.Flags.MoveMembers) === true) {
    voiceChannel.permissionOverwrites.edit(target, { Connect: false, ViewChannel: false });
    target.voice.setChannel(null);
    title = 'User banned';
    description = `${target} has been banned from the tent. They can no longer view or join this channel.`;
  } else {
    voiceChannel.permissionOverwrites.create(target, { Connect: false, ViewChannel: false });
    target.voice.setChannel(null);
    title = 'User banned';
    description = `${target} has been banned from the tent. They can no longer view or join this channel.`;
  }

  return embedTemplate()
    .setTitle(title)
    .setColor(Colors.Green)
    .setDescription(description);
}

// Command that makes the bot ping the Join VC role
let lastTentPingTime = Date.now() - 3600000; // Initialize to one hour ago
const userTentPingTimes: { [userId: string]: number } = {}; // Initialize an empty object to store user ping times
const globalCooldown = 3600000; // 1 hour
const userCooldown = 10800000; // 3 hours

async function tentPing(
  voiceChannel: VoiceBasedChannel,
  member: GuildMember,
): Promise<EmbedBuilder> {
  const role = voiceChannel.guild.roles.cache.get(env.ROLE_JOINVC);
  if (role) {
    const now = Date.now();
    const userId = member.id;

    // Check if the user used the command less than the user cooldown
    if (userTentPingTimes[userId] && now - userTentPingTimes[userId] < userCooldown) {
      return errorEmbed(`You already used this command <t:${Math.floor(userTentPingTimes[userId] / 1000)}:R>.
        You can use it again <t:${Math.floor((userTentPingTimes[userId] + userCooldown) / 1000)}:R>.`)
        .setTitle('Cooldown');
    }

    // Check if the command was used less than the global cooldown
    if (now - lastTentPingTime < globalCooldown) {
      return errorEmbed(`This command is on cooldown.
        It can next be used <t:${Math.floor((lastTentPingTime + globalCooldown) / 1000)}:R>.`)
        .setTitle('Cooldown');
    }

    // Update the last usage times
    lastTentPingTime = now;
    userTentPingTimes[userId] = now;

    // Ping the role
    // Get the lounge channel
    const channelID = env.CHANNEL_LOUNGE;
    const channel = member.guild.channels.cache.get(channelID);
    if (!channel || !(channel instanceof TextChannel)) {
      return errorEmbed(
        'The lounge channel could not be found. This should not have happened, please contact a developer.',
      )
        .setTitle('BAD ERROR');
    }

    // Send the ping
    channel.send(`<@${member.id}> wants you to <@&${role.id}> in ${voiceChannel}!`);
    // Send the confirmation message
    return embedTemplate()
      .setTitle('Ping sent')
      .setColor(Colors.Green)
      .setDescription(`The Join VC role has been pinged in <#${env.CHANNEL_LOUNGE}>.`);
  }

  return errorEmbed('The Join VC role could not be found. This should not have happened, please contact a developer.')
    .setTitle('BAD ERROR');
}

const tentError = (message: string): EmbedBuilder => errorEmbed(message).setTitle('Error');

/** Returns why the command cannot run for this member/target in this channel, or undefined when it can. */
function tentProblem(
  voiceChannel: VoiceBasedChannel | null,
  member: GuildMember,
  target: GuildMember | null,
): string | undefined {
  // If no voice channel is determined, return an error
  if (!voiceChannel) return 'You must be in a voice channel to use this command.';
  // Check if user is in a Tent
  if (!voiceChannel.name.includes('⛺')) return 'You can only use this command in a Tent.';
  // Check if a user is the current host or mod/admin, only users with MoveMembers permission can do this
  if (!voiceChannel.permissionsFor(member).has(PermissionsBitField.Flags.MoveMembers)) {
    return 'You must be the host or a moderator to use this command.';
  }
  // Check the user is trying to act on themselves
  if (target === member) return 'Stop playing with yourself!';
  // Check if the target is a bot
  if (target?.user.bot) return 'You cannot interact with bots.';
  return undefined;
}

/** Every subcommand gets an optional `tent`, so moderators can act on a Tent without being in it. */
function withTentOption(builder: SlashCommandSubcommandsOnlyBuilder): SlashCommandSubcommandsOnlyBuilder {
  builder.options.forEach(subcommand => {
    (subcommand as SlashCommandSubcommandBuilder).addChannelOption(option => option
      .setName('tent')
      .setDescription('Moderators only: the Tent to act on, instead of the one you are in')
      .addChannelTypes(ChannelType.GuildVoice, ChannelType.GuildStageVoice));
  });
  return builder;
}

export const dVoice: SlashCommand = {
  data: withTentOption(new SlashCommandBuilder()
    .setName('tent')
    .setDescription('Control your Campfire Tent')
    .addSubcommand(subcommand => subcommand
      .setName('name')
      .setDescription('Rename your Tent')
      .addStringOption(option => option
        .setName('name')
        .setDescription('The new name for your Tent')
        .setMaxLength(TENT_NAME_MAX_LENGTH)
        .setRequired(true)))
    .addSubcommand(subcommand => subcommand
      .setName('limit')
      .setDescription('Set a limit on the number of users in your Tent')
      .addIntegerOption(option => option
        .setName('limit')
        .setDescription('The new user limit for your Tent (0 = No limit)')
        .setRequired(true)
        .setMinValue(0)
        .setMaxValue(99)))
    .addSubcommand(subcommand => subcommand
      .setName('host')
      .setDescription('Transfer host to another user')
      .addUserOption(option => option
        .setName('target')
        .setDescription('The user to transfer host to')
        .setRequired(true)))
    .addSubcommand(subcommand => subcommand
      .setName('lock')
      .setDescription('Lock/Unlock your Tent'))
    .addSubcommand(subcommand => subcommand
      .setName('level')
      .setDescription('Set a level requirement to see and join your Tent')
      .addStringOption(option => option
        .setName('level')
        .setDescription('The new level requirement for your Tent')
        .setChoices([
          { name: 'None', value: '0' },
          { name: '10', value: '10' },
          { name: '20', value: '20' },
          { name: '30', value: '30' },
          { name: '40', value: '40' },
          { name: '50', value: '50' },
          { name: '60', value: '60' },
          { name: '70', value: '70' },
          { name: '80', value: '80' },
          { name: '90', value: '90' },
          { name: '100', value: '100' },
        ])
        .setRequired(true)))
    .addSubcommand(subcommand => subcommand
      .setName('add')
      .setDescription('Allow a user to join your Tent when locked or hidden')
      .addUserOption(option => option
        .setName('target')
        .setDescription('The user to add/unadd')
        .setRequired(true)))
    .addSubcommand(subcommand => subcommand
      .setName('ban')
      .setDescription('Ban and disconnect a user from your Tent')
      .addUserOption(option => option
        .setName('target')
        .setDescription('The user to ban/unban')
        .setRequired(true)))
    .addSubcommand(subcommand => subcommand
      .setName('ping')
      .setDescription('Ping the Join VC role'))),

  async execute(interaction) {
    log.info(F, await commandContext(interaction));
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const command = interaction.options.getSubcommand() as VoiceActions;
    const member = interaction.member as GuildMember;
    const target = interaction.options.getMember('target') as GuildMember;
    const newName = interaction.options.getString('name') as string;
    const limit = interaction.options.getInteger('limit') as number;
    const level = interaction.options.getString('level') as string;

    // Determine the voice channel
    let voiceChannel = member.voice.channel;
    const chosenTent = interaction.options.getChannel('tent');
    const isModerator = member.roles.cache.has(env.ROLE_MODERATOR);
    // Naming the Tent you are already in is the same as leaving the option out, so hosts can still fill it in.
    const otherTent = chosenTent && chosenTent.id !== voiceChannel?.id ? chosenTent : null;
    if (otherTent && !isModerator) {
      await interaction.editReply({ embeds: [tentError('Only moderators can act on a Tent they are not in.')] });
      return false;
    }
    if (otherTent) {
      voiceChannel = otherTent as VoiceBasedChannel;
    } else if (!voiceChannel && isModerator) {
      // If the user is a moderator and not in a voice channel, use the channel where the command was executed
      if (!interaction.channel?.isVoiceBased()) {
        await interaction.editReply({
          embeds: [tentError('You must be in a voice channel or use this command in a voice channel\'s text chat as a moderator.')],
        });
        return false;
      }
      voiceChannel = interaction.channel;
    }

    const problem = tentProblem(voiceChannel, member, target);
    if (problem || !voiceChannel) {
      await interaction.editReply({ embeds: [tentError(problem as string)] });
      return false;
    }

    const actions: Record<string, () => Promise<EmbedBuilder>> = {
      name: () => tentName(voiceChannel, newName),
      lock: () => tentLock(voiceChannel),
      limit: () => tentLimit(voiceChannel, limit),
      host: () => tentHost(voiceChannel, target, member),
      level: () => tentLevel(voiceChannel, level),
      add: () => tentAdd(voiceChannel, target),
      ban: () => tentBan(voiceChannel, target),
      ping: () => tentPing(voiceChannel, member),
    };
    const embed = await actions[command]();

    // Only these commands change something the status line actually shows.
    if (['lock', 'level', 'limit'].includes(command)) {
      updateTentStatus(voiceChannel);
    }

    await interaction.editReply({ embeds: [embed] });
    return true;
  },
};

export default dVoice;
