import {
  AutocompleteInteraction,
} from 'discord.js';
import Fuse from 'fuse.js';
import { Drug } from 'tripsit_drug_db';
import pillColors from '../../../assets/data/pill_colors.json';
import pillShapes from '../../../assets/data/pill_shapes.json';
import cbData from '../../../assets/data/combinedDB.json';
import tsData from '../../../assets/data/tripsitDB.json';
import timezones from '../../../assets/data/timezones.json';
import unitsOfMeasurement from '../../../assets/data/units_of_measurement.json';
import { CbSubstance } from '../../global/@types/combined';
import { opioids, DEFAULT_OPIOID_SUGGESTIONS } from '../../global/utils/opioids';
import { getOrCreateUser } from '../../global/utils/dbRecords';
import { suggestDoseRoutes, suggestDoseUnits } from '../../global/utils/doseOptions';

const drugDataTripsit = tsData as {
  [key: string]: Drug;
};

const drugDataAll = cbData as CbSubstance[];

const F = f(__filename); // eslint-disable-line

const timezoneNames: string[] = [];
for (const timezone of timezones) { // eslint-disable-line
  timezoneNames.push(timezone.label);
}

const measurementNames: string[] = [];
for (const unit of unitsOfMeasurement) { // eslint-disable-line
  measurementNames.push(unit.abbr);
}

const pillColorNames: string[] = [];
for (const color of pillColors) { // eslint-disable-line
  pillColorNames.push(Object.keys(color)[0]);
}
const defaultPillColors = pillColorNames.slice(0, 25);

const pillShapeNames: string[] = [];
for (const shape of pillShapes) { // eslint-disable-line
  pillShapeNames.push(Object.keys(shape)[0]);
}
const defaultShapes = pillShapeNames.slice(0, 25);

const opioidNames = opioids.map(opioid => ({
  name: opioid.name,
  aliases: opioid.aliases,
}));

async function autocompletePills(interaction: AutocompleteInteraction) {
  const focusedOption = interaction.options.getFocused(true).name;
  const options = {
    shouldSort: true,
    keys: [
      'name',
    ],
  };

  if (focusedOption === 'color') {
    const fuse = new Fuse(pillColorNames, options);
    const focusedValue = interaction.options.getFocused();
    const results = fuse.search(focusedValue);
    if (results.length > 0) {
      const top25 = results.slice(0, 25);
      const listResults = top25.map(choice => ({ name: choice.item, value: choice.item }));
      await interaction.respond(listResults);
    } else {
      await interaction.respond(defaultPillColors.map(choice => ({ name: choice, value: choice })));
    }
  }
  if (focusedOption === 'shape') {
    const fuse = new Fuse(pillShapeNames, options);
    const focusedValue = interaction.options.getFocused();
    const results = fuse.search(focusedValue);
    if (results.length > 0) {
      const top25 = results.slice(0, 25);
      const listResults = top25.map(choice => ({ name: choice.item, value: choice.item }));
      await interaction.respond(listResults);
    } else {
      await interaction.respond(defaultShapes.map(choice => ({ name: choice, value: choice })));
    }
  }
}

async function autocompleteBenzos(interaction: AutocompleteInteraction) {
  const options = {
    shouldSort: true,
    threshold: 0.2,
    location: 0,
    distance: 100,
    maxPatternLength: 32,
    minMatchCharLength: 1,
    keys: [
      'name',
      'aliases',
    ],
  };

  const tsDrugNames = Object.keys(drugDataTripsit);
  const benzoNames = tsDrugNames.filter(drugName => {
    const props = drugDataTripsit[drugName as keyof typeof drugDataTripsit].properties;
    return Object.hasOwn(props, 'dose_to_diazepam');
  });

  const benzoCache = benzoNames.map(drugName => {
    const drugObj = {
      name: drugName,
      aliases: [] as string[],
    };
    if (Object.hasOwn(drugDataTripsit[drugName as keyof typeof drugDataTripsit], 'aliases')) {
      // hasOwn above guarantees the aliases list exists on this entry
      drugObj.aliases = (drugDataTripsit[drugName as keyof typeof drugDataTripsit] as { aliases: string[] }).aliases;
    }
    return drugObj;
  });

  const fuse = new Fuse(benzoCache, options);
  const focusedValue = interaction.options.getFocused();
  const results = fuse.search(focusedValue);
  if (results.length > 0) {
    const top25 = results.slice(0, 25);
    await interaction.respond(top25.map(choice => ({ name: choice.item.name, value: choice.item.name })));
  } else {
    const defaultBenzoNames = benzoNames.slice(0, 25);
    await interaction.respond(defaultBenzoNames.map(choice => ({ name: choice, value: choice })));
  }
}

async function autocompleteTimezone(interaction: AutocompleteInteraction) {
  const options = {
    shouldSort: true,
    keys: [
      'label',
    ],
  };

  const fuse = new Fuse(timezones, options);
  const focusedValue = interaction.options.getFocused();
  const results = fuse.search(focusedValue);
  if (results.length > 0) {
    const top25 = results.slice(0, 25);
    const listResults = top25.map(choice => ({
      name: choice.item.label,
      value: choice.item.label,
    }));
    await interaction.respond(listResults);
  } else {
    const defaultTimezones = timezoneNames.slice(0, 25);
    const listResults = defaultTimezones.map(choice => ({ name: choice, value: choice }));
    await interaction.respond(listResults);
  }
}

async function autocompleteConvert(interaction: AutocompleteInteraction) {
  let firstUnit: string = '';
  let focusedOption = false;
  if (interaction.options.data[1] !== undefined) {
    firstUnit = interaction.options.data[1].value as string;
    focusedOption = interaction.options.data[1].focused as boolean;
  }

  // When the first unit is already chosen, only offer units of the same kind of measurement
  let displayUnits = unitsOfMeasurement;
  let measure = '';
  if (firstUnit !== '' && !focusedOption) {
    // The last unit matching the abbreviation decides the measurement
    measure = unitsOfMeasurement.filter(unit => unit.abbr.toLowerCase() === firstUnit.toLowerCase())
      .pop()?.measure ?? '';
    displayUnits = unitsOfMeasurement.filter(unit => unit.measure.toLowerCase() === measure.toLowerCase());
  }

  const options = {
    shouldSort: true,
    keys: [
      'plural',
      'singular',
      'abbr',
    ],
  };

  const fuse = new Fuse(displayUnits, options);
  const focusedValue = interaction.options.getFocused();
  const results = fuse.search(focusedValue);
  const abbrChoices = (units: { abbr: string }[]) => units.slice(0, 25).map(unit => ({
    name: unit.abbr,
    value: unit.abbr,
  }));
  if (results.length > 0) {
    await interaction.respond(abbrChoices(results.map(choice => choice.item)));
  } else if (measure !== '') {
    await interaction.respond(abbrChoices(displayUnits));
  } else {
    const defaultMeasurements = measurementNames.slice(0, 25);
    const listResults = defaultMeasurements.map(choice => ({ name: choice, value: choice }));
    await interaction.respond(listResults);
  }
}

async function autocompleteDrugNames(interaction: AutocompleteInteraction) {
  const options = {
    shouldSort: true,
    threshold: 0.2,
    location: 0,
    distance: 100,
    maxPatternLength: 32,
    minMatchCharLength: 1,
    keys: [
      'name',
      'aliases',
    ],
  };
  // The updater replaces the shared data in place, so derive names and aliases from the current cache.
  const drugNames = drugDataAll.map(drug => ({
    name: drug.name.slice(0, 1).toUpperCase() + drug.name.slice(1),
    aliases: drug.aliases?.map(alias => alias.slice(0, 1).toUpperCase() + alias.slice(1)),
  }));
  const fuse = new Fuse(drugNames, options);
  const focusedValue = interaction.options.getFocused();
  const results = fuse.search(focusedValue);
  let top25 = [];
  if (results.length > 0) {
    top25 = results.slice(0, 25);
    await interaction.respond(top25.map(choice => (
      { name: choice.item.name, value: choice.item.name })));
  } else {
    const TOP_PSYCHS = ['Cannabis', 'MDMA', 'LSD', 'DMT', 'Mushrooms'];
    const TOP_DISSOS = ['Zolpidem', 'Ketamine', 'DXM', 'PCP', 'Salvia'];
    const TOP_OPIATE = ['Alcohol', 'Hydrocodone', 'Oxycodone', 'Tramadol', 'Heroin'];
    const TOP_BENZOS = ['Alprazolam', 'Clonazepam', 'Diazepam', 'Lorazepam', 'Flunitrazepam'];
    const TOP_SPEEDS = ['Nicotine', 'Amphetamine', 'Cocaine', 'Methamphetamine', 'Methylphenidate'];
    const TOP_DRUGS = TOP_PSYCHS.concat(TOP_DISSOS, TOP_OPIATE, TOP_BENZOS, TOP_SPEEDS);
    await interaction.respond(TOP_DRUGS.map(choice => ({ name: choice, value: choice })));
  }
}

async function autocompleteOpioids(interaction: AutocompleteInteraction) {
  const options = {
    shouldSort: true,
    threshold: 0.2,
    location: 0,
    distance: 100,
    maxPatternLength: 32,
    minMatchCharLength: 1,
    keys: [
      'name',
      'aliases',
    ],
  };

  // interactionCreate does not await or wrap this, so a throw here would surface as an unhandled rejection
  try {
    const fuse = new Fuse(opioidNames, options);
    const focusedValue = interaction.options.getFocused();
    const results = fuse.search(focusedValue);
    if (results.length > 0) {
      // The table runs to dozens of opioids, well past the 25 choices Discord will accept
      const top25 = results.slice(0, 25);
      await interaction.respond(top25.map(choice => ({ name: choice.item.name, value: choice.item.name })));
    } else {
      const defaults = DEFAULT_OPIOID_SUGGESTIONS.slice(0, 25);
      await interaction.respond(defaults.map(choice => ({ name: choice, value: choice })));
    }
  } catch (error) {
    log.error(F, `Opioid autocomplete failed: ${error}`);
  }
}

async function autocompleteQuotes(interaction: AutocompleteInteraction) {
  const options = {
    shouldSort: true,
    keys: [
      'quote',
    ],
  };

  let whereClause = {};

  // If the user option is filled in, find the user's ID and use that to filter the quotes
  const user = interaction.options.get('user');
  if (user) {
    const userValue = user.value as string;
    const userData = await getOrCreateUser(userValue);
    whereClause = {
      user_id: userData.id,
    };
  }

  const quoteList = await db.quotes.findMany({
    select: {
      quote: true,
      user_id: true,
      url: true,
      date: true,
    },
    where: whereClause,
  });

  const fuse = new Fuse(quoteList, options);
  const focusedValue = interaction.options.getFocused();
  const results = fuse.search(focusedValue);
  if (results.length > 0) {
    const top25 = results.slice(0, 20);
    const listResults = top25.map(choice => ({
      name: choice.item.quote.slice(0, 99),
      value: choice.item.quote.slice(0, 99),
    }));
    await interaction.respond(listResults);
  } else if (focusedValue !== '') {
    await interaction.respond([
      { name: 'No results found', value: 'No results found' },
    ]);
  } else {
    const initialQuotes = quoteList.slice(0, 25) as {
      quote: string;
    }[];
    const listResults = initialQuotes.map(choice => ({
      name: choice.quote.slice(0, 99),
      value: choice.quote.slice(0, 99),
    }));
    await interaction.respond(listResults);
  }
}

async function autocompleteIdose(interaction: AutocompleteInteraction) {
  const focused = interaction.options.getFocused(true);
  const optionValue = (name: string) => {
    const value = interaction.options.get(name)?.value;
    return typeof value === 'string' ? value : null;
  };
  if (focused.name === 'roa') {
    await interaction.respond(suggestDoseRoutes(optionValue('substance'), focused.value));
  } else if (focused.name === 'units') {
    await interaction.respond(suggestDoseUnits(optionValue('substance'), optionValue('roa'), focused.value));
  } else {
    await autocompleteDrugNames(interaction);
  }
}

/**
 * Handles autocomplete information
 * @param {AutocompleteInteraction} interaction
 * @param {Client} discordClient
 * @return {Promise<void>}
 */

async function routeAutocomplete(interaction: AutocompleteInteraction): Promise<void> {
  if (interaction.commandName === 'pill-id') {
    await autocompletePills(interaction);
  } else if (interaction.commandName === 'calc' && interaction.options.getSubcommand() === 'benzo') {
    await autocompleteBenzos(interaction);
  } else if (interaction.commandName === 'timezone') {
    await autocompleteTimezone(interaction);
  } else if (interaction.commandName === 'convert') {
    await autocompleteConvert(interaction);
  } else if (interaction.commandName === 'calc' && interaction.options.getSubcommand() === 'opioid') {
    await autocompleteOpioids(interaction);
  } else if (interaction.commandName === 'quote') {
    await autocompleteQuotes(interaction);
  } else if (interaction.commandName === 'idose') {
    await autocompleteIdose(interaction);
  } else { // If you don't need a specific autocomplete, return a list of drug names
    await autocompleteDrugNames(interaction);
  }
}

export async function autocomplete(interaction: AutocompleteInteraction): Promise<void> {
  // interactionCreate does not await this, so a failed respond (e.g. Discord 503) must not become an unhandled rejection
  try {
    await routeAutocomplete(interaction);
  } catch (error) {
    log.error(F, `Autocomplete failed: ${error}`);
  }
}

export default autocomplete;
