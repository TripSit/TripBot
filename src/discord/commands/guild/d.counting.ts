/* eslint-disable @stylistic/max-len */
import {
  SlashCommandBuilder,
  ChatInputCommandInteraction,
  Guild,
  Message,
  TextChannel,
  InteractionEditReplyOptions,
  time,
  Colors,
  PermissionResolvable,
  MessageFlags,
} from 'discord.js';
import { stripIndents } from 'common-tags';
import { SlashCommandBeta } from '../../@types/commandDef';
import commandContext from '../../utils/context';
import { embedTemplate, errorEmbed } from '../../utils/embedTemplate';
import { missingPermission } from '../../utils/checkPermissions';
import { sleep } from '../../utils/sleep';
import { getOrCreateUser } from '../../../global/utils/dbRecords';

const F = f(__filename);

type CountingType = 'HARDCORE' | 'TOKEN' | 'NORMAL';

function calcTotalPot(
  number:number,
  users:number,
):number {
  log.debug(F, `number: ${number}, users: ${users}`);
  return Math.floor((number * 10));
}

// Remembers who was already welcomed, per channel. Bounded (oldest first), and lost on restart, which only
// means a newcomer can be welcomed once more.
const MAX_WARNED_USERS = 1000;
const warnedUsers = new Set<string>();
const warnedKey = (channelId: string, userId: string) => `${channelId}:${userId}`;

// When each user last had a number counted in each channel. The hourly Token limit used to depend on finding that
// message among the last 50 in the channel, which an active channel pushes out of reach.
const ONE_HOUR_MS = 60 * 60 * 1000;
const lastCounted = new Map<string, number>();
/** Forgets what the counting game remembers in memory (used by tests, and harmless otherwise). */
export function resetCountingMemory(): void {
  lastCounted.clear();
  warnedUsers.clear();
}

function rememberCounted(channelId: string, userId: string): void {
  lastCounted.set(warnedKey(channelId, userId), Date.now());
  if (lastCounted.size > MAX_WARNED_USERS) {
    lastCounted.delete(lastCounted.keys().next().value as string);
  }
}

export async function countingSetup(
  channel:TextChannel,
  type: CountingType,
  startingNumber:number,
  override:boolean,
  purge:boolean,
):Promise<InteractionEditReplyOptions> {
  const countingData = await db.counting.findFirst({
    where: {
      channel_id: channel.id,
    },
  });
  log.debug(F, `data: ${JSON.stringify(countingData)}`);

  const embed = embedTemplate();

  if (countingData && !override) {
    return {
      embeds: [embed.setTitle('This channel is already set up for counting! Mods can /reset or /end it!')],
    };
  }

  let description = `

  The rules are simple:
  1. You must post a number in chat that is 1 higher than the last number.
  2. You must use numbers, I'm not smart enough to understand words can be numbers.
  3. You can't count twice in a row, and you can't break the combo twice in a row.`;

  if (type === 'HARDCORE') {
    description += `
    This is a HARDCORE game which means:
    4. If you say the wrong number the count resets and **you will be timed out for 24!**`;
  }

  if (type === 'TOKEN') {
    description += `${description.slice(-1)}, **and you can only count once every hour!**
    This is a TOKEN game which means:
    4. Every time someone counts, tokens are added to the pot
    5. At every multiple of 10 (10, 20, 30, etc) everyone who contributed gets a share from the pot
    6. At any point someone can break the combo and take the pot for themselves!`;
  }

  if (type === 'NORMAL') {
    description += `
    4. If you say the wrong number the count resets and everyone will be disappointed`;
  }

  description += `

  Use /counting scores to see the scores for this channel

  Mods can /counting reset to reset the channel if needed

  I'll start us off in the next message!`;

  embed
    .setTitle(`Let's play a ${type.toLowerCase()} counting game!`)
    .setDescription(stripIndents`${description}`);

  const countingMessage = await channel.send({ embeds: [embed] });

  const firstNumber = await channel.send({ content: `${startingNumber}` });
  await firstNumber.react('👍');

  // await countingSetG({
  //   guild_id: channel.guild.id,
  //   channel_id: channel.id,
  //   type,

  //   current_number: startingNumber,
  //   current_number_message_id: countingMessage.id,
  //   current_number_message_date: new Date(),
  //   current_number_message_author: countingMessage.author.id,
  //   current_stakeholders: purge ? [] : data?.current_stakeholders ?? [],

  //   last_number: data?.last_number ?? null,
  //   last_number_message_id: data?.last_number_message_id ?? null,
  //   last_number_message_date: data?.last_number_broken_date ?? null,
  //   last_number_message_author: data?.last_number_message_author ?? null,
  //   last_number_broken_by: data?.last_number_broken_by ?? null,
  //   last_number_broken_date: data?.last_number_broken_date ?? null,

  //   record_number: data?.record_number ?? 0,
  //   record_number_message_id: data?.record_number_message_id ?? null,
  //   record_number_message_date: data?.record_number_message_date ?? null,
  //   record_number_message_author: data?.record_number_message_author ?? null,
  //   record_number_broken_by: data?.record_number_broken_by ?? null,
  //   record_number_broken_date: data?.record_number_broken_date ?? null,
  // } as counting);

  let currentStakeholders = '';

  if (!purge && countingData?.current_stakeholders) {
    currentStakeholders = countingData.current_stakeholders;
  }

  await db.counting.upsert({
    where: {
      guild_id_channel_id: {
        channel_id: channel.id,
        guild_id: channel.guild.id,
      },
    },
    create: {
      guild_id: channel.guild.id,
      channel_id: channel.id,
      type,

      current_number: startingNumber,
      current_number_message_id: countingMessage.id,
      current_number_message_date: new Date(),
      current_number_message_author: countingMessage.author.id,
      current_stakeholders: currentStakeholders,

      last_number: countingData?.last_number ?? null,
      last_number_message_id: countingData?.last_number_message_id ?? null,
      last_number_message_date: countingData?.last_number_broken_date ?? null,
      last_number_message_author: countingData?.last_number_message_author ?? null,
      last_number_broken_by: countingData?.last_number_broken_by ?? null,
      last_number_broken_date: countingData?.last_number_broken_date ?? null,

      record_number: countingData?.record_number ?? 0,
      record_number_message_id: countingData?.record_number_message_id ?? null,
      record_number_message_date: countingData?.record_number_message_date ?? null,
      record_number_message_author: countingData?.record_number_message_author ?? null,
      record_number_broken_by: countingData?.record_number_broken_by ?? null,
      record_number_broken_date: countingData?.record_number_broken_date ?? null,
    },
    update: {
      type,

      current_number: startingNumber,
      current_number_message_id: countingMessage.id,
      current_number_message_date: new Date(),
      current_number_message_author: countingMessage.author.id,
      current_stakeholders: currentStakeholders,

      last_number: countingData?.last_number ?? null,
      last_number_message_id: countingData?.last_number_message_id ?? null,
      last_number_message_date: countingData?.last_number_broken_date ?? null,
      last_number_message_author: countingData?.last_number_message_author ?? null,
      last_number_broken_by: countingData?.last_number_broken_by ?? null,
      last_number_broken_date: countingData?.last_number_broken_date ?? null,
    },
  });

  return { content: 'Counting channel set up!' };
}

export async function countingScores(
  interaction:ChatInputCommandInteraction,
):Promise<InteractionEditReplyOptions> {
  // This function gets the scores for the counting channel
  const channel = interaction.channel as TextChannel;
  const countingData = await db.counting.findFirst({
    where: {
      channel_id: channel.id,
    },
  });
  log.debug(F, `Data: ${JSON.stringify(countingData, null, 2)}`);
  if (!countingData) return { content: 'This channel is not set up for counting!' };

  const currentLink = `[${countingData.current_number}](https://discord.com/channels/${interaction.guildId}/${interaction.channelId}/${countingData.current_number_message_id})`; // eslint-disable-line @stylistic/max-len
  const currentMember = await interaction.guild?.members.fetch(countingData.current_number_message_author);
  let description = `
  **Current Combo**
  ${currentLink} - ${currentMember} ${time(countingData.current_number_message_date, 'R')}`;

  if (countingData.last_number) {
    const lastLink = `[${countingData.last_number}](https://discord.com/channels/${interaction.guildId}/${interaction.channelId}/${countingData.last_number_message_id})`; // eslint-disable-line @stylistic/max-len
    const lastMember = await interaction.guild?.members.fetch(countingData.last_number_message_author as string);
    const lastBreaker = await interaction.guild?.members.fetch(countingData.last_number_broken_by as string);
    description += `

    **Last Combo**
    ${lastLink} - ${lastMember ?? 'unknown'} ${time(countingData.last_number_message_date as Date, 'R')}
    Broken by ${lastBreaker ?? 'unknown'} ${time(countingData.last_number_broken_date as Date, 'R')}`;
  }

  if (countingData.record_number) {
    const recordLink = `[${countingData.record_number}](https://discord.com/channels/${interaction.guildId}/${interaction.channelId}/${countingData.record_number_message_id})`; // eslint-disable-line @stylistic/max-len
    const recordMember = await interaction.guild?.members.fetch(countingData.record_number_message_author as string);
    const recordBreaker = await interaction.guild?.members.fetch(countingData.record_number_broken_by as string);
    description += `

    **Record Combo**
    ${recordLink} - ${recordMember ?? 'unknown'} ${time(countingData.record_number_message_date as Date, 'R')}
    Broken by ${recordBreaker ?? 'unknown'} ${time(countingData.record_number_broken_date as Date, 'R')}`;
  }

  const embed = embedTemplate()
    .setTitle('Counting Scores')
    .setDescription(stripIndents`${description}`);
  return { embeds: [embed] };
}

export async function countingReset(
  interaction:ChatInputCommandInteraction,
):Promise<InteractionEditReplyOptions> {
  // This function resets the counting channel
  const channel = interaction.channel as TextChannel;
  const countingData = await db.counting.findFirst({
    where: {
      channel_id: channel.id,
    },
  });
  if (!countingData) return { content: 'This channel is not set up for counting!' };
  const number = interaction.options.getInteger('number') ?? 0;
  await countingSetup(
    channel,
    (interaction.options.getString('type') ?? 'NORMAL') as CountingType,
    number,
    true,
    interaction.options.getBoolean('purge') ?? false,
  );
  return { embeds: [embedTemplate().setTitle(`Counting channel reset to ${number}!`)] };
}

type CountingData = NonNullable<Awaited<ReturnType<typeof db.counting.findFirst>>>;
type CountingContext = {
  message: Message;
  channel: TextChannel;
  guild: Guild;
  countingData: CountingData;
};

/**
 * A counting attempt is a message that is only a whole number. Text that merely starts with digits
 * ("3pm works", "2 minutes ago") is ordinary chat and must not break the combo.
 */
export function parseCountedNumber(text: string): number | null {
  const trimmed = text.trim();
  return /^\d+$/.test(trimmed) ? Number(trimmed) : null;
}

async function saveCountingData({ guild, channel, countingData }: CountingContext): Promise<void> {
  await db.counting.upsert({
    where: {
      guild_id_channel_id: {
        guild_id: guild.id,
        channel_id: channel.id,
      },
    },
    create: countingData,
    update: countingData,
  });
}

const addStakeholder = (stakeholders: string, userId: string): string => stakeholders
  .split(',')
  .concat(userId)
  .join(',');

const warningForType = (type: string, totalPot: number): string => {
  if (type === 'HARDCORE') return 'If you break the combo again, you\'ll be timed out for 24 hours!';
  if (type === 'TOKEN') {
    return `If you break the combo again, you'll steal ${totalPot} tokens and reset the counter for everyone else!`;
  }
  return 'If you break the combo again, you\'ll reset the combo!';
};

const endingForType = (type: string, totalPot: number): string => {
  if (type === 'HARDCORE') return '\n\nThey were timed out for 24 hours for this transgression!';
  if (type === 'TOKEN') return `\n\nThey stole ${totalPot} tokens from the pot!`;
  return '\n\nMake sure to point and laugh at them!';
};

const welcomeForType = (type: string): string => {
  if (type === 'TOKEN') {
    return '\nThis is a TOKEN game: Build the pot and get tokens every 10 levels, or break the combo and steal it all!';
  }
  if (type === 'HARDCORE') {
    return '\nThis is a HARDCORE game: if you break the combo you will be timed out for 24 hours!';
  }
  return '';
};

/**
 * If the user does not exist in the stakeholders and has not been warned before,
 * warn them that they're breaking the combo and add them to the warned users list.
 * Returns true when a warning was sent (the message is then not counted as a break).
 */
async function warnNewcomer(context: CountingContext, totalPot: number): Promise<boolean> {
  const {
    message, channel, countingData,
  } = context;
  if (!countingData.current_stakeholders
    || countingData.current_stakeholders.split(',').includes(message.author.id)
    || warnedUsers.has(warnedKey(channel.id, message.author.id))) {
    return false;
  }
  const messageReply = `Hey ${message.member?.displayName}, welcome to the counting game!
      
      You may not know, but you're breaking the combo!

      The current number is ${countingData.current_number}, if you want to join the game, type the next number in the series!
      ${warningForType(countingData.type, totalPot)}`;

  // add the user to the stakeholders to prevent them from being warned again
  countingData.current_stakeholders = addStakeholder(countingData.current_stakeholders, message.author.id);
  await saveCountingData(context);

  warnedUsers.add(warnedKey(channel.id, message.author.id));
  if (warnedUsers.size > MAX_WARNED_USERS) warnedUsers.delete(warnedUsers.values().next().value as string);

  await channel.send({
    content: messageReply,
    allowedMentions: { parse: [] },
  });
  return true;
}

/** Records the broken combo (and a new record if one was set), returning any record announcement. */
async function recordBrokenCombo(context: CountingContext): Promise<string> {
  const { message, guild, countingData } = context;
  countingData.last_number = countingData.current_number;
  countingData.last_number_message_id = countingData.current_number_message_id;
  countingData.last_number_message_date = countingData.current_number_message_date;
  countingData.last_number_message_author = countingData.current_number_message_author;
  countingData.last_number_broken_by = message.author.id;
  countingData.last_number_broken_date = new Date();

  // Check if a new record was set
  if (countingData.current_number <= countingData.record_number) return '';

  // If a new record was set then update the DB
  countingData.record_number = countingData.current_number;
  countingData.record_number_message_id = countingData.current_number_message_id;
  countingData.record_number_message_date = countingData.current_number_message_date;
  countingData.record_number_message_author = countingData.current_number_message_author;
  countingData.record_number_broken_by = message.author.id;
  countingData.record_number_broken_date = new Date();

  const recordUser = await guild.members.fetch(countingData.record_number_message_author);
  // Send a message to the channel
  return `\n\n**A new record of ${countingData.current_number} was set by ${recordUser}**!
      ${message.author} will go down in history as the one who broke the streak...`;
}

async function punishBreaker({ message, guild, countingData }: CountingContext, totalPot: number): Promise<void> {
  if (countingData.type === 'HARDCORE') {
    // If the channel is hardcore then timeout the user
    const member = await guild.members.fetch(message.author.id);
    // TImeout the user for 24 hours
    await member.timeout(24 * 60 * 60 * 1000, 'Counting channel timeout');
  }

  // If it's token, take tokens from the pot
  if (countingData.type === 'TOKEN') {
    const userData = await getOrCreateUser(message.author.id);

    await db.personas.upsert({
      where: {
        user_id: userData.id,
      },
      create: {
        user_id: userData.id,
        tokens: totalPot,
      },
      update: {
        tokens: {
          increment: totalPot,
        },
      },
    });
  }
}

/**
 * Whoever broke the last combo can't break the next one too, so one person can't keep ruining the game (or keep
 * stealing the pot). Their wrong number is answered and ignored until someone else breaks a combo.
 * Returns true when the message was refused.
 */
async function refuseRepeatBreaker({ message, countingData }: CountingContext): Promise<boolean> {
  const isOwner = message.author.id.toString() === env.DISCORD_OWNER_ID.toString();
  if (countingData.last_number_broken_by !== message.author.id || isOwner) return false;
  await message.reply({
    content: `You broke the last combo, so you can't break this one too. Let someone else have a turn! The current number is ${countingData.current_number}.`,
    allowedMentions: { parse: [] },
  });
  return true;
}

async function breakCombo(context: CountingContext): Promise<void> {
  const {
    message, channel, countingData,
  } = context;
  const stakeholderNumber = countingData.current_stakeholders
    ? countingData.current_stakeholders.split(',').length
    : 1;
  const totalPot = calcTotalPot(countingData.current_number, stakeholderNumber);

  if (await warnNewcomer(context, totalPot)) return;
  if (await refuseRepeatBreaker(context)) return;

  // If the number is not the next number in the sequence...
  const recordMessage = await recordBrokenCombo(context);
  await punishBreaker(context, totalPot);
  const endingMessage = endingForType(countingData.type, totalPot);

  // Set this to -1 so that people can't start a new game while the countdown is playing
  countingData.current_number = -1;

  // Then update the DB with the user who broke the combo
  await saveCountingData(context);

  // Send a message to the channel
  await channel.send({
    embeds: [
      errorEmbed(stripIndents`Oh no, ${message.author} broke the combo...${recordMessage}${endingMessage}`)
        .setTitle('Combo Broken!'),
    ],
  });

  // Send a message to the channel that the next game will start in 10 seconds.
  // Wait 10 seconds, and then edit the message to a line that says "Starting new game in {relative time}"
  const resetTime = new Date(new Date().getTime() + 10 * 1000);
  const newMessage = await channel.send(`Starting new game ${time(resetTime, 'R')}`);
  await sleep(10000);

  // Start a new counting game
  await countingSetup(
    channel,
    countingData.type,
    0,
    true,
    true,
  );

  await newMessage.delete();
}

async function joinStakeholders(context: CountingContext): Promise<void> {
  const {
    message, channel, countingData,
  } = context;
  if (!countingData.current_stakeholders) {
    countingData.current_stakeholders = message.author.id;
    log.debug(F, `Created new stakeholders: ${countingData.current_stakeholders}`);
    return;
  }
  if (countingData.current_stakeholders.includes(message.author.id)) {
    log.debug(F, `Member ${message.member?.displayName} was already a stakeholder`);
    return;
  }
  // Take countingData.current_stakeholders, turn it into an array, add the user, turn it back into a string
  log.debug(F, `current_stakeholders: ${countingData.current_stakeholders}`);

  countingData.current_stakeholders = addStakeholder(countingData.current_stakeholders, message.author.id);
  log.debug(F, `Member ${message.member?.displayName} was added as a stakeholder`);
  const welcomeMessage = `Welcome to the counting game ${message.member?.displayName}!${welcomeForType(countingData.type)}`;

  await channel.send({
    content: welcomeMessage,
    allowedMentions: { parse: [] },
  });
}

/** Every 10 numbers in a TOKEN game, the pot is shared between all the stakeholders. */
async function payOutPot({ channel, countingData }: CountingContext): Promise<void> {
  // If the number is a multiple of 10
  // Give each user a fraction of the pot
  const stakeholderIds = (countingData.current_stakeholders as string).split(',');
  const stakeholderNumber = stakeholderIds.length;
  // current_number is already the number that was just counted, so the pot is number * 10 (100 at 10, 400 at 20)
  const totalPot = calcTotalPot(countingData.current_number, stakeholderNumber);
  // Tokens are whole numbers, so everyone gets the same rounded-down share and any remainder is not paid out
  const potPerUser = Math.floor(totalPot / stakeholderNumber);

  // Look up the persona of every user in the currentData.current_stakeholders string
  // Give each of those personas a share of the pot, all in one transaction so nobody is paid half a payday
  const userRows = await Promise.all(stakeholderIds.map(discordId => getOrCreateUser(discordId)));
  await db.$transaction(userRows.map(userData => db.personas.upsert({
    where: {
      user_id: userData.id,
    },
    create: {
      user_id: userData.id,
      tokens: potPerUser,
    },
    update: {
      tokens: {
        increment: potPerUser,
      },
    },
  })));

  const embed = embedTemplate()
    .setTitle('Payday!')
    .setColor(Colors.Green)
    .setDescription(stripIndents`The pot of ${totalPot} tokens has been claimed by ${stakeholderNumber} users!
      Each user has been given ${potPerUser} tokens!

      The pot grows bigger the higher the combo gets, and the amount of people who have contributed to the combo!`)
    .setFooter({ text: 'totalPot = (currentNumber * 10)' });

  // Send a message to the channel
  await channel.send({
    embeds: [embed],
  });
}

async function acceptNumber(context: CountingContext, number: number): Promise<void> {
  const { message, countingData } = context;
  // If the number is the next number in the sequence
  // Then update the DB with the user who got the number right
  countingData.current_number = number;
  countingData.current_number_message_id = message.id;
  countingData.current_number_message_date = new Date();
  countingData.current_number_message_author = message.author.id;

  // Claim the number with one guarded update: if someone else counted this same number a moment ago the row has
  // already moved on, and this message is then a wrong number like any other instead of being counted twice.
  const claimed = await db.counting.updateMany({
    where: { guild_id: context.guild.id, channel_id: context.channel.id, current_number: number - 1 },
    data: {
      current_number: number,
      current_number_message_id: message.id,
      current_number_message_date: countingData.current_number_message_date,
      current_number_message_author: message.author.id,
    },
  });
  if (claimed.count !== 1) {
    const latest = await db.counting.findFirst({ where: { guild_id: context.guild.id, channel_id: context.channel.id } });
    if (latest) await breakCombo({ ...context, countingData: latest });
    return;
  }

  await joinStakeholders(context);

  // If the number is the next number in the sequence and a multiple of 10 in a token game, pay out the pot
  if (number % 10 === 0 && countingData.type === 'TOKEN') {
    await payOutPot(context);
  }

  await saveCountingData(context);

  rememberCounted(context.channel.id, message.author.id);

  await message.react('👍');
}

/** Returns why a counting message must be rejected (the reply to send), or undefined when it may count. */
async function rejectionReason(message: Message, channel: TextChannel, countingData: CountingData): Promise<string | undefined> {
  if (countingData.current_number === -1) {
    return 'Please wait for the new game to start';
  }

  const isOwner = message.author.id.toString() === env.DISCORD_OWNER_ID.toString();
  if (countingData.current_number_message_author === message.author.id && !isOwner) { // Allow the owner to spam (for testing)
    log.debug(F, 'Deleting message because the author is the same as the current number message author');
    return 'Stop playing with yourself 😉';
  }

  // Determine if the user has said a number in the last {timeout} period
  const channelMessages = await channel.messages.fetch(
    { before: message.id },
  );
  const lastMessage = channelMessages
    .filter(m => m.author.id === message.author.id) // Messages sent by the user
    .filter(m => parseCountedNumber(m.cleanContent) !== null) // That are numbers
    .filter(m => m.createdTimestamp > Date.now() - (1000 * 60 * 60)) // That are within one hour
    .sort((a, b) => b.createdTimestamp - a.createdTimestamp) // Sorted by most recent
    .first(); // Get the first one

  const countedRecently = (lastCounted.get(warnedKey(channel.id, message.author.id)) ?? 0) > Date.now() - ONE_HOUR_MS;
  if ((lastMessage || countedRecently) && countingData.type === 'TOKEN' && !isOwner) {
    return 'You can only count once every hour in the Token game!';
  }
  return undefined;
}

export async function countMessage(message: Message): Promise<void> {
  if (!message.guild) return; // If not in a guild then ignore all messages
  if (message.guild.id !== env.DISCORD_GUILD_ID) return; // If not in tripsit ignore all messages

  const countingData = await db.counting.findFirst({
    where: {
      channel_id: message.channel.id,
    },
  });
  if (!countingData) return; // If not a counting channel then ignore all messages
  log.debug(F, `countingData: ${JSON.stringify(countingData, null, 2)} `);

  // Process the new message. If it's the next number after current_number, then update the DB
  // If it's not the next number, then still update the db with the user who broke the combo

  const number = parseCountedNumber(message.cleanContent);

  if (number === null) {
    return;
  }

  if (!(message.channel instanceof TextChannel)) return;

  const reason = await rejectionReason(message, message.channel, countingData);
  if (reason) {
    await message.reply(reason);
    return;
  }

  const context: CountingContext = {
    message, channel: message.channel, guild: message.guild, countingData,
  };
  if (number !== countingData.current_number + 1) {
    await breakCombo(context);
    return;
  }

  await acceptNumber(context, number);
}

export const counting: SlashCommandBeta = {
  data: new SlashCommandBuilder()
    .setName('counting')
    .setDescription('All things with counting!')
    .setIntegrationTypes([0])
    .addSubcommand(subcommand => subcommand
      .setName('setup')
      .setDescription('Set up a Counting channel!')
      .addStringOption(option => option
        .setDescription('What kind of counting game?')
        .setName('type')
        .addChoices(
          { name: 'Hardcore', value: 'HARDCORE' },
          { name: 'Token', value: 'TOKEN' },
          { name: 'Normal', value: 'NORMAL' },
        )))
    .addSubcommand(subcommand => subcommand
      .setName('scores')
      .setDescription('Get the scores for a Counting channel!')
      .addBooleanOption(option => option.setName('ephemeral')
        .setDescription('Set to "True" to show the response only to you')))
    .addSubcommand(subcommand => subcommand
      .setName('reset')
      .setDescription('Reset the counting channel!')
      .addIntegerOption(option => option
        .setDescription('The number to set the channel to')
        .setName('number'))
      .addBooleanOption(option => option
        .setName('purge')
        .setDescription('Set to "True" to start completely fresh'))
      .addStringOption(option => option
        .setDescription('What kind of counting game?')
        .setName('type')
        .addChoices(
          { name: 'Hardcore', value: 'HARDCORE' },
          { name: 'Token', value: 'TOKEN' },
          { name: 'Normal', value: 'NORMAL' },
        )))
    .addSubcommand(subcommand => subcommand
      .setName('end')
      .setDescription('End the counting game!')),
  async execute(interaction) {
    log.info(F, await commandContext(interaction));
    const ephemeral = interaction.options.getBoolean('ephemeral') ? MessageFlags.Ephemeral : undefined;
    await interaction.deferReply({ flags: ephemeral });
    const command = interaction.options.getSubcommand();
    let response = { content: 'This command has not been setup yet!' } as InteractionEditReplyOptions;
    if (command === 'setup') {
      // Check if the user can manage the channel role
      if (await missingPermission(
        (interaction.channel as TextChannel),
        [
          'ManageChannels' as PermissionResolvable,
        ],
      )) {
        return interaction.editReply({
          embeds: [errorEmbed().setTitle('You do not have permission to use this command!')],
        });
      }
      response = await countingSetup(
        interaction.channel as TextChannel,
        (interaction.options.getString('type') ?? 'NORMAL') as CountingType,
        0,
        false,
        true,
      );
    }
    if (command === 'scores') {
      response = await countingScores(interaction);
    }
    if (command === 'reset') {
      // Check if the user can manage the channel role
      if (await missingPermission(
        (interaction.channel as TextChannel),
        [
          'ManageChannels' as PermissionResolvable,
        ],
      )) {
        return interaction.editReply({
          embeds: [errorEmbed().setTitle('You do not have permission to use this command!')],
        });
      }

      response = await countingReset(interaction);
    }
    return interaction.editReply(response);
  },
};

export default counting;
