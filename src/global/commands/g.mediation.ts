import type {
  Prisma,
  mediation_cases,
  mediation_document_kind,
  mediation_documents,
  mediation_evidence,
  mediation_follow_up_outcome,
  mediation_follow_ups,
  mediation_item_acks,
  mediation_item_type,
  mediation_items,
  mediation_notes,
  mediation_outcome,
  mediation_participants,
  mediation_participation,
  mediation_response,
  mediation_responses,
  mediation_role,
  mediation_statements,
  mediation_status,
} from '@db/tripbot';

/*
 * Team mediation workflow (docs/mediation.md). This module is platform-independent: Discord channels, messages and
 * components live in src/discord/utils/mediation*.ts. Every status change goes through `transition`, a compare-and-set
 * on the case's status that writes an audit event in the same transaction. Nothing here logs case content, and
 * nothing decides guilt, scores people or takes disciplinary action: mediators do all of that through existing
 * organizational processes.
 */

/** A refusal or validation message that is safe to show to the person who acted. */
export class MediationError extends Error {}

export type CaseData = { case: mediation_cases; participants: mediation_participants[] };
type Tx = Parameters<Parameters<typeof db.$transaction>[0]>[0];
type CaseUpdate = Prisma.mediation_casesUpdateManyMutationInput;

const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const DAY_MS = 24 * 60 * 60 * 1000;

// ---------------------------------------------------------------------------------------------------------------------
// Workflow

/** Every allowed status change. Anything else is refused, so handlers cannot move a case arbitrarily. */
export const TRANSITIONS: Record<mediation_status, mediation_status[]> = {
  DRAFT: ['AWAITING_MEDIATOR_REVIEW', 'CLOSED'],
  AWAITING_MEDIATOR_REVIEW: ['AWAITING_REPORTER_INFORMATION', 'AWAITING_RESPONDENT', 'ESCALATED', 'CLOSED'],
  AWAITING_REPORTER_INFORMATION: ['AWAITING_MEDIATOR_REVIEW', 'ESCALATED', 'CLOSED'],
  AWAITING_RESPONDENT: ['READY_FOR_MEDIATION', 'ESCALATED', 'CLOSED'],
  READY_FOR_MEDIATION: ['IN_MEDIATION', 'ESCALATED', 'CLOSED'],
  IN_MEDIATION: ['PAUSED', 'PROPOSING_RESOLUTION', 'ESCALATED', 'CLOSED'],
  PAUSED: ['IN_MEDIATION', 'PROPOSING_RESOLUTION', 'AWAITING_RESOLUTION_RESPONSES', 'ESCALATED', 'CLOSED'],
  PROPOSING_RESOLUTION: ['AWAITING_RESOLUTION_RESPONSES', 'PAUSED', 'ESCALATED', 'CLOSED'],
  AWAITING_RESOLUTION_RESPONSES: ['PROPOSING_RESOLUTION', 'PAUSED', 'ESCALATED', 'CLOSED'],
  ESCALATED: ['CLOSED'],
  CLOSED: [],
};

/** Statuses in which the shared mediation channel exists and discussion can happen (or is paused). */
export const ACTIVE_STATUSES: mediation_status[] = [
  'IN_MEDIATION', 'PROPOSING_RESOLUTION', 'AWAITING_RESOLUTION_RESPONSES',
];
export const SHARED_STATUSES: mediation_status[] = [...ACTIVE_STATUSES, 'PAUSED'];
/** Statuses before the mediator approved the request. A reporter withdrawing then ends the case. */
const REVIEW_STATUSES: mediation_status[] = ['DRAFT', 'AWAITING_MEDIATOR_REVIEW', 'AWAITING_REPORTER_INFORMATION'];

export const STATUS_LABELS: Record<mediation_status, string> = {
  DRAFT: 'Draft (not submitted)',
  AWAITING_MEDIATOR_REVIEW: 'Submitted for review',
  AWAITING_REPORTER_INFORMATION: 'Awaiting reporter information',
  AWAITING_RESPONDENT: 'Awaiting respondent',
  READY_FOR_MEDIATION: 'Ready for mediation',
  IN_MEDIATION: 'Active mediation',
  PAUSED: 'Paused mediation',
  PROPOSING_RESOLUTION: 'Drafting a resolution',
  AWAITING_RESOLUTION_RESPONSES: 'Awaiting resolution responses',
  ESCALATED: 'Leadership review',
  CLOSED: 'Closed',
};

export const OUTCOME_LABELS: Record<mediation_outcome, string> = {
  RESOLVED: 'Resolved',
  PARTIALLY_RESOLVED: 'Partially resolved',
  UNRESOLVED: 'Unresolved',
  WITHDRAWN: 'Withdrawn',
  DECLINED: 'Declined',
  ESCALATED: 'Escalated to leadership review',
};

export const OUTCOME_DESCRIPTIONS: Record<mediation_outcome, string> = {
  RESOLVED: 'Every participant accepted the same resolution version',
  PARTIALLY_RESOLVED: 'Some agreements were acknowledged; other concerns remain',
  UNRESOLVED: 'Mediation ended without a mutually accepted resolution',
  WITHDRAWN: 'The request or participation was withdrawn',
  DECLINED: 'Mediation was not approved, or an essential participant declined',
  ESCALATED: 'Leadership review is needed instead',
};

export async function recordEvent(
  caseId: string,
  actorId: string | null,
  type: string,
  metadata?: Prisma.InputJsonObject,
  tx: Tx = db,
): Promise<void> {
  await tx.mediation_events.create({
    data: {
      case_id: caseId, actor_id: actorId, type, metadata,
    },
  });
}

/**
 * Moves a case from one of `from` to `to`, applying `data` with it. The change is a compare-and-set on the status the
 * case had when read, and its audit event is written in the same transaction, together with anything `alsoDo` writes.
 * Returns false, changing nothing, when the case is not in an allowed status (a stale button, a double click or a
 * concurrent action).
 */
export async function transition(
  caseId: string,
  from: mediation_status[],
  to: mediation_status,
  actorId: string | null,
  type: string,
  data: CaseUpdate = {},
  alsoDo?: (tx: Tx) => Promise<void>,
): Promise<boolean> {
  const current = await db.mediation_cases.findUnique({ where: { id: caseId }, select: { status: true } });
  if (!current || !from.includes(current.status) || !TRANSITIONS[current.status].includes(to)) return false;
  return db.$transaction(async tx => {
    const { count } = await tx.mediation_cases.updateMany({
      where: { id: caseId, status: current.status },
      data: { ...data, status: to },
    });
    if (count === 0) return false;
    await tx.mediation_events.create({
      data: {
        case_id: caseId, actor_id: actorId, type, from_status: current.status, to_status: to,
      },
    });
    if (alsoDo) await alsoDo(tx);
    return true;
  });
}

/** Throws the standard refusal when a case has moved on from what a control expected. */
export function requireStatus(data: CaseData, statuses: mediation_status[]): void {
  if (!statuses.includes(data.case.status)) {
    throw new MediationError(`This case is now "${STATUS_LABELS[data.case.status]}", so that is no longer available.`);
  }
}

async function setParticipantStatus(
  participantId: string,
  from: mediation_participation[],
  to: mediation_participation,
  data: Prisma.mediation_participantsUpdateManyMutationInput = {},
): Promise<boolean> {
  const { count } = await db.mediation_participants.updateMany({
    where: { id: participantId, status: { in: from } },
    data: { ...data, status: to },
  });
  return count > 0;
}

// ---------------------------------------------------------------------------------------------------------------------
// People and access

/** The configured mediators: the primary mediator first. */
export function authorizedMediators(): string[] {
  return [...new Set([env.MEDIATION_PRIMARY_MEDIATOR_ID, ...env.MEDIATION_MEDIATOR_IDS].filter(Boolean))];
}

export const isMediator = (userId: string): boolean => authorizedMediators().includes(userId);

export function participantOf(data: CaseData, userId: string): mediation_participants | null {
  return data.participants.find(participant => participant.discord_id === userId) ?? null;
}

export const reporterOf = (data: CaseData): mediation_participants | undefined => data.participants
  .find(participant => participant.role === 'REPORTER');

export const respondentsOf = (data: CaseData): mediation_participants[] => data.participants
  .filter(participant => participant.role === 'RESPONDENT');

/** Participants taking part in mediation: they submitted a statement and have not withdrawn. */
export const activeParticipants = (data: CaseData): mediation_participants[] => data.participants
  .filter(participant => participant.status === 'SUBMITTED' && participant.discord_id);

/** The case's mediators who are still authorized and not involved in the dispute. */
export function caseStaff(data: CaseData): string[] {
  return [data.case.mediator_id, ...data.case.co_mediator_ids]
    .filter((id): id is string => Boolean(id) && isMediator(id as string) && !participantOf(data, id as string));
}

/**
 * Whether someone may see and manage a case as a mediator. Drafts belong to the reporter alone, and someone involved
 * in the dispute never manages it, whatever their role. The primary mediator coordinates every other case, and any
 * uninvolved mediator may pick up a case that has no mediator.
 */
export function canManage(data: CaseData, userId: string): boolean {
  if (!data.case.submitted_at || !isMediator(userId) || participantOf(data, userId)) return false;
  return caseStaff(data).includes(userId)
    || userId === env.MEDIATION_PRIMARY_MEDIATOR_ID
    || !data.case.mediator_id;
}

/** The first authorized mediator who is not involved: the primary mediator unless they are a participant. */
export function pickMediator(data: CaseData): string | null {
  return authorizedMediators().find(id => !participantOf(data, id)) ?? null;
}

export async function loadCase(caseId: string): Promise<CaseData | null> {
  if (!UUID.test(caseId)) return null;
  const found = await db.mediation_cases.findUnique({ where: { id: caseId } });
  if (!found) return null;
  const participants = await db.mediation_participants.findMany({
    where: { case_id: caseId },
    orderBy: [{ role: 'asc' }, { created_at: 'asc' }],
  });
  return { case: found, participants };
}

export async function loadCaseByNumber(guildId: string, caseNumber: number): Promise<CaseData | null> {
  const found = await db.mediation_cases.findUnique({ where: { case_number: caseNumber } });
  return found?.guild_id === guildId ? loadCase(found.id) : null;
}

// ---------------------------------------------------------------------------------------------------------------------
// Intake

/** The reporter's draft in this guild, created if they have none. At most one draft per person (draft_key). */
export async function findOrCreateDraft(guildId: string, reporterId: string): Promise<CaseData> {
  const draftKey = `${guildId}:${reporterId}`;
  const existing = await db.mediation_cases.findUnique({ where: { draft_key: draftKey } });
  let caseId = existing?.id;
  if (!caseId) {
    try {
      caseId = (await db.$transaction(async tx => {
        const row = await tx.mediation_cases.create({
          data: { guild_id: guildId, reporter_id: reporterId, draft_key: draftKey },
        });
        await tx.mediation_participants.create({
          data: {
            case_id: row.id, discord_id: reporterId, role: 'REPORTER', status: 'ACCEPTED',
          },
        });
        await recordEvent(row.id, reporterId, 'CREATED', undefined, tx);
        return row;
      })).id;
    } catch (error) {
      // A concurrent click created the draft first: use that one.
      if ((error as { code?: string }).code !== 'P2002') throw error;
      caseId = (await db.mediation_cases.findUniqueOrThrow({ where: { draft_key: draftKey } })).id;
    }
  }
  return loadCase(caseId) as Promise<CaseData>;
}

export const MAX_RESPONDENTS = 5;

/** Replaces the people the reporter named. Only while the case is a draft. */
export async function setRespondents(data: CaseData, actorId: string, userIds: string[]): Promise<void> {
  requireStatus(data, ['DRAFT']);
  if (userIds.length === 0 || userIds.length > MAX_RESPONDENTS) {
    throw new MediationError(`Choose between 1 and ${MAX_RESPONDENTS} people.`);
  }
  if (userIds.includes(data.case.reporter_id ?? '')) throw new MediationError('You cannot name yourself.');
  const current = respondentsOf(data);
  const remove = current.filter(participant => !userIds.includes(participant.discord_id ?? ''));
  const add = userIds.filter(id => !current.some(participant => participant.discord_id === id));
  await db.$transaction(async tx => {
    await tx.mediation_participants.deleteMany({ where: { id: { in: remove.map(participant => participant.id) } } });
    await tx.mediation_participants.createMany({
      data: add.map(id => ({ case_id: data.case.id, discord_id: id, role: 'RESPONDENT' as mediation_role })),
      skipDuplicates: true,
    });
    await recordEvent(data.case.id, actorId, 'PARTICIPANTS_SET', { count: userIds.length }, tx);
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// Statements

export const STATEMENT_FIELDS = [
  'account', 'impact', 'corrections', 'context', 'concerns', 'desired_resolution',
] as const;
export type StatementField = typeof STATEMENT_FIELDS[number];

export const ROLE_FIELDS: Record<mediation_role, StatementField[]> = {
  REPORTER: ['account', 'impact', 'desired_resolution'],
  RESPONDENT: ['account', 'corrections', 'context', 'concerns', 'desired_resolution'],
};

const REQUIRED_FIELDS: Record<mediation_role, StatementField[]> = {
  REPORTER: ['account', 'impact', 'desired_resolution'],
  RESPONDENT: ['account', 'desired_resolution'],
};

export const FIELD_LABELS: Record<StatementField, string> = {
  account: 'What happened',
  impact: 'How this affected you',
  corrections: 'Corrections or disagreements',
  context: 'Additional context',
  concerns: 'Your own concerns',
  desired_resolution: 'Desired resolution',
};

export async function latestStatement(participantId: string): Promise<mediation_statements | null> {
  return db.mediation_statements.findFirst({ where: { participant_id: participantId }, orderBy: { version: 'desc' } });
}

/** Every version of a participant's statement, newest first. */
export async function statementsOf(participantId: string): Promise<mediation_statements[]> {
  return db.mediation_statements.findMany({ where: { participant_id: participantId }, orderBy: { version: 'desc' } });
}

/** Whether a participant may edit their statement right now. */
export function canEditStatement(data: CaseData, participant: mediation_participants): boolean {
  if (participant.role === 'REPORTER') return ['DRAFT', 'AWAITING_REPORTER_INFORMATION'].includes(data.case.status);
  return participant.status === 'ACCEPTED' && data.case.status === 'AWAITING_RESPONDENT';
}

/**
 * Saves one field of the participant's draft statement. Editing a confirmed statement starts the next version from a
 * copy of it, so every submitted version stays on record.
 */
export async function saveStatementField(
  data: CaseData,
  participant: mediation_participants,
  field: StatementField,
  value: string,
): Promise<mediation_statements> {
  if (!ROLE_FIELDS[participant.role].includes(field)) throw new MediationError('That is not part of your statement.');
  if (!canEditStatement(data, participant)) throw new MediationError('Your statement cannot be edited at this stage.');
  const latest = await latestStatement(participant.id);
  if (latest && !latest.confirmed_at) {
    return db.mediation_statements.update({ where: { id: latest.id }, data: { [field]: value } });
  }
  const carried = Object.fromEntries(STATEMENT_FIELDS.map(key => [key, latest?.[key] ?? null]));
  return db.mediation_statements.create({
    data: {
      ...carried,
      [field]: value,
      case_id: data.case.id,
      participant_id: participant.id,
      version: (latest?.version ?? 0) + 1,
    },
  });
}

/** What still has to be filled in before the participant can submit. */
export function missingForSubmission(
  data: CaseData,
  participant: mediation_participants,
  statement: mediation_statements | null,
): string[] {
  const missing = REQUIRED_FIELDS[participant.role]
    .filter(field => !statement?.[field]?.trim())
    .map(field => FIELD_LABELS[field]);
  if (participant.role === 'REPORTER' && respondentsOf(data).length === 0) missing.unshift('Who is involved');
  return missing;
}

/** True when every respondent has answered and at least one submitted a statement. */
function respondentsReady(data: CaseData): boolean {
  const respondents = respondentsOf(data);
  return respondents.some(participant => participant.status === 'SUBMITTED')
    && !respondents.some(participant => ['PENDING', 'INVITED', 'ACCEPTED'].includes(participant.status));
}

/** Moves the case to READY_FOR_MEDIATION once every respondent has answered. Returns whether it moved. */
export async function advanceIfReady(caseId: string, actorId: string | null): Promise<boolean> {
  const data = await loadCase(caseId) as CaseData;
  if (data.case.status !== 'AWAITING_RESPONDENT' || !respondentsReady(data)) return false;
  return transition(caseId, ['AWAITING_RESPONDENT'], 'READY_FOR_MEDIATION', actorId, 'RESPONDENTS_READY');
}

export type SubmitResult = { mediatorId: string | null; ready: boolean };

/**
 * Confirms the participant's latest statement version. A reporter's confirmation submits the case for review and
 * assigns the mediator who receives it; a respondent's marks their statement ready. Returns null when a double click
 * or another action already handled it.
 */
export async function submitStatement(
  data: CaseData,
  participant: mediation_participants,
): Promise<SubmitResult | null> {
  if (!canEditStatement(data, participant)) {
    throw new MediationError('Your statement cannot be submitted at this stage.');
  }
  const statement = await latestStatement(participant.id);
  const missing = missingForSubmission(data, participant, statement);
  if (!statement || missing.length > 0) throw new MediationError(`Please fill in: ${missing.join(', ')}.`);
  const now = new Date();
  const confirm = (tx: Tx) => tx.mediation_statements
    .updateMany({ where: { id: statement.id, confirmed_at: null }, data: { confirmed_at: now } })
    .then(() => undefined);
  const actorId = participant.discord_id;

  if (participant.role === 'REPORTER') {
    const mediatorId = data.case.mediator_id ?? pickMediator(data);
    const moved = await transition(
      data.case.id,
      ['DRAFT', 'AWAITING_REPORTER_INFORMATION'],
      'AWAITING_MEDIATOR_REVIEW',
      actorId,
      'SUBMITTED',
      {
        draft_key: null, submitted_at: data.case.submitted_at ?? now, mediator_id: mediatorId, info_request: null,
      },
      async tx => {
        await confirm(tx);
        await tx.mediation_participants.updateMany({
          where: { id: participant.id },
          data: { status: 'SUBMITTED', submitted_at: now },
        });
      },
    );
    return moved ? { mediatorId, ready: false } : null;
  }

  const marked = await db.$transaction(async tx => {
    const { count } = await tx.mediation_participants.updateMany({
      where: { id: participant.id, status: 'ACCEPTED' },
      data: { status: 'SUBMITTED', submitted_at: now },
    });
    if (count === 0) return false;
    await confirm(tx);
    await recordEvent(data.case.id, actorId, 'STATEMENT_SUBMITTED', { version: statement.version }, tx);
    return true;
  });
  if (!marked) return null;
  return { mediatorId: data.case.mediator_id, ready: await advanceIfReady(data.case.id, actorId) };
}

export type WithdrawResult = 'case-withdrawn' | 'participant-withdrawn' | null;

/**
 * A participant withdraws. A reporter withdrawing before approval ends the case as Withdrawn. Otherwise only their
 * participation stops and the mediator decides what happens next. Withdrawal never implies anything about anyone.
 */
export async function withdraw(data: CaseData, participant: mediation_participants): Promise<WithdrawResult> {
  if (data.case.status === 'CLOSED' || ['DECLINED', 'WITHDRAWN'].includes(participant.status)) {
    throw new MediationError('You are no longer taking part in this case.');
  }
  const now = new Date();
  const actorId = participant.discord_id;
  if (participant.role === 'REPORTER' && REVIEW_STATUSES.includes(data.case.status)) {
    const closed = await transition(data.case.id, REVIEW_STATUSES, 'CLOSED', actorId, 'WITHDRAWN', {
      outcome: 'WITHDRAWN', closed_at: now, draft_key: null,
    }, async tx => {
      await tx.mediation_participants.updateMany({
        where: { id: participant.id },
        data: { status: 'WITHDRAWN', withdrawn_at: now },
      });
    });
    return closed ? 'case-withdrawn' : null;
  }
  const changed = await setParticipantStatus(
    participant.id,
    ['PENDING', 'INVITED', 'ACCEPTED', 'SUBMITTED'],
    'WITHDRAWN',
    { withdrawn_at: now },
  );
  if (!changed) return null;
  await recordEvent(data.case.id, actorId, 'PARTICIPANT_WITHDRAWN', { role: participant.role });
  await advanceIfReady(data.case.id, actorId);
  return 'participant-withdrawn';
}

// ---------------------------------------------------------------------------------------------------------------------
// Mediator review and respondents

export async function approve(data: CaseData, actorId: string): Promise<boolean> {
  return transition(data.case.id, ['AWAITING_MEDIATOR_REVIEW'], 'AWAITING_RESPONDENT', actorId, 'APPROVED', {
    approved_at: new Date(),
  });
}

export async function requestInformation(data: CaseData, actorId: string, request: string): Promise<boolean> {
  return transition(
    data.case.id,
    ['AWAITING_MEDIATOR_REVIEW'],
    'AWAITING_REPORTER_INFORMATION',
    actorId,
    'INFORMATION_REQUESTED',
    { info_request: request },
  );
}

/** Assigns the lead mediator and any co-mediators. Each must be authorized and not involved in the dispute. */
export async function assignMediators(
  data: CaseData,
  actorId: string,
  leadId: string,
  coIds: string[],
): Promise<void> {
  const chosen = [leadId, ...coIds];
  if (chosen.some(id => !isMediator(id))) throw new MediationError('Only authorized mediators can be assigned.');
  if (chosen.some(id => participantOf(data, id))) {
    throw new MediationError('Someone involved in this dispute cannot mediate it.');
  }
  requireStatus(data, Object.keys(TRANSITIONS).filter(status => status !== 'CLOSED') as mediation_status[]);
  const coMediators = [...new Set(coIds.filter(id => id !== leadId))];
  await db.mediation_cases.update({
    where: { id: data.case.id },
    data: { mediator_id: leadId, co_mediator_ids: coMediators },
  });
  await recordEvent(data.case.id, actorId, 'MEDIATOR_ASSIGNED', { co_mediators: coMediators.length });
}

export async function escalate(data: CaseData, actorId: string, reason: string): Promise<boolean> {
  return transition(
    data.case.id,
    Object.keys(TRANSITIONS).filter(status => TRANSITIONS[status as mediation_status].includes('ESCALATED')) as
      mediation_status[],
    'ESCALATED',
    actorId,
    'ESCALATED',
    { outcome_reason: reason, paused_from: null },
  );
}

export async function markInvited(
  data: CaseData,
  participant: mediation_participants,
  actorId: string,
): Promise<boolean> {
  const invited = await setParticipantStatus(participant.id, ['PENDING'], 'INVITED', { invited_at: new Date() });
  if (invited) await recordEvent(data.case.id, actorId, 'INVITED');
  return invited;
}

/** A respondent accepts or declines the invitation. Declining is recorded without any conclusion about them. */
export async function answerInvitation(
  data: CaseData,
  participant: mediation_participants,
  accept: boolean,
): Promise<boolean> {
  requireStatus(data, ['AWAITING_RESPONDENT']);
  const answered = await setParticipantStatus(participant.id, ['INVITED'], accept ? 'ACCEPTED' : 'DECLINED', {
    responded_at: new Date(),
  });
  if (!answered) return false;
  await recordEvent(data.case.id, participant.discord_id, accept ? 'INVITATION_ACCEPTED' : 'INVITATION_DECLINED');
  if (!accept) await advanceIfReady(data.case.id, participant.discord_id);
  return true;
}

export async function setPaused(data: CaseData, actorId: string, pause: boolean): Promise<boolean> {
  if (pause) {
    return transition(data.case.id, ACTIVE_STATUSES, 'PAUSED', actorId, 'PAUSED', { paused_from: data.case.status });
  }
  return transition(
    data.case.id,
    ['PAUSED'],
    data.case.paused_from ?? 'IN_MEDIATION',
    actorId,
    'RESUMED',
    { paused_from: null },
  );
}

export async function startSharedMediation(data: CaseData, actorId: string): Promise<boolean> {
  return transition(data.case.id, ['READY_FOR_MEDIATION'], 'IN_MEDIATION', actorId, 'MEDIATION_STARTED', {
    mediation_started_at: new Date(),
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// Evidence

export const EVIDENCE_MAX_BYTES = 10 * 1024 * 1024;
export const EVIDENCE_TYPES = [
  'image/png', 'image/jpeg', 'image/gif', 'image/webp', 'application/pdf', 'text/plain',
];
const MESSAGE_LINK = /^https:\/\/(?:(?:ptb|canary)\.)?discord(?:app)?\.com\/channels\/(\d{17,20})\/(\d{17,20})\/(\d{17,20})\/?$/; // eslint-disable-line max-len

/** Parses a Discord message link in this guild. Links are only ever stored, never fetched. */
export function parseMessageLink(link: string, guildId: string): { channelId: string; messageId: string } | null {
  const match = MESSAGE_LINK.exec(link.trim());
  if (match?.[1] !== guildId) return null;
  return { channelId: match[2], messageId: match[3] };
}

/** Refusal for a file that is too large or of a type mediation does not accept, or null when it is acceptable. */
export function fileRefusal(name: string, contentType: string | null, size: number): string | null {
  const type = (contentType ?? '').split(';')[0].trim().toLowerCase();
  if (!EVIDENCE_TYPES.includes(type)) return `${name}: only images, PDFs and plain text files can be added.`;
  if (size > EVIDENCE_MAX_BYTES) return `${name}: files can be at most 10 MB.`;
  return null;
}

export type EvidenceInput = Pick<mediation_evidence, 'kind' | 'description'>
& Partial<Pick<mediation_evidence, 'text' | 'link' | 'channel_id' | 'message_id' | 'file_name' | 'content_type'
| 'size_bytes'>>;

export function canAddEvidence(data: CaseData, participant: mediation_participants): boolean {
  return data.case.status !== 'CLOSED' && !['DECLINED', 'WITHDRAWN', 'PENDING'].includes(participant.status);
}

export async function addEvidence(
  data: CaseData,
  participant: mediation_participants,
  input: EvidenceInput,
): Promise<mediation_evidence> {
  if (!canAddEvidence(data, participant)) throw new MediationError('Evidence can no longer be added to this case.');
  if (input.kind === 'LINK' && !parseMessageLink(input.link ?? '', data.case.guild_id)) {
    throw new MediationError('Please give a link to a message in this server (right-click a message, Copy '
      + 'Message Link).');
  }
  const evidence = await db.mediation_evidence.create({
    data: { ...input, case_id: data.case.id, participant_id: participant.id },
  });
  await recordEvent(data.case.id, participant.discord_id, 'EVIDENCE_ADDED', { kind: input.kind });
  return evidence;
}

/** The evidence on record, optionally for one participant, oldest first. Removed items are not listed. */
export async function listEvidence(caseId: string, participantId?: string): Promise<mediation_evidence[]> {
  return db.mediation_evidence.findMany({
    where: { case_id: caseId, removed_at: null, ...(participantId ? { participant_id: participantId } : {}) },
    orderBy: { created_at: 'asc' },
  });
}

/**
 * Removes a participant's own evidence. Before the case was submitted nobody else has seen it, so it is deleted; after
 * that it stays on record as removed, attributed to the participant, and is no longer listed.
 */
export async function removeEvidence(
  data: CaseData,
  participant: mediation_participants,
  evidenceId: string,
): Promise<mediation_evidence | null> {
  if (!UUID.test(evidenceId)) return null;
  const evidence = await db.mediation_evidence.findFirst({
    where: {
      id: evidenceId, case_id: data.case.id, participant_id: participant.id, removed_at: null,
    },
  });
  if (!evidence) return null;
  if (data.case.submitted_at) {
    await db.mediation_evidence.update({ where: { id: evidence.id }, data: { removed_at: new Date() } });
  } else {
    await db.mediation_evidence.delete({ where: { id: evidence.id } });
  }
  await recordEvent(data.case.id, participant.discord_id, 'EVIDENCE_REMOVED', { kind: evidence.kind });
  return evidence;
}

// ---------------------------------------------------------------------------------------------------------------------
// Mediator-written documents: the invitation summary, the shared case overview and resolution proposals

export type DocumentContent = Record<string, string>;
export type Section = { key: string; label: string; required?: boolean; max?: number };

const DISPUTED_CLAIMS = 'Disputed claims';

export const DOCUMENT_SECTIONS: Record<mediation_document_kind, Section[]> = {
  INVITATION: [{ key: 'concerns', label: 'Concerns to share with the other participants', required: true }],
  OVERVIEW: [
    { key: 'background', label: 'Background', required: true },
    { key: 'agreed_facts', label: 'Agreed facts' },
    { key: 'disputed_claims', label: DISPUTED_CLAIMS },
    { key: 'concerns', label: 'Concerns raised by each participant' },
    { key: 'desired_outcomes', label: 'Desired outcomes' },
    { key: 'questions', label: 'Questions to address' },
    { key: 'common_ground', label: 'Potential common ground' },
  ],
  RESOLUTION: [
    { key: 'summary', label: 'Summary of the issue', required: true },
    { key: 'agreements', label: 'Areas of agreement' },
    { key: 'addressed', label: 'Concerns that have been addressed' },
    { key: 'commitments', label: 'Proposed commitments' },
    { key: 'disagreements', label: 'Remaining disagreements' },
    { key: 'expectations', label: 'Future communication expectations' },
    { key: 'notes', label: 'Additional notes from the mediator' },
    { key: 'follow_up', label: 'Follow-up date (YYYY-MM-DD)', max: 10 },
  ],
};

/** How each document's sections are split across forms (Discord allows five fields per form). */
export const DOCUMENT_PARTS: Record<mediation_document_kind, string[][]> = {
  INVITATION: [['concerns']],
  OVERVIEW: [
    ['background', 'agreed_facts', 'disputed_claims', 'concerns', 'desired_outcomes'],
    ['questions', 'common_ground'],
  ],
  RESOLUTION: [
    ['summary', 'agreements', 'addressed', 'commitments', 'disagreements'],
    ['expectations', 'notes', 'follow_up'],
  ],
};

export const DOCUMENT_TITLES: Record<mediation_document_kind, string> = {
  INVITATION: 'Summary of concerns',
  OVERVIEW: 'Shared case overview',
  RESOLUTION: 'Proposed resolution',
};

export const contentOf = (document: mediation_documents | null): DocumentContent => (
  (document?.content ?? {}) as DocumentContent
);

export async function draftDocument(caseId: string, kind: mediation_document_kind) {
  return db.mediation_documents.findFirst({ where: { case_id: caseId, kind, status: 'DRAFT' } });
}

/** The version participants currently see: the latest published or final one. */
export async function currentDocument(caseId: string, kind: mediation_document_kind) {
  return db.mediation_documents.findFirst({
    where: { case_id: caseId, kind, status: { in: ['PUBLISHED', 'FINAL'] } },
    orderBy: { version: 'desc' },
  });
}

/**
 * Saves sections of the mediator's draft. A new draft starts from the current version, or from `seed` when there is
 * none, and becomes the next version number when published.
 */
export async function saveDocument(
  caseId: string,
  kind: mediation_document_kind,
  sections: DocumentContent,
  actorId: string,
  seed: DocumentContent = {},
): Promise<mediation_documents> {
  const draft = await draftDocument(caseId, kind);
  if (draft) {
    return db.mediation_documents.update({
      where: { id: draft.id },
      data: { content: { ...contentOf(draft), ...sections } },
    });
  }
  const current = await currentDocument(caseId, kind);
  const latest = await db.mediation_documents.findFirst({
    where: { case_id: caseId, kind },
    orderBy: { version: 'desc' },
  });
  const created = await db.mediation_documents.create({
    data: {
      case_id: caseId,
      kind,
      version: (latest?.version ?? 0) + 1,
      content: { ...(current ? contentOf(current) : seed), ...sections },
      created_by: actorId,
    },
  });
  await recordEvent(caseId, actorId, 'DOCUMENT_DRAFTED', { kind, version: created.version });
  return created;
}

/** Section labels whose text differs between two versions. */
export function changedSections(
  kind: mediation_document_kind,
  before: DocumentContent | null,
  after: DocumentContent,
): string[] {
  return DOCUMENT_SECTIONS[kind]
    .filter(section => (before?.[section.key] ?? '').trim() !== (after[section.key] ?? '').trim())
    .map(section => section.label);
}

/**
 * Publishes the draft as the current version, superseding the previous one. Responses stay attached to the version
 * they were given for, so a changed version needs everyone to respond again. Returns null when there is nothing to
 * publish (no draft, or a double click already published it).
 */
export async function publishDocument(
  caseId: string,
  kind: mediation_document_kind,
  actorId: string,
): Promise<mediation_documents | null> {
  const draft = await draftDocument(caseId, kind);
  if (!draft) return null;
  const missing = DOCUMENT_SECTIONS[kind].filter(section => section.required && !contentOf(draft)[section.key]?.trim());
  if (missing.length > 0) {
    throw new MediationError(`Please fill in: ${missing.map(section => section.label).join(', ')}.`);
  }
  const previous = await currentDocument(caseId, kind);
  const changed = changedSections(kind, previous ? contentOf(previous) : null, contentOf(draft));
  return db.$transaction(async tx => {
    const { count } = await tx.mediation_documents.updateMany({
      where: { id: draft.id, status: 'DRAFT' },
      data: { status: 'PUBLISHED', published_at: new Date(), changed },
    });
    if (count === 0) return null;
    await tx.mediation_documents.updateMany({
      where: {
        case_id: caseId, kind, status: 'PUBLISHED', id: { not: draft.id },
      },
      data: { status: 'SUPERSEDED' },
    });
    await recordEvent(caseId, actorId, 'DOCUMENT_PUBLISHED', { kind, version: draft.version }, tx);
    return { ...draft, status: 'PUBLISHED' as const, changed };
  });
}

/** Who answers a document: the reporter reviews the invitation summary; active participants answer the rest. */
export function respondersOf(data: CaseData, kind: mediation_document_kind): mediation_participants[] {
  if (kind === 'INVITATION') return data.participants.filter(participant => participant.role === 'REPORTER');
  return activeParticipants(data);
}

export type RespondResult = { document: mediation_documents; stale: boolean };

/**
 * Records a participant's own decision on a published version, replacing their earlier decision on that version.
 * A decision on a version that has been replaced or finalized is refused as stale.
 */
export async function respond(
  data: CaseData,
  participant: mediation_participants,
  documentId: string,
  response: mediation_response,
  note: string | null,
): Promise<RespondResult> {
  const document = UUID.test(documentId)
    ? await db.mediation_documents.findUnique({ where: { id: documentId } })
    : null;
  if (document?.case_id !== data.case.id) {
    throw new MediationError('That proposal is not part of this case.');
  }
  if (!respondersOf(data, document.kind).some(responder => responder.id === participant.id)) {
    throw new MediationError('Only the participants asked to review this can answer it.');
  }
  if (document.status !== 'PUBLISHED') return { document, stale: true };
  await db.mediation_responses.upsert({
    where: { document_id_participant_id: { document_id: document.id, participant_id: participant.id } },
    create: {
      case_id: data.case.id,
      document_id: document.id,
      participant_id: participant.id,
      response,
      note,
    },
    update: { response, note },
  });
  await recordEvent(data.case.id, participant.discord_id, 'RESPONSE', {
    kind: document.kind, version: document.version, response,
  });
  return { document, stale: false };
}

export async function responsesTo(documentId: string): Promise<mediation_responses[]> {
  return db.mediation_responses.findMany({ where: { document_id: documentId } });
}

// ---------------------------------------------------------------------------------------------------------------------
// Structured mediation records

type ItemTypeInfo = { label: string; plural: string; ack: 'all' | 'responsible' | 'none' };

export const ITEM_TYPES: Record<mediation_item_type, ItemTypeInfo> = {
  AGREED_FACT: { label: 'Agreed fact', plural: 'Agreed facts', ack: 'all' },
  DISPUTED_CLAIM: { label: 'Disputed claim', plural: DISPUTED_CLAIMS, ack: 'none' },
  RESOLVED_CONCERN: { label: 'Resolved concern', plural: 'Resolved concerns', ack: 'all' },
  UNRESOLVED_CONCERN: { label: 'Unresolved concern', plural: 'Unresolved concerns', ack: 'none' },
  COMMITMENT: { label: 'Proposed commitment', plural: 'Proposed commitments', ack: 'responsible' },
};

export type ItemWithAcks = mediation_items & { acks: mediation_item_acks[] };

/** Whether everyone who has to acknowledge a record has done so. Records needing nobody are never "acknowledged". */
export const isAcknowledged = (item: ItemWithAcks): boolean => item.participant_ids.length > 0
  && item.participant_ids.every(id => item.acks.some(ack => ack.participant_id === id));

export async function listItems(caseId: string): Promise<ItemWithAcks[]> {
  const items = await db.mediation_items.findMany({
    where: { case_id: caseId, removed_at: null },
    orderBy: { position: 'asc' },
  });
  const acks = await db.mediation_item_acks.findMany({ where: { item_id: { in: items.map(item => item.id) } } });
  return items.map(item => ({ ...item, acks: acks.filter(ack => ack.item_id === item.id) }));
}

/** One record with its acknowledgments, including a removed one. */
export async function itemWithAcks(itemId: string): Promise<ItemWithAcks> {
  const item = await db.mediation_items.findUniqueOrThrow({ where: { id: itemId } });
  return { ...item, acks: await db.mediation_item_acks.findMany({ where: { item_id: itemId } }) };
}

export async function findItem(data: CaseData, itemId: string): Promise<mediation_items> {
  const item = UUID.test(itemId) ? await db.mediation_items.findUnique({ where: { id: itemId } }) : null;
  if (item?.case_id !== data.case.id || item.removed_at) {
    throw new MediationError('That record no longer exists.');
  }
  return item;
}

export async function addItem(
  data: CaseData,
  type: mediation_item_type,
  content: string,
  responsibleId: string | null,
  actorId: string,
): Promise<mediation_items> {
  requireStatus(data, SHARED_STATUSES);
  const active = activeParticipants(data);
  const { ack } = ITEM_TYPES[type];
  if (ack === 'responsible' && !active.some(participant => participant.id === responsibleId)) {
    throw new MediationError('Choose the participant responsible for this commitment.');
  }
  let participantIds: string[] = [];
  if (ack === 'all') participantIds = active.map(participant => participant.id);
  if (ack === 'responsible') participantIds = [responsibleId as string];
  const last = await db.mediation_items.findFirst({ where: { case_id: data.case.id }, orderBy: { position: 'desc' } });
  const item = await db.mediation_items.create({
    data: {
      case_id: data.case.id,
      type,
      content,
      participant_ids: participantIds,
      position: (last?.position ?? 0) + 1,
      created_by: actorId,
    },
  });
  await recordEvent(data.case.id, actorId, 'ITEM_ADDED', { type });
  return item;
}

/** Changes a record's text. Earlier acknowledgments were of different text, so they are removed. */
export async function editItem(data: CaseData, item: mediation_items, content: string, actorId: string) {
  return db.$transaction(async tx => {
    await tx.mediation_item_acks.deleteMany({ where: { item_id: item.id } });
    const updated = await tx.mediation_items.update({ where: { id: item.id }, data: { content } });
    await recordEvent(data.case.id, actorId, 'ITEM_EDITED', { type: item.type }, tx);
    return updated;
  });
}

export async function removeItem(data: CaseData, item: mediation_items, actorId: string): Promise<void> {
  await db.mediation_items.update({ where: { id: item.id }, data: { removed_at: new Date() } });
  await recordEvent(data.case.id, actorId, 'ITEM_REMOVED', { type: item.type });
}

/** Swaps a record with its neighbour above (-1) or below (1). Returns false at either end. */
export async function moveItem(data: CaseData, item: mediation_items, direction: -1 | 1): Promise<boolean> {
  const items = await listItems(data.case.id);
  const index = items.findIndex(entry => entry.id === item.id);
  const neighbour = items[index + direction];
  if (index < 0 || !neighbour) return false;
  await db.$transaction(async tx => {
    await tx.mediation_items.update({ where: { id: item.id }, data: { position: neighbour.position } });
    await tx.mediation_items.update({ where: { id: neighbour.id }, data: { position: item.position } });
  });
  return true;
}

/** A participant explicitly acknowledges a record they were asked to. Repeated clicks change nothing. */
export async function acknowledgeItem(
  data: CaseData,
  item: mediation_items,
  participant: mediation_participants,
): Promise<'acknowledged' | 'already' | 'not-asked'> {
  if (!item.participant_ids.includes(participant.id)) return 'not-asked';
  const { count } = await db.mediation_item_acks.createMany({
    data: [{ item_id: item.id, participant_id: participant.id }],
    skipDuplicates: true,
  });
  if (count === 0) return 'already';
  await recordEvent(data.case.id, participant.discord_id, 'ITEM_ACKNOWLEDGED', { type: item.type });
  return 'acknowledged';
}

// ---------------------------------------------------------------------------------------------------------------------
// Where TripBot's messages are, so they can be kept up to date

export async function setControlMessage(participantId: string, messageId: string): Promise<void> {
  await db.mediation_participants.update({ where: { id: participantId }, data: { message_id: messageId } });
}

export async function setItemMessage(itemId: string, messageId: string): Promise<void> {
  await db.mediation_items.update({ where: { id: itemId }, data: { message_id: messageId } });
}

export async function setDocumentMessage(documentId: string, messageId: string): Promise<void> {
  await db.mediation_documents.update({ where: { id: documentId }, data: { message_id: messageId } });
}

// ---------------------------------------------------------------------------------------------------------------------
// Participant requests and housekeeping

const SIGNAL_WINDOW_MS = 10 * 60 * 1000;

/**
 * Records a participant's request to their mediator (a private talk, a break, readiness to discuss a resolution).
 * Returns false, recording nothing, when they sent the same request in the last ten minutes, so a double click or a
 * repeated click does not ping the mediator again.
 */
export async function recordSignal(caseId: string, actorId: string, kind: string, now = new Date()): Promise<boolean> {
  const recent = await db.mediation_events.findMany({
    where: {
      case_id: caseId,
      actor_id: actorId,
      type: 'SIGNAL',
      created_at: { gte: new Date(now.getTime() - SIGNAL_WINDOW_MS) },
    },
  });
  if (recent.some(event => (event.metadata as { kind?: string } | null)?.kind === kind)) return false;
  await recordEvent(caseId, actorId, 'SIGNAL', { kind });
  return true;
}

/** Records that a participant left the server. Returns false when that was already recorded, so mediators hear once. */
export async function noteDeparture(caseId: string, participantId: string): Promise<boolean> {
  const events = await db.mediation_events.findMany({ where: { case_id: caseId, type: 'PARTICIPANT_LEFT_SERVER' } });
  if (events.some(event => (event.metadata as { participant?: string } | null)?.participant === participantId)) {
    return false;
  }
  await recordEvent(caseId, null, 'PARTICIPANT_LEFT_SERVER', { participant: participantId });
  return true;
}

/** Cases whose channel access the hourly check re-applies: open ones, and those closed in the last week. */
export async function casesToReconcile(now: Date): Promise<mediation_cases[]> {
  return db.mediation_cases.findMany({
    where: {
      content_purged_at: null,
      OR: [{ status: { not: 'CLOSED' } }, { closed_at: { gte: new Date(now.getTime() - 7 * DAY_MS) } }],
    },
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// Private notes

export async function addNote(data: CaseData, authorId: string, content: string): Promise<void> {
  await db.mediation_notes.create({ data: { case_id: data.case.id, author_id: authorId, content } });
  await recordEvent(data.case.id, authorId, 'NOTE_ADDED');
}

export async function listNotes(caseId: string): Promise<mediation_notes[]> {
  return db.mediation_notes.findMany({ where: { case_id: caseId }, orderBy: { created_at: 'asc' } });
}

// ---------------------------------------------------------------------------------------------------------------------
// Closing and follow-up

/** Parses a YYYY-MM-DD follow-up date, which must be in the future and within two years. Empty means none. */
export function parseFollowUpDate(text: string, now = new Date()): Date | null {
  const value = text.trim();
  if (!value) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  const date = match ? new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12)) : null;
  if (date?.toISOString().slice(0, 10) !== value) {
    throw new MediationError('Write the follow-up date as YYYY-MM-DD, for example 2027-03-01.');
  }
  if (date.getTime() <= now.getTime() || date.getTime() > now.getTime() + 2 * 365 * DAY_MS) {
    throw new MediationError('The follow-up date must be in the future and within two years.');
  }
  return date;
}

/** Why a case cannot be closed with this outcome, or null when it can. */
export async function closeRefusal(data: CaseData, outcome: mediation_outcome): Promise<string | null> {
  if (outcome === 'RESOLVED') {
    const resolution = await currentDocument(data.case.id, 'RESOLUTION');
    const active = activeParticipants(data);
    if (!resolution || active.length < 2) {
      return 'A case is resolved only when every participant accepted a published resolution.';
    }
    const responses = await responsesTo(resolution.id);
    const agreed = active.every(participant => responses
      .some(entry => entry.participant_id === participant.id && entry.response === 'AGREE'));
    return agreed ? null : `Not every participant has agreed to resolution version ${resolution.version}.`;
  }
  if (outcome === 'PARTIALLY_RESOLVED') {
    const acknowledged = (await listItems(data.case.id)).some(isAcknowledged);
    return acknowledged
      ? null
      : 'A partial resolution needs at least one record every relevant participant acknowledged.';
  }
  return null;
}

/**
 * Closes a case with an outcome. A resolved or partially resolved case finalizes the current resolution version, and
 * a follow-up date schedules a reminder for the mediator. Returns false when the case was already closed.
 */
export async function closeCase(
  data: CaseData,
  actorId: string,
  outcome: mediation_outcome,
  reason: string | null,
  followUpAt: Date | null,
): Promise<boolean> {
  const refusal = await closeRefusal(data, outcome);
  if (refusal) throw new MediationError(refusal);
  const now = new Date();
  const resolution = ['RESOLVED', 'PARTIALLY_RESOLVED'].includes(outcome)
    ? await currentDocument(data.case.id, 'RESOLUTION')
    : null;
  return transition(
    data.case.id,
    Object.keys(TRANSITIONS).filter(status => status !== 'CLOSED') as mediation_status[],
    'CLOSED',
    actorId,
    'CLOSED',
    {
      outcome, outcome_reason: reason, closed_at: now, draft_key: null, paused_from: null,
    },
    async tx => {
      if (resolution?.status === 'PUBLISHED') {
        await tx.mediation_documents.update({
          where: { id: resolution.id },
          data: { status: 'FINAL', finalized_at: now },
        });
      }
      if (followUpAt) {
        await tx.mediation_follow_ups.create({
          data: { case_id: data.case.id, mediator_id: data.case.mediator_id, due_at: followUpAt },
        });
      }
    },
  );
}

export const FOLLOW_UP_LABELS: Record<mediation_follow_up_outcome, string> = {
  FULFILLED: 'Commitments fulfilled',
  MORE_DISCUSSION: 'Additional discussion needed',
  RESCHEDULED: 'Follow-up rescheduled',
  NO_ACTION: 'No further action required',
};

export async function dueFollowUps(now: Date): Promise<mediation_follow_ups[]> {
  return db.mediation_follow_ups.findMany({ where: { status: 'SCHEDULED', due_at: { lte: now } } });
}

export async function openFollowUp(caseId: string): Promise<mediation_follow_ups | null> {
  return db.mediation_follow_ups.findFirst({ where: { case_id: caseId, status: { in: ['SCHEDULED', 'NOTIFIED'] } } });
}

/** Records that the mediator was reminded, so the reminder is sent once. */
export async function markFollowUpNotified(followUp: mediation_follow_ups): Promise<void> {
  await db.mediation_follow_ups.updateMany({
    where: { id: followUp.id, status: 'SCHEDULED' },
    data: { status: 'NOTIFIED', notified_at: new Date() },
  });
  await recordEvent(followUp.case_id, null, 'FOLLOW_UP_DUE');
}

/** The mediator records how a follow-up went. Rescheduling completes this one and schedules the next. */
export async function completeFollowUp(
  data: CaseData,
  actorId: string,
  outcome: mediation_follow_up_outcome,
  rescheduleAt: Date | null,
): Promise<boolean> {
  const followUp = await openFollowUp(data.case.id);
  if (!followUp) return false;
  return db.$transaction(async tx => {
    const { count } = await tx.mediation_follow_ups.updateMany({
      where: { id: followUp.id, status: { in: ['SCHEDULED', 'NOTIFIED'] } },
      data: { status: 'COMPLETED', outcome, completed_at: new Date() },
    });
    if (count === 0) return false;
    if (rescheduleAt) {
      await tx.mediation_follow_ups.create({
        data: { case_id: data.case.id, mediator_id: followUp.mediator_id, due_at: rescheduleAt },
      });
    }
    await recordEvent(data.case.id, actorId, 'FOLLOW_UP_COMPLETED', { outcome }, tx);
    return true;
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// Dashboards

export type DashboardGroup = mediation_status | 'FOLLOW_UP_DUE';
export const DASHBOARD_GROUPS: Array<{ key: string; label: string; statuses: DashboardGroup[] }> = [
  { key: 'review', label: 'Submitted for review', statuses: ['AWAITING_MEDIATOR_REVIEW'] },
  { key: 'info', label: 'Awaiting reporter information', statuses: ['AWAITING_REPORTER_INFORMATION'] },
  { key: 'respondent', label: 'Awaiting respondent', statuses: ['AWAITING_RESPONDENT'] },
  { key: 'ready', label: 'Ready for mediation', statuses: ['READY_FOR_MEDIATION'] },
  { key: 'active', label: 'Active mediation', statuses: ['IN_MEDIATION', 'PROPOSING_RESOLUTION'] },
  { key: 'paused', label: 'Paused mediation', statuses: ['PAUSED'] },
  { key: 'responses', label: 'Awaiting resolution responses', statuses: ['AWAITING_RESOLUTION_RESPONSES'] },
  { key: 'leadership', label: 'Leadership review', statuses: ['ESCALATED'] },
  { key: 'followup', label: 'Follow-up due', statuses: ['FOLLOW_UP_DUE'] },
  { key: 'closed', label: 'Closed cases', statuses: ['CLOSED'] },
];

export type CaseFilters = {
  group?: string;
  mediatorId?: string;
  participantId?: string;
  outcome?: mediation_outcome;
  since?: Date;
};

export type DashboardRow = CaseData & { group: string; followUpDue: boolean };

async function withParticipants(cases: mediation_cases[]): Promise<CaseData[]> {
  const participants = await db.mediation_participants.findMany({
    where: { case_id: { in: cases.map(entry => entry.id) } },
    orderBy: [{ role: 'asc' }, { created_at: 'asc' }],
  });
  return cases.map(entry => ({ case: entry, participants: participants.filter(p => p.case_id === entry.id) }));
}

function groupOf(data: CaseData, followUpDue: boolean): string {
  const status: DashboardGroup = followUpDue ? 'FOLLOW_UP_DUE' : data.case.status;
  return (DASHBOARD_GROUPS.find(group => group.statuses.includes(status)) as { key: string }).key;
}

/** Cases a mediator may manage in this guild, filtered and ordered by dashboard group, newest first within each. */
export async function staffCases(guildId: string, userId: string, filters: CaseFilters, now = new Date()) {
  const participantCaseIds = filters.participantId
    ? (await db.mediation_participants.findMany({ where: { discord_id: filters.participantId } }))
      .map(participant => participant.case_id)
    : undefined;
  const cases = await db.mediation_cases.findMany({
    where: {
      guild_id: guildId,
      submitted_at: { not: null },
      ...(filters.mediatorId ? { mediator_id: filters.mediatorId } : {}),
      ...(filters.outcome ? { outcome: filters.outcome } : {}),
      ...(filters.since ? { created_at: { gte: filters.since } } : {}),
      ...(participantCaseIds ? { id: { in: participantCaseIds } } : {}),
    },
    orderBy: { case_number: 'desc' },
  });
  const manageable = (await withParticipants(cases)).filter(data => canManage(data, userId));
  const followUps = await db.mediation_follow_ups.findMany({
    where: { case_id: { in: manageable.map(data => data.case.id) }, status: { in: ['SCHEDULED', 'NOTIFIED'] } },
  });
  const order = DASHBOARD_GROUPS.map(group => group.key);
  return manageable
    .map(data => {
      const followUpDue = followUps.some(entry => entry.case_id === data.case.id && entry.due_at <= now);
      return { ...data, followUpDue, group: groupOf(data, followUpDue) };
    })
    .filter(row => !filters.group || row.group === filters.group)
    .sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group));
}

/** Cases in this guild that a person took part in, newest first. Never includes other people's drafts. */
export async function participantCases(guildId: string, userId: string): Promise<CaseData[]> {
  const rows = await db.mediation_participants.findMany({ where: { discord_id: userId } });
  const cases = await db.mediation_cases.findMany({
    where: { guild_id: guildId, id: { in: rows.map(row => row.case_id) } },
    orderBy: { case_number: 'desc' },
  });
  // A named person only learns of a case once the mediator invites them.
  return (await withParticipants(cases)).filter(data => participantOf(data, userId)?.status !== 'PENDING');
}

// ---------------------------------------------------------------------------------------------------------------------
// The participant-facing case report: shared information only, generated from stored data, never from notes,
// statements or evidence.

const PADDED = 4;
export const caseLabel = (caseNumber: number): string => `Case #${String(caseNumber).padStart(PADDED, '0')}`;
const mention = (participant: mediation_participants | undefined): string => (participant?.discord_id
  ? `<@${participant.discord_id}>`
  : '[deleted participant]');
const day = (date: Date | null): string => (date ? `<t:${Math.floor(date.getTime() / 1000)}:D>` : 'not reached');

function documentText(kind: mediation_document_kind, content: DocumentContent): string {
  return DOCUMENT_SECTIONS[kind]
    .filter(section => content[section.key]?.trim())
    .map(section => `__${section.label}__\n${content[section.key].trim()}`)
    .join('\n\n');
}

export function renderDocument(document: mediation_documents): string {
  return documentText(document.kind, contentOf(document)) || '*Nothing written yet.*';
}

const RESPONSE_LABELS: Record<mediation_response, string> = {
  AGREE: 'Agrees',
  CHANGES: 'Would like changes',
  DISAGREE: 'Does not agree',
};

export function responseLine(participant: mediation_participants, responses: mediation_responses[]): string {
  const response = responses.find(entry => entry.participant_id === participant.id);
  return `- ${mention(participant)}: ${response ? RESPONSE_LABELS[response.response] : 'No response'}`;
}

function itemLines(data: CaseData, items: ItemWithAcks[]): string {
  return items.map(item => {
    const responsible = item.type === 'COMMITMENT'
      ? `${mention(data.participants.find(p => p.id === item.participant_ids[0]))}: `
      : '';
    return `- ${responsible}${item.content}`;
  }).join('\n');
}

/**
 * The starting text of a resolution, built from the records: the mediator edits it before publishing. Commitments
 * stay proposals until the responsible participant accepts them.
 */
export function resolutionSeed(data: CaseData, items: ItemWithAcks[]): DocumentContent {
  const of = (...types: mediation_item_type[]) => items.filter(item => types.includes(item.type));
  return {
    agreements: itemLines(data, of('AGREED_FACT')),
    addressed: itemLines(data, of('RESOLVED_CONCERN')),
    commitments: itemLines(data, of('COMMITMENT')),
    disagreements: itemLines(data, of('DISPUTED_CLAIM', 'UNRESOLVED_CONCERN')),
  };
}

function recordSections(data: CaseData, items: ItemWithAcks[]): string[] {
  const of = (type: mediation_item_type) => items.filter(item => item.type === type);
  const commitments = of('COMMITMENT');
  const sections: Array<[string, ItemWithAcks[]]> = [
    ['Agreed facts (acknowledged by every participant)', of('AGREED_FACT').filter(isAcknowledged)],
    ['Facts recorded but not acknowledged by everyone', of('AGREED_FACT').filter(item => !isAcknowledged(item))],
    [DISPUTED_CLAIMS, of('DISPUTED_CLAIM')],
    ['Resolved concerns', of('RESOLVED_CONCERN').filter(isAcknowledged)],
    ['Accepted commitments', commitments.filter(isAcknowledged)],
    ['Proposed commitments not accepted', commitments.filter(item => !isAcknowledged(item))],
    ['Unresolved concerns', [
      ...of('UNRESOLVED_CONCERN'),
      ...of('RESOLVED_CONCERN').filter(item => !isAcknowledged(item)),
    ]],
  ];
  return sections
    .filter(([, list]) => list.length > 0)
    .map(([title, list]) => `**${title}**\n${itemLines(data, list)}`);
}

/** The structured, deterministic case report participants receive when a case closes. */
export async function caseReport(data: CaseData): Promise<string> {
  const { case: row } = data;
  const [overview, resolution, items, followUp] = await Promise.all([
    currentDocument(row.id, 'OVERVIEW'),
    currentDocument(row.id, 'RESOLUTION'),
    listItems(row.id),
    db.mediation_follow_ups.findFirst({ where: { case_id: row.id }, orderBy: { due_at: 'desc' } }),
  ]);
  const people = data.participants
    .filter(participant => participant.status !== 'PENDING')
    .map(participant => {
      const part = participant.role === 'REPORTER' ? 'requested mediation' : 'invited';
      return `${mention(participant)} (${part})`;
    })
    .join(', ');
  const mediator = row.mediator_id ? `<@${row.mediator_id}>` : 'none assigned';
  const parts = [
    `**${caseLabel(row.case_number)}: mediation report**`,
    [
      `**Outcome:** ${row.outcome ? OUTCOME_LABELS[row.outcome] : STATUS_LABELS[row.status]}`,
      `**Mediator:** ${mediator}`,
      `**Participants:** ${people}`,
      `**Requested:** ${day(row.submitted_at)} · **Shared mediation started:** ${day(row.mediation_started_at)}`
        + ` · **Closed:** ${day(row.closed_at)}`,
      `**Follow-up:** ${followUp ? day(followUp.due_at) : 'none scheduled'}`,
    ].join('\n'),
  ];
  if (overview) parts.push(`**Shared case overview (version ${overview.version})**\n${renderDocument(overview)}`);
  parts.push(...recordSections(data, items));
  if (resolution) {
    const responses = await responsesTo(resolution.id);
    const responders = respondersOf(data, 'RESOLUTION');
    const agreed = (participant: mediation_participants) => responses
      .some(entry => entry.participant_id === participant.id && entry.response === 'AGREE');
    const accepted = responders.length > 1 && responders.every(agreed);
    parts.push(
      `**Resolution version ${resolution.version}${resolution.status === 'FINAL' ? ' (final)' : ''}: `
        + `${accepted ? 'accepted by every participant' : 'not accepted by every participant'}**\n`
        + `${renderDocument(resolution)}`,
      `**Responses to version ${resolution.version}**\n${responders.map(p => responseLine(p, responses)).join('\n')}`,
    );
  }
  parts.push('*This report contains only information shared with every participant. Private submissions, evidence and '
    + 'mediator notes are not included. A mediation outcome is not a finding of misconduct.*');
  return parts.join('\n\n');
}

// ---------------------------------------------------------------------------------------------------------------------
// Retention and privacy

/** Deletes the Discord channels of an expired case. Resolves true once every channel is gone. */
export type DeleteCaseChannels = (guildId: string, channelIds: string[]) => Promise<boolean>;

async function purgeCaseContent(caseId: string, now: Date, retentionDays: number): Promise<void> {
  await db.$transaction(async tx => {
    await tx.mediation_statements.deleteMany({ where: { case_id: caseId } });
    await tx.mediation_evidence.deleteMany({ where: { case_id: caseId } });
    await tx.mediation_items.deleteMany({ where: { case_id: caseId } });
    await tx.mediation_documents.deleteMany({ where: { case_id: caseId } });
    await tx.mediation_notes.deleteMany({ where: { case_id: caseId } });
    await tx.mediation_follow_ups.deleteMany({ where: { case_id: caseId } });
    await tx.mediation_participants.updateMany({
      where: { case_id: caseId },
      data: { channel_id: null, message_id: null },
    });
    await tx.mediation_cases.update({
      where: { id: caseId },
      data: {
        outcome_reason: null, info_request: null, channel_id: null, content_purged_at: now,
      },
    });
    await recordEvent(caseId, null, 'CONTENT_PURGED', { retention_days: retentionDays }, tx);
  });
}

/**
 * Deletes the content of cases closed more than `retentionDays` ago: statements, evidence, records, documents,
 * responses, notes and follow-ups. Their channels are deleted first; a case whose channels could not be deleted is
 * kept for the next run. The case row and its audit events remain, without content. Returns the purged case numbers.
 * A retention of 0 days keeps everything.
 */
export async function purgeExpiredCases(
  now: Date,
  retentionDays: number,
  deleteChannels: DeleteCaseChannels,
): Promise<number[]> {
  // An invalid setting (NaN) also keeps everything.
  if (Number.isNaN(retentionDays) || retentionDays <= 0) return [];
  const cutoff = new Date(now.getTime() - retentionDays * DAY_MS);
  const cases = await withParticipants(await db.mediation_cases.findMany({
    where: { status: 'CLOSED', closed_at: { lte: cutoff }, content_purged_at: null },
  }));
  const purged: number[] = [];
  for (const data of cases) { // eslint-disable-line no-restricted-syntax
    const channelIds = [data.case.channel_id, ...data.participants.map(participant => participant.channel_id)]
      .filter((id): id is string => Boolean(id));
    if (await deleteChannels(data.case.guild_id, channelIds)) { // eslint-disable-line no-await-in-loop
      await purgeCaseContent(data.case.id, now, retentionDays); // eslint-disable-line no-await-in-loop
      purged.push(data.case.case_number);
    }
  }
  return purged;
}

/** The person's own private mediation channels, which /privacy delete removes from Discord. */
export async function mediationChannelIds(discordId: string): Promise<string[]> {
  const rows = await db.mediation_participants.findMany({
    where: { discord_id: discordId, channel_id: { not: null } },
  });
  return rows.map(row => row.channel_id).filter((id): id is string => Boolean(id));
}

export async function mediationPrivacyCounts(
  discordId: string | null,
): Promise<{ cases: number; submissions: number }> {
  if (!discordId) return { cases: 0, submissions: 0 };
  const [cases, statements, evidence] = await Promise.all([
    // Someone named in a request the mediator has not acted on yet is not told about it here either: the request
    // stays confidential until they are invited. /privacy delete still removes it.
    db.mediation_participants.count({ where: { discord_id: discordId, status: { not: 'PENDING' } } }),
    db.mediation_statements.count({ where: { participant: { discord_id: discordId } } }),
    db.mediation_evidence.count({ where: { participant: { discord_id: discordId } } }),
  ]);
  return { cases: cases ?? 0, submissions: (statements ?? 0) + (evidence ?? 0) };
}

/**
 * /privacy delete: removes a person's own mediation submissions (statements, evidence, decisions, acknowledgments)
 * and private notes they wrote as a mediator, and unlinks their Discord ID everywhere else. Other participants'
 * submissions and the shared records stay, so the remaining people's case history is intact.
 */
export async function deleteMediationData(tx: Tx, discordId: string): Promise<void> {
  const own = { participant: { discord_id: discordId } };
  await tx.mediation_statements.deleteMany({ where: own });
  await tx.mediation_evidence.deleteMany({ where: own });
  await tx.mediation_responses.deleteMany({ where: own });
  await tx.mediation_item_acks.deleteMany({ where: own });
  await tx.mediation_notes.deleteMany({ where: { author_id: discordId } });
  // Their private channels are deleted on Discord with the rest of their data (see mediationChannelIds).
  await tx.mediation_participants.updateMany({
    where: { discord_id: discordId },
    data: { discord_id: null, channel_id: null, message_id: null },
  });
  await tx.mediation_cases.updateMany({
    where: { reporter_id: discordId },
    data: { reporter_id: null, draft_key: null },
  });
  await tx.mediation_cases.updateMany({ where: { mediator_id: discordId }, data: { mediator_id: null } });
  await tx.$executeRaw`UPDATE mediation_cases SET co_mediator_ids = array_remove(co_mediator_ids, ${discordId})
    WHERE ${discordId} = ANY(co_mediator_ids)`;
  await tx.mediation_items.updateMany({ where: { created_by: discordId }, data: { created_by: null } });
  await tx.mediation_documents.updateMany({ where: { created_by: discordId }, data: { created_by: null } });
  await tx.mediation_events.updateMany({ where: { actor_id: discordId }, data: { actor_id: null } });
  await tx.mediation_follow_ups.updateMany({ where: { mediator_id: discordId }, data: { mediator_id: null } });
}

export { REVIEW_STATUSES };
