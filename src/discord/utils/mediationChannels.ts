import {
  ChannelType,
  Guild,
  Message,
  MessageCreateOptions,
  MessageEditOptions,
  OverwriteData,
  OverwriteType,
  PermissionFlagsBits,
  PermissionsBitField,
  RESTJSONErrorCodes,
  TextChannel,
} from 'discord.js';
import type { mediation_participants } from '@db/tripbot';
import orDefault from '../../global/utils/orDefault';
import {
  ACTIVE_STATUSES, CaseData, MediationError, caseLabel, caseStaff, loadCase,
} from '../../global/commands/g.mediation';

const F = f(__filename);

/*
 * Private mediation channels (docs/mediation.md). Access is never inherited: every channel denies @everyone and grants
 * the people who belong in it through explicit per-member overwrites computed from the case in the database. The
 * overwrites are re-applied after every change and by the hourly reconciliation, so a failed Discord call, a restart or
 * a manual edit is corrected from the database. Server administrators can still see every channel; Discord does not
 * allow hiding a channel from them.
 */

const VIEW = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory];
const WRITE = [
  PermissionFlagsBits.SendMessages, PermissionFlagsBits.AttachFiles, PermissionFlagsBits.EmbedLinks,
  PermissionFlagsBits.AddReactions,
];
// Threads would let a conversation move somewhere the overwrites do not describe.
const THREADS = [
  PermissionFlagsBits.CreatePublicThreads, PermissionFlagsBits.CreatePrivateThreads,
  PermissionFlagsBits.SendMessagesInThreads,
];
const BOT = [...VIEW, ...WRITE, PermissionFlagsBits.ManageChannels, PermissionFlagsBits.ManageMessages];

export const CHANNEL_TOPIC = 'Private TripSit team mediation space. Only the people in this case, their mediator and '
  + 'TripBot have access. Discord server administrators can technically see every channel.';

export type Access = 'write' | 'read';
export type Slot = { kind: 'shared' } | { kind: 'intake'; participant: mediation_participants };

/** Who may see a participant's private intake channel: the participant, and the mediators once they are involved. */
export function intakeAccess(data: CaseData, participant: mediation_participants): Map<string, Access> {
  const level: Access = data.case.status === 'CLOSED' ? 'read' : 'write';
  const access = new Map<string, Access>();
  // Someone named in a request is only let in once the mediator has invited them.
  if (participant.discord_id && participant.status !== 'PENDING') access.set(participant.discord_id, level);
  // A reporter's draft stays private until they submit it.
  if (participant.role === 'RESPONDENT' || data.case.submitted_at) {
    caseStaff(data).forEach(id => access.set(id, level));
  }
  return access;
}

/**
 * Who may see the shared channel. Participants can only read while the case is paused, under leadership review or
 * closed. Someone who withdrew during shared mediation keeps read access to what was said while they took part.
 */
export function sharedAccess(data: CaseData): Map<string, Access> {
  const participantLevel: Access = ACTIVE_STATUSES.includes(data.case.status) ? 'write' : 'read';
  const access = new Map<string, Access>();
  const started = data.case.mediation_started_at;
  data.participants.forEach(participant => {
    if (!participant.discord_id) return;
    if (participant.status === 'SUBMITTED') access.set(participant.discord_id, participantLevel);
    if (participant.status === 'WITHDRAWN' && started && participant.withdrawn_at
      && participant.withdrawn_at >= started) {
      access.set(participant.discord_id, 'read');
    }
  });
  caseStaff(data).forEach(id => access.set(id, data.case.status === 'CLOSED' ? 'read' : 'write'));
  return access;
}

const accessFor = (data: CaseData, slot: Slot): Map<string, Access> => (slot.kind === 'shared'
  ? sharedAccess(data)
  : intakeAccess(data, slot.participant));

const errorCode = (error: unknown): unknown => (error as { code?: unknown } | null)?.code;

/** Whether someone is in the server. Only Discord's "unknown member" answer means they are not: other errors throw. */
export async function isInGuild(guild: Guild, userId: string): Promise<boolean> {
  try {
    await guild.members.fetch(userId);
    return true;
  } catch (error) {
    if (errorCode(error) === RESTJSONErrorCodes.UnknownMember) return false;
    throw error;
  }
}

/**
 * The full overwrite list for a channel. People who left the server are skipped, since Discord rejects them. Any other
 * failure throws, so a passing network error never takes someone's access away.
 */
export async function overwritesFor(guild: Guild, access: Map<string, Access>): Promise<OverwriteData[]> {
  const present = await Promise.all([...access.keys()].map(id => isInGuild(guild, id)));
  const members = [...access].filter((_, index) => present[index]).map(([id, level]): OverwriteData => ({
    id,
    type: OverwriteType.Member,
    allow: level === 'write' ? [...VIEW, ...WRITE] : VIEW,
    deny: level === 'write' ? THREADS : [...WRITE, ...THREADS],
  }));
  return [
    { id: guild.roles.everyone.id, type: OverwriteType.Role, deny: [PermissionFlagsBits.ViewChannel] },
    { id: guild.client.user.id, type: OverwriteType.Member, allow: BOT },
    ...members,
  ];
}

const bits = (list: OverwriteData['allow']) => PermissionsBitField.resolve(list ?? []);

/** Whether the channel already has exactly these overwrites, so an unchanged channel costs no API call. */
export function sameOverwrites(channel: TextChannel, desired: OverwriteData[]): boolean {
  const current = channel.permissionOverwrites.cache;
  return current.size === desired.length && desired.every(entry => {
    const existing = current.get(entry.id as string);
    return existing?.allow.bitfield === bits(entry.allow)
      && existing.deny.bitfield === bits(entry.deny);
  });
}

/**
 * A mediation text channel, or null when it was deleted. Other failures throw, so a passing network error is never
 * taken for a deleted channel (which would create a second one).
 */
export async function fetchText(guild: Guild, id: string | null): Promise<TextChannel | null> {
  if (!id) return null;
  try {
    const channel = await guild.channels.fetch(id);
    return channel?.type === ChannelType.GuildText ? channel : null;
  } catch (error) {
    if (errorCode(error) === RESTJSONErrorCodes.UnknownChannel) return null;
    throw error;
  }
}

function channelName(data: CaseData, slot: Slot): string {
  const base = `mediation-${String(data.case.case_number).padStart(4, '0')}`;
  if (slot.kind === 'shared') return base;
  return `${base}-p${data.participants.findIndex(participant => participant.id === slot.participant.id) + 1}`;
}

const recordedId = (data: CaseData, slot: Slot): string | null => (slot.kind === 'shared'
  ? data.case.channel_id
  : slot.participant.channel_id);

async function recordChannel(data: CaseData, slot: Slot, channelId: string): Promise<boolean> {
  const previous = recordedId(data, slot);
  const { count } = slot.kind === 'shared'
    ? await db.mediation_cases.updateMany({
      where: { id: data.case.id, channel_id: previous },
      data: { channel_id: channelId },
    })
    : await db.mediation_participants.updateMany({
      where: { id: slot.participant.id, channel_id: previous },
      data: { channel_id: channelId },
    });
  return count > 0;
}

/**
 * The channel for a slot, with its overwrites brought up to date. A channel that was never created or has been
 * deleted is (re)created and recorded with a compare-and-set, so two concurrent clicks cannot leave two channels.
 */
export async function openChannel(guild: Guild, data: CaseData, slot: Slot) {
  const desired = await overwritesFor(guild, accessFor(data, slot));
  const existing = await fetchText(guild, recordedId(data, slot));
  if (existing) {
    if (!sameOverwrites(existing, desired)) await existing.permissionOverwrites.set(desired, 'Mediation access update');
    return { channel: existing, created: false };
  }
  const channel = await guild.channels.create({
    name: channelName(data, slot),
    type: ChannelType.GuildText,
    parent: orDefault(env.CATEGORY_MEDIATION, null),
    topic: CHANNEL_TOPIC,
    permissionOverwrites: desired,
    reason: `${caseLabel(data.case.case_number)} mediation channel`,
  });
  if (!(await recordChannel(data, slot, channel.id))) {
    await channel.delete('Duplicate mediation channel').catch(() => undefined);
    throw new MediationError('Someone else just set this up. Please try again.');
  }
  return { channel, created: true };
}

/**
 * Re-applies the overwrites of every channel the case has. Missing channels are left alone: they are recreated when
 * next needed. Returns false when any channel could not be updated, which is logged without case content.
 */
export async function syncChannels(guild: Guild, caseId: string): Promise<boolean> {
  const data = await loadCase(caseId);
  if (!data) return false;
  const slots: Slot[] = [
    { kind: 'shared' },
    ...data.participants.map(participant => ({ kind: 'intake' as const, participant })),
  ];
  const results = await Promise.all(slots.map(async slot => {
    try {
      const channel = await fetchText(guild, recordedId(data, slot));
      if (!channel) return true;
      const desired = await overwritesFor(guild, accessFor(data, slot));
      if (!sameOverwrites(channel, desired)) await channel.permissionOverwrites.set(desired, 'Mediation access update');
      return true;
    } catch (error) {
      const name = caseLabel(data.case.case_number);
      log.error(F, `Could not update the access of a ${name} channel: ${(error as Error).name}`);
      return false;
    }
  }));
  return results.every(Boolean);
}

/** Posts in a mediation channel. Mentions only ping the users listed. Returns null when it could not be posted. */
export async function post(
  guild: Guild,
  channelId: string | null,
  options: MessageCreateOptions,
): Promise<Message | null> {
  try {
    const channel = await fetchText(guild, channelId);
    return channel ? await channel.send({ allowedMentions: { parse: [] }, ...options }) : null;
  } catch (error) {
    log.warn(F, `Could not post in a mediation channel: ${(error as Error).name}`);
    return null;
  }
}

/** Edits one of TripBot's messages in a mediation channel. Returns false when it is gone or could not be edited. */
export async function editMessage(
  guild: Guild,
  channelId: string | null,
  messageId: string | null,
  options: MessageEditOptions,
): Promise<boolean> {
  try {
    const channel = await fetchText(guild, channelId);
    if (!channel || !messageId) return false;
    await channel.messages.edit(messageId, { allowedMentions: { parse: [] }, ...options });
    return true;
  } catch (error) {
    log.warn(F, `Could not update a mediation message: ${(error as Error).name}`);
    return false;
  }
}

/** Deletes one of TripBot's messages, when it still exists. */
export async function removeMessage(guild: Guild, channelId: string | null, messageId: string): Promise<void> {
  try {
    const channel = await fetchText(guild, channelId);
    await channel?.messages.delete(messageId);
  } catch (error) {
    log.warn(F, `Could not delete a mediation message: ${(error as Error).name}`);
  }
}

/** Deletes channels (retention). Channels that are already gone count as deleted. Resolves true once all are gone. */
export async function deleteChannels(guild: Guild, channelIds: string[]): Promise<boolean> {
  const results = await Promise.all(channelIds.map(async id => {
    try {
      const channel = await fetchText(guild, id);
      await channel?.delete('Mediation retention period ended');
      return true;
    } catch (error) {
      log.warn(F, `Could not delete an expired mediation channel: ${(error as Error).name}`);
      return false;
    }
  }));
  return results.every(Boolean);
}
