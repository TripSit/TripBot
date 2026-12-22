import {
  ChatInputCommandInteraction,
  EmbedBuilder,
  GuildMember,
  MessageFlags,
  SlashCommandBuilder,
} from 'discord.js';
import { stripIndents } from 'common-tags';
import { SlashCommand } from '../../@types/commandDef';
import { embedTemplate, errorEmbed } from '../../utils/embedTemplate';
import {
  help,
  linkByDiscordId,
  unlink,
  profile,
} from '../../../global/commands/g.learn';
import commandContext from '../../utils/context';
import { getDiscordMember } from '../../utils/guildMemberLookup';

const F = f(__filename);

async function moodleHelp():Promise<EmbedBuilder> {
  const helpData = await help();
  return embedTemplate()
    .setTitle(helpData.title)
    .setDescription(helpData.description)
    .setFooter({
      text: helpData.footer,
    });
}

async function moodleUnlink(
  interaction:ChatInputCommandInteraction,
):Promise<EmbedBuilder> {
  if (interaction.options.getString('discord_id')) {
    if (interaction.user.id !== env.DISCORD_OWNER_ID) {
      return errorEmbed('You are not allowed to use this option!');
    }
    return embedTemplate()
      .setDescription(await unlink(
        interaction.options.getString('discord_id', true),
      ));
  }

  return embedTemplate()
    .setDescription(await unlink(interaction.user.id));
}

async function moodleProfile(
  interaction:ChatInputCommandInteraction,
):Promise<EmbedBuilder> {
  const targets = interaction.options.getString('user')
    ? await getDiscordMember(interaction, interaction.options.getString('user', true))
    : [interaction.member as GuildMember];

  if (targets.length > 1) {
    return errorEmbed(stripIndents`
        "${interaction.options.getString('user', true)}" returned ${targets.length} results!

        Be more specific:
        > **Mention:** @Moonbear
        > **Tag:** moonbear#1234
        > **ID:** 9876581237
        > **Nickname:** MoonBear`).setTitle('Found more than one user with with that value!');
  }

  if (targets.length === 0) {
    return errorEmbed(stripIndents`
        "${interaction.options.getString('user', true)}" returned no results!

        Be more specific:
        > **Mention:** @Moonbear
        > **Tag:** moonbear#1234
        > **ID:** 9876581237
        > **Nickname:** MoonBear`).setTitle('Found no users with that value!');
  }

  const [discordMember] = targets;

  if (!discordMember) {
    return new EmbedBuilder()
      .setDescription('Member not found!');
  }

  let moodleProfileData = await profile(discordMember.id);

  // Only look up the member's own account: checking someone else's profile must not link it for them
  if (!moodleProfileData.fullName && discordMember.id === interaction.user.id) {
    const result = await linkByDiscordId(interaction.user.id);
    if (result === 'failed') return errorEmbed('I couldn\'t check TripSit Learn just now. Please try again in a few minutes!');
    if (result === 'linked') moodleProfileData = await profile(interaction.user.id);
  }

  if (!moodleProfileData.fullName) {
    return new EmbedBuilder()
      .setDescription(`${discordMember.displayName} does not have a linked TSL account!
      To link one, sign in to [TripSit Learn](${env.MOODLE_URL}) with a TripSit account that has Discord connected, then use \`/learn profile\`.
      `);
  }

  // Make a string that says 'this user has completed the following courses:
  // course1, course2, course3'
  const completedCourses = moodleProfileData.completedCourses
    .join('\n *');

  // Make a string that says 'this user is enrolled in the following courses:
  // course1, course2, course3'
  const incompleteCourses = moodleProfileData.incompleteCourses
    .join('\n* ');

  const title = ` - ${moodleProfileData.department} of ${moodleProfileData.institution}\n`;

  const profileEmbed = new EmbedBuilder()
    .setAuthor({
      name: `${discordMember.displayName}${moodleProfileData.department && moodleProfileData.institution ? title : ''}`,
      url: env.MOODLE_URL,
    });

  if (completedCourses.length > 0) {
    profileEmbed.addFields([
      {
        name: 'Completed Courses',
        value: completedCourses,
        inline: false,
      },
    ]);
  }

  if (incompleteCourses.length > 0) {
    profileEmbed.addFields([

      {
        name: 'Enrolled Courses',
        value: incompleteCourses,
        inline: false,
      },
    ]);
  }

  return profileEmbed;
}

export const dLearn: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName('learn')
    .setDescription('Commands related to TripSit\'s learning portal')
    .setIntegrationTypes([0])
    .addSubcommand(subcommand => subcommand
      .setName('help')
      .setDescription('Information about this command')
      .addBooleanOption(option => option.setName('ephemeral')
        .setDescription('Set to "True" to show the response only to you')))
    .addSubcommand(subcommand => subcommand
      .setName('unlink')
      .setDescription('Unlink your discord with your TripSitLearn account')
      .addStringOption(option => option.setName('discord_id')
        .setDescription('Ignore this, admin use only!')))
    .addSubcommand(subcommand => subcommand
      .setName('profile')
      .setDescription('Show someone\'s TripSitLearn profile, including the courses they have completed!')
      .addStringOption(option => option.setName('user')
        .setDescription('Who are you looking up? Defaults to you.'))
      .addBooleanOption(option => option.setName('ephemeral')
        .setDescription('Set to "True" to show the response only to you'))),
  async execute(interaction) {
    log.info(F, await commandContext(interaction));
    // Below is if you just want a response (non-modal) command
    let ephemeral = interaction.options.getBoolean('ephemeral') ? MessageFlags.Ephemeral : undefined;
    let embed = embedTemplate();
    const subcommand = interaction.options.getSubcommand();

    if (subcommand === 'unlink') {
      ephemeral = MessageFlags.Ephemeral;
    }
    await interaction.deferReply({ flags: ephemeral });

    switch (subcommand) {
      case 'help':
        embed = await moodleHelp();
        break;
      case 'unlink':
        embed = await moodleUnlink(interaction);
        break;
      case 'profile':
        embed = await moodleProfile(interaction);
        break;
      default:
        break;
    }

    await interaction.editReply({
      embeds: [embed],
    });

    return true;
  },
};

export default dLearn;
