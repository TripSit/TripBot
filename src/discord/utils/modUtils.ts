/* eslint-disable sonarjs/cognitive-complexity */
/* eslint-disable sonarjs/no-duplicate-string */
/* eslint-disable @stylistic/max-len */
import { user_action_type, user_actions, users } from '@db/tripbot';
import { stripIndents } from 'common-tags';
import {
  ButtonStyle,
  MessageFlags,
  TextInputStyle,
} from 'discord-api-types/v10';
import {
  APIActionRowComponent,
  APIButtonComponentWithCustomId,
  APIEmbedField,
  ActionRowBuilder,
  AnySelectMenuInteraction,
  BaseMessageOptions,
  ButtonBuilder,
  ButtonInteraction,
  ChatInputCommandInteraction,
  Colors,
  ComponentType,
  DiscordErrorData,
  EmbedBuilder,
  Guild,
  GuildBan,
  GuildMember,
  InteractionEditReplyOptions,
  InteractionReplyOptions,
  Message,
  MessageActionRowComponentBuilder,
  MessageContextMenuCommandInteraction,
  ModalBuilder,
  StringSelectMenuBuilder,
  ModalSubmitInteraction,
  Role,
  Snowflake,
  TextChannel,
  TextInputBuilder,
  ThreadChannel,
  User,
  UserContextMenuCommandInteraction,
  time,
  LabelBuilder,
  DiscordAPIError,
  RESTJSONErrorCodes,
} from 'discord.js';
import { Duration } from 'luxon';
import { parseDuration, validateDurationInput } from '../../global/utils/parseDuration';
import {
  applyBanReason, BAN_REASON_SELECT_ID, BAN_REASONS, selectedBanReason,
} from './banReasons';
import { embedTemplate, errorEmbed } from './embedTemplate';
import { getDiscordMember } from './guildMemberLookup';
import { modActionCounts, modHistoryRows } from './modHistory';
import { tripSitTrustScore } from './trustScore';

import { last } from '../../global/commands/g.last';
import { appealAccept, appealReject } from './appeal';
import { getOrCreateGuild, getOrCreateUser } from '../../global/utils/dbRecords';
import { GUILD_ONLY_TEXT } from './guildOnly';
import requireGuildId from '../../global/utils/requireGuildId';

/* Future work:
add dates to bans
- Need to start recording when bans happened

link accounts to transfer warnings and experience
- eventually
*/

const F = f(__filename);
const completedConflictMessage = 'The original action has been cancelled and your choice to proceed or cancel below has been completed.';
const failedConflictMessage = 'The confirmation expired or could not be completed. Review moderation history before trying again.';

type UndoAction = 'UN-FULL_BAN' | 'UN-TICKET_BAN' | 'UN-DISCORD_BOT_BAN' | 'UN-BAN_EVASION' | 'UN-UNDERBAN' | 'UN-TIMEOUT' | 'UN-HELPER_BAN' | 'UN-CONTRIBUTOR_BAN';

type ModAction = user_action_type | UndoAction | 'INFO' | 'LINK' | 'BAN_APPEAL' | 'APPEAL_ACCEPT' | 'APPEAL_REJECT';
type TargetObject = Snowflake | User | GuildMember;

export interface AppealData {
  guildId: string;
  discordId: string;
  reason: string;
  solution: string;
  future: string;
  extra: string;
}

const disableButtonTime = env.NODE_ENV !== 'production' ? 1000 * 60 * 1 : 1000 * 60 * 5; // 1 minute in dev, 5 minute in prod

const noReason = 'No reason provided';
const mepWarning = 'You cannot use the word "MEP" here.';
const noMessageSent = '*No message sent to user*';

// Reject the warning, get 15 minutes to think about it. Someone who is already timed out gets a quarter of what
// they have left added instead (never less than 15 minutes), so long timeouts don't end on odd leftover values.
const warningRejectionTimeout = 15 * 60 * 1000; // 15 minutes
const warningRejectionScale = 0.25;
const maxTimeoutMs = 28 * 24 * 60 * 60 * 1000; // Discord's limit
/** How much a rejection adds on top of the `remainingMs` of an existing timeout, in whole minutes. */
export function warningRejectionExtension(remainingMs: number): number {
  const scaled = Math.round((remainingMs * warningRejectionScale) / 60_000) * 60_000;
  return Math.max(warningRejectionTimeout, scaled);
}

/** Works out how long a rejection times someone out for, given when their current timeout (if any) ends. */
function planRejectionTimeout(existingTimeout: number | null): { extended: boolean; addedMs: number; totalMs: number } {
  const remainingMs = existingTimeout !== null ? Math.max(existingTimeout - Date.now(), 0) : 0;
  const extended = remainingMs > 0;
  const addedMs = extended ? warningRejectionExtension(remainingMs) : warningRejectionTimeout;
  return { extended, addedMs, totalMs: Math.min(remainingMs + addedMs, maxTimeoutMs) };
}

const warningRejectionNote = 'Automatic timeout: this user rejected the warning they were given.';

// Internal-note keywords that mark a vendor/bot ban. Full bans whose internal
// note contains one of these (as a whole word, optionally plural) never DM the user.
const noDmBanKeywords = ['vendor', 'bot'] as const;
const noDmBanKeywordRegex = new RegExp(`\\b(${noDmBanKeywords.join('|')})s?\\b`, 'i');
const beMoreSpecific = stripIndents`
Be more specific:
> **Mention:** <@${env.DISCORD_CLIENT_ID}>
> **ID:** ${env.DISCORD_CLIENT_ID}
> **Username:** moonbear
> **Nickname:** Moony`;

const embedVariables = {
  NOTE: {
    embedColor: Colors.Yellow,
    embedTitle: 'Note!',
    pastVerb: 'noted',
    presentVerb: 'noting',
    emoji: '📃',
  },
  WARNING: {
    embedColor: Colors.Yellow,
    embedTitle: 'Warned!',
    pastVerb: 'warned',
    presentVerb: 'warning',
    emoji: '🙅',
  },
  FULL_BAN: {
    embedColor: Colors.Red,
    embedTitle: 'Banned!',
    pastVerb: 'banned',
    presentVerb: 'banning',
    emoji: '🔨',
  },
  'UN-FULL_BAN': {
    embedColor: Colors.Green,
    embedTitle: 'Un-banned!',
    pastVerb: 'un-banned',
    presentVerb: 'un-banning',
    emoji: '🔨',
  },
  TICKET_BAN: {
    embedColor: Colors.Red,
    embedTitle: 'Ticket Banned!',
    pastVerb: 'banned from using tickets',
    presentVerb: 'banning from using tickets',
    emoji: '🎫',
  },
  'UN-TICKET_BAN': {
    embedColor: Colors.Green,
    embedTitle: 'Un-Ticket Banned!',
    pastVerb: 'allowed to submit tickets again',
    presentVerb: 'allowing to submit tickets again',
    emoji: '🎫',
  },
  DISCORD_BOT_BAN: {
    embedColor: Colors.Red,
    embedTitle: 'Discord Bot Banned!',
    pastVerb: 'banned from using the Discord bot',
    presentVerb: 'banning from using the Discord bot',
    emoji: '🤖',
  },
  'UN-DISCORD_BOT_BAN': {
    embedColor: Colors.Green,
    embedTitle: 'Un-Discord Bot Banned!',
    pastVerb: 'allowed to use the Discord bot again',
    presentVerb: 'allowing to use the Discord bot again',
    emoji: '🤖',
  },
  HELPER_BAN: {
    embedColor: Colors.Red,
    embedTitle: 'Helper Role Banned!',
    pastVerb: 'banned from using the Helper role',
    presentVerb: 'banning from using the Helper role',
    emoji: '🐕‍🦺',
  },
  'UN-HELPER_BAN': {
    embedColor: Colors.Green,
    embedTitle: 'Un-Helper Role Banned!',
    pastVerb: 'allowed to use the Helper role again',
    presentVerb: 'allowing to use the Helper role again',
    emoji: '🐕‍🦺',
  },
  CONTRIBUTOR_BAN: {
    embedColor: Colors.Red,
    embedTitle: 'Contributor Role Banned!',
    pastVerb: 'banned from using the Contributor role',
    presentVerb: 'banning from using the Contributor role',
    emoji: '🧑‍💻',
  },
  'UN-CONTRIBUTOR_BAN': {
    embedColor: Colors.Green,
    embedTitle: 'Un-Contributor Role Banned!',
    pastVerb: 'allowed to use the Contributor role again',
    presentVerb: 'allowing to use the Contributor role again',
    emoji: '🧑‍💻',
  },
  BAN_EVASION: {
    embedColor: Colors.Red,
    embedTitle: 'Ban Evasion!',
    pastVerb: 'banned for evasion',
    presentVerb: 'banning for evasion',
    emoji: '🔨',
  },
  'UN-BAN_EVASION': {
    embedColor: Colors.Green,
    embedTitle: 'Un-Ban Evasion!',
    pastVerb: 'un-banned for evasion',
    presentVerb: 'un-banning for evasion',
    emoji: '🔨',
  },
  UNDERBAN: {
    embedColor: Colors.Red,
    embedTitle: 'Underban!',
    pastVerb: 'banned for being underage',
    presentVerb: 'banning for being underage',
    emoji: '🔨',
  },
  'UN-UNDERBAN': {
    embedColor: Colors.Green,
    embedTitle: 'Un-Underban!',
    pastVerb: 'un-banned for being underage',
    presentVerb: 'un-banning for being underage',
    emoji: '🔨',
  },
  TIMEOUT: {
    embedColor: Colors.Yellow,
    embedTitle: 'Timeout!',
    pastVerb: 'timed out',
    presentVerb: 'timing out',
    emoji: '⏳',
  },
  'UN-TIMEOUT': {
    embedColor: Colors.Green,
    embedTitle: 'Untimeout!',
    pastVerb: 'removed from time-out',
    presentVerb: 'removing from time-out',
    emoji: '⏳',
  },
  KICK: {
    embedColor: Colors.Orange,
    embedTitle: 'Kicked!',
    pastVerb: 'kicked',
    presentVerb: 'kicking',
    emoji: '👢',
  },
  REPORT: {
    embedColor: Colors.Orange,
    embedTitle: 'Report!',
    pastVerb: 'reported',
    presentVerb: 'reporting',
    emoji: '📝',
  },
  INFO: {
    embedColor: Colors.Green,
    embedTitle: 'Info!',
    pastVerb: 'got info on',
    presentVerb: 'getting info on',
    emoji: 'ℹ️',
  },
  BAN_APPEAL: {
    embedColor: Colors.Green,
    embedTitle: 'Ban Appeal!',
    pastVerb: 'requested a ban appeal',
    presentVerb: 'is requesting a ban appeal',
    emoji: '🔨',
  },
};

const warnButtons = new ActionRowBuilder<ButtonBuilder>().addComponents(
  new ButtonBuilder()
    .setCustomId('acknowledgeButton')
    .setEmoji('✅')
    .setLabel('I understand, it wont happen again!')
    .setStyle(ButtonStyle.Primary),
  new ButtonBuilder()
    .setCustomId('refusalButton')
    .setEmoji('⛔')
    .setLabel('Nah, I do what I want!')
    .setStyle(ButtonStyle.Danger),
);

function isSnowflake(id: string): boolean {
  return /^\d{17,19}$/.test(id);
}

function isMention(id: string): boolean {
  return /^<@!?\d{17,19}>$/.test(id);
}

// Various action type checks
function isTimeout(command: ModAction): command is 'TIMEOUT' { return command === 'TIMEOUT'; }

function isUnTimeout(command: ModAction): command is 'UN-TIMEOUT' { return command === 'UN-TIMEOUT'; }

function isWarning(command: ModAction): command is 'WARNING' { return command === 'WARNING'; }

// Bans that remove the user from the guild (and carry the appeal wording and unban button)
function isBan(command: ModAction): command is 'FULL_BAN' | 'BAN_EVASION' | 'UNDERBAN' {
  return command === 'FULL_BAN' || command === 'BAN_EVASION' || command === 'UNDERBAN';
}

function isUnBan(command: ModAction): command is 'UN-FULL_BAN' | 'UN-BAN_EVASION' | 'UN-UNDERBAN' {
  return command === 'UN-FULL_BAN' || command === 'UN-BAN_EVASION' || command === 'UN-UNDERBAN';
}

// Bans that only set a flag on the user's record (tickets, vendor bots, helper and contributor roles)
function isFlagBan(command: ModAction): command is 'TICKET_BAN' | 'DISCORD_BOT_BAN' | 'HELPER_BAN' | 'CONTRIBUTOR_BAN' {
  return command === 'TICKET_BAN' || command === 'DISCORD_BOT_BAN' || command === 'HELPER_BAN' || command === 'CONTRIBUTOR_BAN';
}

function isUnFlagBan(command: ModAction): command is 'UN-TICKET_BAN' | 'UN-DISCORD_BOT_BAN' | 'UN-HELPER_BAN' | 'UN-CONTRIBUTOR_BAN' {
  return command === 'UN-TICKET_BAN' || command === 'UN-DISCORD_BOT_BAN' || command === 'UN-HELPER_BAN' || command === 'UN-CONTRIBUTOR_BAN';
}

function sendsMessageToUser(command: ModAction): command is 'WARNING' | 'FULL_BAN' | 'TICKET_BAN' | 'DISCORD_BOT_BAN' | 'BAN_EVASION' | 'UNDERBAN' | 'TIMEOUT' | 'UN-TIMEOUT' | 'KICK' {
  return command === 'WARNING' || command === 'FULL_BAN' || command === 'TICKET_BAN' || command === 'DISCORD_BOT_BAN' || command === 'BAN_EVASION' || command === 'UNDERBAN' || command === 'TIMEOUT' || command === 'UN-TIMEOUT' || command === 'KICK';
}

function isFullBan(command: ModAction): command is 'FULL_BAN' { return command === 'FULL_BAN'; }

function isUnFullBan(command: ModAction): command is 'UN-FULL_BAN' { return command === 'UN-FULL_BAN'; }

function isUnderban(command: ModAction): command is 'UNDERBAN' { return command === 'UNDERBAN'; }

function isUnUnderban(command: ModAction): command is 'UN-UNDERBAN' { return command === 'UN-UNDERBAN'; }

function isTicketBan(command: ModAction): command is 'TICKET_BAN' { return command === 'TICKET_BAN'; }

function isUnTicketBan(command: ModAction): command is 'UN-TICKET_BAN' { return command === 'UN-TICKET_BAN'; }

function isDiscordBotBan(command: ModAction): command is 'DISCORD_BOT_BAN' { return command === 'DISCORD_BOT_BAN'; }

function isUnDiscordBotBan(command: ModAction): command is 'UN-DISCORD_BOT_BAN' { return command === 'UN-DISCORD_BOT_BAN'; }

function isHelperBan(command: ModAction): command is 'HELPER_BAN' { return command === 'HELPER_BAN'; }

function isUnHelperBan(command: ModAction): command is 'UN-HELPER_BAN' { return command === 'UN-HELPER_BAN'; }

function isContributorBan(command: ModAction): command is 'CONTRIBUTOR_BAN' { return command === 'CONTRIBUTOR_BAN'; }

function isUnContributorBan(command: ModAction): command is 'UN-CONTRIBUTOR_BAN' { return command === 'UN-CONTRIBUTOR_BAN'; }

function isBanEvasion(command: ModAction): command is 'BAN_EVASION' { return command === 'BAN_EVASION'; }

function isUnBanEvasion(command: ModAction): command is 'UN-BAN_EVASION' { return command === 'UN-BAN_EVASION'; }

function isKick(command: ModAction): command is 'KICK' { return command === 'KICK'; }

function isReport(command: ModAction): command is 'REPORT' { return command === 'REPORT'; }

function isNote(command: ModAction): command is 'NOTE' { return command === 'NOTE'; }

function isInfo(command: ModAction): command is 'INFO' { return command === 'INFO'; }

function isBanAppeal(command: ModAction): command is 'BAN_APPEAL' { return command === 'BAN_APPEAL'; }

function isAcceptBanAppeal(command: ModAction): command is 'APPEAL_ACCEPT' { return command === 'APPEAL_ACCEPT'; }

function isRejectBanAppeal(command: ModAction): command is 'APPEAL_REJECT' { return command === 'APPEAL_REJECT'; }

function isReportAcknowledgement(command: ModAction): command is 'ACKN_REPORT' { return command === 'ACKN_REPORT'; }

function isDiscussable(command: ModAction): command is 'DISCORD_BOT_BAN' | 'TICKET_BAN' | 'WARNING' | 'KICK' {
  return command === 'DISCORD_BOT_BAN' || command === 'TICKET_BAN' || command === 'WARNING' || command === 'KICK';
}

function isRepeatable(command: ModAction): command is 'KICK' | 'WARNING' | 'TIMEOUT' {
  return command === 'KICK' || command === 'WARNING' || command === 'TIMEOUT';
}

export function msToHuman(ms:number):string {
  const {
    days = 0, hours = 0, minutes = 0, seconds = 0,
  } = Duration.fromMillis(ms).shiftTo('days', 'hours', 'minutes', 'seconds', 'milliseconds').toObject();

  let humanReadable = '';
  if (days > 0) humanReadable += `${days} days `;
  if (hours > 0) humanReadable += `${hours} hours `;
  if (minutes > 0) humanReadable += `${minutes} minutes `;
  if (seconds > 0) humanReadable += `${seconds} seconds`;

  return humanReadable.trim();
}

export const modButtonNote = (discordId: string) => new ButtonBuilder()
  .setCustomId(`moderate~NOTE~${discordId}`)
  .setLabel('Note')
  .setEmoji('🗒️')
  .setStyle(ButtonStyle.Success);

export const modButtonInfo = (discordId: string) => new ButtonBuilder()
  .setCustomId(`moderate~INFO~${discordId}`)
  .setLabel('Info')
  .setEmoji('ℹ️')
  .setStyle(ButtonStyle.Primary);

export const modButtonReport = (discordId: string) => new ButtonBuilder()
  .setCustomId(`moderate~REPORT~${discordId}`)
  .setLabel('Report')
  .setEmoji('📝')
  .setStyle(ButtonStyle.Primary);

export const modButtonAcknowledgeReport = (reporteeId: string, reporterId: string) => new ButtonBuilder()
  .setCustomId(`moderate~ACKN_REPORT~${reporteeId}~${reporterId}`)
  .setLabel('Acknowledge')
  .setEmoji('✅')
  .setStyle(ButtonStyle.Primary);

export const modButtonWarn = (discordId: string) => new ButtonBuilder()
  .setCustomId(`moderate~WARNING~${discordId}`)
  .setLabel('Warn')
  .setEmoji('⚠️')
  .setStyle(ButtonStyle.Primary);

export const modButtonTimeout = (discordId: string) => new ButtonBuilder()
  .setCustomId(`moderate~TIMEOUT~${discordId}`)
  .setLabel('Mute')
  .setEmoji('⏳')
  .setStyle(ButtonStyle.Secondary);

export const modButtonBan = (discordId: string) => new ButtonBuilder()
  .setCustomId(`moderate~FULL_BAN~${discordId}`)
  .setLabel('Ban')
  .setEmoji('🔨')
  .setStyle(ButtonStyle.Danger);

// The prefilled reason is what triggers isVendorBotBan, so no DM and no mod thread.
export const modButtonBanVendorBot = (discordId: string) => new ButtonBuilder()
  .setCustomId(`moderate~FULL_BAN~${discordId}~vendorbot`)
  .setLabel('Vendor / Bot')
  .setEmoji('🤖')
  .setStyle(ButtonStyle.Danger);

export const modButtonUnBan = (discordId: string) => new ButtonBuilder()
  .setCustomId(`moderate~UN-FULL_BAN~${discordId}`)
  .setLabel('Unban')
  .setEmoji('🔨')
  .setStyle(ButtonStyle.Success);

export const modButtonUnTimeout = (discordId: string) => new ButtonBuilder()
  .setCustomId(`moderate~UN-TIMEOUT~${discordId}`)
  .setLabel('Unmute')
  .setEmoji('⏳')
  .setStyle(ButtonStyle.Success);

export const modButtonApproveAppeal = (discordId: string) => new ButtonBuilder()
  .setCustomId(`moderate~APPEAL_ACCEPT~${discordId}`)
  .setLabel('Approve')
  .setEmoji('✅')
  .setStyle(ButtonStyle.Success);

export const modButtonRejectAppeal = (discordId: string) => new ButtonBuilder()
  .setCustomId(`moderate~APPEAL_REJECT~${discordId}`)
  .setLabel('Deny')
  .setEmoji('❌')
  .setStyle(ButtonStyle.Secondary);

export async function userInfoEmbed(
  actor: GuildMember | null,
  target: GuildMember | User | string,
  targetData: users,
  command: ModAction,
  showModInfo: boolean,
): Promise<EmbedBuilder> {
  const actorName = actor ? (actor.displayName ?? actor.user.username) : 'null';
  let targetName: string;

  if (typeof target === 'string') {
    targetName = target;
  } else if (target instanceof GuildMember) {
    targetName = target.displayName ?? target.user.username;
  } else {
    targetName = target.username;
  }

  log.debug(F, `[userInfoEmbed] actor: ${actorName} | target: ${targetName} | targetData: ${JSON.stringify(targetData, null, 2)} | command: ${command}`);
  const targetActionCounts = showModInfo ? await modActionCounts(targetData.id) : {};

  log.debug(F, `Target: ${JSON.stringify(target, null, 2)}`);

  const targetId = typeof target === 'string' ? target : target.id;

  // log.debug(F, `targetString: ${targetString}`);
  // const tag = (target as GuildMember).user ? (target as GuildMember).user.tag : (target as User).tag;
  // Members carry their avatar on `.user`; users that left the server are bare User objects.
  let userAvatar: string | null = null;
  try {
    userAvatar = ((target as GuildMember).user ?? (target as User)).displayAvatarURL();
  } catch {
    // No avatar available
  }

  const modlogEmbed = new EmbedBuilder()
    .setFooter(null)
  // .setAuthor({ name: 'Report a user', iconURL: userAvatar })
    .setThumbnail(userAvatar)
    .setColor(command ? embedVariables[command as keyof typeof embedVariables].embedColor : Colors.DarkOrange);
  // .addFields(
  //   // { name: tag, value: `${target.id}`, inline: true },
  //   {
  //     name: 'Created',
  //     value: `${time(((target as GuildMember).user
  //     ?? (target as User)).createdAt, 'R')}`,
  //     inline: true,
  //   },
  //   {
  //     name: 'Joined',
  //     value: `${(target as GuildMember).joinedAt
  //       ? time((target as GuildMember).joinedAt as Date, 'R')
  //       : 'Unknown'}`,
  //     inline: true,
  //   },
  //   {
  //     name: 'ID',
  //     value: `${(target as User | GuildMember).id ?? target}`,
  //     inline: true,
  //   },
  // );

  const description = `Report <@${targetId}>`;
  let threadLink = '';
  if (showModInfo && targetData.mod_thread_id) {
    threadLink = actor?.guild
      ? `\n[View mod thread](https://discord.com/channels/${actor.guild.id}/${targetData.mod_thread_id})`
      : `\n<#${targetData.mod_thread_id}>`;
  }
  if (command === 'REPORT') {
    modlogEmbed.setDescription(`${description}
      
      Click the button below, fill out the form, and a submit the report.
      A moderator will review it as soon as possible.
      While under review, avoid engaging with the user, and consider blocking.
      `);
  }
  if (showModInfo) {
    const infoString = Object.values(targetActionCounts).some(count => count > 0)
      ? 'Use the history menu below to view individual moderation actions.'
      : 'Squeaky clean!';
    if ((targetActionCounts.NOTE ?? 0) > 0) {
      modlogEmbed.addFields({ name: '# of Notes', value: `${(targetActionCounts.NOTE ?? 0)}`, inline: true });
    }
    if ((targetActionCounts.WARNING ?? 0) > 0) {
      modlogEmbed.addFields({ name: '# of Warns', value: `${(targetActionCounts.WARNING ?? 0)}`, inline: true });
    }
    if ((targetActionCounts.REPORT ?? 0) > 0) {
      modlogEmbed.addFields({ name: '# of Reports', value: `${(targetActionCounts.REPORT ?? 0)}`, inline: true });
    }
    if ((targetActionCounts.TIMEOUT ?? 0) > 0) {
      modlogEmbed.addFields({ name: '# of Timeouts', value: `${(targetActionCounts.TIMEOUT ?? 0)}`, inline: true });
    }
    if ((targetActionCounts.KICK ?? 0) > 0) {
      modlogEmbed.addFields({ name: '# of Kicks', value: `${(targetActionCounts.KICK ?? 0)}`, inline: true });
    }
    if ((targetActionCounts.FULL_BAN ?? 0) > 0) {
      modlogEmbed.addFields({ name: '# of Bans', value: `${(targetActionCounts.FULL_BAN ?? 0)}`, inline: true });
    }
    if ((targetActionCounts.UNDERBAN ?? 0) > 0) {
      modlogEmbed.addFields({ name: '# of Underbans', value: `${(targetActionCounts.UNDERBAN ?? 0)}`, inline: true });
    }
    if ((targetActionCounts.ACKN_REPORT ?? 0) > 0) {
      modlogEmbed.addFields({
        name: '# of Report Acknowledgements', value: `${targetActionCounts.ACKN_REPORT}`, inline: true,
      });
    }
    modlogEmbed.setDescription(`${description}${threadLink}`);
    // modlogEmbed.setDescription(`${description}

    //   **TripSit TrustScore: ${trustScore.trustScore}**
    //   `);
    if (isInfo(command)) {
      log.debug(F, 'Generating trust score');
      const trustScore = await tripSitTrustScore(targetId);
      const reasoning = trustScore.tsReasoning.length > 3000
        ? `${trustScore.tsReasoning.slice(0, 2999)}…`
        : trustScore.tsReasoning;
      modlogEmbed.setDescription(`${description}${threadLink}

      ${infoString}
      
      **TripSit TrustScore: ${trustScore.trustScore}**
      \`\`\`${reasoning}\`\`\`
      `);
    }
  }

  return modlogEmbed;
}

export async function modResponse(
  interaction: ChatInputCommandInteraction
  | MessageContextMenuCommandInteraction
  | UserContextMenuCommandInteraction
  | ButtonInteraction
  | null,
  command: ModAction,
  showModButtons: boolean,
  appealData? : AppealData | null,
  fallbackActor?: GuildMember | null,
  fallbackTarget?: GuildMember | User | null,
):Promise<BaseMessageOptions> {
  const startTime = Date.now();
  const actionRow = new ActionRowBuilder<ButtonBuilder>();
  if (interaction && (!interaction.guild || !interaction.member)) {
    return {
      embeds: [errorEmbed().setTitle(GUILD_ONLY_TEXT)],
    };
  }

  let targetString = '';
  let target = {} as GuildMember | User;
  const modEmbedObj = embedTemplate();

  const { embedColor } = embedVariables[command as keyof typeof embedVariables];

  // Get the actor
  let actor = null;

  // Determine the target
  if (interaction && (interaction.isChatInputCommand() || interaction.isButton())) {
    actor = interaction.member as GuildMember;
    if (interaction.isButton()) {
      [,, targetString] = interaction.customId.split('~');
    } else {
      targetString = interaction.options.getString('target', true);
    }
    const targets = await getDiscordMember(interaction, targetString);
    if (targets.length > 1) {
      log.debug(F, `Found multiple targets: ${targets}`);
      return {
        embeds: [modEmbedObj
          .setColor(embedColor)
          .setTitle(`${targetString}" returned ${targets.length} results!`)
          .setDescription(beMoreSpecific)],
      };
    }

    if (targets.length === 0) {
      // If we didn't find a member, the likely left the guild already
      // If so, we can only ban or note them
      // We can only do that if the discordID was provided
      if ((isSnowflake(targetString) || isMention(targetString))) {
        const userId = isSnowflake(targetString) ? targetString : targetString.replace(/[<@!>]/g, '');

        let targetObj = userId as TargetObject;
        try {
          targetObj = await actor.guild.members.fetch(userId);
        } catch {
          try {
            targetObj = await discordClient.users.fetch(userId);
          } catch {
            // Ignore
          }
        }

        const targetData = await getOrCreateUser(userId);
        let banVerb = 'ban';
        if (showModButtons) {
          actionRow.addComponents(
            modButtonNote(userId),
          );

          let userBan = {} as GuildBan;
          try {
            if (appealData) {
              const guild = await discordClient.guilds.fetch(requireGuildId());
              userBan = await guild.bans.fetch(appealData.discordId);
            } else if (interaction.guild) {
              userBan = await interaction.guild.bans.fetch(userId);
            } else {
              /* v8 ignore next -- button/slash interactions are guild-only here; kept as a type guard */
              throw new Error('Interaction is missing a valid guild.');
            }
          } catch {
            // The guild could not be resolved; fall through to the checks below.
          }
          if (userBan.guild) {
            actionRow.addComponents(
              modButtonUnBan(userId),
            );
            banVerb = 'un-ban';
          } else {
            actionRow.addComponents(
              modButtonBan(userId),
            );
          }

          actionRow.addComponents(
            modButtonInfo(userId),
          );
        }

        if (isReport(command) && showModButtons) {
          modEmbedObj.setDescription(stripIndents`
          User ID '${userId}' is not in the guild, but I can still Note or ${banVerb} them!`);
        } else {
          log.debug(F, '[modResponse] generating user info');
          const modlogEmbed = await userInfoEmbed(actor, targetObj, targetData, command, showModButtons);
          log.debug(F, `modlogEmbed: ${JSON.stringify(modlogEmbed, null, 2)}`);
          if (showModButtons) {
            actionRow.setComponents([
              modButtonInfo(userId),
            ]);
          } else {
            actionRow.setComponents([
              modButtonReport(userId),
            ]);
          }
          if (isBan(command)) {
            actionRow.addComponents(
              modButtonUnBan(userId),
            );
          } else if (isBanAppeal(command)) {
            actionRow.addComponents(
              modButtonApproveAppeal(userId),
              modButtonRejectAppeal(userId),
            );
          }
          return {
            embeds: [modlogEmbed],
            components: [actionRow],
          };
        }
        return {
          embeds: [modEmbedObj],
          components: [actionRow],
        };
      }
      modEmbedObj
        .setColor(embedColor)
        .setTitle(`"${targetString}" returned no results!`)
        .setDescription(beMoreSpecific);
      return {
        embeds: [modEmbedObj],
      };
    }

    [target] = targets;
  }

  if (interaction?.isUserContextMenuCommand() && (interaction.targetMember || interaction.targetUser)) {
    target = (interaction.targetMember as GuildMember | null) ?? interaction.targetUser;
    actor = interaction.member as GuildMember;
  } else if (interaction?.isMessageContextMenuCommand() && interaction.targetMessage) {
    target = interaction.targetMessage.member ?? interaction.targetMessage.author;
    actor = interaction.member as GuildMember;
  }

  if (!interaction && appealData) {
    target = await discordClient.users.fetch(appealData.discordId);
  }

  if (!actor && appealData) {
    actor = await discordClient.users.fetch(appealData.discordId);
  }

  // No interaction, no appeal, no idea who's involved. The caller has to tell us.
  if (!interaction && !appealData && fallbackActor && fallbackTarget) {
    actor = fallbackActor;
    target = fallbackTarget;
  }

  if (!actor) {
    throw new Error('Action must be either a ban appeal or a genuine moderation action with a valid actor!');
  }

  const targetData = await getOrCreateUser(target.id);

  // Get the guild
  // For ban appeals there will be no interaction, hence fetching our guild after the || operator.
  if (!process.env.DISCORD_GUILD_ID) {
    throw new Error('DISCORD_GUILD_ID environment variable is not set');
  }
  const guild = interaction?.guild ?? await discordClient.guilds.fetch(requireGuildId());
  if (!guild) {
    throw new Error('Failed to fetch guild');
  }
  const guildData = await getOrCreateGuild(guild.id);

  // Determine if the actor is a mod
  const actorIsMod = actor instanceof GuildMember
    ? (!!guildData.role_moderator && actor.roles.cache.has(guildData.role_moderator))
    : false; // Users don't have guild roles

  let timeoutTime = null;
  if (target instanceof GuildMember) {
    timeoutTime = target.communicationDisabledUntilTimestamp;
  }

  if (showModButtons) {
    if (isInfo(command) || isReport(command)) {
      actionRow.addComponents(
        modButtonNote(target.id),
        modButtonWarn(target.id),
        modButtonTimeout(target.id),
        modButtonBan(target.id),
        modButtonBanVendorBot(target.id),
      );
    } else if (isTimeout(command) || (timeoutTime && timeoutTime > Date.now())) {
      actionRow.addComponents(
        modButtonUnTimeout(target.id),
        modButtonInfo(target.id),
      );
    } else if (isBan(command)) {
      actionRow.addComponents(
        modButtonUnBan(target.id),
        modButtonInfo(target.id),
      );
    } else if (isBanAppeal(command)) {
      actionRow.addComponents(
        modButtonInfo(target.id),
        modButtonApproveAppeal(target.id),
        modButtonRejectAppeal(target.id),
      );
    } else {
      actionRow.addComponents(
        modButtonInfo(target.id),
      );
    }
  } else {
    actionRow.addComponents(
      modButtonReport(target.id),
    );
  }

  log.debug(F, '[modResponse1] generating user info');
  const actorForEmbed = actor instanceof GuildMember ? actor : null;
  const modlogEmbed = await userInfoEmbed(actorForEmbed, target, targetData, 'REPORT', showModButtons);

  if (interaction?.isMessageContextMenuCommand() && interaction.targetMessage) {
    const messageContent = interaction.targetMessage.content;
    const truncatedContent = messageContent.length > 900
      ? `${messageContent.slice(0, 900)}...`
      : messageContent;
    modlogEmbed.addFields(
      {
        name: 'Message',
        value: stripIndents`> ${truncatedContent}
        - ${interaction.targetMessage.url}`,
      },
    );
  }

  log.debug(F, `[modResponse] time: ${Date.now() - startTime}ms`);

  const components: ActionRowBuilder<MessageActionRowComponentBuilder>[] = [actionRow];

  if (showModButtons && !actorIsMod && isReport(command)) {
    components.push(new ActionRowBuilder<ButtonBuilder>()
      .addComponents(modButtonAcknowledgeReport(target.id, actor.id)));
  }

  if (showModButtons) {
    components.push(...modHistoryRows(target.id, await modActionCounts(targetData.id)));
  }

  return {
    embeds: [modlogEmbed],
    components,
  };
}

function embedHasMessageField(embed: EmbedBuilder): boolean {
  return (embed.data.fields ?? []).some(field => field.name === 'Message');
}

export async function linkThread(
  discordId: string,
  threadId: string,
  override: boolean | null,
): Promise<string | null> {
  // Get the targetData from the db
  const userData = await getOrCreateUser(discordId);

  if (userData.mod_thread_id === null || override) {
    await db.users.update({
      where: {
        id: userData.id,
      },
      data: {
        mod_thread_id: threadId,
      },
    });
    return null;
  }
  return userData.mod_thread_id;
}

export interface ModThreadDetails {
  internalNote: string;
  description: string;
  extraMessage: string;
  duration: string;
  appealData?: AppealData | null;
  dmDelivered?: boolean | null;
}

export async function messageModThread(
  interaction: ChatInputCommandInteraction
  | MessageContextMenuCommandInteraction
  | UserContextMenuCommandInteraction
  | ButtonInteraction
  | null,
  actor: GuildMember,
  target: string | GuildMember | User,
  command: ModAction,
  details: ModThreadDetails,
): Promise<ThreadChannel | null> {
  const {
    internalNote, description, extraMessage, duration, appealData, dmDelivered,
  } = details;
  const actorName = actor.displayName ?? actor.user.username;
  const startTime = Date.now();
  const targetId = typeof target === 'string' ? target : target.id;
  const targetName = (target as GuildMember).displayName ?? (target as User).username ?? target;
  log.debug(F, `[messageModThread] actor: ${actorName} | target: ${targetName} | command: ${command} | internalNote: ${internalNote} | description: ${description} | extraMessage: ${extraMessage} | duration: ${duration}`);

  const targetData = await getOrCreateUser(targetId);

  log.debug(F, `targetData: ${JSON.stringify(targetData, null, 2)}`);

  const guildData = await getOrCreateGuild(actor.guild.id);

  log.debug(F, `guildData: ${JSON.stringify(guildData, null, 2)}`);

  if (!guildData.channel_moderators) return null;

  if (!guildData.channel_mod_log) return null;

  log.debug(F, 'Values are set, continuing');

  const { pastVerb, emoji } = embedVariables[command as keyof typeof embedVariables];
  let summary = `${appealData ? targetName : actor.displayName} ${pastVerb} ${appealData ? '' : targetName}`;
  let anonSummary = `${targetName} was ${pastVerb}`;

  if (isTimeout(command)) {
    summary = summary.concat(duration);
    anonSummary = anonSummary.concat(duration);
  } else if (isBanAppeal(command)) {
    anonSummary = anonSummary.replace('was', 'has');
  }

  // Note whether the DM we sent actually reached the user (DMs from unknown sources are often blocked).
  // dmDelivered is undefined/null when no DM was attempted, so we only surface a line when one was.
  const dmStatus = dmDelivered ? '✅ Yes' : '❌ No, the user likely has DMs disabled or has blocked the bot';
  const deliveryNote = (dmDelivered === true || dmDelivered === false)
    ? `\n**DM delivered to user:** ${dmStatus}`
    : '';

  log.debug(F, '[messageModThread] generating user info');
  const modlogEmbed = await userInfoEmbed(actor, target, targetData, command, true);

  let messageField: APIEmbedField | undefined;
  try {
    const modEmbedObj = (interaction as ButtonInteraction).message.embeds[0].toJSON();
    messageField = (modEmbedObj.fields as APIEmbedField[]).find(field => field.name === 'Message');
  } catch {
    // The embed has no readable 'Message' field.
  }
  if (messageField) {
    modlogEmbed.addFields(messageField);
  }

  log.debug(F, 'Sending message to mod log');
  const modLogChan = await discordClient.channels.fetch(guildData.channel_mod_log) as TextChannel;
  if (!appealData) {
    await modLogChan.send({
      content: stripIndents`
      ${anonSummary}
      **Reason:** ${internalNote ?? noReason}
      **Note sent to user:** ${(description !== '' && description !== null) ? description : noMessageSent}${deliveryNote}
      `,
      embeds: [modlogEmbed],
    });
  } else {
    // Send summary as content (without description to avoid 2000 char limit)
    await modLogChan.send({
      content: anonSummary,
      embeds: [modlogEmbed],
    });

    // Send description as a separate embed message
    if (description && description.trim() !== '') {
      await modLogChan.send({
        embeds: [embedTemplate().setDescription(description)],
      });
    }
  }

  if (extraMessage) {
    await modLogChan.send({ content: extraMessage });
  }

  let modThread = null as ThreadChannel | null;
  const isVendorBotBan = isFullBan(command)
    && noDmBanKeywordRegex.test(internalNote ?? '');
  if (!isVendorBotBan) {
    const guild = await discordClient.guilds.fetch(guildData.id);
    if (targetData.mod_thread_id) {
      try {
        modThread = await guild.channels.fetch(targetData.mod_thread_id) as ThreadChannel | null;
      } catch {
        // The mod thread may have been deleted; continue without it.
      }
    }

    let newModThread = false;
    if (!modThread) {
      // If the mod thread doesn't exist for whatever reason, `maybe it got deleted, make a new one
      // If the user we're banning is a vendor, don't make a new one
      // Create a new thread in the mod channel
      // log.debug(F, 'creating mod thread');
      if (guildData.channel_moderators === null) {
        /* v8 ignore next -- guilds without a moderator channel are rejected earlier; type guard only */
        throw new Error('Moderator room id is null');
      }
      const modChan = await discordClient.channels.fetch(guildData.channel_moderators) as TextChannel;
      modThread = await modChan.threads.create({
        name: `${emoji}│${targetName}`,
        autoArchiveDuration: 60,
      });
      // log.debug(F, 'created mod thread');
      // Save the thread id to the user
      targetData.mod_thread_id = modThread.id;
      await db.users.update({
        where: {
          discord_id: targetId,
        },
        data: {
          mod_thread_id: modThread.id,
        },
      });
      log.debug(F, 'saved mod thread id to user');
      newModThread = true;
    }

    if (!guildData.role_moderator) {
      throw new Error('Moderator role id is null');
    }
    const roleModerator = await guild.roles.fetch(guildData.role_moderator) as Role;

    let modThreadMessage = '';
    if (!appealData) {
      modThreadMessage = stripIndents`
      ${summary}
      **Reason:** ${internalNote ?? noReason}
      **Note sent to user:** ${(description !== '' && description !== null) ? description : noMessageSent}${deliveryNote}
      ${command === 'NOTE' && !newModThread ? '' : roleModerator}
      `;
      const threadResponse = await modResponse(interaction, command, true, appealData, actor, typeof target === 'string' ? null : target);
      // Without the Message field the thread's Warn/Mute/Ban modals open empty.
      const threadEmbed = threadResponse.embeds?.[0] as EmbedBuilder | undefined;
      if (messageField && threadEmbed && !embedHasMessageField(threadEmbed)) {
        threadEmbed.addFields(messageField);
      }
      await modThread.send({
        content: modThreadMessage,
        ...threadResponse,
      });
    } else {
      const modResponseData = await modResponse(interaction, command, true, appealData);
      const appealEmbed = embedTemplate().setDescription(description.trim());

      await modThread.send({
        content: stripIndents`
        ${summary}
        ${command === 'NOTE' && !newModThread ? '' : roleModerator}`.trim(),
        embeds: [
          appealEmbed,
          ...(modResponseData.embeds ?? []),
        ],
        components: modResponseData.components,
      });
    }

    await modThread.setName(`${emoji}│${targetName}`);

    if (extraMessage) {
      await modThread.send({ content: extraMessage });
    }
  }

  log.debug(F, `[messageModThread] time: ${Date.now() - startTime}ms`);
  return modThread;
}

async function messageUser(
  target: User,
  command: ModAction,
  messageToUser: string,
  addButtons?: boolean,
): Promise<boolean> {
  const startTime = Date.now();
  const embed = embedTemplate()
    .setColor(embedVariables[command as keyof typeof embedVariables].embedColor)
    .setTitle(embedVariables[command as keyof typeof embedVariables].embedTitle)
    .setDescription(messageToUser);

  try {
    if (addButtons) {
      await target.send({ embeds: [embed], components: [warnButtons] });
    } else {
      await target.send({ embeds: [embed] });
    }
  } catch (error) {
    // The user most likely has DMs disabled / blocked the bot, so the message never reached them.
    log.debug(F, `[messageUser] failed to DM ${target.username}: ${error}`);
    return false;
  }

  // buttonClick owns these buttons
  log.debug(F, `[messageUser] time: ${Date.now() - startTime}ms`);
  return true;
}

/** Their mod thread. */
async function getModThread(userData: users): Promise<ThreadChannel | null> {
  if (!userData.mod_thread_id) return null;
  try {
    return await discordClient.channels.fetch(userData.mod_thread_id) as ThreadChannel;
  } catch {
    log.info(F, 'Failed to fetch mod thread. It was likely deleted.');
    return null;
  }
}

function buttonRowsOf(message: Message): APIActionRowComponent<APIButtonComponentWithCustomId>[] {
  return message.components.map(row => row.toJSON()) as APIActionRowComponent<APIButtonComponentWithCustomId>[];
}

const pendingWarningResponses = new Set<string>();

async function claimWarningResponse(interaction: ButtonInteraction): Promise<boolean> {
  if (interaction.deferred || interaction.replied) return false;
  try {
    await interaction.deferUpdate();
  } catch (error) {
    log.debug(F, `Failed to defer warning response: ${error}`);
    return false;
  }

  const messageId = interaction.message.id;
  if (pendingWarningResponses.has(messageId)) return false;
  pendingWarningResponses.add(messageId);
  try {
    const message = await interaction.message.fetch(true);
    const hasWarningButtons = buttonRowsOf(message).some(row => row.components.some(component => (
      component.custom_id === 'acknowledgeButton' || component.custom_id === 'refusalButton'
    )));
    if (!hasWarningButtons) return false;

    // Persist the claim before notifications or moderation; stale clicks must not repeat either.
    await interaction.editReply({ components: [] });
    return true;
  } catch (error) {
    log.debug(F, `Failed to claim warning response: ${error}`);
    return false;
  } finally {
    pendingWarningResponses.delete(messageId);
  }
}

export async function acknowledgeButton(
  interaction:ButtonInteraction,
) {
  if (!(await claimWarningResponse(interaction))) return;
  const targetData = await getOrCreateUser(interaction.user.id);

  const modThread = await getModThread(targetData);
  if (modThread) {
    await modThread.send({
      embeds: [embedTemplate()
        .setColor(Colors.Green)
        .setDescription(`✅ ${interaction.user} (${interaction.user.username}) has **acknowledged** their warning.`)],
    });
  }

  // Buttons out, receipt in.
  try {
    await interaction.editReply({
      components: [],
      embeds: [
        ...interaction.message.embeds,
        embedTemplate()
          .setColor(Colors.Green)
          .setTitle('✅ Warning acknowledged')
          .setDescription('Thanks for understanding! We appreciate your cooperation and will consider this in the future!'),
      ],
    });
  } catch {
    log.debug(F, 'Failed to remove warning components for moderation acknowledgement');
  }
}

/** "Nah, I do what I want!" Splendid. Fills in the timeout form for them and runs it. */
export async function refusalButton(
  interaction:ButtonInteraction,
) {
  if (!(await claimWarningResponse(interaction))) return;
  const targetData = await getOrCreateUser(interaction.user.id);

  // DMs don't come with a guild attached, so go by whoever warned them last.
  const lastWarning = await db.user_actions.findFirst({
    where: {
      user_id: targetData.id,
      type: 'WARNING',
    },
    orderBy: {
      created_at: 'desc',
    },
  });

  let guild = null as Guild | null;
  try {
    guild = await discordClient.guilds.fetch((lastWarning?.guild_id ?? env.DISCORD_GUILD_ID) as Snowflake);
  } catch (err) {
    log.error(F, `Failed to fetch the guild for a rejected warning: ${err}`);
  }

  let targetMember = null as GuildMember | null;
  if (guild) {
    try {
      targetMember = await guild.members.fetch(interaction.user.id);
    } catch {
      log.debug(F, `${interaction.user.username} rejected a warning but is no longer in ${guild.name}`);
    }
  }

  const { extended, addedMs, totalMs } = planRejectionTimeout(targetMember?.communicationDisabledUntilTimestamp ?? null);
  const timeoutEnds = new Date(Date.now() + totalMs);
  const humanDuration = msToHuman(extended ? addedMs : totalMs);
  const willTimeout = !!targetMember;

  const readTheTerms = 'Please use that time to read the [TripSit Terms](https://wiki.tripsit.me/wiki/Terms_of_Service). If you still don\'t want to follow them once it expires, you\'re welcome to leave.';

  // The 'description' field.
  let noteToUser = stripIndents`
    You rejected the warning you were given, so you've been timed out for ${humanDuration}. It will expire ${time(timeoutEnds, 'R')}.

    ${readTheTerms}
  `;
  if (extended) {
    noteToUser = stripIndents`
      You rejected the warning you were given, so your existing timeout has been extended by ${humanDuration}. It will now expire ${time(timeoutEnds, 'R')}.

      ${readTheTerms}
    `;
  } else if (!targetMember) {
    noteToUser = 'You rejected the warning you were given, and the team has been told.';
  }

  // Answer the DM first, in case everything below falls over.
  let dmDelivered = false;
  try {
    await interaction.editReply({
      components: [],
      embeds: [
        ...interaction.message.embeds,
        embedTemplate()
          .setColor(willTimeout ? embedVariables.TIMEOUT.embedColor : Colors.Red)
          .setTitle(willTimeout
            ? `${embedVariables.TIMEOUT.emoji} ${embedVariables.TIMEOUT.embedTitle}`
            : '❌ Warning rejected')
          .setDescription(noteToUser),
      ],
    });
    dmDelivered = true;
  } catch (err) {
    log.debug(F, `Failed to update the warning message after a refusal: ${err}`);
  }

  const timeoutAction = extended ? 'extending their timeout by' : 'timing them out for';
  const rejectionEmbed = errorEmbed(willTimeout
    ? `❌ ${interaction.user} (${interaction.user.username}) has **rejected** their warning, so I'm ${timeoutAction} ${humanDuration}.`
    : `❌ ${interaction.user} (${interaction.user.username}) has **rejected** their warning.`);

  const existingModThread = await getModThread(targetData);
  if (existingModThread) {
    await existingModThread.send({ embeds: [rejectionEmbed] });
  }

  if (!willTimeout) {
    // Nothing to action, but mods still need to know why.
    const reason = `⚠️ I couldn't time ${interaction.user} out: they're no longer in ${guild ? guild.name : 'the guild'}.`;
    if (existingModThread) {
      await existingModThread.send({
        embeds: [errorEmbed(reason)],
      });
    }
    return;
  }

  const timeoutTarget = targetMember as GuildMember;
  const timeoutGuild = guild as Guild;

  try {
    await timeoutTarget.timeout(totalMs, warningRejectionNote);
  } catch (err) {
    log.error(F, `Failed to time out ${interaction.user.username} after they rejected a warning: ${err}`);
    if (existingModThread) {
      await existingModThread.send({
        embeds: [errorEmbed(`⚠️ I couldn't time ${timeoutTarget} out, someone will need to do it manually.`)],
      });
    }
    return;
  }

  // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
  const botMember = await timeoutGuild.members.fetch(discordClient.user!.id);
  const botData = await getOrCreateUser(botMember.id);

  await db.user_actions.create({
    data: {
      user_id: targetData.id,
      target_discord_id: targetData.discord_id,
      guild_id: timeoutGuild.id,
      type: 'TIMEOUT' as user_action_type,
      description: noteToUser,
      internal_note: warningRejectionNote,
      expires_at: timeoutEnds,
      created_by: botData.id,
    },
  });

  // The full treatment: mod log, thread, un-timeout button, new icon.
  const modThread = await messageModThread(
    null,
    botMember,
    timeoutTarget,
    'TIMEOUT',
    {
      internalNote: warningRejectionNote,
      description: noteToUser,
      extraMessage: '',
      duration: `\n**Timeout Duration:** ${msToHuman(totalMs)}\n**Timeout Ends:** ${time(timeoutEnds, 'R')}`,
      appealData: null,
      dmDelivered,
    },
  );

  // No thread existed earlier, so the rejection notice had nowhere to land.
  if (!existingModThread && modThread) {
    await modThread.send({ embeds: [rejectionEmbed] });
  }
}

function isAcknowledgeRow(row: APIActionRowComponent<APIButtonComponentWithCustomId>): boolean {
  return row.components.some(component => component.custom_id?.includes('~ACKN_REPORT~'));
}

function hasAcknowledgeButton(message: Message): boolean {
  return buttonRowsOf(message).some(isAcknowledgeRow);
}

async function removeAcknowledgeRow(message: Message): Promise<void> {
  const rows = buttonRowsOf(message).filter(row => !isAcknowledgeRow(row));
  await message.edit({ components: rows }).catch(err => {
    log.debug(F, `[removeAcknowledgeRow] could not edit message: ${err}`);
  });
}

export async function acknowledgeReportButton(
  buttonInt: ButtonInteraction,
): Promise<boolean> {
  if (!buttonInt.guild) return false;
  const [, , targetId, reporterId]: [string, ModAction, Snowflake, Snowflake] = buttonInt.customId.split('~') as [string, ModAction, Snowflake, Snowflake];

  // Fetch db data for the person who was reported
  const reporteeData = await getOrCreateUser(targetId);

  let modActorMember: GuildMember;
  let targetChan: TextChannel | null = null;
  let reporteeMember: GuildMember | null = null;
  let reporteeUser: User | null = null;
  let reporterUser: User | null = null;

  try {
    // Fetch the mod thread
    if (reporteeData.mod_thread_id) {
      targetChan = await discordClient.channels.fetch(reporteeData.mod_thread_id) as TextChannel;
    }

    if (!targetChan) {
      log.info(F, 'Failed to fetch mod thread. It was likely deleted.');
      return false;
    }

    try {
      modActorMember = await buttonInt.guild.members.fetch(buttonInt.user.id);
    } catch {
      log.info(F, 'Failed to fetch mod actor. They are likely no longer in the server.');
      return false;
    }

    // Fetch the reportee member or user
    try {
      reporteeMember = await buttonInt.guild.members.fetch(targetId);
    } catch {
      log.info(F, 'Failed to fetch reportee member. They are likely no longer in the server. Fetching user.');
      try {
        reporteeUser = await discordClient.users.fetch(targetId);
      } catch (err) {
        log.error(F, `Failed to fetch reportee user. Account likely deleted or no access: ${err}`);
      }
      log.info(F, 'Reportee user successfully fetched!');
    }

    // Fetch the reporter from message mentions
    // const reporterId = buttonInt.message.mentions.users.first()?.id;
    // if (reporterId) {
    //   reporterUser = await discordClient.users.fetch(reporterId);
    // }
    reporterUser = await discordClient.users.fetch(reporterId).catch(() => null);

    if (!reporterUser) {
      await targetChan.send({
        embeds: [embedTemplate()
          .setColor(Colors.DarkOrange)
          .setDescription('The original reporter of this user has left the server.')],
      });
      await removeAcknowledgeRow(buttonInt.message);
      log.info(F, 'Could not determine the reporter user.');
      return false;
    }
  } catch (error) {
    log.info(F, `An unexpected error occurred: ${error}`);
    return false;
  }

  if (!reporteeMember && !reporteeUser) {
    await targetChan.send({
      embeds: [embedTemplate()
        .setColor(Colors.DarkOrange)
        .setDescription('The user this mod thread is for has deleted their Discord account.')],
    });
    await removeAcknowledgeRow(buttonInt.message);
    return false;
  }

  const reporteeName = reporteeMember?.displayName ?? reporteeUser?.username ?? 'Unknown User';

  let guildData: Awaited<ReturnType<typeof getOrCreateGuild>>;

  // Send a DM to the user who triggered the report
  try {
    await reporterUser.send(stripIndents`
      Thank you for your report. Users that break our server rules disrupt the server for everyone, and your reports help us identify them.

      While we can't provide specific details about the specific actions taken, your recent report has been acknowledged. Your reports make TripSit a friendlier place for everyone.

      If you come across more bad behavior, we hope you'll continue to assist the Tripsit community by reporting it to us.

      This was for your report on ${reporteeName}, submitted on <t:${Math.floor(buttonInt.message.createdTimestamp / 1000)}:F>.

      You're receiving this one-time message only because you submitted this report. We won't message you again about it.

      Regards,
      Team TripSit
    `);

    guildData = await getOrCreateGuild(buttonInt.guild.id);
    const actorData = await getOrCreateUser(buttonInt.user.id);
    await db.user_actions.create({
      data: {
        user_id: reporteeData.id,
        target_discord_id: targetId,
        guild_id: buttonInt.guild.id,
        type: 'ACKN_REPORT',
        created_by: actorData.id,
        internal_note: 'Report acknowledged.',
      },
    });
  } catch (error) {
    log.error(F, `Failed to acknowledge report for ${targetId}: ${error}`);
    // Discord answers 50007 when the reporter has direct messages turned off or has blocked the bot, which is
    // something the mods can act on, unlike an unexplained error
    const cannotDm = (error as { code?: number }).code === RESTJSONErrorCodes.CannotSendMessagesToThisUser;
    const reason = cannotDm
      ? `${reporterUser} has direct messages turned off (or blocked the bot), so the thank-you message could not be sent and the acknowledgement was not recorded.`
      : 'there was an error.';
    await targetChan.send({
      embeds: [errorEmbed(`${buttonInt.user.username} tried to acknowledge ${reporteeData.username}'s report, but ${reason}`)],
    });
    return false;
  }

  // Once persisted, a failed notification must not report the acknowledgement as unsuccessful.
  try {
    await removeAcknowledgeRow(buttonInt.message);

    const successEmbed = embedTemplate()
      .setColor(Colors.Green)
      .setDescription(
        `${modActorMember.displayName} has acknowledged the report on ${reporteeMember ?? reporteeUser?.username ?? reporteeName}.`,
      );

    await targetChan.send({
      embeds: [successEmbed],
    });

    if (guildData.channel_mod_log) {
      const modLog = await buttonInt.guild.channels.fetch(guildData.channel_mod_log) as TextChannel;
      successEmbed.setDescription(
        `${modActorMember.displayName} has acknowledged the report on ${reporteeMember ?? reporteeUser?.username ?? reporteeName}.`,
      );
      await modLog.send({
        embeds: [successEmbed],
      });
      return true;
    }

    log.info(F, 'Failed to send report acknowledgement to mod log. No mod log channel set.');
    return true;
  } catch (error) {
    log.error(F, `Report acknowledgement was recorded but its notification failed: ${error}`);
    return true;
  }
}

async function wasActionedRecently(actionType: string, targetDiscordId: Snowflake): Promise<boolean> {
  if (actionType === 'APPEAL_ACCEPT' || actionType === 'APPEAL_REJECT') {
    return false;
  }
  const oneMinuteAgo = new Date(Date.now() - 300 * 1000);
  const recentAction = await db.user_actions.findFirst({
    where: {
      type: actionType as user_action_type,
      target_discord_id: targetDiscordId,
      created_at: {
        gte: oneMinuteAgo,
      },
    },
  });
  return recentAction !== null;
}

async function onActionedRecently(
  buttonInt: ButtonInteraction,
  performAction: () => Promise<unknown>,
): Promise<boolean> {
  const actionRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId('proceedButton')
      .setLabel('Proceed')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId('nahButton')
      .setLabel("Nah I'm good")
      .setStyle(ButtonStyle.Secondary),
  );

  const replyMessage = await buttonInt.followUp({
    content: stripIndents`This action has already been taken by another moderator in the last 5 minutes. Would you like to proceed anyways?

    NOTE: These buttons will only remain functional for 1 minute.`,
    components: [actionRow],
    ephemeral: true,
  });

  const filter = (i: ButtonInteraction | AnySelectMenuInteraction) => i.isButton()
    && i.user.id === buttonInt.user.id && ['proceedButton', 'nahButton'].includes(i.customId);
  try {
    const choice = await replyMessage.awaitMessageComponent({ filter, componentType: ComponentType.Button, time: 60000 });
    if (choice.customId === 'proceedButton') {
      await choice.update({ content: 'Proceeding with the action...', components: [] });
      await performAction();
    } else {
      await choice.update({ content: 'Action cancelled.', components: [] });
    }
    return true;
  } catch (error) {
    log.error(F, `Conflict confirmation could not be completed: ${error}`);
    await replyMessage.edit({ content: failedConflictMessage, components: [] }).catch(err => {
      log.debug(F, `Could not clear conflict confirmation controls: ${err}`);
    });
    return false;
  }
}

/** Runs a Discord moderation call and returns why it failed, or null when it worked (or failed with `okCode`). */
async function attemptDiscordAction(action: () => Promise<unknown>, okCode?: number): Promise<string | null> {
  try {
    await action();
    return null;
  } catch (err) {
    if (okCode !== undefined && err instanceof DiscordAPIError && err.code === okCode) return null;
    log.error(F, `Error: ${err}`);
    return err instanceof Error ? err.message : 'unknown error';
  }
}

/** The moderator-facing reply when Discord refused the action, so nothing is recorded as done. */
function actionFailed(targetName: string, reason: string, dmDelivered: boolean | null): InteractionReplyOptions {
  const dmNote = dmDelivered ? ' The user had already been sent your message.' : '';
  return { content: `Discord refused the action on ${targetName} (${reason}), so nothing was recorded.${dmNote}` };
}

export async function moderate(
  buttonInt: ButtonInteraction,
  modalInt: ModalSubmitInteraction,
  ignoreRecentActions: boolean = false,
): Promise<InteractionReplyOptions> {
  if (!buttonInt.guild) return { content: GUILD_ONLY_TEXT };
  const { guild } = buttonInt;
  const actor = buttonInt.member as GuildMember;

  const [, command, targetId]: [string, ModAction, Snowflake] = buttonInt.customId.split('~') as [string, ModAction, Snowflake];
  if (!isUnFullBan(command)
    && !isUnTimeout(command)
    && !isNote(command)
    && !isReport(command)
    && !ignoreRecentActions && await wasActionedRecently(command, targetId)) {
    const completed = await onActionedRecently(buttonInt, async () => moderate(buttonInt, modalInt, true));
    return {
      content: completed ? completedConflictMessage : failedConflictMessage,
      components: [],
    }; // Ensure the function returns something
  }

  const modEmbedObj = buttonInt.message.embeds[0].toJSON();

  let targetMember = null as null | GuildMember;
  let targetUser = null as null | User;
  try {
    targetMember = await actor.guild.members.fetch(targetId);
  } catch {
    try {
      targetUser = await discordClient.users.fetch(targetId);
    } catch {
      // Ignore
    }
  }

  let targetName = targetId;
  let targetObj = targetId as TargetObject;
  if (targetMember) {
    targetName = targetMember.displayName;
    targetObj = targetMember;
  } else if (targetUser) {
    targetName = targetUser.username;
    targetObj = targetUser;
  }

  let description = '';
  if (!isNote(command) && !isReport(command)) {
    description = modalInt.fields.getTextInputValue('description');
  }
  let internalNote = modalInt.fields.getTextInputValue('internalNote');
  ({ internalNote, description } = applyBanReason(selectedBanReason(modalInt), internalNote, description));

  // Check if this is a vendor/bot ban (none of these should DM the user)
  const isVendorBotBan = isFullBan(command)
    && noDmBanKeywordRegex.test(internalNote ?? '');

  // Don't allow people to mention MEP
  if (internalNote?.includes('MEP') || description?.includes('MEP')) {
    return {
      content: mepWarning,
    };
  }

  try {
    const messageField = (modEmbedObj.fields as APIEmbedField[]).find(field => field.name === 'Message');
    // If the modEmbed contains a message field, add it to the internal note
    if (messageField) {
      internalNote = stripIndents`
      ${internalNote}`;
    }
  } catch {
    // Ignore
  }

  // Process duration time for ban and timeouts
  let banEndTime = null;
  let actionDuration = 0 as null | number;
  let durationStr = '';
  let modDurationStr = ''; // For moderator-facing messages
  if (isTimeout(command)) {
    let durationVal = modalInt.fields.getTextInputValue('duration');

    if (durationVal === '') {
      durationVal = '7d';
    } // else {
    // durationVal = await makeValid(durationVal);
    // }

    if (!validateDurationInput(durationVal)) {
      return {
        content: 'Timeout duration must include at least one of the following units: seconds, minutes, hours, days, or weeks. Examples of valid formats include: 1 days 23 hours 59 minutes 59 seconds, or just 1 day, etc.',
      };
    }

    actionDuration = await parseDuration(durationVal);
    if (actionDuration && (actionDuration < 0 || actionDuration > 7 * 24 * 60 * 60 * 1000)) {
      return { content: 'Timeout must be between 0 and 7 days!' };
    }

    // convert the milliseconds into a human readable string
    const humanTime = msToHuman(actionDuration);
    const timeoutEnd = time(new Date(Date.now() + actionDuration), 'R');

    durationStr = timeoutEnd; // For user-facing messages
    modDurationStr = `\n**Timeout Duration:** ${humanTime}\n**Timeout Ends:** ${timeoutEnd}`; // For moderator-facing messages
    // log.debug(F, `duration: ${duration}`);
  }

  if (isFullBan(command)) {
    const durationVal = modalInt.fields.getTextInputValue('ban_duration');

    if (durationVal !== '') {
      let tempBanDuration = parseInt(durationVal, 10);

      if (Number.isNaN(tempBanDuration)) {
        return { content: 'Ban duration must be a number!' };
      }

      if (!validateDurationInput(durationVal)) {
        return {
          content: 'Ban duration must include at least one of the following units: seconds, minutes, hours, days, weeks, months, or years. Examples of valid formats include: 1 year 1 month 1 week 1 day 23 hours 59 minutes 59 seconds, or just 1 year, 1 month, etc.',
        };
      }

      tempBanDuration = await parseDuration(durationVal);

      durationStr = `${time(new Date(Date.now() + tempBanDuration), 'R')}`;
      const currentTime = new Date();
      banEndTime = tempBanDuration !== 0 ? new Date(currentTime.getTime() + tempBanDuration) : null;
    }
  }

  // Display all properties we're going to use
  log.info(F, `[moderate]
  actor: ${actor.displayName ?? actor.user.username}
  command: ${command}
  targetId: ${targetId}
  internalNote: ${internalNote}
  description: ${description}
  duration: ${actionDuration}
  durationStr: ${durationStr}
  `);

  // Get the actor and target data from the db
  const actorData = await getOrCreateUser(actor.id);
  const targetData = await getOrCreateUser(targetId);
  const guildData = await getOrCreateGuild(actor.guild.id);

  // log.debug(F, `TargetData: ${JSON.stringify(targetData, null, 2)}`);
  // If this is a Warn, ban, timeout or kick, send a message to the user
  // Do this first cuz you can't do this if they're not in the guild

  // Set up the expiration string for the message
  let expiration = '';
  if (durationStr && isBan(command)) {
    expiration = `Your ban will be automatically lifted ${durationStr}`;
  } else if (durationStr && isTimeout(command)) {
    expiration = `It will expire in ${durationStr}`;
  }

  // null = no DM was attempted, true = DM delivered, false = DM failed (user has DMs off / blocked the bot)
  let dmDelivered: boolean | null = null;
  const sendUserMessage = async (): Promise<void> => {
    if (sendsMessageToUser(command)
      && !isVendorBotBan
      && (description !== '' && description !== null)
      && (targetMember || targetUser)) {
      log.debug(F, `[moderate] Sending message to ${targetName}`);
      const openingMessage = isUnTimeout(command)
        ? `Good news! You've been ${embedVariables[command as keyof typeof embedVariables].pastVerb} by Team TripSit.`
        : `I regret to inform you that you've been ${embedVariables[command as keyof typeof embedVariables].pastVerb} by Team TripSit.`;

      let body = stripIndents`${openingMessage}

          ${expiration}
        > ${description}

        **Do not message a moderator to talk about this or argue about the rules in public channels!**
      `;

      const appealString = '\nYou can appeal this ban at https://tripsit.me/appeal. Evasion bans are permanent, and underban bans are permanent until you turn 18.'; // eslint-disable-line @stylistic/max-len
      const evasionString = '\nEvasion bans are permanent, you can appeal the ban on your main account by creating an appeal at https://tripsit.me/appeal, but evading will extend the ban'; // eslint-disable-line @stylistic/max-len

      if (isBan(command)) {
        body = stripIndents`${body}\n\n${appealString}`;
        if (isBanEvasion(command)) {
          body = stripIndents`${body}\n\n${evasionString}`;
        }
        if (isFullBan(command)) {
          // The message history is only extra evidence: if it can't be collected, the ban and the DM still go ahead
          try {
            const response = await last(
              targetUser ?? targetMember?.user as User,
              guild,
            );
            const extraMessage = `${targetName}'s last ${response.messageCount} (out of ${response.totalMessages}) messages before being banned :\n${response.messageList}`; // eslint-disable-line @stylistic/max-len
            body = stripIndents`${body}\n\n${extraMessage}`;
          } catch (err) {
            log.error(F, `Could not collect the message history for the ban message: ${err}`);
          }
        }
      }

      if (isDiscussable(command) && guildData.channel_helpdesk) {
        const channel = await discordClient.channels.fetch(guildData.channel_helpdesk);
        const discussString = `\nYou can discuss this with the mods in ${channel}.`; // eslint-disable-line @stylistic/max-len
        body = stripIndents`${body}\n\n${discussString}`;
      }

      if (isTimeout(command) && guildData.channel_helpdesk) {
        const channel = await discordClient.channels.fetch(guildData.channel_helpdesk);
        const timeoutDiscussString = `\nYou can discuss this with the mods in ${channel} once the timeout expires.`; // eslint-disable-line @stylistic/max-len
        body = stripIndents`${body}\n\n${timeoutDiscussString}`;
      }

      if (isRepeatable(command)) {
        body = stripIndents`${body}\n\nPlease review the [TripSit Terms](https://wiki.tripsit.me/wiki/Terms_of_Service) so this doesn't happen again!\n`;
      }

      if (isKick(command)) {
        body = stripIndents`${body}\n\nIf you feel you can follow the rules you can rejoin here: https://discord.gg/tripsit`;
      }

      log.debug(F, `Sending message to ${targetName}`);
      dmDelivered = await messageUser(
        targetUser ?? targetMember?.user as User,
        command,
        body,
        isTimeout(command) || isWarning(command),
      );
    }
  };
  // Bans and kicks end the user's access, so they are messaged first. Every other action is only announced once
  // Discord has accepted it, so the user is never told about something that did not happen.
  const messageBeforeAction = isBan(command) || isFlagBan(command) || isKick(command);
  if (messageBeforeAction) {
    await sendUserMessage();
  }

  if (command === 'FULL_BAN') {
    internalNote += `\n **Actioned by:** ${actor.displayName}`;
    internalNote += `\n **Ban Ends:** ${durationStr || 'Never'}`;
  }

  let actionData = {
    user_id: targetData.id,
    target_discord_id: targetData.discord_id,
    guild_id: actor.guild.id,
    type: command.includes('UN-') ? command.slice(3) : command,
    ban_evasion_related_user: null as string | null,
    description,
    internal_note: internalNote,
    expires_at: null as Date | null,
    repealed_by: null as string | null,
    repealed_at: null as Date | null,
    created_by: actorData.id,
    created_at: new Date(),
  } as user_actions;

  log.debug(F, `[moderate] performing actions for ${targetName}`);
  let extraMessage = '';
  if (isBan(command) || isFlagBan(command)) {
    if (isFullBan(command) || isUnderban(command) || isBanEvasion(command)) {
      targetData.removed_at = new Date();

      let deleteMessageValue = modalInt.fields.getTextInputValue('days');
      let deleteDuration = 0;

      if (deleteMessageValue !== '') {
        // If input is just a number, append 'd' to treat it as days
        if (/^\d+$/.test(deleteMessageValue)) {
          deleteMessageValue += 'd';
        }

        deleteDuration = parseInt(deleteMessageValue, 10);

        if (Number.isNaN(deleteDuration)) {
          return { content: 'Delete duration must be a number!' };
        }

        if (!validateDurationInput(deleteMessageValue)) {
          return {
            content: 'Delete duration must include at least one of the following units: seconds, minutes, hours, days, or weeks, with a maximum duration of 7 days. Examples of valid formats include: 1 day 23 hours 59 minutes 59 seconds, or just 1 day, etc.',
          };
        }

        deleteDuration = await parseDuration(deleteMessageValue);
      }

      try {
        if (deleteDuration > 0 && targetMember) {
          const response = await last(targetMember.user, buttonInt.guild);
          extraMessage = `${targetName}'s last ${response.messageCount} (out of ${response.totalMessages}) messages before being banned :\n${response.messageList}`;
        }
        log.debug(F, `Days to delete: ${deleteMessageValue}`);
      } catch (err) {
        log.error(F, `Error: ${err}`);
        extraMessage = `Could not collect ${targetName}'s message history before the ban.`;
      }
      log.info(F, `target: ${targetId} | deleteMessageValue: ${deleteMessageValue} | internalNote: ${internalNote ?? noReason}`);

      log.info(F, `Message delete duration in milliseconds: ${deleteDuration}`);
      const banError = await attemptDiscordAction(async () => {
        targetObj = await guild.bans.create(targetId, { deleteMessageSeconds: deleteDuration / 1000, reason: internalNote ?? noReason });
      });
      if (banError) return actionFailed(targetName, banError, dmDelivered);
      // Set ban duration if present
      if (banEndTime !== null) {
        actionData.expires_at = banEndTime;
      }
    } else if (isTicketBan(command)) {
      targetData.ticket_ban = true;
    } else if (isDiscordBotBan(command)) {
      targetData.discord_bot_ban = true;
    } else if (isHelperBan(command)) {
      targetData.helper_role_ban = true;
    } else if (isContributorBan(command)) {
      targetData.contributor_role_ban = true;
    }
  } else if (isUnBan(command) || isUnFlagBan(command)) {
    if (isUnFullBan(command) || isUnUnderban(command) || isUnBanEvasion(command)) {
      targetData.removed_at = null;
      // Unknown Ban means they are already unbanned, which is the outcome we want
      const unbanError = await attemptDiscordAction(async () => {
        await guild.bans.remove(targetId, internalNote ?? noReason);
      }, RESTJSONErrorCodes.UnknownBan);
      if (unbanError) return actionFailed(targetName, unbanError, dmDelivered);
    } else if (isUnTicketBan(command)) {
      targetData.ticket_ban = false;
    } else if (isUnDiscordBotBan(command)) {
      targetData.discord_bot_ban = false;
    } else if (isUnHelperBan(command)) {
      targetData.helper_role_ban = false;
    } else if (isUnContributorBan(command)) {
      targetData.contributor_role_ban = false;
    }

    const record = await db.user_actions.findFirst({
      where: {
        user_id: targetData.id,
        repealed_at: null,
        type: (command.includes('UN-') ? command.slice(3) : command) as user_action_type,
      },
      orderBy: {
        created_at: 'desc',
      },
    });

    if (record) {
      actionData = record;
    } else {
      log.error(F, 'There is no record of this ban, but i will try to do it anyway');
    }
    actionData.repealed_at = new Date();
    actionData.repealed_by = actorData.id;
    actionData.expires_at = null;
  } else if (isTimeout(command)) {
    if (targetMember) {
      actionData.expires_at = new Date(Date.now() + (actionDuration as number));
      const member = targetMember;
      const timeoutError = await attemptDiscordAction(async () => {
        await member.timeout(actionDuration, internalNote ?? noReason);
      });
      if (timeoutError) return actionFailed(targetName, timeoutError, dmDelivered);
    } else {
      return { content: 'User is not in the guild!' };
    }
  } else if (isUnTimeout(command)) {
    if (targetMember) {
      const record = await db.user_actions.findMany({
        where: {
          user_id: targetData.id,
          repealed_at: null,
          type: 'TIMEOUT',
        },
        orderBy: {
          created_at: 'desc',
        },
      });

      if (record.length > 0) {
        [actionData] = record;
      }

      actionData.repealed_at = new Date();
      actionData.repealed_by = actorData.id;

      const member = targetMember;
      const untimeoutError = await attemptDiscordAction(async () => {
        await member.timeout(null, internalNote ?? noReason);
      });
      if (untimeoutError) return actionFailed(targetName, untimeoutError, dmDelivered);
    } else {
      return { content: 'User is not in the guild!' };
    }
  } else if (isKick(command)) {
    if (targetMember) {
      actionData.type = 'KICK' as user_action_type;
      const member = targetMember;
      const kickError = await attemptDiscordAction(async () => {
        await member.kick();
      });
      if (kickError) return actionFailed(targetName, kickError, dmDelivered);
    } else {
      return { content: 'User is not in the guild!' };
    }
  }

  if (!messageBeforeAction) {
    await sendUserMessage();
  }

  // This needs to happen before creating the modlog embed
  // await userActionsSet(actionData);
  log.debug(F, `Updating user actions: ${JSON.stringify(actionData, null, 2)}`);
  if (actionData.id) {
    await db.user_actions.upsert({
      where: { id: actionData.id },
      create: actionData,
      update: actionData,
    });
  } else {
    await db.user_actions.create({ data: actionData });
  }

  log.debug(F, `Updating target data: ${JSON.stringify(targetData, null, 2)}`);
  await db.users.update({
    where: { id: targetData.id },
    data: targetData,
  });

  log.debug(F, 'Sending message to mod thread');
  const modThread = await messageModThread(
    buttonInt,
    actor,
    targetObj,
    command,
    {
      internalNote,
      description,
      extraMessage,
      duration: modDurationStr || durationStr,
      appealData: null,
      dmDelivered,
    },
  );

  const anonSummary = `${targetName} was ${embedVariables[command as keyof typeof embedVariables].pastVerb}${modDurationStr || durationStr}!`;

  // Records the action taken on the action field of the modlog embed
  const embed = buttonInt.message.embeds[0].toJSON();
  const actionField = embed.fields?.find(field => field.name === 'Actions');
  if (actionField) {
    // Add the action to the list of actions
    const newActionFiled = actionField?.value.concat(`
    
    ${buttonInt.user.toString()} muted this user:
    > ${internalNote}
    
    Message sent to user:
    > ${description}`);

    // Replace the action field with the new one
    embed.fields?.splice(embed.fields?.findIndex(field => field.name === 'Actions'), 1, {
      name: 'Actions',
      value: newActionFiled,
      inline: true,
    });
  } else {
    embed.fields?.push(
      {
        name: 'Actions',
        value: stripIndents`${buttonInt.user.toString()} muted this user:
      > ${internalNote}
  
      Message sent to user:
      > ${!isNote(command) && !isReport(command) ? description : ''}`,
        inline: true,
      },
    );
  }

  // Return a message to the user who started this, confirming the user was acted on
  // log.debug(F, `${target.displayName} has been ${embedVariables[command as keyof typeof embedVariables].verb}!`);
  // log.info(F, `response: ${JSON.stringify(desc, null, 2)}`);
  // Take the existing description from response and add to it:'
  const desc = stripIndents`
    ${anonSummary}
    **Reason:** ${internalNote ?? noReason}
     ${(description !== '' && description !== null && !isVendorBotBan && targetMember) ? `\n\n**Note sent to user: ${description}**` : ''}
  `;

  const response = embedTemplate()
    .setAuthor(null)
    .setColor(Colors.Yellow)
    .setDescription(desc)
    .setFooter(null);

  if (!isReport(command) && modThread) response.setDescription(`${response.data.description}\nYou can access their thread here: ${modThread}`);

  log.debug(F, `Returning embed: ${JSON.stringify(response, null, 2)}`);
  return { embeds: [response] };
}

export async function modModal(
  interaction: ButtonInteraction,
): Promise<void> {
  if (!interaction.guild) return;
  const [, cmd, userId, variant] = interaction.customId.split('~');
  const command: ModAction = cmd.toUpperCase() as ModAction;

  let target: string = userId;

  try {
    target = (await interaction.guild.members.fetch(userId)).displayName;
  } catch {
    try {
      target = (await discordClient.users.fetch(userId)).username;
    } catch {
      // Ignore
    }
  }

  if (isReportAcknowledgement(command)) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const acknowledge = async () => {
      if (!hasAcknowledgeButton(interaction.message)) {
        await interaction.editReply({
          embeds: [embedTemplate()
            .setColor(Colors.DarkOrange)
            .setDescription('This report has already been acknowledged.')],
        });
        return;
      }
      const success = await acknowledgeReportButton(interaction);
      await interaction.editReply({
        embeds: [success
          ? embedTemplate().setColor(Colors.Green).setDescription(`You have acknowledged the report on ${target}.`)
          : errorEmbed('The report acknowledgement could not be completed.')],
      });
    };
    if (!hasAcknowledgeButton(interaction.message)) {
      await acknowledge();
      return;
    }
    if (await wasActionedRecently(command, userId)) {
      const completed = await onActionedRecently(interaction, acknowledge);
      await interaction.editReply({
        content: completed ? completedConflictMessage : failedConflictMessage,
        embeds: [],
        components: [],
      });
    } else {
      await acknowledge();
    }
    return;
  }

  if (isInfo(command)) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const targetData = await getOrCreateUser(userId);

    let targetObj = userId as TargetObject;
    try {
      targetObj = await interaction.guild.members.fetch(userId);
    } catch {
      try {
        targetObj = await discordClient.users.fetch(userId);
      } catch {
        // Ignore
      }
    }

    log.debug(F, '[modModal] generating user info embed');
    const modlogEmbed = await userInfoEmbed(interaction.member as GuildMember, targetObj, targetData, 'INFO', true);

    await interaction.editReply({
      embeds: [modlogEmbed],
      components: modHistoryRows(userId, await modActionCounts(targetData.id)),
    });
    return;
  }

  let modalInternal = '';
  let modalDescription = '';
  let modalDays = '';
  const embed = interaction.message.embeds[0].toJSON();

  // Try to handle AI mod stuff
  try {
    const flagsField = (embed.fields as APIEmbedField[]).find(field => field.name === 'Flags');
    if (flagsField) {
      if (isNote(command)) {
        modalInternal = `This user's message was flagged by the AI for ${flagsField.value}`;
      }
      if (isFullBan(command)) {
        const messageField = (embed.fields as APIEmbedField[]).find(field => field.name === 'Message') as APIEmbedField;
        const urlField = (embed.fields as APIEmbedField[]).find(field => field.name === 'Channel') as APIEmbedField;
        modalInternal = `This user breaks TripSit's policies regarding ${flagsField.value} topics.`;
        // If we ever run into a 1000 char error, apply the fix to the code after this try catch block.
        // I did not apply it here because AI automod is disabled and replaced by ModerateHatespeech.
        // 7/14/2025 - theimperious1
        modalDescription = stripIndents`
          Your recent messages have broken TripSit's policies regarding ${flagsField.value} topics.
          
          The offending message
          > ${urlField.value}
          - ${messageField.value}
          `;
      }
    }
  } catch {
    // The embed has no readable 'Message' field.
  }

  try {
    const messageField = (embed.fields as APIEmbedField[]).find(field => field.name === 'Message') as APIEmbedField;
    const messageContent = messageField.value;
    const urlMatch = /- (https:\/\/discord\.com\/channels\/\d+\/\d+\/\d+)$/.exec(messageContent);
    const extractedUrl = urlMatch ? urlMatch[1] : null;
    const messageWithoutUrl = extractedUrl
      ? messageContent.replace(/\n- https:\/\/discord\.com\/channels\/\d+\/\d+\/\d+$/, '')
      : messageContent;

    modalInternal = stripIndents`This user breaks ${interaction.guild.name}'s policies.
      
      The offending message
      ${messageField.value.substring(0, 846)} \n> ${extractedUrl}`;
    modalDescription = stripIndents`
      Your recent messages have broken ${interaction.guild.name}'s policies.
      
      The offending message
      ${messageWithoutUrl.substring(0, 830)} \n> ${extractedUrl}`;
  } catch {
    // The offending message could not be extracted; omit it.
  }

  // 'vendor'/'bot' are legacy variants, still live on already-posted embeds.
  if (isFullBan(command) && ['vendorbot', 'vendor', 'bot'].includes(variant)) {
    modalInternal = 'Suspected vendor / bot';
    modalDescription = '';
    modalDays = '1 day';
  }

  let verb = '';
  if (command === 'NOTE') verb = 'noting';
  else if (command === 'REPORT') verb = 'reporting';
  else if (command === 'WARNING') verb = 'warning';
  else if (command === 'KICK') verb = 'kicking';
  else if (command === 'TIMEOUT') verb = 'timing out';
  else if (command === 'FULL_BAN') verb = 'banning';
  else if (command === 'TICKET_BAN') verb = 'ticket banning';
  else if (command === 'DISCORD_BOT_BAN') verb = 'discord bot banning';
  else if (command === 'BAN_EVASION') verb = 'evasion banning';
  else if (command === 'UNDERBAN') verb = 'underbanning';
  else if (command === 'CONTRIBUTOR_BAN') verb = 'banning from Contributor on';
  else if (command === 'HELPER_BAN') verb = 'banning from Helper on';
  else if (command === 'UN-HELPER_BAN') verb = 'allowing Helper on ';
  else if (command === 'UN-CONTRIBUTOR_BAN') verb = 'allowing Contributor on ';
  else if (command === 'UN-TIMEOUT') verb = 'removing timeout on';
  else if (command === 'UN-FULL_BAN') verb = 'removing ban on';
  else if (command === 'UN-TICKET_BAN') verb = 'removing ticket ban on';
  else if (command === 'UN-DISCORD_BOT_BAN') verb = 'removing bot ban on';
  else if (command === 'UN-BAN_EVASION') verb = 'removing ban evasion on';
  else if (command === 'UN-UNDERBAN') verb = 'removing underban on';
  else if (command === 'APPEAL_ACCEPT') verb = 'approving the appeal for';
  else if (command === 'APPEAL_REJECT') verb = 'rejecting the appeal for';

  const modalInputComponent = new TextInputBuilder()
    .setStyle(TextInputStyle.Paragraph)
    .setPlaceholder('Tell moderators why you\'re doing this')
    .setValue(modalInternal)
    .setMaxLength(1000)
    .setRequired(true)
    .setCustomId('internalNote');

  // Ensure the label text is within the limit
  const label = `Why are you ${verb} ${target}?`;
  const modalLabel = label.length > 45 ? `${label.substring(0, 41)}...?` : label;

  const modal = new ModalBuilder()
    .setCustomId(`modModal~${command}~${interaction.id}`)
    .setTitle(`${interaction.guild.name} member ${command.toLowerCase()}`)
    .addLabelComponents(new LabelBuilder().setLabel(modalLabel).setTextInputComponent(modalInputComponent));

  // All commands except INFO, NOTE, REPORT, and APPEALS can have a public reason sent to the user
  if (!isNote(command) && !isReport(command) && !isInfo(command) && !isAcceptBanAppeal(command) && !isRejectBanAppeal(command)) {
    modal.addLabelComponents(new LabelBuilder().setLabel('What should we tell the user?').setTextInputComponent(new TextInputBuilder()

      .setStyle(TextInputStyle.Paragraph)
      .setPlaceholder('Tell the user why you\'re doing this')
      .setValue(modalDescription)
      .setMaxLength(1000)
      .setRequired(command === 'WARNING')
      .setCustomId('description')));
  }
  // Warnings, timeouts and bans can name the rule that was broken, which fills in the message to the user
  if (isWarning(command) || isTimeout(command) || isFullBan(command)) {
    modal.addLabelComponents(new LabelBuilder().setLabel('Rule broken (optional)').setStringSelectMenuComponent(
      new StringSelectMenuBuilder()
        .setCustomId(BAN_REASON_SELECT_ID)
        .setPlaceholder('Pick a rule to fill in the message')
        .setRequired(false)
        .addOptions(BAN_REASONS.map(reason => ({ label: reason.label, value: reason.value }))),
    ));
  }

  // Only timeout and full ban can have a duration, but they're different, so separate.
  if (isTimeout(command)) {
    modal.addLabelComponents(new LabelBuilder().setLabel('Timeout for how long?').setTextInputComponent(new TextInputBuilder()

      .setStyle(TextInputStyle.Short)
      .setPlaceholder('7 days or 1 week, etc. (Max 7 days, Default 7 days)')
      .setRequired(false)
      .setCustomId('duration')));
  }
  // Every ban command removes messages with the same 'days' input, but only a full ban can have a duration.
  if (isBan(command)) {
    modal.addLabelComponents(new LabelBuilder().setLabel('How far back should messages be removed?').setTextInputComponent(new TextInputBuilder()

      .setStyle(TextInputStyle.Short)
      .setPlaceholder('7 days or 1 week, etc. (Max 7 days, Default 0 days)')
      .setValue(modalDays)
      .setRequired(false)
      .setCustomId('days')));
  }
  if (isFullBan(command)) {
    modal.addLabelComponents(new LabelBuilder().setLabel('How long should they be banned for?').setTextInputComponent(new TextInputBuilder()

      .setStyle(TextInputStyle.Short)
      .setPlaceholder('1 year or 365 days, etc. (Empty = Permanent)')
      .setRequired(false)
      .setCustomId('ban_duration')));
  }

  // For appeal actions, always require a message to the user
  if (command === 'APPEAL_ACCEPT' || command === 'APPEAL_REJECT') {
    const defaultMessage = command === 'APPEAL_ACCEPT'
      ? 'Your appeal has been accepted. Welcome back to TripSit!'
      : 'Your appeal has been reviewed and unfortunately denied at this time.';

    modal.addLabelComponents(new LabelBuilder().setLabel('Message to send to the user').setTextInputComponent(new TextInputBuilder()

      .setStyle(TextInputStyle.Paragraph)
      .setPlaceholder('What should we tell the user about their appeal?')
      .setValue(defaultMessage)
      .setMaxLength(1000)
      .setRequired(true)
      .setCustomId('appealDescription')));
  }

  // When the modal is opened, disable the button on the embed

  const buttonRows = interaction.message.components.map(row => row.toJSON()) as APIActionRowComponent<APIButtonComponentWithCustomId>[];

  const updatedRows = buttonRows.map(row => {
    const buttonIndex = row.components.findIndex(field => field.custom_id.split('~')[1] === command);
    if (buttonIndex !== -1) {
      const buttonData = row.components[buttonIndex];

      const updatedButton = {
        ...buttonData,
        disabled: false, // Previously true, turned to false because it's annoying.
      };

      row.components.splice(buttonIndex, 1, updatedButton);
    }
    return row;
  });

  try {
    await interaction.message.edit({
      components: updatedRows,
    });
  } catch {
    // This will happen on the initial ephemeral message and idk why
    // log.error(F, `Error: ${err}`);
  }

  await interaction.showModal(modal);

  const filter = (i: ModalSubmitInteraction) => i.customId.startsWith('modModal') && i.customId.split('~')[2] === interaction.id;
  await interaction.awaitModalSubmit({ filter, time: disableButtonTime })
    .then(async i => {
      await i.deferReply({ flags: MessageFlags.Ephemeral });
      try {
        if (command === 'REPORT' || command === 'NOTE') {
          await moderate(interaction, i);
          const reportResponseEmbed = embedTemplate()
            .setColor(command === 'REPORT' ? Colors.Yellow : Colors.Green)
            .setTitle(command === 'REPORT' ? 'Your report was sent!' : 'Your note was added!')
            .setDescription(command === 'REPORT' ? 'The moderators have received your report and will look into it. Thanks!' : `Your note was successfully added to ${target}'s thread.`);
          await i.editReply({
            embeds: [reportResponseEmbed],
          });
        }

        if (command === 'APPEAL_ACCEPT' || command === 'APPEAL_REJECT') {
          const thread = await discordClient.channels.fetch(interaction.message.channelId) as ThreadChannel;
          const roleModerator = await interaction.guild?.roles.fetch(env.ROLE_MODERATOR) as Role;
          const accept = command === 'APPEAL_ACCEPT';
          const [, , targetUserId] = interaction.customId.split('~');
          const result = accept ? await appealAccept(interaction, i) : await appealReject(interaction, i);

          // Check if the appeal action succeeded
          const succeeded = result.content?.includes('unbanned') === true || result.content?.includes('rejected') === true;

          // Only log action and send embeds if the appeal action actually succeeded
          if (succeeded) {
            const targetData = await getOrCreateUser(interaction.user.id);

            const actionData = {
              user_id: targetData.id,
              target_discord_id: targetUserId,
              guild_id: interaction.guild?.id,
              type: command,
              ban_evasion_related_user: null as string | null,
              description: i.fields.getTextInputValue('appealDescription'),
              internal_note: i.fields.getTextInputValue('internalNote'),
              expires_at: null as Date | null,
              repealed_by: null as string | null,
              repealed_at: null as Date | null,
              created_by: targetData.id,
              created_at: new Date(),
            } as user_actions;

            await db.user_actions.create({ data: actionData });

            // Send message to thread with embed
            await thread.send({
              content: `${roleModerator}`,
              embeds: [embedTemplate()
                .setColor(accept ? Colors.Green : Colors.Red)
                .setDescription(`${interaction.user} has ${accept ? 'accepted' : 'rejected'} this appeal.`)
                .addFields(
                  {
                    name: 'Internal Note',
                    value: i.fields.getTextInputValue('internalNote'),
                  },
                  {
                    name: 'Reason',
                    value: i.fields.getTextInputValue('appealDescription'),
                  },
                ),
              ],
            });

            // Send message to mod-log channel
            const modLogChannel = await discordClient.channels.fetch(env.CHANNEL_MODLOG) as TextChannel;
            await modLogChannel.send({
              embeds: [embedTemplate()
                .setColor(accept ? Colors.Green : Colors.Red)
                .setDescription(`${interaction.user} has ${accept ? 'accepted' : 'rejected'} an appeal from <@${userId}>`)
                .addFields(
                  {
                    name: 'Internal Note',
                    value: i.fields.getTextInputValue('internalNote'),
                  },
                  {
                    name: 'Reason',
                    value: i.fields.getTextInputValue('appealDescription'),
                  },
                ),
              ],
            });
          }

          await i.editReply(result);
          return;
        }
      } catch (err) {
        log.info(F, `[modModal ModalSubmitInteraction]: ${err}`);
      }

      //   // log.debug(F, `timeoutInput: ${timeoutInput}`);

      // When the modal is submitted, re-enable the button on the embed
      const buttonRow1 = interaction.message.components[0].toJSON() as APIActionRowComponent<APIButtonComponentWithCustomId>;
      const buttonData1 = buttonRow1.components.find(field => field.custom_id.split('~')[1] === command);
      if (buttonData1) {
        const updatedButton = {
          custom_id: buttonData1.custom_id,
          label: buttonData1.label,
          emoji: buttonData1.emoji,
          style: buttonData1.style,
          type: buttonData1.type,
          disabled: false,
        };

        const index = buttonRow1.components.findIndex(field => field.custom_id.split('~')[1] === command);
        buttonRow1.components.splice(index, 1, updatedButton);

        try {
          await interaction.message.edit({
            components: [buttonRow1],
          });
        } catch {
          // This will happen on the initial ephemeral message and idk why
          // log.error(F, `Error: ${err}`);
        }
      }
      if (!isNote(command) && !isReport(command) && command !== 'APPEAL_ACCEPT' && command !== 'APPEAL_REJECT') {
        await i.editReply(await moderate(interaction, i) as InteractionEditReplyOptions);
      }
    })
    .catch(async err => {
      if ((err as DiscordErrorData).message.includes('time')) {
        // When the modal is closed, re-enable the button on the embed
        const buttonRow1 = interaction.message.components[0].toJSON() as APIActionRowComponent<APIButtonComponentWithCustomId>;
        const buttonData1 = buttonRow1.components.find(field => field.custom_id.split('~')[1] === command);
        if (buttonData1) {
          const updatedButton = {
            custom_id: buttonData1.custom_id,
            label: buttonData1.label,
            emoji: buttonData1.emoji,
            style: buttonData1.style,
            type: buttonData1.type,
            disabled: false,
          };

          const index = buttonRow1.components.findIndex(field => field.custom_id.split('~')[1] === command);
          buttonRow1.components.splice(index, 1, updatedButton);
          try {
            await interaction.message.edit({
              components: [buttonRow1],
            });
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          } catch {
            // This will happen on the initial ephemeral message and idk why
            // log.error(F, `Error: ${error}`);
          }
        }
      }
    });
}
