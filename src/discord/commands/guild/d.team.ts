import {
  ActionRowBuilder,
  APIInteractionGuildMember,
  ButtonBuilder,
  ButtonInteraction,
  ButtonStyle,
  ChatInputCommandInteraction,
  EmbedBuilder,
  GuildMember,
  MessageFlags,
  SlashCommandBuilder,
  SlashCommandSubcommandBuilder,
  time,
  TimestampStyles,
} from 'discord.js';
import type { team_document_acceptances, team_document_type } from '@db/tripbot';
import { SlashCommand } from '../../@types/commandDef';
import commandContext from '../../utils/context';
import { embedTemplate } from '../../utils/embedTemplate';
import { TEAM_ROLES } from '../../utils/roleGroups';
import { executeTeamRoster, rosterCommands } from '../../utils/teamRosterCommand';
import { TEAM_DOCUMENTS } from '../../../global/utils/teamDocuments';
import { acceptTeamDocument, getTeamAcceptance } from '../../../global/commands/g.team';
import { comboFeedbackEnabled, setComboFeedbackEnabled } from '../../../global/commands/g.comboFeedback';

const F = f(__filename);

/** Accept buttons carry `teamAccept~<document type>~<version>~<user id>`. */
export const TEAM_ACCEPT_PREFIX = 'teamAccept';

const COMMANDS: Record<team_document_type, { subcommand: string; description: string; button: string }> = {
  AGREEMENT: {
    subcommand: 'agreement',
    description: 'Read and accept the TripSit Team Agreement',
    button: 'Accept Agreement',
  },
  TERMS: {
    subcommand: 'terms',
    description: 'Read and accept the TripSit Team Terms of Service',
    button: 'Accept Terms',
  },
};
const DOCUMENT_TYPES = Object.keys(COMMANDS) as team_document_type[];

// An embed description holds at most 4096 characters, and all embeds in one message 6000 together, so each page of
// a document gets its own message, with room left for the title and footer.
export const PAGE_LENGTH = 4000;
const SEPARATORS = ['\n\n', '\n', ' '];

const ephemeralOption = (command: SlashCommandSubcommandBuilder) => command.addBooleanOption(option => option
  .setName('ephemeral')
  .setDescription('Set to False to show the response to everyone'));

/**
 * Splits text into pages of at most `maxLength` characters, breaking between paragraphs where possible, then between
 * lines, then between words, and only cuts a word that is longer than a whole page.
 */
export function splitDocument(text: string, maxLength = PAGE_LENGTH, separators = SEPARATORS): string[] {
  if (text.length <= maxLength) return [text];
  const [separator, ...finer] = separators;
  if (separator === undefined) {
    return Array.from(
      { length: Math.ceil(text.length / maxLength) },
      (_, i) => text.slice(i * maxLength, (i + 1) * maxLength),
    );
  }
  const pages: string[] = [];
  let page = '';
  text.split(separator).flatMap(part => splitDocument(part, maxLength, finer)).forEach(part => {
    if (page && page.length + separator.length + part.length > maxLength) {
      pages.push(page);
      page = part;
    } else {
      page = page ? `${page}${separator}${part}` : part;
    }
  });
  pages.push(page);
  return pages.map(entry => entry.trim()).filter(Boolean);
}

function documentEmbeds(type: team_document_type): EmbedBuilder[] {
  const { title, version, content } = TEAM_DOCUMENTS[type];
  const pages = splitDocument(content);
  const part = (index: number) => (pages.length > 1 ? ` · Part ${index + 1} of ${pages.length}` : '');
  return pages.map((page, index) => embedTemplate()
    .setTitle(index === 0 ? title : `${title} (continued)`)
    .setDescription(page)
    .setFooter({ text: `Version ${version}${part(index)}` }));
}

function acceptRow(type: team_document_type, userId: string): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder()
    .setCustomId(`${TEAM_ACCEPT_PREFIX}~${type}~${TEAM_DOCUMENTS[type].version}~${userId}`)
    .setLabel(COMMANDS[type].button)
    .setStyle(ButtonStyle.Success));
}

function acceptedText(type: team_document_type, acceptance: team_document_acceptances): string {
  const when = time(acceptance.accepted_at, TimestampStyles.LongDate);
  return `✅ You accepted the ${TEAM_DOCUMENTS[type].title} (v${acceptance.document_version}) on ${when}.`;
}

function isTeamMember(member: GuildMember | APIInteractionGuildMember | null): boolean {
  if (!member) return false;
  const roles = Array.isArray(member.roles) ? member.roles : [...member.roles.cache.keys()];
  return roles.some(role => TEAM_ROLES.includes(role));
}

/**
 * Discord command permissions decide who can see /team; this is the second check. Returns the refusal to show, or
 * null when the person may use it.
 */
function teamRefusal(interaction: ChatInputCommandInteraction | ButtonInteraction): string | null {
  if (interaction.guildId !== env.DISCORD_GUILD_ID || !isTeamMember(interaction.member)) {
    return 'Only TripSit team members can use this, in the TripSit server.';
  }
  return null;
}

function buttonRefusal(interaction: ButtonInteraction, type: string, ownerId: string | undefined): string | null {
  if (ownerId !== interaction.user.id) {
    return 'This button belongs to someone else. Run `/team agreement` or `/team terms` to get your own.';
  }
  if (!DOCUMENT_TYPES.includes(type as team_document_type)) {
    return 'This button is no longer valid. Run `/team agreement` or `/team terms` again.';
  }
  return teamRefusal(interaction);
}

/** Sends every page of the document, in order, with the Accept button under the last one. */
async function showDocument(
  interaction: ChatInputCommandInteraction,
  type: team_document_type,
  flags: MessageFlags.Ephemeral | undefined,
): Promise<void> {
  const [first, ...rest] = documentEmbeds(type);
  const components = [acceptRow(type, interaction.user.id)];
  await interaction.editReply({ embeds: [first], components: rest.length === 0 ? components : [] });
  for (const [index, embed] of rest.entries()) { // eslint-disable-line no-restricted-syntax
    await interaction.followUp({ // eslint-disable-line no-await-in-loop
      embeds: [embed],
      components: index === rest.length - 1 ? components : [],
      flags,
    });
  }
}

async function recordAcceptance(
  interaction: ButtonInteraction,
  type: team_document_type,
  version: string,
): Promise<void> {
  let result;
  try {
    result = await acceptTeamDocument(interaction.user.id, type, version);
  } catch (error) {
    log.error(F, `Could not save a ${type} acceptance: ${String(error)}`);
    await interaction.followUp({
      content: 'Your acceptance could not be saved, so nothing was recorded. Please click the button again soon.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  if (result.status === 'outdated') {
    const { title } = TEAM_DOCUMENTS[type];
    await interaction.editReply({
      content: `⚠️ This is version ${version} of the ${title}, which has since been updated to version `
        + `${result.currentVersion}. Nothing was recorded. Run \`/team ${COMMANDS[type].subcommand}\` to read and `
        + 'accept the current version.',
      embeds: [],
      components: [],
    });
    return;
  }
  await interaction.editReply({ content: acceptedText(type, result.acceptance), components: [] });
}

/** Handles the Accept button. Routed from buttonClick, so it keeps working after the bot restarts. */
export async function teamAcceptButton(interaction: ButtonInteraction): Promise<void> {
  log.info(F, await commandContext(interaction));
  const [, type, version, ownerId] = interaction.customId.split('~');
  const refusal = buttonRefusal(interaction, type, ownerId);
  if (refusal) {
    await interaction.reply({ content: refusal, flags: MessageFlags.Ephemeral });
    return;
  }
  // Acknowledge first: the database write must not run into Discord's three-second limit. A click Discord no longer
  // accepts records nothing.
  try {
    await interaction.deferUpdate();
  } catch (error) {
    log.warn(F, `Could not acknowledge a ${type} accept button, nothing was recorded: ${String(error)}`);
    return;
  }
  await recordAcceptance(interaction, type as team_document_type, version);
}

/** Turns the website's combo chart feedback form on or off, or says which it is when no state is given. */
async function switchComboFeedback(interaction: ChatInputCommandInteraction): Promise<boolean> {
  const state = interaction.options.getString('state');
  try {
    if (state) await setComboFeedbackEnabled(state === 'on');
    const enabled = state ? state === 'on' : await comboFeedbackEnabled();
    const next = enabled ? 'off' : 'on';
    await interaction.editReply(`Combo chart feedback is ${state ? 'now ' : ''}**${enabled ? 'on' : 'off'}**.`
      + `${state ? ' The website follows within about 15 seconds.' : ''}`
      + ` Turn it ${next} with \`/team combo_feedback state:${enabled ? 'Off' : 'On'}\`.`);
    return true;
  } catch (error) {
    log.error(F, `Could not read or change the combo feedback switch: ${String(error)}`);
    await interaction.editReply('That could not be confirmed. Run `/team combo_feedback` to check, then try again.');
    return false;
  }
}

export const dTeam: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName('team')
    .setDescription('TripSit team documents, roster and website switches')
    .setIntegrationTypes([0])
    .setContexts([0])
    .addSubcommand(subcommand => ephemeralOption(subcommand
      .setName(COMMANDS.AGREEMENT.subcommand)
      .setDescription(COMMANDS.AGREEMENT.description)))
    .addSubcommand(subcommand => ephemeralOption(subcommand
      .setName(COMMANDS.TERMS.subcommand)
      .setDescription(COMMANDS.TERMS.description)))
    .addSubcommand(subcommand => ephemeralOption(subcommand
      .setName('combo_feedback')
      .setDescription('Turn the website\'s combo chart feedback form on or off')
      .addStringOption(option => option
        .setName('state')
        .setDescription('Leave empty to see whether it is on')
        .addChoices({ name: 'Off', value: 'off' }, { name: 'On', value: 'on' }))))
    .addSubcommandGroup(rosterCommands),
  async execute(interaction) {
    const roster = interaction.options.getSubcommandGroup(false) === 'roster';
    if (!roster) log.info(F, await commandContext(interaction));
    const flags = (interaction.options.getBoolean('ephemeral') ?? true) ? MessageFlags.Ephemeral : undefined;
    await interaction.deferReply({ flags });

    const refusal = teamRefusal(interaction);
    if (refusal) {
      await interaction.editReply(refusal);
      return false;
    }
    if (roster) return executeTeamRoster(interaction);
    if (interaction.options.getSubcommand() === 'combo_feedback') return switchComboFeedback(interaction);
    const type = DOCUMENT_TYPES.find(key => COMMANDS[key].subcommand === interaction.options.getSubcommand());
    if (!type) {
      await interaction.editReply('Unknown /team subcommand.');
      return false;
    }

    let acceptance;
    try {
      acceptance = await getTeamAcceptance(interaction.user.id, type);
    } catch (error) {
      log.error(F, `Could not read a ${type} acceptance: ${String(error)}`);
      await interaction.editReply('I could not check whether you have accepted this yet. Please try again soon.');
      return false;
    }

    if (acceptance) {
      await interaction.editReply(acceptedText(type, acceptance));
    } else {
      await showDocument(interaction, type, flags);
    }
    return true;
  },
};

export default dTeam;
