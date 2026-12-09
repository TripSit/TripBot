import { MessageFlags } from 'discord-api-types/v10';
import {
  ChatInputCommandInteraction,
  Colors,
  EmbedBuilder,
  SlashCommandBuilder,
  time,
} from 'discord.js';
import { idose } from '../../../global/commands/g.idose';
import {
  DOSE_ROUTES, DOSE_UNITS, doseUnitShort, parseDoseRoute, parseDoseUnit,
} from '../../../global/utils/doseOptions';
import { parseDuration } from '../../../global/utils/parseDuration';
import { SlashCommand } from '../../@types/commandDef';
import { embedTemplate } from '../../utils/embedTemplate';
import { runPager } from '../../utils/pager';

/**
 * Shows iDose history one entry at a time, most recent first.
 * The Back button is disabled on the first (most recent) entry, and the
 * Next button is disabled on the last (oldest) entry.
 * @param {ChatInputCommandInteraction} interaction The deferred interaction to edit
 * @param {EmbedBuilder[]} pages One embed per dose entry, ordered most recent first
 * @return {Promise<void>}
 */
async function idoseHistoryPagination(
  interaction: ChatInputCommandInteraction,
  pages: EmbedBuilder[],
): Promise<void> {
  await runPager(interaction, {
    pageCount: pages.length,
    idPrefix: 'idose',
    renderPage: async index => ({ embeds: [pages[index]] }),
  });
}

export const dIdose: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName('idose')
    .setDescription('Your personal dosage information!')
    .setContexts([0, 1, 2])
    .setIntegrationTypes([0, 1])
    .addSubcommand(subcommand => subcommand
      .setName('set')
      .setDescription('Record when you dosed something')
      // Substance and route come first so the unit and route suggestions can use them
      .addStringOption(option => option
        .setName('substance')
        .setDescription('What Substance?')
        .setRequired(true)
        .setAutocomplete(true))
      .addStringOption(option => option
        .setName('roa')
        .setDescription('How did you take it?')
        .setRequired(true)
        .setAutocomplete(true))
      .addNumberOption(option => option.setName('volume').setDescription('How much?').setRequired(true))
      .addStringOption(option => option
        .setName('units')
        .setDescription('What units?')
        .setRequired(true)
        .setAutocomplete(true))
      .addStringOption(option => option.setName('offset').setDescription('How long ago? EG: 4 hours 32 mins ago')))
    .addSubcommand(subcommand => subcommand.setName('get').setDescription('Get your dosage records!'))
    .addSubcommand(subcommand => subcommand
      .setName('delete')
      .setDescription('Delete a dosage record!')
      .addNumberOption(option => option
        .setName('record')
        .setDescription('Which record? (0, 1, 2, etc)')
        .setRequired(true))),
  async execute(interaction) {
    // Dose records are private health information: always reply ephemerally, and never copy them into a DM.
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const command = interaction.options.getSubcommand() as 'get' | 'set' | 'delete';
    const embed = embedTemplate();

    const recordNumber = interaction.options.getNumber('record');
    const userId = interaction.user.id;

    const substance = interaction.options.getString('substance');
    const volume = interaction.options.getNumber('volume');
    const units = parseDoseUnit(interaction.options.getString('units'));
    const roa = parseDoseRoute(interaction.options.getString('roa'));
    const offset = interaction.options.getString('offset');

    // log.debug(`[${PREFIX}]
    // command: ${command}
    // recordNumber: ${recordNumber}
    // userId: ${userId}
    // substance: ${substance}
    // volume: ${volume}
    // units: ${JSON.stringify(units)}
    // roa: ${JSON.stringify(roa)}
    // offset: ${JSON.stringify(offset)}
    // `);
    // Make a new variable that is the current time minus the out variable
    const date = new Date();
    if (offset) {
      const out = await parseDuration(offset);
      date.setTime(date.getTime() - out);
    }

    // Route and unit are autocomplete fields, so they may hold anything the user typed
    if (command === 'set' && (!roa || !units)) {
      await interaction.editReply({
        content: !roa
          ? `Pick a route from the list: ${DOSE_ROUTES.map(route => route.label).join(', ')}.`
          : `Pick a unit from the list: ${DOSE_UNITS.map(unit => unit.short).join(', ')}.`,
      });
      return false;
    }

    const response = await idose(command, recordNumber, userId, {
      substance, volume, units, roa, date,
    });

    if (response[0]?.name === 'Error') {
      await interaction.editReply({ content: response[0].value });
      return false;
    }

    if (command === 'delete') {
      await interaction.editReply({ content: response[0].value });
    }
    if (command === 'get') {
      // response comes back oldest-first; reverse it so the most recent entry is shown first
      const pages = [...response].reverse().map((record, index, entries) => embedTemplate()
        .setTitle('Your dosage history')
        .addFields({ name: record.name, value: record.value })
        .setFooter({ text: `Entry ${index + 1} of ${entries.length}` }));

      await idoseHistoryPagination(interaction, pages);
    }
    if (command === 'set' && roa && units) {
      const timeString = time(date).valueOf().toString();
      const relative = time(date, 'R');

      const routeStr = roa.charAt(0).toUpperCase() + roa.slice(1).toLowerCase();

      const embedField = {
        name: `You dosed ${volume} ${doseUnitShort(units)} of ${substance} ${routeStr}`,
        value: `${relative} on ${timeString}`,
      };
      embed.setColor(Colors.DarkBlue);
      embed.setTitle('New iDose entry:');
      embed.addFields(embedField);

      await interaction.editReply({ embeds: [embed] });
    }
    return true;
  },
};

export default dIdose;
