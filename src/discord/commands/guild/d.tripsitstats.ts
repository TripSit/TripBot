/* eslint-disable sonarjs/no-duplicate-string */
import {
  ChatInputCommandInteraction,
  MessageFlags,
  SlashCommandBuilder,
} from 'discord.js';
import { SlashCommand } from '../../@types/commandDef';
import commandContext from '../../utils/context';
import { embedTemplate } from '../../utils/embedTemplate';
import getTripSitStatistics from '../../../global/commands/g.tripsitstats';
import { FIRST_RESPONDER_RETENTION_DAYS } from '../../../global/commands/g.privacy';

const F = f(__filename);

// Per-helper numbers are for team leads and moderators, not a public leaderboard.
const HELPER_STATS_ROLES = [
  env.ROLE_MODERATOR, env.ROLE_DIRECTOR, env.ROLE_SUCCESSOR, env.ROLE_TEAMCOORDINATOR, env.ROLE_HRCOORDINATOR,
];

function canSeeHelperStats(member: ChatInputCommandInteraction['member']): boolean {
  if (!member) return false;
  const { roles } = member;
  return HELPER_STATS_ROLES.some(roleId => roleId && (Array.isArray(roles) ? roles.includes(roleId) : roles.cache.has(roleId)));
}

export const dTripsitStats: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName('tripsit_stats')
    .setDescription('Get stats on a feature of TripSit')
    .setIntegrationTypes([0])
    .addSubcommand(subcommand => subcommand
      .setName('session')
      .setDescription('Get stats for TripSit sessions')
      .addBooleanOption(option => option
        .setName('ephemeral')
        .setDescription('Set to False to show the response to everyone')))
    .addSubcommand(subcommand => subcommand
      .setName('command')
      .setDescription('Get stats for commands')
      .addStringOption(option => option
        .setName('target_command')
        .setDescription('The command to get stats for'))
      .addIntegerOption(option => option
        .setName('days')
        .setDescription('Only include commands last used within this many days; totals are lifetime'))
      .addBooleanOption(option => option
        .setName('ephemeral')
        .setDescription('Set to False to show the response to everyone')))
    .addSubcommand(subcommand => subcommand
      .setName('helpers')
      .setDescription('Who answered TripSit sessions first (leads and moderators only)')
      .addIntegerOption(option => option
        .setName('days')
        .setDescription(`How many days back to look (default 30, up to ${FIRST_RESPONDER_RETENTION_DAYS})`)
        .setMinValue(1)
        .setMaxValue(FIRST_RESPONDER_RETENTION_DAYS))
      .addBooleanOption(option => option
        .setName('ephemeral')
        .setDescription('Set to False to show the response to everyone'))),
  async execute(interaction) {
    log.info(F, await commandContext(interaction));
    const ephemeral = interaction.options.getBoolean('ephemeral') ?? true;
    await interaction.deferReply({ flags: ephemeral ? MessageFlags.Ephemeral : undefined });

    let stats = null;
    const subcommand = interaction.options.getSubcommand();
    if (subcommand === 'helpers') {
      if (!canSeeHelperStats(interaction.member)) {
        await interaction.editReply({ content: 'Only leads and moderators can see per-helper stats.' });
        return false;
      }
      stats = await getTripSitStatistics(subcommand, null, interaction.options.getInteger('days') ?? undefined);
    } else if (subcommand === 'command') {
      const command = interaction.options.getString('target_command');
      const days = interaction.options.getInteger('days') ?? 0;
      stats = await getTripSitStatistics(subcommand, command, days);
    } else if (subcommand === 'session') {
      stats = await getTripSitStatistics(subcommand);
    }

    // Record this command usage

    const embed = embedTemplate()
      .setTitle(`TripSit ${subcommand.charAt(0).toUpperCase() + subcommand.slice(1)} Stats`)
      .setDescription(stats);
    await interaction.editReply({ embeds: [embed] });
    return true;
  },
};

export default dTripsitStats;
