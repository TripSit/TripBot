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
import type envConfig from '../../global/utils/env.config';

const F = f(__filename);

interface TripsitIssue {
  name: string; // Button label (with a "!"), form title, ticket thread name and panel list entry
  blurb: string; // What the button is for, in the panel text
  role: Extract<keyof typeof envConfig, `ROLE_${string}`>; // Who the ticket pings
  style: ButtonStyle;
  placeholder: string;
  note?: string; // Added to the ticket message
}

// Issue types only TripSit's own guild offers, since only it has these teams. They ping the team that handles them
// instead of the guild's tech help role. Order is panel order.
export const tripsitIssueTypes: Record<string, TripsitIssue> = {
  voice: {
    name: 'Voice issue',
    blurb: 'voice concerns and help with Campfire Tents',
    role: 'ROLE_MODERATOR',
    style: ButtonStyle.Primary,
    placeholder: 'Which voice channel was affected, what happened, and what help do you need?',
  },
  moderation: {
    name: 'Moderation issue',
    blurb: 'questions or concerns about a moderation action',
    role: 'ROLE_MODERATOR',
    style: ButtonStyle.Primary,
    placeholder: 'I was <warned/timed out/banned> for <reason> and I want to ask about it.',
  },
  tripsitting: {
    name: 'Tripsitting feedback',
    blurb: 'feedback about a tripsit session or a tripsitter, good or bad',
    role: 'ROLE_TEAMCOORDINATOR',
    style: ButtonStyle.Primary,
    placeholder: 'My session with <tripsitter> on <date> went <well/badly> because...',
  },
  irc: {
    name: 'IRC issue',
    blurb: 'problems with TripSit\'s IRC network or the chat bridge',
    role: 'ROLE_IRCADMIN',
    style: ButtonStyle.Primary,
    placeholder: 'In <#channel> on IRC, when I <did this>, <this happened>.',
  },
  tripbot: {
    name: 'TripBot issue',
    blurb: 'a TripBot command that broke, replied oddly or has a bug',
    role: 'ROLE_DEVELOPER',
    style: ButtonStyle.Success,
    placeholder: 'When I used /<command>, TripBot <did this>, but I expected it to <do that>.',
  },
  website: {
    name: 'Website issue',
    blurb: 'problems with the TripSit website',
    role: 'ROLE_DEVELOPER',
    style: ButtonStyle.Success,
    placeholder: 'On <page link>, when I <did this>, the website <did that>.',
  },
  app: {
    name: 'Mobile app issue',
    blurb: 'problems with the TripSit mobile app',
    role: 'ROLE_DEVELOPER',
    style: ButtonStyle.Success,
    placeholder: 'On my <iPhone/Android>, when I <did this>, the app <did that>.',
  },
  druginfo: {
    name: 'Drug info issue',
    blurb: 'wrong or outdated doses, combos or drug facts',
    role: 'ROLE_RESEARCHER',
    style: ButtonStyle.Success,
    placeholder: 'The info for <drug or combo> says <this>, but <source link> says <that>.',
  },
  security: {
    name: 'Security issue',
    blurb: 'a vulnerability or security problem in anything TripSit runs',
    role: 'ROLE_LEADDEV',
    style: ButtonStyle.Danger,
    placeholder: 'What is affected and how to reproduce it. Please do not paste passwords or tokens.',
    note: 'Please keep the details of this issue private until the team has fixed it.',
  },
  privacy: {
    name: 'Privacy request',
    blurb: 'questions about the data TripSit keeps about you',
    role: 'ROLE_DIRECTOR',
    style: ButtonStyle.Secondary,
    placeholder: 'I have a question about the data TripSit keeps about me: <question>',
    note: 'You can also see the data stored about you with `/privacy get`, and delete it with `/privacy delete`.',
  },
  partnership: {
    name: 'Partnership request',
    blurb: 'collaboration, media, press or outreach requests',
    role: 'ROLE_DIRECTOR',
    style: ButtonStyle.Secondary,
    placeholder: 'I am with <organization> and would like to <collaborate/interview/...>.',
  },
};

function getTripsitIssue(issueType: string): TripsitIssue | undefined {
  return Object.hasOwn(tripsitIssueTypes, issueType) ? tripsitIssueTypes[issueType] : undefined;
}

function ticketName(issueType: string): string {
  return getTripsitIssue(issueType)?.name ?? `${issueType} issue`;
}

// Keep rows balanced while leaving room below Discord's five-button limit.
const BUTTONS_PER_ROW = 4;

export function techHelpButtonRows(includeTripsitIssues: boolean): ActionRowBuilder<ButtonBuilder>[] {
  const tripsitButtons = includeTripsitIssues
    ? Object.entries(tripsitIssueTypes).map(([issueType, issue]) => new ButtonBuilder()
      .setCustomId(`techHelpClick~${issueType}`)
      .setLabel(`${issue.name}!`)
      .setStyle(issue.style))
    : [];
  const buttons = [
    new ButtonBuilder()
      .setCustomId('techHelpClick~discord')
      .setLabel('Discord issue!')
      .setStyle(ButtonStyle.Primary),
    ...tripsitButtons,
    new ButtonBuilder()
      .setCustomId('techHelpClick~other')
      .setLabel('I have something else!')
      .setStyle(ButtonStyle.Secondary),
  ];
  const rows: ActionRowBuilder<ButtonBuilder>[] = [];
  let start = 0;
  const rowCount = Math.ceil(buttons.length / BUTTONS_PER_ROW);
  for (let row = 0; row < rowCount; row += 1) {
    const size = Math.ceil((buttons.length - start) / (rowCount - row));
    rows.push(new ActionRowBuilder<ButtonBuilder>().addComponents(buttons.slice(start, start + size)));
    start += size;
  }
  return rows;
}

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
  const tripsitIssue = getTripsitIssue(issueType);

  if (issueType === 'voice' && interaction.customId.split('~')[2] !== 'continue') {
    await interaction.reply({
      flags: MessageFlags.Ephemeral,
      content: '**Voice issues can be difficult for moderators to investigate** because voice conversations '
        + 'generally leave no message record. We encourage Tent hosts to manage their own channels first. '
        + 'If someone is causing problems in your Campfire Tent, the host can use '
        + '`/tent ban target:@user` to disconnect them and prevent them from viewing or joining that tent. '
        + 'Using it again unbans them. Hosts can also use `/tent lock` to restrict new joins, '
        + '`/tent add target:@user` to allow someone in, and `/tent limit` or `/tent level` to set restrictions. '
        + 'The host can transfer control with `/tent host target:@user`. '
        + 'These controls require host or moderator permissions.\n\n'
        + 'Please contact moderators when the issue is serious, extends beyond your Tent, '
        + 'or cannot be resolved using your Tent controls.',
      components: [new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId('techHelpClick~voice~continue')
          .setLabel('Contact moderators')
          .setStyle(ButtonStyle.Primary),
      )],
    });
    return;
  }

  const guildData = await getOrCreateGuild(interaction.guild?.id);

  const reviewRoleId: string | null = tripsitIssue ? env[tripsitIssue.role] : guildData.role_techhelp;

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

  let placeholder = tripsitIssue?.placeholder ?? '';
  if (issueType === 'discord') {
    placeholder = `I have an issue with ${interaction.guild.name}'s discord, can you please help?`;
  } else if (issueType === 'other') {
    placeholder = `I just wanted to say that ${interaction.guild.name} is super cool and I love it!`;
  }

  await interaction.showModal(new ModalBuilder()
    .setCustomId(`techHelpSubmit~${interaction.id}`)
    .setTitle(tripsitIssue?.name ?? `${interaction.guild.name} Feedback`)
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
        name: `${modTicketIcons.new}│${targetName}'s ${ticketName(issueType)}!`,
        autoArchiveDuration: 1440,
        type: ChannelType.PrivateThread as AllowedThreadTypeForTextChannel,
        reason: `${targetName} submitted a(n) ${issueType} issue`,
        invitable: false,
      });

      const note = tripsitIssue?.note ? `\n\n${tripsitIssue.note}` : '';
      const message = stripIndents`
        Hey ${roleTechReview}! ${actor} has submitted a new issue:

        > ${modalInput}

        Please look into it and respond to them in this thread!${note}`;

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
  setModTicketChannelName(thread, `${modTicketIcons.inProgress}│${target.displayName}'s ${ticketName(issueType)}!`);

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
