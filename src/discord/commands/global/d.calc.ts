/* eslint-disable @stylistic/max-len */
import { stripIndents } from 'common-tags';
import {
  ChatInputCommandInteraction,
  ColorResolvable,
  Colors,
  EmbedBuilder,
  MessageFlags,
  SlashCommandBuilder,
} from 'discord.js';
import {
  calcBenzo, calcDxm, calcKetamine, calcMDMA,
  calcOpioid,
  calcPsychedelics,
  calcSolvent, calcSubstance,
  DxmDataType,
} from '../../../global/commands/g.calc';
import {
  doseUnit, formatDose, formatPotency, isMicrogramScale,
  MORPHINE_NAME, PHARMACOLOGY_WARNINGS, ROUTE_LABELS, ROUTE_SHORT,
  routeIsAssumed,
} from '../../../global/utils/opioids';
import { SlashCommand } from '../../@types/commandDef';
import commandContext from '../../utils/context';
import { embedTemplate, errorEmbed } from '../../utils/embedTemplate';

const F = f(__filename);

const invalidParametersErrorMsg = 'Invalid values supplied';
const ephemeralMsg = 'Set to "True" to show the response only to you';
const askWeightMsg = 'How much do you weigh?';

/**
 * Utility function to build embeds.
 * @param title
 * @param description
 * @param color
 * @param isError
 * @returns {Promise<EmbedBuilder>}
 */
async function buildCalcEmbed(title: string, description: string, color: ColorResolvable = Colors.Purple, isError: boolean = false):Promise<EmbedBuilder> {
  return embedTemplate()
    .setColor(isError ? Colors.Red : color)
    .setTitle(isError ? 'Error!' : title)
    .setDescription(isError ? stripIndents`There was an error during conversion!
      I've let the developer know, please try again with different parameters!` : description);
}
/**
 * Calls g.calc benzo function with user supplied input and builds an embed out of it.
 * Takes the dose of one specific benzo and uses it to figure out the equivalent dose for another benzo
 * @param interaction
 * @returns {Promise<EmbedBuilder>}
 */
async function dCalcBenzo(
  interaction:ChatInputCommandInteraction,
):Promise<EmbedBuilder> {
  const dosage = interaction.options.getNumber('i_have', true);
  const drugA = interaction.options.getString('mg_of', true);
  const drugB = interaction.options.getString('and_i_want_the_dose_of', true);
  const data = await calcBenzo(dosage, drugA, drugB);

  if (dosage < 0.001) {
    return buildCalcEmbed(invalidParametersErrorMsg, 'The parameter \'i_have\' cannot be less than 0.001.', Colors.Red);
  }

  let isError = false;
  if (data === -1) {
    isError = true;
  }

  const embedTitle = `${dosage} mg of ${drugA} about equal to ${data} mg of ${drugB}`;
  const embedDescription = stripIndents`
      **Research and test your substances before using them.**
      Start with a lower dose than the calculator shows. Everybody reacts differently.

      More about these substances: \`/drug substance:${drugA}\` and \`/drug substance:${drugB}\`
      `;
  return buildCalcEmbed(embedTitle, embedDescription, Colors.Red, isError);
}

/**
 * Calls g.calc DXM function with user supplied input and builds an embed out of it. Takes weight for calculations.
 * @param interaction
 * @returns {Promise<EmbedBuilder>}
 */
async function dCalcDXM(
  interaction:ChatInputCommandInteraction,
):Promise<EmbedBuilder> {
  // Calculate each plat min/max value
  const givenWeight = interaction.options.getNumber('calc_weight', true);

  if (givenWeight < 1) {
    return buildCalcEmbed(invalidParametersErrorMsg, 'The parameter \'calc_weight\' cannot be less than 1.', Colors.Red);
  }

  const weightUnits = interaction.options.getString('units', true);
  const taking = interaction.options.getString('taking', true);

  const results = await calcDxm(givenWeight, weightUnits, taking);
  const dosageData = results.data;
  const { units } = results;

  const embedTitle = 'DXM Dosages';
  const embedDescription = `For a ${givenWeight}${weightUnits} individual taking ${taking}\n\nMore about DXM: \`/drug substance:dxm\``;
  const embed = await buildCalcEmbed(embedTitle, embedDescription);
  let header = true;
  Object.keys(dosageData).forEach(key => {
    embed.addFields(
      { name: `${header ? 'Plateau' : '\u200B'}`, value: `**${key}**`, inline: true },
      { name: `${header ? 'Minimum' : '\u200B'}`, value: `${dosageData[key as keyof DxmDataType].min} ${units}`, inline: true },
      { name: `${header ? 'Maximum' : '\u200B'}`, value: `${dosageData[key as keyof DxmDataType].max} ${units}`, inline: true },
    );
    header = false;
  });
  return embed;
}

/**
 * Calls g.calc Ketamine function with user supplied input and build an embed out of it for insuffulation and rectal ROAs.
 * @param interaction
 * @returns {Promise<EmbedBuilder>}
 */
async function dCalcKetamine(
  interaction:ChatInputCommandInteraction,
):Promise<EmbedBuilder> {
  const givenWeight = interaction.options.getNumber('weight', true);
  const weightUnits = interaction.options.getString('units', true) as 'kg' | 'lbs';
  const embed = embedTemplate();

  if (weightUnits === 'kg' && (givenWeight > 179 || givenWeight < 1)) {
    embed.setTitle('Please enter a weight less than 179 kg and greater than 1kg.'); // what if a person is 200kg? =(
    return embed;
  }

  if (weightUnits === 'lbs' && (givenWeight > 398 || givenWeight < 1)) {
    embed.setTitle('Please enter a weight less than 398 lbs and greater than 1 lb.'); // what if a person is > 398 lbs? >.<
    return embed;
  }

  const data = await calcKetamine(givenWeight, weightUnits);

  embed.setDescription('More about ketamine: `/drug substance:ketamine`');
  embed.addFields(
    {
      name: 'Insufflated',
      value: stripIndents`${data.insufflated}`,
      inline: true,
    }, /* Uncomment this when we've implemented a better boofing calculation method
    {
      name: 'Rectal',
      value: stripIndents`${data.rectal}`,
      inline: true,
    }, */
  );
  return embed;
}

/**
 * Calls g.calc MDMA function with user supplied input and build an embed out of it.
 * Takes weight for calculations and appends extra HR info at the end.
 * @param interaction
 * @returns {Promise<EmbedBuilder>}
 */
async function dCalcMDMA(
  interaction:ChatInputCommandInteraction,
):Promise<EmbedBuilder> {
  const givenWeight = interaction.options.getNumber('weight', true);

  if (givenWeight < 1) {
    return buildCalcEmbed(invalidParametersErrorMsg, 'The parameter \'weight\' cannot be less than 1.', Colors.Red);
  }
  const weightUnits = interaction.options.getString('units', true) as 'kg' | 'lbs';
  const embed = embedTemplate();
  const dosageData = await calcMDMA(givenWeight, weightUnits);

  let description = '**MDMA Dosage Information**\n\n';

  Object.keys(dosageData).forEach(key => {
    const title = key.charAt(0).toUpperCase() + key.slice(1);
    description += `**${title}**: ${dosageData[key as keyof typeof dosageData]}\n`;
  });

  description += '\n';
  description += stripIndents`
    **It is not recommended to exceed 150mg of MDMA in a single session, including any redoses.** \
    As dosage increases, so does the likelihood of experiencing negative side effects. \
    Keeping doses in the light to medium range can help maximize pleasurable effects while minimizing discomfort. \
    For more information check out [RollSafe](https://rollsafe.org/mdma-dosage/).`;
  description += '\n\nMore about MDMA: `/drug substance:mdma`';
  embed.setDescription(description);
  return embed;
}

/**
 * Calls g.calc Nasal function with user supplied input and build an embed out of it.
 * It acts as the frontend for determining how to make a nasal spray solution.
 * @param interaction
 * @returns {Promise<EmbedBuilder>}
 */
async function dCalcNasal(
  interaction:ChatInputCommandInteraction,
):Promise<EmbedBuilder> {
  const calculationType = interaction.options.getString('calculation_type', true);
  const amount = interaction.options.getNumber('amount', true);
  const desiredMgPerPush = interaction.options.getNumber('desired_mg_per_push', true);
  const mlPerPush = interaction.options.getNumber('ml_per_push', true);

  if (amount < 1 || mlPerPush < 1 || desiredMgPerPush < 0.001) {
    return buildCalcEmbed(
      invalidParametersErrorMsg,
      stripIndents`The parameters \'amount\' and \'mlPerPush\' cannot be less than 1, 
      and the parameter \'desiredMgPerPush\' cannot be less than 0.001.`,
      Colors.Red,
    );
  }

  const imageUrl = 'https://user-images.githubusercontent.com/1836049/218758611-c84f1e34-0f5b-43ac-90da-bd89b028f131.png';
  const embed = embedTemplate()
    .setTitle('Nasal spray calculator')
    .setImage(imageUrl);

  if (calculationType === 'solvent') {
    // eslint-disable-next-line @stylistic/max-len
    // log.debug(F, `amount: ${amount}`);
    // log.debug(F, `desired_mg_per_push: ${desiredMgPerPush}`);
    // log.debug(F, `ml_per_push: ${mlPerPush}`);
    embed.setDescription(`You'll need ~${await calcSolvent(amount, desiredMgPerPush, mlPerPush)}ml of solvent (water)`);
  } else if (calculationType === 'substance') {
    embed.setDescription(`You'll need ~${await calcSubstance(amount, desiredMgPerPush, mlPerPush)}mg of the substance`);
  }
  return embed;
}

/**
 * Calls g.calc Psychedelic (LSD/Mushrooms only) function with user supplied input and build an embed out of it
 * This particular one is the frontend of a tolerance calculator.
 * @param interaction
 * @returns {Promise<EmbedBuilder>}
 */
async function dCalcPsychedelics(
  interaction:ChatInputCommandInteraction,
):Promise<EmbedBuilder> {
  const drugType = interaction.options.getString('drug_type', true);
  const lastDose = interaction.options.getNumber('last_dose_amount', true);
  const desiredDose = interaction.options.getNumber('desired_dose_amount', true);
  const days = interaction.options.getNumber('days', true);

  // This and other instances of these checks in this file fix an issue where supplying 0 could cause an "Infinity g/ug" response and a negative number resulted in NaN.
  if (days < 1 || lastDose < 1 || desiredDose < 1) {
    return buildCalcEmbed(invalidParametersErrorMsg, 'The parameters \'last_dose_amount\', \'desired_dose_amount\', and \'days\' cannot be less than 1.', Colors.Red);
  }

  // Code here inspired by https://codepen.io/cyberoxide/pen/BaNarGd
  // Seems like the original source is offline (https://psychedeliccalc.herokuapp.com)
  const result = await calcPsychedelics(lastDose, days, desiredDose);

  const drug = (drugType === 'lsd') ? 'LSD' : 'Mushrooms';
  const units = (drugType === 'lsd') ? 'ug' : 'g';

  // desiredDose is at least 1 here (smaller values were rejected above)
  const title = `${result} ${units} of ${drug} is needed to feel the same effects as `
    + `${desiredDose} ${units} of ${drug} when ${lastDose} ${units} were taken ${days} days ago.`;

  return buildCalcEmbed(
    title,
    stripIndents`
    This ESTIMATE only works for lysergamides such as LSD and tryptamines such as Magic Mushrooms.
    As all bodies and brains are different, results may vary. 
    More about this substance: \`/drug substance:${drugType === 'lsd' ? 'lsd' : 'mushrooms'}\`

    [Credit to cyberoxide's Codepen](https://codepen.io/cyberoxide/pen/BaNarGd) and [AdmiralAcid's post on reddit](https://www.reddit.com/r/LSD/comments/4dzh9s/lsd_tolerance_calculator_improved/) `,
    Colors.Red,
  );
}

const OPIOID_FIELD_LIMIT = 1024;
const OPIOID_SOURCE_URL = 'https://en.wikipedia.org/wiki/Equianalgesic';
const OPIOID_CLOSING = '**Research and test your substances before using them.**\n'
  + 'Start with a lower dose than the calculator shows. Everybody reacts differently. Keep naloxone '
  + 'to hand: opioids with benzodiazepines or alcohol is the combination that kills most often.';
const OPIOID_EMBED_BUDGET = 5500;
const OPIOID_DETAIL_SHORT = 'short';
const OPIOID_CROSS_TOLERANCE = 'Cross-tolerance between opioids is incomplete, so clinical '
  + 'practice cuts a converted dose by 25-50%.';
/** Notes are the part that bloats a reply, so only the most relevant few are shown. */
const OPIOID_MAX_NOTES = 3;

/**
 * Discord rejects the whole embed if any one part is over length, so clip instead of trusting input.
 */
function fitOpioidField(text: string): string {
  return text.length > OPIOID_FIELD_LIMIT ? `${text.slice(0, OPIOID_FIELD_LIMIT - 3)}...` : text;
}

function fitOpioidTitle(text: string): string {
  return text.length > 256 ? `${text.slice(0, 253)}...` : text;
}

type OpioidField = { name: string, value: string, inline?: boolean };
type OpioidConversion = Extract<Awaited<ReturnType<typeof calcOpioid>>, { ok: true }>;

function buildOpioidFields(result: OpioidConversion, unit: ReturnType<typeof doseUnit>): OpioidField[] {
  const {
    from, to, toRoute, equianalgesic, cautiousStart, otherRoutes, sameDrug,
  } = result;

  const fields: OpioidField[] = [];

  const routeLines = otherRoutes.map(route => `**${ROUTE_LABELS[route.roa]}** - ${formatDose(route.dose, unit)}${route.estimated ? ' \\*' : ''}`);
  // One footnote beats repeating the same caveat on every line.
  const routeFootnote = otherRoutes.some(route => route.estimated)
    ? '\n\\* estimated from bioavailability'
    : '';
  // Nothing to say when the source has no other route for this drug, so the field is dropped entirely.
  if (routeLines.length > 0) {
    fields.push({
      name: `Other routes for ${to.name}`,
      value: fitOpioidField(`Roughly the same effect, delivered another way:\n${routeLines.join('\n')}${routeFootnote}`),
    });
  }

  if (to.onset) {
    fields.push({ name: 'Onset', value: fitOpioidField(to.onset), inline: true });
  }
  if (to.duration) {
    fields.push({ name: 'Duration', value: fitOpioidField(to.duration), inline: true });
  }
  if (to.halfLife) {
    fields.push({ name: 'Half-life', value: fitOpioidField(to.halfLife), inline: true });
  }

  if (isMicrogramScale(equianalgesic)) {
    fields.push({
      name: 'Weight Considerations',
      value: fitOpioidField('A dose this small cannot be weighed on an ordinary milligram scale and will not mix evenly through a powder by hand, so without volumetric dosing the real dose is a guess.'),
    });
  }

  if (routeIsAssumed(to, toRoute) && !to.bioavailability?.oral) {
    fields.push({
      name: 'Route not stated in the source',
      value: fitOpioidField(`The source gives no route for ${to.name}, so its stated default of oral has been used. There is no oral bioavailability figure either, so treat that side as unconfirmed.`),
    });
  }

  // One capped list rather than a block per drug. The target drug matters most, so it goes first.
  const drugNotes = [
    ...(to.pharmacology ? [PHARMACOLOGY_WARNINGS[to.pharmacology]] : []),
    ...(to.notes ?? []),
    ...(sameDrug ? [] : [
      ...(from.pharmacology ? [PHARMACOLOGY_WARNINGS[from.pharmacology]] : []),
      ...(from.notes ?? []),
    ]),
  ].slice(0, OPIOID_MAX_NOTES);

  const notes = cautiousStart ? [OPIOID_CROSS_TOLERANCE, ...drugNotes] : drugNotes;

  if (notes.length > 0) {
    fields.push({ name: 'Worth knowing', value: fitOpioidField(notes.map(note => `• ${note}`).join('\n')) });
  }

  return fields;
}

/**
 * Renders an opioid conversion. The maths is in g.calc; this only decides how it reads.
 * @param interaction
 * @returns {Promise<EmbedBuilder>}
 */
async function dCalcOpioid(
  interaction:ChatInputCommandInteraction,
):Promise<EmbedBuilder> {
  const dosage = interaction.options.getNumber('i_have', true);
  const drugA = interaction.options.getString('mg_of', true);
  const drugB = interaction.options.getString('and_i_want_the_dose_of', true);
  const levelOfDetail = interaction.options.getString('level_of_detail', true);

  const result = await calcOpioid(dosage, drugA, drugB);

  if (!result.ok) {
    return errorEmbed(stripIndents`
        ${result.message}

        Doses go in as milligrams (mg), and both opioids should be picked from the autocomplete list so they match the table exactly.`).setTitle('I could not run that conversion');
  }

  const {
    from, to, fromRoute, toRoute, morphineEquivalent, equianalgesic, cautiousStart,
  } = result;

  const fromPotency = from.potency[fromRoute];
  const toPotency = to.potency[toRoute];
  // Pick one unit for the whole reply, so the headline is not in mg while the reduced figure is in mcg.
  const unit = doseUnit(equianalgesic);
  const fromDesc = `${ROUTE_SHORT[fromRoute]} ${from.name}`;
  const toDesc = `${ROUTE_SHORT[toRoute]} ${to.name}`;

  // Saying "via oral morphine" is noise when morphine is already one of the two sides.
  const viaMorphine = from.name !== MORPHINE_NAME && to.name !== MORPHINE_NAME;
  const potencyLine = `Potency vs oral morphine: ${from.name} ${fromPotency ? formatPotency(fromPotency) : 'unknown'}, ${to.name} ${toPotency ? formatPotency(toPotency) : 'unknown'}.`;
  const morphineStep = viaMorphine ? `Converted via **${formatDose(morphineEquivalent)} oral morphine**. ` : '';

  const embed = errorEmbed(`${morphineStep}${potencyLine} [Source](${OPIOID_SOURCE_URL})`)
    .setTitle(fitOpioidTitle(`${dosage}mg ${fromDesc} is ~${formatDose(equianalgesic, unit)} ${toDesc}`));

  // Unnamed block so it reads as running text, the way /calc benzo presents the same advice.
  const closing = { name: '\u200B', value: fitOpioidField(OPIOID_CLOSING) };

  // Short mode: just the answer, how we got there, and the standing advice.
  if (levelOfDetail === OPIOID_DETAIL_SHORT) {
    return embed.addFields([closing]);
  }

  if (cautiousStart) {
    embed.setDescription(`${embed.data.description}\n### Start low and check usual dosing ranges.`);
  }

  const fields = buildOpioidFields(result, unit);

  // Reserved up front so a drug with long notes can never crowd the advice out.
  let used = (embed.data.title?.length ?? 0) + (embed.data.description?.length ?? 0)
    + closing.name.length + closing.value.length;

  const affordable = fields.filter(field => {
    const cost = field.name.length + field.value.length;
    if (used + cost > OPIOID_EMBED_BUDGET) {
      return false;
    }
    used += cost;
    return true;
  });

  return embed.addFields([...affordable, closing]);
}

export const dCalc: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName('calc')
    .setDescription('Get drug dosage information')
    .setContexts([0, 1, 2])
    .setIntegrationTypes([0, 1])
    // BEGIN BENZO SUBCOMMAND
    .addSubcommand(subcommand => subcommand
      .setName('benzo')
      .setDescription('Get benzo dosage information')
      .addNumberOption(option => option.setName('i_have')
        .setDescription('mg')
        .setRequired(true))
      .addStringOption(option => option.setName('mg_of')
        .setDescription('Pick the first benzo')
        .setAutocomplete(true)
        .setRequired(true))
      .addStringOption(option => option.setName('and_i_want_the_dose_of')
        .setDescription('Pick the second drug')
        .setAutocomplete(true)
        .setRequired(true))
      .addBooleanOption(option => option.setName('ephemeral')
        .setDescription(ephemeralMsg)))
    // END BENZO SUBCOMMAND
    // BEGIN DXM SUBCOMMAND
    .addSubcommand(subcommand => subcommand
      .setName('dxm')
      .setDescription('Get DXM dosage information')
      .addNumberOption(option => option.setName('calc_weight')
        .setDescription(askWeightMsg)
        .setRequired(true))
      .addStringOption(option => option.setName('units')
        .setDescription('In what units?')
        .addChoices(
          { name: 'kg', value: 'kg' },
          { name: 'lbs', value: 'lbs' },
        )
        .setRequired(true))
      .addStringOption(option => option.setName('taking')
        // eslint-disable-next-line @stylistic/max-len
        .setDescription('What are you taking? All products (except RoboTablets) contain DXM hBr.')
        .addChoices(
          { name: 'RoboTablets (30 mg freebase tablets)', value: 'RoboTablets (30 mg tablets)' },
          { name: 'RoboCough (ml HBr)', value: 'RoboCough (ml)' },
          { name: 'Robitussin DX (oz HBr)', value: 'Robitussin DX (oz)' },
          { name: 'Robitussin DX (ml HBr)', value: 'Robitussin DX (ml)' },
          { name: 'Robitussin Gelcaps (15 mg caps HBr)', value: 'Robitussin Gelcaps (15 mg caps)' },
          { name: 'Pure (mg HBr)', value: 'Pure (mg)' },
          { name: '30mg Gelcaps (30 mg HBr caps)', value: '30mg Gelcaps (30 mg caps)' },
        )
        .setRequired(true))
      .addBooleanOption(option => option.setName('ephemeral')
        .setDescription(ephemeralMsg)))
    // END DXM SUBCOMMAND
    // BEGIN KETAMINE SUBCOMMAND
    .addSubcommand(subcommand => subcommand
      .setName('ketamine')
      .setDescription('Get Ketamine dosage information')
      .addNumberOption(option => option.setName('weight')
        .setDescription(askWeightMsg)
        .setRequired(true))
      .addStringOption(option => option.setName('units')
        .setDescription('In what unit?')
        .addChoices(
          { name: 'kg', value: 'kg' },
          { name: 'lbs', value: 'lbs' },
        )
        .setRequired(true))
      .addBooleanOption(option => option.setName('ephemeral')
        .setDescription(ephemeralMsg)))
    // END KETAMINE SUBCOMMAND
    // BEGIN MDMA SUBCOMMAND
    .addSubcommand(subcommand => subcommand
      .setName('mdma')
      .setDescription('Get MDMA dosage information')
      .addNumberOption(option => option.setName('weight')
        .setDescription(askWeightMsg)
        .setRequired(true))
      .addStringOption(option => option.setName('units')
        .setDescription('In what unit?')
        .addChoices(
          { name: 'kg', value: 'kg' },
          { name: 'lbs', value: 'lbs' },
        )
        .setRequired(true))
      .addBooleanOption(option => option.setName('ephemeral')
        .setDescription(ephemeralMsg)))
    // END MDMA SUBCOMMAND
    // BEGIN NASAL SUBCOMMAND
    .addSubcommand(subcommand => subcommand
      .setName('nasal')
      .setDescription('Get nasal solvent/substance information')
      .addStringOption(option => option.setName('calculation_type')
        .setDescription('Are you wanting to calculate the amount of solvent or substance?')
        .setRequired(true)
        .addChoices(
          { name: 'Solvent', value: 'solvent' },
          { name: 'Substance', value: 'substance' },
        ))
      .addNumberOption(option => option.setName('amount')
        .setDescription('Amount of solvent in ml')
        .setRequired(true))
      .addNumberOption(option => option.setName('desired_mg_per_push')
        .setDescription('Desired dose per push in mg')
        .setRequired(true))
      .addNumberOption(option => option.setName('ml_per_push')
        .setDescription('Excreted ml per push (look at the packaging)')
        .setRequired(true))
      .addBooleanOption(option => option.setName('ephemeral')
        .setDescription(ephemeralMsg)))
    // END NASAL SUBCOMMAND
    // BEGIN OPIOID SUBCOMMAND
    .addSubcommand(subcommand => subcommand
      .setName('opioid')
      .setDescription('Convert a dose of one opioid into the equivalent dose of another')
      .addNumberOption(option => option.setName('i_have')
        .setDescription('The dose, in milligrams (mg)')
        .setRequired(true))
      .addStringOption(option => option.setName('mg_of')
        .setDescription('Pick the opioid you are converting from')
        .setAutocomplete(true)
        .setRequired(true))
      .addStringOption(option => option.setName('and_i_want_the_dose_of')
        .setDescription('Pick the opioid you want the equivalent dose of')
        .setAutocomplete(true)
        .setRequired(true))
      .addStringOption(option => option.setName('level_of_detail')
        .setDescription('How much do you want back?')
        .addChoices(
          { name: 'Detailed', value: 'detailed' },
          { name: 'Short', value: 'short' },
        )
        .setRequired(true))
      .addBooleanOption(option => option.setName('ephemeral')
        .setDescription(ephemeralMsg)))
    // END OPIOID SUBCOMMAND
    // BEGIN PSYCHEDELIC SUBCOMMAND
    .addSubcommand(subcommand => subcommand
      .setName('psychedelics')
      .setDescription('Get psychedelic tolerance information')
      .addStringOption(option => option.setName('drug_type')
        .setDescription('Are you wanting to calculate tolerance for LSD or Mushrooms?')
        .setRequired(true)
        .addChoices(
          { name: 'LSD', value: 'lsd' },
          { name: 'Mushrooms', value: 'mushrooms' },
        ))
      .addNumberOption(option => option.setName('last_dose_amount')
        .setDescription('What was your last dose? (e.g 100mcg or 2g)')
        .setRequired(true))
      .addNumberOption(option => option.setName('days')
        .setDescription('How many days has it been since your last dose?')
        .setRequired(true))
      .addNumberOption(option => option.setName('desired_dose_amount')
        .setDescription('What\'s your desired dose?  (e.g 100mcg or 2g)')
        .setRequired(true))
      .addBooleanOption(option => option.setName('ephemeral')
        .setDescription(ephemeralMsg))),
  // END PSYCHEDELIC SUBCOMMAND

  async execute(interaction) {
    log.info(F, await commandContext(interaction));
    const ephemeral = interaction.options.getBoolean('ephemeral') ? MessageFlags.Ephemeral : undefined;
    await interaction.deferReply({ flags: ephemeral });
    const subcommand = interaction.options.getSubcommand();

    if (subcommand === 'benzo') {
      await interaction.editReply({ embeds: [await dCalcBenzo(interaction)] });
    } else if (subcommand === 'dxm') {
      await interaction.editReply({ embeds: [await dCalcDXM(interaction)] });
    } else if (subcommand === 'ketamine') {
      await interaction.editReply({ embeds: [await dCalcKetamine(interaction)] });
    } else if (subcommand === 'mdma') {
      await interaction.editReply({ embeds: [await dCalcMDMA(interaction)] });
    } else if (subcommand === 'nasal') {
      await interaction.editReply({ embeds: [await dCalcNasal(interaction)] });
    } else if (subcommand === 'opioid') {
      await interaction.editReply({ embeds: [await dCalcOpioid(interaction)] });
    } else if (subcommand === 'psychedelics') {
      await interaction.editReply({ embeds: [await dCalcPsychedelics(interaction)] });
    } else {
      await interaction.editReply({ embeds: [await buildCalcEmbed('', '', Colors.Red, true)] });
      return false;
    }
    return true;
  },
};

export default dCalc;
