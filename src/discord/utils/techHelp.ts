import { stripIndents } from 'common-tags';
import {
  ButtonStyle,
  ChannelType,
  MessageFlags,
  TextInputStyle,
} from 'discord-api-types/v10';
import {
  ActionRowBuilder,
  AllowedThreadTypeForTextChannel,
  ButtonBuilder,
  ButtonInteraction,
  Colors,
  EmbedBuilder,
  Guild,
  GuildMember,
  ModalBuilder,
  ModalSubmitInteraction,
  TextChannel,
  TextInputBuilder,
  ThreadChannel,
  User,
  LabelBuilder,
} from 'discord.js';
import { getOrCreateGuild } from '../../global/utils/dbRecords';
import { replyGuildOnly } from './guildOnly';
import { modTicketIcons, retagModTicketChannelName, setModTicketChannelName } from './ticketIcons';
import { awaitModal } from './awaitModal';

const F = f(__filename);

async function stripUserMentions(input: string, guild: Guild): Promise<string> {
  const matches = [...input.matchAll(/<@([!&]?)(\d+)>/g)];
  const uniqueMentions = new Map(matches.map(([full, marker, id]) => [full, { isRole: marker === '&', id }]));
  let output = input;
  await Promise.all([...uniqueMentions].map(async ([full, { isRole, id }]) => {
    const name = isRole
      ? (await guild.roles.fetch(id).catch(() => null))?.name
      : (await guild.members.fetch(id).catch(() => null))?.displayName;
    output = output.replaceAll(full, name ? `@${name}` : 'unknown-user');
  }));
  return output.replace(/@(everyone|here)/g, '@​$1');
}

export async function techHelpClick(interaction:ButtonInteraction) {
  if (!interaction.guild) {
    await replyGuildOnly(interaction, { ephemeral: true });
    return;
  }

  const issueType = interaction.customId.split('~')[1];

  const guildData = await getOrCreateGuild(interaction.guild?.id);

  // TripBot issues go straight to the developers instead of the guild's tech help role.
  const isTripbotIssue = issueType === 'tripbot';
  const reviewRoleId = isTripbotIssue ? env.ROLE_DEVELOPER : guildData.role_techhelp;

  if (!reviewRoleId) {
    log.error(F, `- techHelpClick] techhelp role not found: ${interaction.guild.id}`);
    await interaction.reply({ content: 'The role provided could not be found!' });
    return;
  }

  const roleTechReview = await interaction.guild.roles.fetch(reviewRoleId);

  if (!roleTechReview) {
    log.error(F, `- techHelpClick] roleTechReview not found: ${interaction.guild.id}`);
    await interaction.reply({ content: 'The role provided could not be found!' });
    return;
  }

  let placeholder = '';
  if (issueType === 'discord') {
    placeholder = `I have an issue with ${interaction.guild.name}'s discord, can you please help?`;
  } else if (isTripbotIssue) {
    placeholder = 'When I used /<command>, TripBot <did this>, but I expected it to <do that>.';
  } else if (issueType === 'other') {
    placeholder = `I just wanted to say that ${interaction.guild.name} is super cool and I love it!`;
  }

  await interaction.showModal(new ModalBuilder()
    .setCustomId(`techHelpSubmit~${interaction.id}`)
    .setTitle(isTripbotIssue ? 'TripBot Issue' : `${interaction.guild.name} Feedback`)
    .addLabelComponents(new LabelBuilder().setLabel('What is your issue? Be super detailed!').setTextInputComponent(new TextInputBuilder()

      .setStyle(TextInputStyle.Paragraph)
      .setPlaceholder(placeholder)
      .setCustomId(`${issueType}IssueInput`)
      .setRequired(true)
      .setMinLength(10)
      .setMaxLength(1800))));

  const filter = (i:ModalSubmitInteraction) => i.customId.includes('techHelpSubmit') && i.customId.split('~')[1] === interaction.id;
  awaitModal(interaction, filter)
    .then(async i => {
      await i.deferReply({ flags: MessageFlags.Ephemeral });

      if (!i.guild) {
        await replyGuildOnly(i);
        return;
      }

      // Get whatever they sent in the modal
      const modalInput = await stripUserMentions(i.fields.getTextInputValue(`${issueType}IssueInput`), i.guild);

      // Get the actor
      const actor = (i.member ?? i.user) as GuildMember | User;

      // Get the actors name.
      const targetName = (actor as GuildMember | null)?.displayName
        ?? (actor as User | null)?.username
        ?? '[Deleted Discord Account]';

      // Create a new thread in channel
      const ticketThread = await (i.channel as TextChannel).threads.create({
        name: `${modTicketIcons.new}│${targetName}'s ${issueType} issue!`,
        autoArchiveDuration: 1440,
        type: ChannelType.PrivateThread as AllowedThreadTypeForTextChannel,
        reason: `${targetName} submitted a(n) ${issueType} issue`,
        invitable: false,
      });

      const message = stripIndents`
        Hey ${roleTechReview}! ${actor} has submitted a new issue:
    
        > ${modalInput}
    
        Please look into it and respond to them in this thread!`;

      const techHelpButtons = new ActionRowBuilder<ButtonBuilder>()
        .addComponents(
          new ButtonBuilder()
            .setCustomId(`techHelpOwn~${issueType}~${actor?.id}`)
            .setLabel('Own this issue!')
            .setStyle(ButtonStyle.Primary),
          new ButtonBuilder()
            .setCustomId(`techHelpClose~${issueType}~${actor?.id}`)
            .setLabel('Close this issue!')
            .setStyle(ButtonStyle.Success),
        );

      await ticketThread.send({ content: message, components: [techHelpButtons] });

      const embed = new EmbedBuilder();
      embed.setDescription(
        stripIndents`Thank you, check out ${ticketThread} to talk with a team member about your issue!`,
      );
      await i.editReply({ embeds: [embed] });
    });
}

/**
 *
 * @param {ButtonInteraction} interaction The button that submitted this
 */
export async function techHelpOwn(interaction:ButtonInteraction) {
  if (!interaction.guild) return;
  const issueType = interaction.customId.split('~')[1];
  const targetId = interaction.customId.split('~')[2];

  if (interaction.user.id === targetId) {
    await interaction.reply({
      embeds: [
        new EmbedBuilder()
          .setDescription('You can\'t claim your own issue!')
          .setColor(Colors.Yellow),
      ],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  // Acknowledge within Discord's 3 second window before the slower member fetch.
  await interaction.deferReply();
  const target = await interaction.guild.members.fetch(targetId);

  const thread = interaction.channel as ThreadChannel;
  setModTicketChannelName(thread, `${modTicketIcons.inProgress}│${target.displayName}'s ${issueType} issue!`);

  await interaction.editReply({
    embeds: [
      new EmbedBuilder()
        .setDescription(stripIndents`${(interaction.member as GuildMember).displayName} has claimed this \
        issue and will either help you or figure out how to get you help!`)
        .setColor(Colors.Green),
    ],
  });
}

/**
 *
 * @param {ButtonInteraction} interaction The button that submitted this
 */
export async function techHelpClose(interaction:ButtonInteraction) {
  if (!interaction.guild) return;
  if (!interaction.member) return;

  const targetId = interaction.customId.split('~')[2];

  // Acknowledge within Discord's 3 second window before any slower lookups.
  await interaction.deferReply();
  const isOwner = interaction.user.id === targetId;

  const message = isOwner
    ? stripIndents`${(interaction.member as GuildMember).displayName} has indicated that they no longer need help!`
    : stripIndents`${(interaction.member as GuildMember).displayName} has indicated that this issue has been resolved!`;

  const thread = interaction.channel as ThreadChannel;
  const status = isOwner ? 'closedByUser' : 'closedByMod';
  setModTicketChannelName(thread, retagModTicketChannelName(thread.name, status));

  await interaction.editReply({
    embeds: [
      new EmbedBuilder()
        .setDescription(message)
        .setColor(Colors.Green),
    ],
  });
}
