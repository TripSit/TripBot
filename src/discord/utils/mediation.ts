import {
  ButtonBuilder,
  ButtonInteraction,
  ChatInputCommandInteraction,
  Guild,
  Message,
  MessageFlags,
  ModalBuilder,
  ModalSubmitInteraction,
  StringSelectMenuInteraction,
  UserSelectMenuInteraction,
} from 'discord.js';
import type {
  mediation_document_kind,
  mediation_documents,
  mediation_follow_up_outcome,
  mediation_item_type,
  mediation_outcome,
  mediation_participants,
  mediation_response,
  mediation_responses,
  mediation_status,
} from '@db/tripbot';
import * as med from '../../global/commands/g.mediation';
import { CaseData, CaseFilters, MediationError } from '../../global/commands/g.mediation';
import {
  deleteChannels, editMessage, isInGuild, openChannel, post, removeMessage, syncChannels,
} from './mediationChannels';
import {
  View,
  cid,
  closeModal,
  closedView,
  controlsButton,
  dateModal,
  documentModal,
  documentViews,
  evidenceModal,
  evidenceText,
  evidenceView,
  fieldModal,
  intakeWelcome,
  invitationView,
  itemView,
  itemsText,
  LEFT_TEXT,
  mentionOf,
  noticeEmbed,
  noticeView,
  outcomeSelect,
  pageViews,
  panelView,
  participantControls,
  participantSummary,
  personalDashboard,
  reasonModal,
  recordControls,
  recordsView,
  selectModal,
  sharedWelcome,
  staffDashboard,
  staffPanel,
  statementText,
  statementView,
  submitConfirmView,
  truncate,
} from './mediationViews';
import orDefault from '../../global/utils/orDefault';
import { isTeamMember } from './teamShared';

const F = f(__filename);

/*
 * Discord side of team mediation (docs/mediation.md). Every button, select menu and form has a custom id
 * `med~<action>~<case id>~...`, so it keeps working after a restart and needs no collector. Each interaction reloads
 * the case and checks, here on the server, that the person may use that control on that case in this server: what a
 * message shows is never what grants access. Case content is never logged.
 */

type MedInteraction = | ButtonInteraction
| StringSelectMenuInteraction
| UserSelectMenuInteraction
| ModalSubmitInteraction;
type AnyInteraction = MedInteraction | ChatInputCommandInteraction;
type Reply = string | View | View[];

type Ctx = {
  interaction: MedInteraction;
  guild: Guild;
  userId: string;
  data: CaseData;
  /** The person's own participation; never a named person the mediator has not invited yet. */
  me: mediation_participants | null;
  /** Whether the person manages this case as a mediator. */
  staff: boolean;
  args: string[];
};

type Handler = {
  who: 'participant' | 'staff' | 'either';
  /** For a button or menu: the form to open, or null to act straight away. Its submission comes back to `run`. */
  form?: (ctx: Ctx) => Promise<ModalBuilder | null> | ModalBuilder | null;
  run?: (ctx: Ctx) => Promise<Reply>;
  /** Replace the message the control is on (an ephemeral list), instead of answering with a new one. */
  update?: boolean;
};

const NO_ACCESS = 'This case could not be found, or you do not have access to it.';
const TEAM_ONLY = 'Only TripSit team members can use team mediation, in the TripSit server.';
const INVALID = 'This control is no longer valid. Please use the latest message.';
const FAILED = 'Something went wrong, so this may not have been saved. Please check the case and try again.';
const STALE = 'This case has moved on since that was shown. Open the mediator controls again.';
const ACCESS_WARNING = '⚠️ Channel access could not be updated just now. TripBot retries every hour; tell a mediator '
  + 'if it does not sort itself out.';
const NOT_POSTED = 'could not be posted in the channel. Check that TripBot can still post there.';
const NOTHING_TO_PUBLISH = 'There is no new draft to publish. Write or change it first.';
const POSTED_SHARED = 'Posted in the shared channel.';
const ANSWERED = 'You have already answered this invitation.';
const NO_MENTIONS = { parse: [] };
const OPEN_STATUSES = (Object.keys(med.TRANSITIONS) as mediation_status[]).filter(status => status !== 'CLOSED');

const lookup = <T>(table: Record<string, T>, key: string): T | undefined => (Object.hasOwn(table, key)
  ? table[key]
  : undefined);
const label = (data: CaseData): string => med.caseLabel(data.case.case_number);
const mentions = (ids: string[]): string => ids.map(id => `<@${id}>`).join(' ');
const idsOf = (participants: mediation_participants[]): string[] => participants
  .map(participant => participant.discord_id)
  .filter((id): id is string => Boolean(id));
const quote = (text: string): string => text.split('\n').map(line => `> ${line}`).join('\n');
const withNote = (text: string, note: string): string => (note ? `${text}\n${quote(truncate(note, 1500))}` : text);
const warnIf = (ok: boolean, text: string): string => (ok ? text : `${text}\n\n${ACCESS_WARNING}`);

function errorName(error: unknown): string {
  const { name, code } = (error ?? {}) as { name?: string; code?: string | number };
  return [name, code].filter(Boolean).join(' ') || 'unknown error';
}

// ---------------------------------------------------------------------------------------------------------------------
// Answering

function asViews(reply: Reply): View[] {
  if (typeof reply === 'string') return [{ content: reply, embeds: [], components: [] }];
  return Array.isArray(reply) ? reply : [reply];
}

/** Sends the reply: the first view in place of the deferred answer, the rest as private follow-ups. */
async function respond(interaction: AnyInteraction, reply: Reply): Promise<void> {
  const [first, ...rest] = asViews(reply);
  await interaction.editReply({ ...first, content: first.content ?? null, allowedMentions: NO_MENTIONS });
  for (const view of rest) { // eslint-disable-line no-restricted-syntax
    await interaction.followUp({ ...view, flags: MessageFlags.Ephemeral, allowedMentions: NO_MENTIONS }); // eslint-disable-line no-await-in-loop, max-len
  }
}

async function fail(interaction: AnyInteraction, error: unknown, updating: boolean): Promise<void> {
  const known = error instanceof MediationError;
  // Database and Discord errors can include what someone submitted, so only their name and code are logged.
  if (!known) log.error(F, `Team mediation interaction failed: ${errorName(error)}`);
  const content = known ? error.message : FAILED;
  try {
    if (updating || interaction.replied) await interaction.followUp({ content, flags: MessageFlags.Ephemeral });
    else if (interaction.deferred) await interaction.editReply({ content, embeds: [], components: [] });
    else await interaction.reply({ content, flags: MessageFlags.Ephemeral });
  } catch (replyError) {
    log.warn(F, `Could not report a team mediation error: ${errorName(replyError)}`);
  }
}

async function acknowledge(interaction: MedInteraction, handler: { update?: boolean }): Promise<void> {
  if (handler.update && interaction.isMessageComponent()) await interaction.deferUpdate();
  else await interaction.deferReply({ flags: MessageFlags.Ephemeral });
}

/** A field of the submitted form, or the fallback when this is not a form or the field was left out. */
function formField<T>(ctx: Ctx, read: (fields: ModalSubmitInteraction['fields']) => T, fallback: T): T {
  if (!ctx.interaction.isModalSubmit()) return fallback;
  try {
    return read(ctx.interaction.fields);
  } catch {
    return fallback;
  }
}

const value = (ctx: Ctx, id: string): string => formField(ctx, fields => fields.getTextInputValue(id).trim(), '');
const selectValues = (ctx: Ctx, id: string): readonly string[] => formField(
  ctx,
  fields => fields.getStringSelectValues(id),
  [] as readonly string[],
);

const menuValue = (ctx: Ctx): string => (ctx.interaction.isAnySelectMenu() ? ctx.interaction.values[0] ?? '' : '');

// ---------------------------------------------------------------------------------------------------------------------
// Case context and messaging

async function contextFor(interaction: MedInteraction, caseId: string, args: string[]): Promise<Ctx> {
  const { guild } = interaction;
  const data = guild ? await med.loadCase(caseId) : null;
  // A case is only ever handled in the server it belongs to.
  if (!guild || data?.case.guild_id !== guild.id) throw new MediationError(NO_ACCESS);
  const found = med.participantOf(data, interaction.user.id);
  return {
    interaction,
    guild,
    data,
    args,
    userId: interaction.user.id,
    me: found && found.status !== 'PENDING' ? found : null,
    staff: med.canManage(data, interaction.user.id),
  };
}

function allowed(handler: Handler, ctx: Ctx): boolean {
  if (handler.who === 'staff') return ctx.staff;
  if (handler.who === 'participant') return Boolean(ctx.me);
  return ctx.staff || Boolean(ctx.me);
}

function mine(ctx: Ctx): mediation_participants {
  if (!ctx.me) throw new MediationError(NO_ACCESS);
  return ctx.me;
}

async function reload(data: CaseData): Promise<CaseData> {
  return (await med.loadCase(data.case.id)) as CaseData;
}

const fresh = (data: CaseData, participant: mediation_participants): mediation_participants => data.participants
  .find(entry => entry.id === participant.id) ?? participant;

/** Posts a notice in a channel, pinging only the people listed. Returns whether it was posted. */
async function notify(
  guild: Guild,
  channelId: string | null,
  data: CaseData,
  userIds: string[],
  text: string,
  buttons: ButtonBuilder[] = [],
): Promise<boolean> {
  const message = await post(guild, channelId, {
    ...noticeView(data, text, buttons),
    content: userIds.length > 0 ? mentions(userIds) : undefined,
    allowedMentions: { users: userIds },
  });
  return message !== null;
}

/**
 * A content-free alert in the mediators' channel: the case number and the kind of attention it needs, never names or
 * details, since every mediator can read that channel. Pings the case's mediators, or the first uninvolved mediator.
 */
async function alertMediators(guild: Guild, data: CaseData, text: string, pingIds?: string[]): Promise<boolean> {
  const staffIds = med.caseStaff(data);
  const fallback = [med.pickMediator(data)].filter((id): id is string => Boolean(id));
  const ids = pingIds ?? (staffIds.length > 0 ? staffIds : fallback);
  return notify(guild, orDefault(env.CHANNEL_MEDIATION, null), data, ids, text, [controlsButton(data.case.id)]);
}

/** Tells the case's mediators something in a participant's private channel, where they can reply to them. */
async function tellStaff(
  guild: Guild,
  data: CaseData,
  participant: mediation_participants,
  text: string,
): Promise<void> {
  const staffIds = med.caseStaff(data);
  const delivered = staffIds.length > 0
    && await notify(guild, participant.channel_id, data, staffIds, text, [controlsButton(data.case.id)]);
  if (!delivered) {
    await alertMediators(guild, data, 'A participant in this case is waiting for a mediator in their private channel.');
  }
}

async function tellParticipant(
  guild: Guild,
  data: CaseData,
  participant: mediation_participants,
  text: string,
  buttons: ButtonBuilder[] = [],
): Promise<boolean> {
  return notify(guild, participant.channel_id, data, idsOf([participant]), text, buttons);
}

async function postShared(guild: Guild, data: CaseData, view: View, ping: string[]): Promise<Message | null> {
  return post(guild, data.case.channel_id, {
    ...view,
    content: ping.length > 0 ? mentions(ping) : view.content,
    allowedMentions: { users: ping },
  });
}

/** Posts a document's pages in a channel. Returns the last message, which carries the response buttons. */
async function postDocument(
  guild: Guild,
  data: CaseData,
  document: mediation_documents,
  channelId: string | null,
  ping: string[],
): Promise<Message | null> {
  const views = documentViews(data, document, [], med.respondersOf(data, document.kind).length);
  let last: Message | null = null;
  for (const [index, view] of views.entries()) { // eslint-disable-line no-restricted-syntax
    last = await post(guild, channelId, { // eslint-disable-line no-await-in-loop
      ...view,
      content: index === 0 && ping.length > 0 ? mentions(ping) : undefined,
      allowedMentions: { users: ping },
    });
    if (!last) return null;
  }
  return last;
}

/** What a participant sees pinned in their private channel at this point in the case. */
async function participantView(data: CaseData, participant: mediation_participants): Promise<View> {
  if (data.case.status === 'CLOSED') return closedView(data);
  if (participant.status === 'INVITED') return invitationView(data, participant);
  if (['DECLINED', 'WITHDRAWN'].includes(participant.status)) return noticeView(data, LEFT_TEXT);
  const [statement, evidence] = await Promise.all([
    med.latestStatement(participant.id),
    med.listEvidence(data.case.id, participant.id),
  ]);
  return statementView(data, participant, statement, evidence, med.canEditStatement(data, participant));
}

/**
 * Brings a participant's pinned control message up to date, posting it again if it was deleted. Returns false when it
 * could not be shown, which is not fatal: the participant can always reopen it with /team mediation status.
 */
async function refreshControls(guild: Guild, data: CaseData, participantId: string): Promise<boolean> {
  const participant = data.participants.find(entry => entry.id === participantId);
  if (!participant?.channel_id) return false;
  const view = await participantView(data, participant);
  if (await editMessage(guild, participant.channel_id, participant.message_id, view)) return true;
  const message = await post(guild, participant.channel_id, view);
  if (!message) return false;
  await message.pin().catch(() => undefined);
  await med.setControlMessage(participant.id, message.id);
  return true;
}

async function refreshEveryone(guild: Guild, data: CaseData): Promise<void> {
  await Promise.all(data.participants
    .filter(participant => participant.channel_id && participant.status !== 'PENDING')
    .map(participant => refreshControls(guild, data, participant.id)));
}

// ---------------------------------------------------------------------------------------------------------------------
// Starting a request

async function requireTeamMembers(guild: Guild, ids: string[]): Promise<void> {
  const members = await Promise.all(ids.map(id => guild.members.fetch(id).catch(() => null)));
  if (members.some(member => !member || member.user.bot || !isTeamMember(member))) {
    throw new MediationError('Everyone you name must be a current TripSit team member.');
  }
}

/** Opens (or reopens) the person's private intake channel with their draft. Only team members can request mediation. */
async function startIntake(interaction: AnyInteraction): Promise<Reply> {
  const { guild } = interaction;
  if (!guild || guild.id !== env.DISCORD_GUILD_ID || !isTeamMember(interaction.member)) {
    throw new MediationError(TEAM_ONLY);
  }
  if (med.authorizedMediators().length === 0) {
    throw new MediationError('Team mediation is not set up yet, because no mediators are configured. Please contact '
      + 'team leadership.');
  }
  const draft = await med.findOrCreateDraft(guild.id, interaction.user.id);
  const reporter = med.reporterOf(draft) as mediation_participants;
  const { channel, created } = await openChannel(guild, draft, { kind: 'intake', participant: reporter });
  const data = await reload(draft);
  if (created) {
    await post(guild, channel.id, {
      content: `<@${interaction.user.id}>`,
      embeds: [noticeEmbed('Private intake', intakeWelcome(data))],
      allowedMentions: { users: [interaction.user.id] },
    });
  }
  await refreshControls(guild, data, reporter.id);
  return `Your private intake space for ${label(data)} is ready: <#${channel.id}>. Nobody else can see your request `
    + 'until you submit it.';
}

async function chooseRespondents(ctx: Ctx): Promise<Reply> {
  const me = mine(ctx);
  if (me.role !== 'REPORTER' || !ctx.interaction.isUserSelectMenu()) throw new MediationError(INVALID);
  const ids = [...ctx.interaction.values];
  await requireTeamMembers(ctx.guild, ids);
  await med.setRespondents(ctx.data, ctx.userId, ids);
  await refreshControls(ctx.guild, await reload(ctx.data), me.id);
  const people = ids.length === 1 ? 'one person' : `${ids.length} people`;
  return `Saved: ${people} named. Nobody is told anything until you submit your request.`;
}

function statementField(ctx: Ctx, me: mediation_participants): med.StatementField {
  const field = ctx.args[0] as med.StatementField;
  if (!med.ROLE_FIELDS[me.role].includes(field)) throw new MediationError('That is not part of your statement.');
  if (!med.canEditStatement(ctx.data, me)) throw new MediationError('Your statement cannot be edited at this stage.');
  return field;
}

async function fieldForm(ctx: Ctx): Promise<ModalBuilder> {
  const me = mine(ctx);
  const field = statementField(ctx, me);
  const latest = await med.latestStatement(me.id);
  return fieldModal(ctx.data.case.id, field, latest?.[field]);
}

async function saveField(ctx: Ctx): Promise<Reply> {
  const me = mine(ctx);
  const field = statementField(ctx, me);
  const text = value(ctx, 'value');
  if (!text) throw new MediationError('Please write something, or leave it as it was.');
  await med.saveStatementField(ctx.data, me, field, text);
  await refreshControls(ctx.guild, await reload(ctx.data), me.id);
  return `Saved "${med.FIELD_LABELS[field]}". It stays a draft until you submit it.`;
}

async function showStatement(ctx: Ctx): Promise<Reply> {
  const participant = ctx.data.participants.find(entry => entry.id === ctx.args[0]);
  const own = participant !== undefined && participant.id === ctx.me?.id;
  if (!participant || (!own && !ctx.staff)) throw new MediationError(NO_ACCESS);
  // Mediators see what was submitted; the participant also sees their unsubmitted draft.
  const statements = (await med.statementsOf(participant.id)).filter(entry => own || entry.confirmed_at);
  return pageViews(`${label(ctx.data)} · Statement`, statementText(participant, statements));
}

async function confirmSubmitForm(ctx: Ctx): Promise<Reply> {
  const me = mine(ctx);
  if (!med.canEditStatement(ctx.data, me)) {
    throw new MediationError('Your statement cannot be submitted at this stage.');
  }
  const missing = med.missingForSubmission(ctx.data, me, await med.latestStatement(me.id));
  if (missing.length > 0) throw new MediationError(`Please fill in: ${missing.join(', ')}.`);
  return submitConfirmView(ctx.data, me.role);
}

/** Every respondent has answered the invitation, and none of them is taking part. */
const nobodyTakingPart = (data: CaseData): boolean => data.case.status === 'AWAITING_RESPONDENT'
  && med.respondentsOf(data).every(participant => ['DECLINED', 'WITHDRAWN'].includes(participant.status));

async function announceReadiness(guild: Guild, before: CaseData, after: CaseData): Promise<void> {
  if (before.case.status !== 'READY_FOR_MEDIATION' && after.case.status === 'READY_FOR_MEDIATION') {
    await alertMediators(guild, after, 'Every invited participant has answered. The case is ready for the shared '
      + 'overview.');
  } else if (nobodyTakingPart(after)) {
    await alertMediators(guild, after, 'Every invited participant has answered, and none of them is taking part. '
      + 'Decide how to close the case.');
  }
}

async function announceRequest(guild: Guild, data: CaseData, reporter: mediation_participants): Promise<void> {
  if (med.caseStaff(data).length > 0) {
    await tellStaff(guild, data, reporter, `${mentionOf(reporter)} submitted a mediation request for your review.`);
    await alertMediators(guild, data, 'A mediation request is waiting for review.');
    return;
  }
  // Every configured mediator is involved in this dispute: leadership has to arrange someone else.
  await notify(guild, orDefault(env.CHANNEL_MEDIATION_LEADERSHIP, null), data, [], 'A mediation request was submitted, but '
    + 'every configured mediator is involved in it. Please arrange an uninvolved mediator.');
}

async function submit(ctx: Ctx): Promise<Reply> {
  const me = mine(ctx);
  const result = await med.submitStatement(ctx.data, me);
  if (!result) return 'This was already submitted.';
  const data = await reload(ctx.data);
  const synced = await syncChannels(ctx.guild, data.case.id);
  await refreshControls(ctx.guild, data, me.id);
  if (me.role === 'REPORTER') {
    await announceRequest(ctx.guild, data, fresh(data, me));
    return warnIf(synced, 'Submitted. Your mediator can now see this channel and will review your request with you '
      + 'here. Nobody else has been told.');
  }
  await tellStaff(ctx.guild, data, fresh(data, me), `${mentionOf(me)} submitted their statement.`);
  await announceReadiness(ctx.guild, ctx.data, data);
  return warnIf(synced, 'Submitted. Your mediator has been told and will be in touch here.');
}

const withdrawForm = (ctx: Ctx): ModalBuilder => reasonModal(
  cid('withdraw', ctx.data.case.id),
  'Withdraw from mediation',
  'Anything you want your mediator to know?',
  'Optional. Withdrawing is never treated as an admission of anything or held against you.',
);

async function withdrawParticipant(ctx: Ctx): Promise<Reply> {
  const me = mine(ctx);
  const result = await med.withdraw(ctx.data, me);
  if (!result) return 'You have already withdrawn.';
  const data = await reload(ctx.data);
  const synced = await syncChannels(ctx.guild, data.case.id);
  await refreshControls(ctx.guild, data, me.id);
  if (data.case.submitted_at) {
    const notice = withNote(`${mentionOf(me)} withdrew from mediation.`, value(ctx, 'text'));
    await tellStaff(ctx.guild, data, fresh(data, me), notice);
    await alertMediators(ctx.guild, data, result === 'case-withdrawn'
      ? 'The mediation request was withdrawn, and the case is closed.'
      : 'A participant withdrew from this case.');
  }
  await announceReadiness(ctx.guild, ctx.data, data);
  return warnIf(synced, 'You have withdrawn. Nothing further is expected of you, and withdrawing is never held '
    + 'against you.');
}

// ---------------------------------------------------------------------------------------------------------------------
// Evidence

function evidenceKind(ctx: Ctx): 'TEXT' | 'LINK' | 'FILE' {
  const kind = ctx.args[0];
  if (kind !== 'TEXT' && kind !== 'LINK' && kind !== 'FILE') throw new MediationError(INVALID);
  return kind;
}

function requireEvidenceOpen(ctx: Ctx): mediation_participants {
  const me = mine(ctx);
  if (!med.canAddEvidence(ctx.data, me)) throw new MediationError('Evidence can no longer be added to this case.');
  return me;
}

async function showOwnEvidence(ctx: Ctx): Promise<Reply> {
  const me = requireEvidenceOpen(ctx);
  return evidenceView(ctx.data, await med.listEvidence(ctx.data.case.id, me.id));
}

const CDN_HOSTS = ['cdn.discordapp.com', 'media.discordapp.net'];

/** Uploaded files are re-posted from Discord's own file servers only; TripBot never fetches any other address. */
export function isDiscordCdn(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && CDN_HOSTS.includes(parsed.hostname);
  } catch {
    return false;
  }
}

/**
 * Posts each uploaded file in the participant's private channel, where it stays access-controlled, and records it.
 * Every file is checked first, so a refused file means nothing at all is added.
 */
async function addFiles(ctx: Ctx, me: mediation_participants, description: string): Promise<string> {
  const files = ctx.interaction.isModalSubmit()
    ? [...(ctx.interaction.fields.getUploadedFiles('files') ?? new Map()).values()]
    : [];
  if (files.length === 0) throw new MediationError('Please attach at least one file.');
  const refusals = files
    .map(file => (isDiscordCdn(file.url) ? med.fileRefusal(file.name, file.contentType, file.size) : `${file.name}: `
      + 'this file could not be accepted.'))
    .filter((refusal): refusal is string => Boolean(refusal));
  if (refusals.length > 0) throw new MediationError(`Nothing was added.\n${refusals.join('\n')}`);
  for (const [index, file] of files.entries()) { // eslint-disable-line no-restricted-syntax
    const message = await post(ctx.guild, me.channel_id, { // eslint-disable-line no-await-in-loop
      content: `📎 Evidence from ${mentionOf(me)}: ${truncate(description || file.name, 200)}`,
      files: [{ attachment: file.url, name: file.name }],
    });
    if (!message) {
      throw new MediationError(`${file.name} ${NOT_POSTED} ${index} earlier file(s) from this upload were added.`);
    }
    await med.addEvidence(ctx.data, me, { // eslint-disable-line no-await-in-loop
      kind: 'FILE',
      description: description || file.name,
      file_name: file.name,
      content_type: file.contentType,
      size_bytes: file.size,
      channel_id: message.channelId,
      message_id: message.id,
    });
  }
  return files.length === 1 ? 'Added the file.' : `Added ${files.length} files.`;
}

async function addEvidence(ctx: Ctx): Promise<Reply> {
  const me = requireEvidenceOpen(ctx);
  const kind = evidenceKind(ctx);
  const description = value(ctx, 'description');
  let done = 'Added to your evidence.';
  if (kind === 'FILE') done = await addFiles(ctx, me, description);
  if (kind === 'LINK') await med.addEvidence(ctx.data, me, { kind, description, link: value(ctx, 'link') });
  if (kind === 'TEXT') await med.addEvidence(ctx.data, me, { kind, description, text: value(ctx, 'text') });
  const data = await reload(ctx.data);
  await refreshControls(ctx.guild, data, me.id);
  return { content: done, ...evidenceView(data, await med.listEvidence(data.case.id, me.id)) };
}

async function removeEvidence(ctx: Ctx): Promise<Reply> {
  const me = mine(ctx);
  const removed = await med.removeEvidence(ctx.data, me, menuValue(ctx));
  // Before submission nobody else has seen the file, so its message goes too. Afterwards the mediator keeps it.
  if (removed?.message_id && !ctx.data.case.submitted_at) {
    await removeMessage(ctx.guild, removed.channel_id, removed.message_id);
  }
  const data = await reload(ctx.data);
  await refreshControls(ctx.guild, data, me.id);
  return evidenceView(data, await med.listEvidence(data.case.id, me.id));
}

// ---------------------------------------------------------------------------------------------------------------------
// Invitations and documents

async function showConcerns(ctx: Ctx): Promise<Reply> {
  const summary = await med.currentDocument(ctx.data.case.id, 'INVITATION');
  if (!summary) return 'Your mediator has not shared a summary of the concerns yet.';
  return pageViews(`${label(ctx.data)} · ${med.DOCUMENT_TITLES.INVITATION}`, med.renderDocument(summary));
}

async function acceptInvitation(ctx: Ctx): Promise<Reply> {
  const me = mine(ctx);
  if (!(await med.answerInvitation(ctx.data, me, true))) return ANSWERED;
  const data = await reload(ctx.data);
  await refreshControls(ctx.guild, data, me.id);
  await tellStaff(ctx.guild, data, fresh(data, me), `${mentionOf(me)} accepted the invitation.`);
  return 'Thank you. Your statement form is pinned in this channel. It stays a draft until you submit it, and the '
    + 'person who requested mediation cannot see it.';
}

async function declineInvitation(ctx: Ctx): Promise<Reply> {
  const me = mine(ctx);
  if (!(await med.answerInvitation(ctx.data, me, false))) return ANSWERED;
  const data = await reload(ctx.data);
  await refreshControls(ctx.guild, data, me.id);
  const notice = withNote(`${mentionOf(me)} declined to take part.`, value(ctx, 'text'));
  await tellStaff(ctx.guild, data, fresh(data, me), notice);
  await announceReadiness(ctx.guild, ctx.data, data);
  return 'Recorded. Declining is not treated as an admission of anything, and nothing further is expected of you.';
}

async function askClarification(ctx: Ctx): Promise<Reply> {
  const me = mine(ctx);
  med.requireStatus(ctx.data, OPEN_STATUSES);
  await med.recordEvent(ctx.data.case.id, ctx.userId, 'CLARIFICATION_REQUESTED');
  await tellStaff(ctx.guild, ctx.data, me, withNote(`${mentionOf(me)} asked for clarification:`, value(ctx, 'text')));
  return 'Sent to your mediator. They will reply in this channel.';
}

const RESPONSES: Record<string, mediation_response> = { A: 'AGREE', C: 'CHANGES', D: 'DISAGREE' };
const RESPONSE_NOTICES: Record<mediation_response, string> = {
  AGREE: 'agreed with',
  CHANGES: 'asked for changes to',
  DISAGREE: 'does not agree with',
};
const RESPONSE_CONFIRMATIONS: Record<mediation_response, string> = {
  AGREE: 'you agree',
  CHANGES: 'you would like changes, and your mediator has been told',
  DISAGREE: 'you do not agree, and your mediator has been told',
};

const responseForm = (ctx: Ctx): ModalBuilder | null => (ctx.args[1] === 'C'
  ? reasonModal(ctx.interaction.customId, 'Request a change', 'What would you like changed?', 'Your mediator sees '
    + 'this in your private channel.', true)
  : null);

/** Updates the response count on the document message the participant answered. */
async function refreshDocument(
  ctx: Ctx,
  document: mediation_documents,
  responses: mediation_responses[],
  responderCount: number,
): Promise<void> {
  const { message } = ctx.interaction;
  if (!message || message.flags.has(MessageFlags.Ephemeral)) return;
  const views = documentViews(ctx.data, document, responses, responderCount);
  await message.edit(views[views.length - 1]).catch(() => undefined);
}

async function recordResponse(ctx: Ctx): Promise<Reply> {
  const me = mine(ctx);
  const [documentId = '', code = ''] = ctx.args;
  const response = lookup(RESPONSES, code);
  if (!response) throw new MediationError(INVALID);
  const note = value(ctx, 'text');
  const { document, stale } = await med.respond(ctx.data, me, documentId, response, note || null);
  const title = med.DOCUMENT_TITLES[document.kind].toLowerCase();
  if (stale) return `That version is no longer current, so nothing was recorded. Please answer the latest ${title}.`;
  const responses = await med.responsesTo(document.id);
  const responders = med.respondersOf(ctx.data, document.kind);
  await refreshDocument(ctx, document, responses, responders.length);
  if (response !== 'AGREE') {
    const notice = `${mentionOf(me)} ${RESPONSE_NOTICES[response]} ${title} version ${document.version}.`;
    await tellStaff(ctx.guild, ctx.data, me, withNote(notice, note));
  }
  if (responders.every(participant => responses.some(entry => entry.participant_id === participant.id))) {
    await alertMediators(ctx.guild, ctx.data, `Every participant has answered ${title} version ${document.version}.`);
  }
  return `Recorded for version ${document.version}: ${RESPONSE_CONFIRMATIONS[response]}. You can change your answer `
    + 'until the mediator closes the case.';
}

// ---------------------------------------------------------------------------------------------------------------------
// Shared mediation: participant side

async function acknowledgeRecord(ctx: Ctx): Promise<Reply> {
  const me = mine(ctx);
  med.requireStatus(ctx.data, med.ACTIVE_STATUSES);
  const item = await med.findItem(ctx.data, ctx.args[0] ?? '');
  if ((await med.acknowledgeItem(ctx.data, item, me)) === 'not-asked') {
    throw new MediationError('This record does not ask you to acknowledge it.');
  }
  return itemView(ctx.data, await med.itemWithAcks(item.id));
}

async function showOverview(ctx: Ctx): Promise<Reply> {
  const overview = await med.currentDocument(ctx.data.case.id, 'OVERVIEW');
  if (!overview) return 'There is no shared case overview yet.';
  const title = `${label(ctx.data)} · ${med.DOCUMENT_TITLES.OVERVIEW} · version ${overview.version}`;
  return pageViews(title, med.renderDocument(overview));
}

async function showAgreements(ctx: Ctx): Promise<Reply> {
  const { id } = ctx.data.case;
  const [items, resolution] = await Promise.all([med.listItems(id), med.currentDocument(id, 'RESOLUTION')]);
  const parts = [`**Records**\n${itemsText(ctx.data, items)}`];
  if (resolution) {
    const responses = await med.responsesTo(resolution.id);
    const lines = med.respondersOf(ctx.data, 'RESOLUTION').map(participant => med.responseLine(participant, responses));
    parts.push(
      `**${med.DOCUMENT_TITLES.RESOLUTION}, version ${resolution.version}**\n${med.renderDocument(resolution)}`,
      `**Responses to version ${resolution.version}**\n${lines.join('\n')}`,
    );
  }
  return pageViews(`${label(ctx.data)} · Proposed agreements`, parts.join('\n\n'));
}

const SIGNALS: Record<string, { notice: string; reply: string }> = {
  private: {
    notice: 'would like to talk with you privately.',
    reply: 'Your mediator has been asked to talk with you privately and will reply in your private channel.',
  },
  break: {
    notice: 'is asking for a break.',
    reply: 'Your mediator knows you would like a break. This does not pause the discussion for everyone: your '
      + 'mediator decides that.',
  },
  ready: {
    notice: 'is ready to discuss a resolution.',
    reply: 'Your mediator knows you are ready to discuss a resolution.',
  },
};

async function sendSignal(ctx: Ctx): Promise<Reply> {
  const me = mine(ctx);
  const kind = ctx.args[0] ?? '';
  const signal = lookup(SIGNALS, kind);
  if (!signal) throw new MediationError(INVALID);
  med.requireStatus(ctx.data, med.SHARED_STATUSES);
  if (me.status !== 'SUBMITTED') throw new MediationError('You are no longer taking part in this mediation.');
  if (!(await med.recordSignal(ctx.data.case.id, ctx.userId, kind))) {
    return 'Your mediator was already told a few minutes ago.';
  }
  await tellStaff(ctx.guild, ctx.data, me, `${mentionOf(me)} ${signal.notice}`);
  return signal.reply;
}

async function showReport(ctx: Ctx): Promise<Reply> {
  if (!ctx.staff && ctx.data.case.status !== 'CLOSED') {
    throw new MediationError('The case report is available once the case closes.');
  }
  return pageViews(`${label(ctx.data)} · Case report`, await med.caseReport(ctx.data));
}

async function staffPanelFor(data: CaseData): Promise<Reply> {
  const followUp = await med.openFollowUp(data.case.id);
  const panel = staffPanel(data, followUp);
  // A follow-up reminder links here, so the commitments it is about are shown with its controls.
  if (!followUp || data.case.status !== 'CLOSED') return panel;
  return [panel, ...pageViews(`${label(data)} · Case report`, await med.caseReport(data))];
}

// ---------------------------------------------------------------------------------------------------------------------
// Mediator review

async function showSubmissions(ctx: Ctx): Promise<Reply> {
  const texts = await Promise.all(ctx.data.participants
    .filter(participant => participant.status !== 'PENDING')
    .map(async participant => statementText(
      participant,
      (await med.statementsOf(participant.id)).filter(statement => statement.confirmed_at),
    )));
  return pageViews(`${label(ctx.data)} · Submissions (mediators only)`, texts.join('\n\n'));
}

async function showAllEvidence(ctx: Ctx): Promise<Reply> {
  const evidence = await med.listEvidence(ctx.data.case.id);
  return pageViews(`${label(ctx.data)} · Evidence (mediators only)`, evidenceText(ctx.data, evidence));
}

async function showNotes(ctx: Ctx): Promise<Reply> {
  const notes = await med.listNotes(ctx.data.case.id);
  const text = notes.map(note => {
    const author = note.author_id ? `<@${note.author_id}>` : 'a former mediator';
    return `<t:${Math.floor(note.created_at.getTime() / 1000)}:f> · ${author}\n${note.content}`;
  }).join('\n\n');
  return pageViews(`${label(ctx.data)} · Private notes (mediators only)`, text || 'No private notes yet.');
}

const noteForm = (ctx: Ctx): ModalBuilder => reasonModal(
  cid('m', ctx.data.case.id, 'note'),
  'Add a private note',
  'Private note',
  'Only this case\'s mediators can read notes. They are never shared or included in reports.',
  true,
);

async function addNote(ctx: Ctx): Promise<Reply> {
  await med.addNote(ctx.data, ctx.userId, value(ctx, 'text'));
  return 'Note saved. Only this case\'s mediators can read it.';
}

async function displayName(guild: Guild, userId: string): Promise<string> {
  const member = await guild.members.fetch(userId).catch(() => null);
  return truncate(member?.displayName ?? userId, 100);
}

async function assignForm(ctx: Ctx): Promise<ModalBuilder> {
  med.requireStatus(ctx.data, OPEN_STATUSES);
  // Never empty: whoever manages the case is an uninvolved mediator.
  const candidates = med.authorizedMediators().filter(id => !med.participantOf(ctx.data, id)).slice(0, 25);
  const options = await Promise.all(candidates.map(async id => ({
    label: await displayName(ctx.guild, id), value: id,
  })));
  return selectModal(cid('m', ctx.data.case.id, 'assign'), 'Assign mediators', [
    { id: 'lead', label: 'Lead mediator', options },
    {
      id: 'co', label: 'Co-mediators (optional)', options, max: options.length, required: false,
    },
  ]);
}

async function assign(ctx: Ctx): Promise<Reply> {
  const [lead = ''] = selectValues(ctx, 'lead');
  await med.assignMediators(ctx.data, ctx.userId, lead, [...selectValues(ctx, 'co')]);
  const data = await reload(ctx.data);
  const synced = await syncChannels(ctx.guild, data.case.id);
  await alertMediators(ctx.guild, data, 'You were assigned to this case.', med.caseStaff(data));
  return warnIf(synced, 'Assigned. The mediators now have access to the case channels.');
}

async function approveRequest(ctx: Ctx): Promise<Reply> {
  if (!(await med.approve(ctx.data, ctx.userId))) throw new MediationError(STALE);
  const data = await reload(ctx.data);
  const reporter = med.reporterOf(data);
  if (reporter) {
    await refreshControls(ctx.guild, data, reporter.id);
    await tellParticipant(ctx.guild, data, reporter, 'Your mediator approved your request. Next, they will write a '
      + 'short summary of your concerns for you to check before anyone else is contacted.');
  }
  return 'Approved. Next: write the invitation summary, show it to the reporter, then send the invitations.';
}

const infoForm = (ctx: Ctx): ModalBuilder => reasonModal(
  cid('m', ctx.data.case.id, 'info'),
  'Request more information',
  'What information do you need?',
  'Shown to the reporter in their private channel.',
  true,
);

async function requestInformation(ctx: Ctx): Promise<Reply> {
  if (!(await med.requestInformation(ctx.data, ctx.userId, value(ctx, 'text')))) throw new MediationError(STALE);
  const data = await reload(ctx.data);
  const reporter = med.reporterOf(data);
  if (reporter) {
    await refreshControls(ctx.guild, data, reporter.id);
    await tellParticipant(ctx.guild, data, reporter, 'Your mediator asked for more information. The request is '
      + 'shown on your pinned request: update it, then choose "Ready to start mediation" again.');
  }
  return 'Sent to the reporter. The case returns to you when they submit again.';
}

const leadershipForm = (ctx: Ctx): ModalBuilder => reasonModal(
  cid('m', ctx.data.case.id, 'lead'),
  'Redirect to leadership review',
  'Why does this need leadership review?',
  'Kept in the case record for mediators. Participants are only told that the case was referred.',
  true,
);

async function redirectToLeadership(ctx: Ctx): Promise<Reply> {
  if (!(await med.escalate(ctx.data, ctx.userId, value(ctx, 'text')))) throw new MediationError(STALE);
  const data = await reload(ctx.data);
  const synced = await syncChannels(ctx.guild, data.case.id);
  const told = await notify(ctx.guild, orDefault(env.CHANNEL_MEDIATION_LEADERSHIP, null), data, [], `<@${ctx.userId}> referred `
    + 'this mediation case to leadership review and will share the details directly.');
  const text = 'Your mediator referred this case to leadership review. This is not a finding about anyone; leadership '
    + 'will follow up through the usual team processes.';
  await Promise.all(data.participants
    .filter(participant => participant.channel_id && participant.status !== 'PENDING')
    .map(participant => tellParticipant(ctx.guild, data, participant, text)));
  await refreshEveryone(ctx.guild, data);
  const reply = 'Referred to leadership review. When leadership has taken it over, end the case with the outcome '
    + '"Escalated to leadership review".';
  return warnIf(synced, told ? reply : `${reply}\n\n⚠️ The leadership channel is not configured or could not be `
    + 'reached, so please contact leadership directly.');
}

const declineForm = (ctx: Ctx): ModalBuilder => reasonModal(
  cid('m', ctx.data.case.id, 'decline'),
  'Decline mediation',
  'Reason (kept in the case record)',
  'Optional. Participants are told the outcome, not this reason.',
);

// ---------------------------------------------------------------------------------------------------------------------
// Invitations, overview and the start of shared mediation

const DOCUMENT_STATUSES: Record<mediation_document_kind, mediation_status[]> = {
  INVITATION: ['AWAITING_RESPONDENT'],
  OVERVIEW: ['READY_FOR_MEDIATION', ...med.SHARED_STATUSES],
  RESOLUTION: med.SHARED_STATUSES,
};

function documentPart(ctx: Ctx): { kind: mediation_document_kind; part: number } {
  const [kind = '', partText = ''] = ctx.args;
  const parts = lookup(med.DOCUMENT_PARTS, kind);
  const part = Number(partText);
  if (!parts || !Number.isInteger(part) || !parts[part]) throw new MediationError(INVALID);
  med.requireStatus(ctx.data, DOCUMENT_STATUSES[kind as mediation_document_kind]);
  return { kind: kind as mediation_document_kind, part };
}

async function seedFor(data: CaseData, kind: mediation_document_kind): Promise<med.DocumentContent> {
  return kind === 'RESOLUTION' ? med.resolutionSeed(data, await med.listItems(data.case.id)) : {};
}

async function documentForm(ctx: Ctx): Promise<ModalBuilder> {
  const { kind, part } = documentPart(ctx);
  const { id } = ctx.data.case;
  const existing = (await med.draftDocument(id, kind)) ?? (await med.currentDocument(id, kind));
  const values = existing ? med.contentOf(existing) : await seedFor(ctx.data, kind);
  return documentModal(id, kind, part, values);
}

async function saveDocument(ctx: Ctx): Promise<Reply> {
  const { kind, part } = documentPart(ctx);
  const { id } = ctx.data.case;
  const sections = Object.fromEntries(med.DOCUMENT_PARTS[kind][part].map(key => [key, value(ctx, key)]));
  if (sections.follow_up) med.parseFollowUpDate(sections.follow_up);
  const draft = await med.saveDocument(id, kind, sections, ctx.userId, await seedFor(ctx.data, kind));
  if (kind === 'RESOLUTION' && ctx.data.case.status === 'IN_MEDIATION') {
    await med.transition(id, ['IN_MEDIATION'], 'PROPOSING_RESOLUTION', ctx.userId, 'RESOLUTION_DRAFTING');
  }
  const title = med.DOCUMENT_TITLES[kind];
  return [
    noticeView(ctx.data, `Saved the draft of the ${title.toLowerCase()} (version ${draft.version}). Nobody else sees `
      + 'it until you publish it.'),
    ...pageViews(`Draft · ${title} · version ${draft.version}`, med.renderDocument(draft)),
  ];
}

async function showSummaryToReporter(ctx: Ctx): Promise<Reply> {
  med.requireStatus(ctx.data, ['AWAITING_RESPONDENT']);
  const document = await med.publishDocument(ctx.data.case.id, 'INVITATION', ctx.userId);
  if (!document) return NOTHING_TO_PUBLISH;
  const reporter = med.reporterOf(ctx.data);
  const message = reporter
    ? await postDocument(ctx.guild, ctx.data, document, reporter.channel_id, idsOf([reporter]))
    : null;
  if (message) await med.setDocumentMessage(document.id, message.id);
  return message
    ? 'Shown to the reporter for review. You will be told when they answer.'
    : `Published, but the summary ${NOT_POSTED}`;
}

/** Invites one named person: their own private channel, then the invitation, pinned. Returns whether it was shown. */
async function invite(ctx: Ctx, participant: mediation_participants): Promise<boolean> {
  try {
    await openChannel(ctx.guild, ctx.data, { kind: 'intake', participant });
    await med.markInvited(ctx.data, participant, ctx.userId);
    const data = await reload(ctx.data);
    const invited = fresh(data, participant);
    // Reapplying access now lets the invited person in, so the ping below reaches them.
    const { channel } = await openChannel(ctx.guild, data, { kind: 'intake', participant: invited });
    const message = await post(ctx.guild, channel.id, {
      ...invitationView(data, invited),
      allowedMentions: { users: idsOf([invited]) },
    });
    if (!message) return false;
    await message.pin().catch(() => undefined);
    await med.setControlMessage(invited.id, message.id);
    return true;
  } catch (error) {
    log.warn(F, `Could not invite a mediation participant: ${errorName(error)}`);
    return false;
  }
}

async function sendInvitations(ctx: Ctx): Promise<Reply> {
  med.requireStatus(ctx.data, ['AWAITING_RESPONDENT']);
  if (!(await med.currentDocument(ctx.data.case.id, 'INVITATION'))) {
    throw new MediationError('Write the summary of concerns and show it to the reporter before inviting anyone.');
  }
  // An invitation whose message never arrived is sent again.
  const waiting = med.respondentsOf(ctx.data).filter(participant => participant.discord_id
    && (participant.status === 'PENDING' || (participant.status === 'INVITED' && !participant.message_id)));
  if (waiting.length === 0) return 'Everyone named has already been invited.';
  const results: boolean[] = [];
  for (const participant of waiting) results.push(await invite(ctx, participant)); // eslint-disable-line no-restricted-syntax, no-await-in-loop, max-len
  const sent = results.filter(Boolean).length;
  const data = await reload(ctx.data);
  const reporter = med.reporterOf(data);
  if (reporter && sent > 0) {
    await tellParticipant(ctx.guild, data, reporter, 'Your mediator has invited the other participants. You will hear '
      + 'here when there is news.');
  }
  if (sent === waiting.length) return `Sent ${sent} invitation(s).`;
  return `Sent ${sent} of ${waiting.length} invitation(s). The others could not be sent: choose "Send invitations" `
    + 'again to retry them.';
}

async function publishOverview(ctx: Ctx): Promise<Reply> {
  med.requireStatus(ctx.data, DOCUMENT_STATUSES.OVERVIEW);
  const document = await med.publishDocument(ctx.data.case.id, 'OVERVIEW', ctx.userId);
  if (!document) return NOTHING_TO_PUBLISH;
  const active = med.activeParticipants(ctx.data);
  if (ctx.data.case.status === 'READY_FOR_MEDIATION') {
    // Before shared mediation each participant reviews the overview privately.
    const posted = await Promise.all(active.map(participant => postDocument(
      ctx.guild,
      ctx.data,
      document,
      participant.channel_id,
      idsOf([participant]),
    )));
    return posted.every(Boolean)
      ? 'Shared privately with each participant for review. You will be told when everyone has answered.'
      : `Published, but the overview ${NOT_POSTED} (in at least one participant's channel)`;
  }
  const message = await postDocument(ctx.guild, ctx.data, document, ctx.data.case.channel_id, idsOf(active));
  return message ? 'Published in the shared channel.' : `Published, but the overview ${NOT_POSTED}`;
}

async function startShared(ctx: Ctx): Promise<Reply> {
  med.requireStatus(ctx.data, ['READY_FOR_MEDIATION']);
  const overview = await med.currentDocument(ctx.data.case.id, 'OVERVIEW');
  if (!overview) throw new MediationError('Share the case overview with the participants before starting.');
  if (med.activeParticipants(ctx.data).length < 2) {
    throw new MediationError('Shared mediation needs at least two participants who submitted statements.');
  }
  // The channel exists before the case moves on, so a failure here leaves the case where it was.
  const { channel } = await openChannel(ctx.guild, ctx.data, { kind: 'shared' });
  if (!(await med.startSharedMediation(ctx.data, ctx.userId))) throw new MediationError(STALE);
  const data = await reload(ctx.data);
  const synced = await syncChannels(ctx.guild, data.case.id);
  const active = med.activeParticipants(data);
  await postShared(ctx.guild, data, sharedWelcome(data), idsOf(active));
  const controls = await post(ctx.guild, channel.id, participantControls(data));
  await controls?.pin().catch(() => undefined);
  await postDocument(ctx.guild, data, overview, channel.id, []);
  await Promise.all(active.map(participant => tellParticipant(
    ctx.guild,
    data,
    participant,
    `Shared mediation has started in <#${channel.id}>.`,
  )));
  return warnIf(synced, `Shared mediation started in <#${channel.id}>.`);
}

// ---------------------------------------------------------------------------------------------------------------------
// Shared mediation: mediator side

async function showRecords(ctx: Ctx): Promise<Reply> {
  med.requireStatus(ctx.data, med.SHARED_STATUSES);
  return recordsView(ctx.data, await med.listItems(ctx.data.case.id));
}

async function pickRecord(ctx: Ctx): Promise<Reply> {
  med.requireStatus(ctx.data, med.SHARED_STATUSES);
  const item = await med.findItem(ctx.data, menuValue(ctx));
  return {
    embeds: [noticeEmbed(med.ITEM_TYPES[item.type].label, item.content)],
    components: recordControls(ctx.data.case.id, item.id),
  };
}

async function recordFor(ctx: Ctx) {
  med.requireStatus(ctx.data, med.SHARED_STATUSES);
  return med.findItem(ctx.data, ctx.args[0] ?? '');
}

/** Redraws a record's message in the shared channel after it changed. */
async function redrawRecord(ctx: Ctx, itemId: string): Promise<void> {
  const item = await med.itemWithAcks(itemId);
  await editMessage(ctx.guild, ctx.data.case.channel_id, item.message_id, itemView(ctx.data, item));
}

async function recordEditForm(ctx: Ctx): Promise<ModalBuilder> {
  const item = await recordFor(ctx);
  return reasonModal(
    cid('m', ctx.data.case.id, 'recedit', item.id),
    'Edit record',
    med.ITEM_TYPES[item.type].label,
    'Earlier acknowledgments are cleared, because the text changes.',
    true,
    item.content,
  );
}

async function editRecord(ctx: Ctx): Promise<Reply> {
  const item = await recordFor(ctx);
  await med.editItem(ctx.data, item, value(ctx, 'text'), ctx.userId);
  await redrawRecord(ctx, item.id);
  return 'Updated. Anyone asked to acknowledge it needs to do so again.';
}

async function moveRecord(ctx: Ctx): Promise<Reply> {
  const item = await recordFor(ctx);
  await med.moveItem(ctx.data, item, ctx.args[1] === 'up' ? -1 : 1);
  return recordsView(ctx.data, await med.listItems(ctx.data.case.id));
}

async function deleteRecord(ctx: Ctx): Promise<Reply> {
  const item = await recordFor(ctx);
  await med.removeItem(ctx.data, item, ctx.userId);
  await redrawRecord(ctx, item.id);
  return recordsView(ctx.data, await med.listItems(ctx.data.case.id));
}

const questionForm = (ctx: Ctx): ModalBuilder => reasonModal(
  cid('m', ctx.data.case.id, 'q'),
  'Post a discussion question',
  'Question',
  'Posted in the shared channel for every participant.',
  true,
);

async function postQuestion(ctx: Ctx): Promise<Reply> {
  med.requireStatus(ctx.data, med.ACTIVE_STATUSES);
  const view: View = { embeds: [noticeEmbed('Question from the mediator', value(ctx, 'text'))], components: [] };
  if (!(await postShared(ctx.guild, ctx.data, view, idsOf(med.activeParticipants(ctx.data))))) {
    throw new MediationError(`The question ${NOT_POSTED}`);
  }
  await med.recordEvent(ctx.data.case.id, ctx.userId, 'QUESTION_POSTED');
  return POSTED_SHARED;
}

async function participantOptions(ctx: Ctx) {
  return Promise.all(med.activeParticipants(ctx.data).map(async participant => ({
    label: await displayName(ctx.guild, participant.discord_id as string),
    value: participant.id,
  })));
}

async function requestForm(ctx: Ctx): Promise<ModalBuilder> {
  med.requireStatus(ctx.data, med.ACTIVE_STATUSES);
  return selectModal(
    cid('m', ctx.data.case.id, 'req'),
    'Request a response',
    [{ id: 'who', label: 'Participant', options: await participantOptions(ctx) }],
    { label: 'What would you like them to respond to?', description: POSTED_SHARED },
  );
}

async function requestParticipantResponse(ctx: Ctx): Promise<Reply> {
  med.requireStatus(ctx.data, med.ACTIVE_STATUSES);
  const [participantId = ''] = selectValues(ctx, 'who');
  const participant = med.activeParticipants(ctx.data).find(entry => entry.id === participantId);
  if (!participant) throw new MediationError(INVALID);
  const text = `${mentionOf(participant)}, the mediator would like your response:\n\n${value(ctx, 'text')}`;
  const view: View = { embeds: [noticeEmbed('Response requested', text)], components: [] };
  if (!(await postShared(ctx.guild, ctx.data, view, idsOf([participant])))) {
    throw new MediationError(`The request ${NOT_POSTED}`);
  }
  await med.recordEvent(ctx.data.case.id, ctx.userId, 'RESPONSE_REQUESTED');
  return POSTED_SHARED;
}

const pauseForm = (ctx: Ctx): ModalBuilder => reasonModal(
  cid('m', ctx.data.case.id, 'pause'),
  'Pause mediation',
  'Explanation for the participants',
  'Optional. Participants can read the channel but not send messages while it is paused.',
);

async function setPaused(ctx: Ctx, pause: boolean): Promise<Reply> {
  if (!(await med.setPaused(ctx.data, ctx.userId, pause))) throw new MediationError(STALE);
  const data = await reload(ctx.data);
  const synced = await syncChannels(ctx.guild, data.case.id);
  const text = pause
    ? withNote('The mediator paused this discussion. Participants can read this channel but cannot send messages '
      + 'until it resumes.', value(ctx, 'text'))
    : 'The mediator resumed this discussion. Participants can send messages again.';
  await postShared(ctx.guild, data, noticeView(data, text), []);
  return warnIf(synced, pause ? 'Paused.' : 'Resumed.');
}

function itemType(ctx: Ctx): mediation_item_type {
  const type = ctx.args[0] ?? '';
  if (!lookup(med.ITEM_TYPES, type)) throw new MediationError(INVALID);
  med.requireStatus(ctx.data, med.SHARED_STATUSES);
  return type as mediation_item_type;
}

async function itemForm(ctx: Ctx): Promise<ModalBuilder> {
  const type = itemType(ctx);
  const customId = cid('m', ctx.data.case.id, 'item', type);
  const { label: name } = med.ITEM_TYPES[type];
  if (type !== 'COMMITMENT') return reasonModal(customId, `Record: ${name}`, name, POSTED_SHARED, true);
  return selectModal(
    customId,
    'Propose a commitment',
    [{ id: 'who', label: 'Responsible participant', options: await participantOptions(ctx) }],
    {
      label: 'Commitment',
      description: 'It becomes a commitment only once the responsible participant acknowledges it.',
    },
  );
}

async function addRecord(ctx: Ctx): Promise<Reply> {
  const type = itemType(ctx);
  const [responsible = null] = type === 'COMMITMENT' ? selectValues(ctx, 'who') : [];
  const item = await med.addItem(ctx.data, type, value(ctx, 'text'), responsible, ctx.userId);
  const asked = ctx.data.participants.filter(participant => item.participant_ids.includes(participant.id));
  const message = await postShared(ctx.guild, ctx.data, itemView(ctx.data, { ...item, acks: [] }), idsOf(asked));
  if (!message) return `Recorded, but the record ${NOT_POSTED}`;
  await med.setItemMessage(item.id, message.id);
  return 'Recorded and posted in the shared channel.';
}

async function publishResolution(ctx: Ctx): Promise<Reply> {
  med.requireStatus(ctx.data, med.ACTIVE_STATUSES);
  const { id } = ctx.data.case;
  const followUp = med.contentOf(await med.draftDocument(id, 'RESOLUTION')).follow_up;
  if (followUp) med.parseFollowUpDate(followUp);
  const previous = await med.currentDocument(id, 'RESOLUTION');
  const document = await med.publishDocument(id, 'RESOLUTION', ctx.userId);
  if (!document) return NOTHING_TO_PUBLISH;
  await med.transition(
    id,
    ['IN_MEDIATION', 'PROPOSING_RESOLUTION'],
    'AWAITING_RESOLUTION_RESPONSES',
    ctx.userId,
    'RESOLUTION_PROPOSED',
  );
  const data = await reload(ctx.data);
  const responders = med.respondersOf(data, 'RESOLUTION');
  if (previous?.message_id) {
    // The replaced version loses its response buttons: answers are only taken for the current version.
    const superseded = { ...previous, status: 'SUPERSEDED' as const };
    const views = documentViews(data, superseded, await med.responsesTo(previous.id), responders.length);
    await editMessage(ctx.guild, data.case.channel_id, previous.message_id, views[views.length - 1]);
  }
  const message = await postDocument(ctx.guild, data, document, data.case.channel_id, idsOf(responders));
  if (!message) return `Published version ${document.version}, but it ${NOT_POSTED}`;
  await med.setDocumentMessage(document.id, message.id);
  return `Published version ${document.version} in the shared channel. Each participant answers it individually.`;
}

function endCase(ctx: Ctx): Promise<Reply> {
  med.requireStatus(ctx.data, OPEN_STATUSES);
  return Promise.resolve(outcomeSelect(ctx.data.case.id));
}

function outcomeOf(text: string): mediation_outcome {
  if (!lookup(med.OUTCOME_LABELS, text)) throw new MediationError(INVALID);
  return text as mediation_outcome;
}

async function closeForm(ctx: Ctx): Promise<ModalBuilder> {
  const outcome = outcomeOf(menuValue(ctx));
  med.requireStatus(ctx.data, OPEN_STATUSES);
  const refusal = await med.closeRefusal(ctx.data, outcome);
  if (refusal) throw new MediationError(refusal);
  const resolution = await med.currentDocument(ctx.data.case.id, 'RESOLUTION');
  return closeModal(ctx.data.case.id, outcome, med.contentOf(resolution).follow_up ?? '');
}

/** After a case closes: lock its channels, post the report, and tell everyone who took part. */
async function afterClose(guild: Guild, caseId: string): Promise<boolean> {
  const data = (await med.loadCase(caseId)) as CaseData;
  const synced = await syncChannels(guild, caseId);
  if (data.case.channel_id) {
    const report = pageViews(`${label(data)} · Case report`, await med.caseReport(data));
    for (const view of report) await post(guild, data.case.channel_id, view); // eslint-disable-line no-restricted-syntax, no-await-in-loop, max-len
  }
  await refreshEveryone(guild, data);
  const outcome = med.OUTCOME_LABELS[data.case.outcome ?? 'UNRESOLVED'];
  await Promise.all(data.participants
    .filter(participant => participant.channel_id && participant.status !== 'PENDING')
    .map(participant => tellParticipant(guild, data, participant, `This case has closed: **${outcome}**. A mediation `
      + 'outcome is not a finding of misconduct.')));
  return synced;
}

async function closeWith(
  ctx: Ctx,
  outcome: mediation_outcome,
  reason: string | null,
  followUpAt: Date | null,
): Promise<Reply> {
  if (!(await med.closeCase(ctx.data, ctx.userId, outcome, reason, followUpAt))) return 'This case is already closed.';
  const synced = await afterClose(ctx.guild, ctx.data.case.id);
  return warnIf(synced, `Closed as **${med.OUTCOME_LABELS[outcome]}**. The participants have been told and the case `
    + 'report is in the shared channel, if there is one.');
}

async function closeFromForm(ctx: Ctx): Promise<Reply> {
  const outcome = outcomeOf(ctx.args[0] ?? '');
  const followUpAt = med.parseFollowUpDate(value(ctx, 'date'));
  return closeWith(ctx, outcome, value(ctx, 'text') || null, followUpAt);
}

function followUpOutcome(ctx: Ctx): mediation_follow_up_outcome {
  const outcome = ctx.args[0] ?? '';
  if (!lookup(med.FOLLOW_UP_LABELS, outcome)) throw new MediationError(INVALID);
  return outcome as mediation_follow_up_outcome;
}

const followUpForm = (ctx: Ctx): ModalBuilder | null => (followUpOutcome(ctx) === 'RESCHEDULED'
  ? dateModal(cid('m', ctx.data.case.id, 'fu', 'RESCHEDULED'), 'Reschedule the follow-up')
  : null);

async function completeFollowUp(ctx: Ctx): Promise<Reply> {
  const outcome = followUpOutcome(ctx);
  med.requireStatus(ctx.data, ['CLOSED']);
  const date = outcome === 'RESCHEDULED' ? med.parseFollowUpDate(value(ctx, 'date')) : null;
  if (outcome === 'RESCHEDULED' && !date) throw new MediationError('Choose the new follow-up date.');
  if (!(await med.completeFollowUp(ctx.data, ctx.userId, outcome, date))) return 'This case has no open follow-up.';
  return `Recorded: ${med.FOLLOW_UP_LABELS[outcome]}.`;
}

// ---------------------------------------------------------------------------------------------------------------------
// Routing

const HANDLERS: Record<string, Handler> = {
  who: { who: 'participant', run: chooseRespondents },
  field: { who: 'participant', form: fieldForm, run: saveField },
  full: { who: 'either', run: showStatement },
  submit: { who: 'participant', run: confirmSubmitForm },
  submitYes: { who: 'participant', run: submit },
  withdraw: { who: 'participant', form: withdrawForm, run: withdrawParticipant },
  ev: { who: 'participant', run: showOwnEvidence },
  evAdd: {
    who: 'participant',
    form: ctx => {
      requireEvidenceOpen(ctx);
      return evidenceModal(ctx.data.case.id, evidenceKind(ctx));
    },
    run: addEvidence,
  },
  evDel: { who: 'participant', run: removeEvidence, update: true },
  concerns: { who: 'participant', run: showConcerns },
  accept: { who: 'participant', run: acceptInvitation },
  clarify: {
    who: 'participant',
    form: ctx => reasonModal(cid('clarify', ctx.data.case.id), 'Request clarification', 'What would you like '
      + 'clarified?', 'Your mediator sees this in your private channel and replies there.', true),
    run: askClarification,
  },
  decline: {
    who: 'participant',
    form: ctx => reasonModal(cid('decline', ctx.data.case.id), 'Decline mediation', 'Anything you want your mediator '
      + 'to know?', 'Optional. Declining is not treated as an admission of anything.'),
    run: declineInvitation,
  },
  resp: { who: 'participant', form: responseForm, run: recordResponse },
  ack: { who: 'participant', run: acknowledgeRecord, update: true },
  pov: { who: 'either', run: showOverview },
  pprop: { who: 'either', run: showAgreements },
  sig: { who: 'participant', run: sendSignal },
  staff: { who: 'staff', run: ctx => staffPanelFor(ctx.data) },
  rep: { who: 'either', run: showReport },
  'm:sub': { who: 'staff', run: showSubmissions },
  'm:ev': { who: 'staff', run: showAllEvidence },
  'm:notes': { who: 'staff', run: showNotes },
  'm:note': { who: 'staff', form: noteForm, run: addNote },
  'm:assign': { who: 'staff', form: assignForm, run: assign },
  'm:approve': { who: 'staff', run: approveRequest },
  'm:info': { who: 'staff', form: infoForm, run: requestInformation },
  'm:lead': { who: 'staff', form: leadershipForm, run: redirectToLeadership },
  'm:decline': {
    who: 'staff',
    form: declineForm,
    run: ctx => closeWith(ctx, 'DECLINED', value(ctx, 'text') || null, null),
  },
  'm:doc': { who: 'staff', form: documentForm, run: saveDocument },
  'm:invpub': { who: 'staff', run: showSummaryToReporter },
  'm:invsend': { who: 'staff', run: sendInvitations },
  'm:ovpub': { who: 'staff', run: publishOverview },
  'm:start': { who: 'staff', run: startShared },
  'm:recs': { who: 'staff', run: showRecords },
  'm:rec': { who: 'staff', run: pickRecord, update: true },
  'm:recedit': { who: 'staff', form: recordEditForm, run: editRecord },
  'm:recmove': { who: 'staff', run: moveRecord, update: true },
  'm:recdel': { who: 'staff', run: deleteRecord, update: true },
  'm:q': { who: 'staff', form: questionForm, run: postQuestion },
  'm:req': { who: 'staff', form: requestForm, run: requestParticipantResponse },
  'm:pause': { who: 'staff', form: pauseForm, run: ctx => setPaused(ctx, true) },
  'm:resume': { who: 'staff', run: ctx => setPaused(ctx, false) },
  'm:item': { who: 'staff', form: itemForm, run: addRecord },
  'm:respub': { who: 'staff', run: publishResolution },
  'm:end': { who: 'staff', run: endCase },
  'm:outcome': { who: 'staff', form: closeForm },
  'm:close': { who: 'staff', run: closeFromForm },
  'm:fu': { who: 'staff', form: followUpForm, run: completeFollowUp },
};

// ---------------------------------------------------------------------------------------------------------------------
// Dashboards

const SNOWFLAKE = /^\d{17,20}$/;

export function encodeFilters(filters: CaseFilters): string {
  const since = filters.since ? filters.since.toISOString().slice(0, 10).replaceAll('-', '') : '';
  return [filters.group, filters.mediatorId, filters.participantId, filters.outcome, since]
    .map(part => part ?? '')
    .join('.');
}

/** Reads the filters carried by a dashboard's paging buttons. Anything unexpected is dropped, never trusted. */
export function decodeFilters(token: string): CaseFilters {
  const [group = '', mediatorId = '', participantId = '', outcome = '', since = ''] = token.split('.');
  const day = /^(\d{4})(\d{2})(\d{2})$/.exec(since);
  return {
    group: med.DASHBOARD_GROUPS.some(entry => entry.key === group) ? group : undefined,
    mediatorId: SNOWFLAKE.test(mediatorId) ? mediatorId : undefined,
    participantId: SNOWFLAKE.test(participantId) ? participantId : undefined,
    outcome: lookup(med.OUTCOME_LABELS, outcome) ? outcome as mediation_outcome : undefined,
    since: day ? new Date(Date.UTC(Number(day[1]), Number(day[2]) - 1, Number(day[3]))) : undefined,
  };
}

function requireMediatorGuild(interaction: AnyInteraction): Guild {
  const { guild } = interaction;
  if (!guild || guild.id !== env.DISCORD_GUILD_ID || !med.isMediator(interaction.user.id)) {
    throw new MediationError('Only mediators can use the mediation dashboard.');
  }
  return guild;
}

async function dashboardPage(interaction: MedInteraction, args: string[]): Promise<Reply> {
  const [, page = '0', token = ''] = args;
  const guild = requireMediatorGuild(interaction);
  const list = await med.staffCases(guild.id, interaction.user.id, decodeFilters(token));
  return staffDashboard(list, Number(page) || 0, token);
}

async function openFromDashboard(interaction: MedInteraction): Promise<Reply> {
  const caseId = interaction.isStringSelectMenu() ? interaction.values[0] ?? '' : '';
  const ctx = await contextFor(interaction, caseId, []);
  if (!ctx.staff) throw new MediationError(NO_ACCESS);
  return staffPanelFor(ctx.data);
}

async function openOwnCase(interaction: MedInteraction): Promise<Reply> {
  const caseId = interaction.isStringSelectMenu() ? interaction.values[0] ?? '' : '';
  const ctx = await contextFor(interaction, caseId, []);
  return participantSummary(ctx.data, mine(ctx));
}

type General = { run: (interaction: MedInteraction, args: string[]) => Promise<Reply>; update?: boolean };

const GENERAL: Record<string, General> = {
  start: { run: interaction => startIntake(interaction) },
  page: { run: dashboardPage, update: true },
  open: { run: openFromDashboard },
  mine: { run: openOwnCase },
};

function parseId(customId: string): { key: string; caseId: string; args: string[] } {
  const [, action = '', caseId = '', ...rest] = customId.split('~');
  if (action !== 'm') return { key: action, caseId, args: rest };
  const [op = '', ...args] = rest;
  return { key: `m:${op}`, caseId, args };
}

/** Handles every team mediation button, select menu and form. Routed by the `med~` custom id prefix. */
export async function mediationInteraction(interaction: MedInteraction): Promise<void> {
  const { key, caseId, args } = parseId(interaction.customId);
  const progress = { updating: false };
  try {
    const general = lookup(GENERAL, key);
    if (general) {
      progress.updating = Boolean(general.update);
      await acknowledge(interaction, general);
      await respond(interaction, await general.run(interaction, [caseId, ...args]));
      return;
    }
    const handler = lookup(HANDLERS, key);
    if (!handler) throw new MediationError(INVALID);
    const ctx = await contextFor(interaction, caseId, args);
    if (!allowed(handler, ctx)) throw new MediationError(NO_ACCESS);
    if (handler.form && !interaction.isModalSubmit()) {
      const modal = await handler.form(ctx);
      if (modal) {
        await interaction.showModal(modal);
        return;
      }
    }
    if (!handler.run) throw new MediationError(INVALID);
    progress.updating = Boolean(handler.update) && interaction.isMessageComponent();
    await acknowledge(interaction, handler);
    await respond(interaction, await handler.run(ctx));
  } catch (error) {
    await fail(interaction, error, progress.updating);
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// /team mediation

function parseSince(text: string | null): Date | undefined {
  if (!text) return undefined;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text.trim());
  const date = match ? new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))) : null;
  if (!date || Number.isNaN(date.getTime())) throw new MediationError('Write the date as YYYY-MM-DD.');
  return date;
}

async function ownCases(interaction: ChatInputCommandInteraction): Promise<Reply> {
  const guild = interaction.guild as Guild;
  return personalDashboard(await med.participantCases(guild.id, interaction.user.id), interaction.user.id);
}

async function manageCases(interaction: ChatInputCommandInteraction): Promise<Reply> {
  const guild = requireMediatorGuild(interaction);
  const number = interaction.options.getInteger('case');
  if (number !== null) {
    const data = await med.loadCaseByNumber(guild.id, number);
    if (!data || !med.canManage(data, interaction.user.id)) throw new MediationError(NO_ACCESS);
    return staffPanelFor(data);
  }
  const filters: CaseFilters = {
    group: interaction.options.getString('status') ?? undefined,
    mediatorId: interaction.options.getUser('mediator')?.id,
    participantId: interaction.options.getUser('participant')?.id,
    outcome: (interaction.options.getString('outcome') ?? undefined) as mediation_outcome | undefined,
    since: parseSince(interaction.options.getString('since')),
  };
  const list = await med.staffCases(guild.id, interaction.user.id, filters);
  return staffDashboard(list, 0, encodeFilters(filters));
}

async function postPanel(interaction: ChatInputCommandInteraction): Promise<Reply> {
  if (!med.isMediator(interaction.user.id)) throw new MediationError('Only mediators can post the mediation panel.');
  const { channel } = interaction;
  if (!channel?.isSendable()) throw new MediationError('I cannot post in this channel.');
  await channel.send(panelView());
  return 'Posted the team mediation panel in this channel.';
}

const SUBCOMMANDS: Record<string, (interaction: ChatInputCommandInteraction) => Promise<Reply>> = {
  start: startIntake,
  status: ownCases,
  manage: manageCases,
  panel: postPanel,
};

/**
 * Runs /team mediation. Every answer is private: these screens show case details, so the command deliberately has no
 * option to show them to everyone.
 */
export async function mediationCommand(interaction: ChatInputCommandInteraction): Promise<boolean> {
  try {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const { guild } = interaction;
    if (!guild || guild.id !== env.DISCORD_GUILD_ID || !isTeamMember(interaction.member)) {
      throw new MediationError(TEAM_ONLY);
    }
    const run = lookup(SUBCOMMANDS, interaction.options.getSubcommand());
    if (!run) throw new MediationError(INVALID);
    await respond(interaction, await run(interaction));
    return true;
  } catch (error) {
    await fail(interaction, error, false);
    return false;
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Hourly upkeep: follow-up reminders, access reconciliation, departures and retention

async function guildFor(guildId: string): Promise<Guild | null> {
  return discordClient.guilds.fetch(guildId).catch(() => null);
}

const FOLLOW_UP_TEXT = 'A follow-up is due for this case. Open the mediator controls to see the commitments and '
  + 'record how it went.';

async function remindFollowUp(followUp: Awaited<ReturnType<typeof med.dueFollowUps>>[number]): Promise<void> {
  const data = await med.loadCase(followUp.case_id);
  const guild = data ? await guildFor(data.case.guild_id) : null;
  if (!data || !guild) return;
  const mediator = followUp.mediator_id && med.isMediator(followUp.mediator_id)
    ? followUp.mediator_id
    : med.pickMediator(data);
  const ids = mediator ? [mediator] : [];
  const channelId = orDefault(env.CHANNEL_MEDIATION, data.case.channel_id);
  // Not marked as sent unless it was: an undelivered reminder is tried again next hour.
  if (await notify(guild, channelId, data, ids, FOLLOW_UP_TEXT, [controlsButton(data.case.id)])) {
    await med.markFollowUpNotified(followUp);
  }
}

async function remindFollowUps(now: Date): Promise<void> {
  for (const followUp of await med.dueFollowUps(now)) await remindFollowUp(followUp); // eslint-disable-line no-restricted-syntax, no-await-in-loop, max-len
}

async function reportDepartures(guild: Guild, caseId: string): Promise<void> {
  const data = (await med.loadCase(caseId)) as CaseData;
  const taking = data.participants.filter(participant => participant.discord_id
    && !['DECLINED', 'WITHDRAWN'].includes(participant.status));
  for (const participant of taking) { // eslint-disable-line no-restricted-syntax
    const gone = !(await isInGuild(guild, participant.discord_id as string)); // eslint-disable-line no-await-in-loop
    if (gone && await med.noteDeparture(caseId, participant.id)) { // eslint-disable-line no-await-in-loop
      await alertMediators(guild, data, 'A participant in this case is no longer in the server.'); // eslint-disable-line no-await-in-loop, max-len
    }
  }
}

async function reconcileCases(now: Date): Promise<void> {
  for (const row of await med.casesToReconcile(now)) { // eslint-disable-line no-restricted-syntax
    const guild = await guildFor(row.guild_id); // eslint-disable-line no-await-in-loop
    if (guild) {
      await syncChannels(guild, row.id); // eslint-disable-line no-await-in-loop
      if (row.status !== 'CLOSED') await reportDepartures(guild, row.id); // eslint-disable-line no-await-in-loop
    }
  }
}

async function purgeExpired(now: Date): Promise<void> {
  const purged = await med.purgeExpiredCases(now, env.MEDIATION_RETENTION_DAYS, async (guildId, channelIds) => {
    const guild = await guildFor(guildId);
    return guild ? deleteChannels(guild, channelIds) : false;
  });
  if (purged.length > 0) log.info(F, `Removed the content of ${purged.length} mediation case(s) past retention`);
}

const JOBS: Array<[string, (now: Date) => Promise<void>]> = [
  ['follow-up reminders', remindFollowUps],
  ['access reconciliation', reconcileCases],
  ['retention', purgeExpired],
];

/** Hourly upkeep. Each part runs even when another fails, and failures are logged without case content. */
export async function mediationTimer(now = new Date()): Promise<void> {
  for (const [name, job] of JOBS) { // eslint-disable-line no-restricted-syntax
    try {
      await job(now); // eslint-disable-line no-await-in-loop
    } catch (error) {
      log.error(F, `Team mediation ${name} failed: ${errorName(error)}`);
    }
  }
}
