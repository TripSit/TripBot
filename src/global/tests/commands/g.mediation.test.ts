import type { mediation_participants } from '@db/tripbot';
import * as med from '../../commands/g.mediation';
import { CaseData, MediationError } from '../../commands/g.mediation';
import { createFakeMediationDb, FakeMediationDb } from '../../../vitest/utils/fakeMediationDb';
import { dbMock } from '../../../vitest/utils/mockDb';

const GUILD = '900000000000000001';
const R = '100000000000000001';
const B = '100000000000000002';
const C = '100000000000000003';
const M = '100000000000000011';
const N = '100000000000000012';
const DAY = 86400000;
const MISSING_ID = '00000000-0000-4000-8000-000000000000';

let store: FakeMediationDb;
const saved = {
  MEDIATION_PRIMARY_MEDIATOR_ID: env.MEDIATION_PRIMARY_MEDIATOR_ID,
  MEDIATION_MEDIATOR_IDS: env.MEDIATION_MEDIATOR_IDS,
};

beforeEach(() => {
  store = createFakeMediationDb();
  Object.assign(env, { MEDIATION_PRIMARY_MEDIATOR_ID: M, MEDIATION_MEDIATOR_IDS: [N] });
});

afterEach(() => {
  Object.assign(env, saved);
});

type Person = Partial<mediation_participants> & { discord_id: string | null };

const PEOPLE: Person[] = [
  { discord_id: R, role: 'REPORTER', status: 'SUBMITTED' },
  { discord_id: B, role: 'RESPONDENT', status: 'SUBMITTED' },
];

/** A case written straight into the fake tables, in whatever state a test needs. */
async function makeCase(overrides: Record<string, unknown> = {}, people: Person[] = PEOPLE): Promise<CaseData> {
  const row = await db.mediation_cases.create({
    data: {
      guild_id: GUILD,
      reporter_id: R,
      mediator_id: M,
      status: 'IN_MEDIATION',
      submitted_at: new Date(),
      mediation_started_at: new Date(),
      ...overrides,
    } as never,
  });
  for (const person of people) { // eslint-disable-line no-restricted-syntax
    await db.mediation_participants.create({ data: { case_id: row.id, role: 'RESPONDENT', ...person } as never }); // eslint-disable-line no-await-in-loop, max-len
  }
  return (await med.loadCase(row.id)) as CaseData;
}

const person = (data: CaseData, userId: string): mediation_participants => med.participantOf(data, userId) as mediation_participants;

describe('loading cases', () => {
  it('never queries for an id that is not a UUID, and keeps cases to their server', async () => {
    expect(await med.loadCase('1; drop table')).toBeNull();
    expect(dbMock.mediation_cases.findUnique).not.toHaveBeenCalled();
    expect(await med.loadCase(MISSING_ID)).toBeNull();
    const data = await makeCase();
    expect((await med.loadCaseByNumber(GUILD, data.case.case_number))?.case.id).toBe(data.case.id);
    expect(await med.loadCaseByNumber('900000000000000002', data.case.case_number)).toBeNull();
    expect(await med.loadCaseByNumber(GUILD, 999)).toBeNull();
  });

  it('keeps one draft per person, also when two clicks create it at once', async () => {
    const first = await med.findOrCreateDraft(GUILD, R);
    expect(first.participants).toMatchObject([{ discord_id: R, role: 'REPORTER', status: 'ACCEPTED' }]);
    dbMock.mediation_cases.findUnique.mockResolvedValueOnce(null);
    const second = await med.findOrCreateDraft(GUILD, R);
    expect(second.case.id).toBe(first.case.id);
    expect(store.tables.mediation_cases).toHaveLength(1);

    store.failNext.set('mediation_cases.create', new Error('connection lost'));
    await expect(med.findOrCreateDraft(GUILD, B)).rejects.toThrow('connection lost');
  });
});

describe('the workflow', () => {
  it('only allows the listed status changes, and none twice', async () => {
    const data = await makeCase({ status: 'DRAFT' });
    expect(await med.transition(data.case.id, ['DRAFT'], 'IN_MEDIATION', R, 'X')).toBe(false);
    expect(await med.transition(data.case.id, ['IN_MEDIATION'], 'CLOSED', R, 'X')).toBe(false);
    expect(await med.transition(MISSING_ID, ['DRAFT'], 'CLOSED', R, 'X')).toBe(false);
    dbMock.mediation_cases.updateMany.mockResolvedValueOnce({ count: 0 });
    expect(await med.transition(data.case.id, ['DRAFT'], 'CLOSED', R, 'X')).toBe(false);
    expect(store.tables.mediation_events).toHaveLength(0);
    expect(await med.transition(data.case.id, ['DRAFT'], 'CLOSED', R, 'X')).toBe(true);
    expect(store.tables.mediation_events).toMatchObject([{ from_status: 'DRAFT', to_status: 'CLOSED', actor_id: R }]);
    Object.entries(med.TRANSITIONS).forEach(([from, targets]) => {
      expect(targets).not.toContain(from);
    });
    expect(med.TRANSITIONS.CLOSED).toEqual([]);
  });

  it('checks the people named and the statement fields', async () => {
    const draft = await makeCase({ status: 'DRAFT', reporter_id: null, submitted_at: null }, [
      { discord_id: R, role: 'REPORTER', status: 'ACCEPTED' },
    ]);
    await expect(med.setRespondents(draft, R, [])).rejects.toThrow('Choose between 1 and 5 people.');
    await med.setRespondents(draft, R, [B, C]);
    const named = (await med.loadCase(draft.case.id)) as CaseData;
    await med.setRespondents(named, R, [C]);
    expect(store.tables.mediation_participants.map(row => row.discord_id)).toEqual([R, C]);
    store.tables.mediation_participants[1].discord_id = null;
    await med.setRespondents((await med.loadCase(draft.case.id)) as CaseData, R, [B]);
    expect(store.tables.mediation_participants.map(row => row.discord_id)).toEqual([R, B]);

    const reporter = person(draft, R);
    await expect(med.saveStatementField(draft, reporter, 'context', 'x')).rejects.toThrow('not part of your statement');
    const closed = { ...draft, case: { ...draft.case, status: 'CLOSED' as const } };
    await expect(med.saveStatementField(closed, reporter, 'account', 'x')).rejects.toThrow('cannot be edited');
    await expect(med.submitStatement(draft, reporter)).rejects.toThrow('Please fill in:');
  });

  it('assigns the reporter\'s mediator on submission, or none when every mediator is involved', async () => {
    env.MEDIATION_PRIMARY_MEDIATOR_ID = B;
    env.MEDIATION_MEDIATOR_IDS = [];
    const draft = await makeCase({ status: 'DRAFT', mediator_id: null, submitted_at: null }, [
      { discord_id: R, role: 'REPORTER', status: 'ACCEPTED' },
      { discord_id: B, role: 'RESPONDENT', status: 'PENDING' },
    ]);
    const reporter = person(draft, R);
    await med.saveStatementField(draft, reporter, 'account', 'a');
    await med.saveStatementField(draft, reporter, 'impact', 'b');
    await med.saveStatementField(draft, reporter, 'desired_resolution', 'c');
    expect(await med.submitStatement(draft, reporter)).toEqual({ mediatorId: null, ready: false });
    expect(med.pickMediator(draft)).toBeNull();
    expect(med.canManage(draft, B)).toBe(false);
  });

  it('confirms a respondent statement once, even from a stale view', async () => {
    const data = await makeCase({ status: 'AWAITING_RESPONDENT' }, [
      { discord_id: R, role: 'REPORTER', status: 'SUBMITTED' },
      { discord_id: B, role: 'RESPONDENT', status: 'ACCEPTED' },
    ]);
    const respondent = person(data, B);
    await med.saveStatementField(data, respondent, 'account', 'a');
    await med.saveStatementField(data, respondent, 'desired_resolution', 'b');
    expect(await med.submitStatement(data, respondent)).toEqual({ mediatorId: M, ready: true });
    const stale = { ...data, case: { ...data.case, status: 'AWAITING_RESPONDENT' as const } };
    expect(await med.submitStatement(stale, respondent)).toBeNull();
    expect(store.tables.mediation_statements[0].confirmed_at).toBeInstanceOf(Date);
  });

  it('withdraws once, and refuses someone who already left', async () => {
    const data = await makeCase();
    const respondent = person(data, B);
    expect(await med.withdraw(data, respondent)).toBe('participant-withdrawn');
    expect(await med.withdraw(data, respondent)).toBeNull();
    const after = (await med.loadCase(data.case.id)) as CaseData;
    await expect(med.withdraw(after, person(after, B))).rejects.toThrow('You are no longer taking part');
  });

  it('refuses invitations once answered and pausing outside shared mediation', async () => {
    const data = await makeCase({ status: 'AWAITING_RESPONDENT' }, [
      { discord_id: R, role: 'REPORTER', status: 'SUBMITTED' },
      { discord_id: B, role: 'RESPONDENT', status: 'PENDING' },
    ]);
    expect(await med.markInvited(data, person(data, B), M)).toBe(true);
    expect(await med.markInvited(data, person(data, B), M)).toBe(false);
    expect(await med.answerInvitation(data, person(data, B), true)).toBe(true);
    expect(await med.answerInvitation(data, person(data, B), true)).toBe(false);
    expect(await med.setPaused(data, M, true)).toBe(false);
    const paused = await makeCase({ status: 'PAUSED', paused_from: null });
    expect(await med.setPaused(paused, M, false)).toBe(true);
    expect(((await med.loadCase(paused.case.id)) as CaseData).case.status).toBe('IN_MEDIATION');
  });
});

describe('evidence', () => {
  it('validates links, files and who may add or remove evidence', async () => {
    expect(med.parseMessageLink(`https://discord.com/channels/${GUILD}/111111111111111111/222222222222222222`, GUILD))
      .toEqual({ channelId: '111111111111111111', messageId: '222222222222222222' });
    expect(med.parseMessageLink(`https://ptb.discordapp.com/channels/${GUILD}/111111111111111111/222222222222222222/`, GUILD))
      .not.toBeNull();
    expect(med.parseMessageLink('https://discord.com/channels/900000000000000002/111111111111111111/222222222222222222', GUILD))
      .toBeNull();
    expect(med.parseMessageLink('https://discord.com.evil/channels/1/2/3', GUILD)).toBeNull();
    expect(med.fileRefusal('a.png', 'image/png; charset=binary', 10)).toBeNull();
    expect(med.fileRefusal('a', null, 10)).toContain('only images, PDFs and plain text');
    expect(med.fileRefusal('a.txt', 'TEXT/PLAIN', med.EVIDENCE_MAX_BYTES + 1)).toContain('at most 10 MB');

    const data = await makeCase({}, [
      { discord_id: R, role: 'REPORTER', status: 'SUBMITTED' },
      { discord_id: B, role: 'RESPONDENT', status: 'WITHDRAWN' },
    ]);
    await expect(med.addEvidence(data, person(data, B), { kind: 'TEXT', description: 'x', text: 'y' }))
      .rejects.toThrow('can no longer be added');
    await expect(med.addEvidence(data, person(data, R), { kind: 'LINK', description: 'x' }))
      .rejects.toThrow('Please give a link to a message in this server');
    expect(await med.removeEvidence(data, person(data, R), MISSING_ID)).toBeNull();
    const added = await med.addEvidence(data, person(data, R), { kind: 'TEXT', description: 'x', text: 'y' });
    expect(await med.removeEvidence(data, person(data, B), added.id)).toBeNull();
  });
});

describe('documents and responses', () => {
  it('publishes each draft once and only takes answers on the current version', async () => {
    const data = await makeCase();
    expect(await med.publishDocument(data.case.id, 'OVERVIEW', M)).toBeNull();
    await med.saveDocument(data.case.id, 'OVERVIEW', { background: 'One' }, M);
    dbMock.mediation_documents.updateMany.mockResolvedValueOnce({ count: 0 });
    expect(await med.publishDocument(data.case.id, 'OVERVIEW', M)).toBeNull();
    const v1 = await med.publishDocument(data.case.id, 'OVERVIEW', M);
    expect(v1).toMatchObject({ version: 1, status: 'PUBLISHED', changed: ['Background'] });
    await med.saveDocument(data.case.id, 'OVERVIEW', { background: 'Two' }, M);
    await med.saveDocument(data.case.id, 'OVERVIEW', { agreed_facts: 'Fact' }, M);
    const v2 = await med.publishDocument(data.case.id, 'OVERVIEW', M);
    expect(v2).toMatchObject({ version: 2, changed: ['Background', 'Agreed facts'] });
    expect(store.tables.mediation_documents.map(row => row.status)).toEqual(['SUPERSEDED', 'PUBLISHED']);
    expect(med.changedSections('OVERVIEW', { background: ' One ' }, { background: 'One' })).toEqual([]);

    const stale = await med.respond(data, person(data, R), v1?.id as string, 'AGREE', null);
    expect(stale.stale).toBe(true);
    const other = await makeCase();
    await expect(med.respond(other, person(other, R), v2?.id as string, 'AGREE', null)).rejects.toThrow('not part of this case');
    await med.respond(data, person(data, R), v2?.id as string, 'CHANGES', 'Fix it');
    await med.respond(data, person(data, R), v2?.id as string, 'AGREE', null);
    expect(store.tables.mediation_responses).toMatchObject([{ response: 'AGREE', note: null }]);
  });

  it('only resolves a case every participant agreed to, and records partial agreements', async () => {
    const data = await makeCase();
    expect(await med.closeRefusal(data, 'RESOLVED')).toContain('every participant accepted a published resolution');
    await expect(med.closeCase(data, M, 'RESOLVED', null, null)).rejects.toThrow(MediationError);
    expect(await med.closeRefusal(data, 'PARTIALLY_RESOLVED')).toContain('at least one record');
    expect(await med.closeRefusal(data, 'UNRESOLVED')).toBeNull();

    await med.saveDocument(data.case.id, 'RESOLUTION', { summary: 'Summary' }, M);
    const resolution = await med.publishDocument(data.case.id, 'RESOLUTION', M);
    await med.respond(data, person(data, R), resolution?.id as string, 'AGREE', null);
    expect(await med.closeRefusal(data, 'RESOLVED')).toBe('Not every participant has agreed to resolution version 1.');
    await med.respond(data, person(data, B), resolution?.id as string, 'AGREE', null);
    expect(await med.closeRefusal(data, 'RESOLVED')).toBeNull();
  });
});

describe('records', () => {
  it('asks the right people to acknowledge each kind of record', async () => {
    const data = await makeCase();
    const fact = await med.addItem(data, 'AGREED_FACT', 'Fact', null, M);
    expect(fact.participant_ids).toEqual([person(data, R).id, person(data, B).id]);
    const claim = await med.addItem(data, 'DISPUTED_CLAIM', 'Claim', null, M);
    expect(claim.participant_ids).toEqual([]);
    expect(claim.position).toBe(2);
    await expect(med.addItem(data, 'COMMITMENT', 'Do it', 'someone', M)).rejects.toThrow('Choose the participant');
    expect(await med.acknowledgeItem(data, claim, person(data, R))).toBe('not-asked');
    expect(await med.acknowledgeItem(data, fact, person(data, R))).toBe('acknowledged');
    expect(await med.acknowledgeItem(data, fact, person(data, R))).toBe('already');
    expect(await med.moveItem(data, fact, -1)).toBe(false);
    expect(await med.moveItem(data, { ...fact, id: 'gone' }, 1)).toBe(false);
    await expect(med.findItem(await makeCase(), fact.id)).rejects.toThrow('That record no longer exists.');
    const draft = { ...data, case: { ...data.case, status: 'AWAITING_RESPONDENT' as const } };
    await expect(med.addItem(draft, 'AGREED_FACT', 'x', null, M)).rejects.toThrow('no longer available');
  });
});

describe('follow-ups and dates', () => {
  it('parses follow-up dates strictly', () => {
    const now = new Date(Date.UTC(2026, 11, 13));
    expect(med.parseFollowUpDate('', now)).toBeNull();
    expect(med.parseFollowUpDate('2027-01-15', now)?.toISOString()).toBe('2027-01-15T12:00:00.000Z');
    expect(() => med.parseFollowUpDate('15/01/2027', now)).toThrow('YYYY-MM-DD');
    expect(() => med.parseFollowUpDate('2027-02-29', now)).toThrow('YYYY-MM-DD');
    expect(() => med.parseFollowUpDate('2026-12-01', now)).toThrow('in the future');
    expect(() => med.parseFollowUpDate('2030-01-01', now)).toThrow('within two years');
  });

  it('completes a follow-up once', async () => {
    const data = await makeCase({ status: 'CLOSED' });
    expect(await med.completeFollowUp(data, M, 'FULFILLED', null)).toBe(false);
    await db.mediation_follow_ups.create({ data: { case_id: data.case.id, due_at: new Date() } as never });
    dbMock.mediation_follow_ups.updateMany.mockResolvedValueOnce({ count: 0 });
    expect(await med.completeFollowUp(data, M, 'FULFILLED', null)).toBe(false);
    expect(await med.completeFollowUp(data, M, 'FULFILLED', null)).toBe(true);
  });
});

describe('dashboards', () => {
  it('lists only cases the mediator may manage, by group, with filters', async () => {
    const open = await makeCase();
    await makeCase({ status: 'DRAFT', submitted_at: null });
    await makeCase({ mediator_id: N });
    const followUp = await makeCase({ status: 'CLOSED', outcome: 'RESOLVED' });
    await db.mediation_follow_ups.create({ data: { case_id: followUp.case.id, due_at: new Date(Date.now() - DAY) } as never });
    await makeCase({}, [{ discord_id: R, role: 'REPORTER', status: 'SUBMITTED' }, { discord_id: M, role: 'RESPONDENT' }]);

    const all = await med.staffCases(GUILD, M, {});
    expect(all.map(row => row.group)).toEqual(['active', 'active', 'followup']);
    expect(await med.staffCases(GUILD, N, {})).toHaveLength(1);
    expect((await med.staffCases(GUILD, M, { group: 'followup' })).map(row => row.case.id)).toEqual([followUp.case.id]);
    expect(await med.staffCases(GUILD, M, { participantId: C })).toEqual([]);
    expect(await med.staffCases(GUILD, M, { outcome: 'RESOLVED', since: new Date(Date.now() - DAY) })).toHaveLength(1);
    expect((await med.staffCases(GUILD, M, { mediatorId: M })).map(row => row.case.id)).toContain(open.case.id);
  });
});

describe('the case report', () => {
  it('shows only shared information, including what was not agreed', async () => {
    const data = await makeCase({ mediator_id: null, status: 'AWAITING_RESOLUTION_RESPONSES' }, [
      { discord_id: R, role: 'REPORTER', status: 'SUBMITTED' },
      { discord_id: B, role: 'RESPONDENT', status: 'SUBMITTED' },
      { discord_id: null, role: 'RESPONDENT', status: 'DECLINED' },
      { discord_id: C, role: 'RESPONDENT', status: 'PENDING' },
    ]);
    await med.addItem(data, 'AGREED_FACT', 'Unconfirmed fact', null, M);
    await med.addItem(data, 'RESOLVED_CONCERN', 'Half-resolved concern', null, M);
    await med.addItem(data, 'COMMITMENT', 'Unaccepted commitment', person(data, B).id, M);
    await med.saveDocument(data.case.id, 'RESOLUTION', { summary: 'Summary' }, M);
    const resolution = await med.publishDocument(data.case.id, 'RESOLUTION', M);
    await med.respond(data, person(data, R), resolution?.id as string, 'DISAGREE', null);

    const report = await med.caseReport(data);
    expect(report).toContain('**Outcome:** Awaiting resolution responses');
    expect(report).toContain('**Mediator:** none assigned');
    expect(report).toContain('[deleted participant] (invited)');
    expect(report).not.toContain(`<@${C}>`);
    expect(report).toContain('**Closed:** not reached');
    expect(report).toContain('**Follow-up:** none scheduled');
    expect(report).toContain('**Facts recorded but not acknowledged by everyone**\n- Unconfirmed fact');
    expect(report).toContain('**Proposed commitments not accepted**');
    expect(report).toContain('**Unresolved concerns**\n- Half-resolved concern');
    expect(report).toContain('Resolution version 1: not accepted by every participant');
    expect(report).toContain(`<@${B}>: No response`);
    expect(report).toContain(`<@${R}>: Does not agree`);
    expect(med.renderDocument({ ...(resolution as NonNullable<typeof resolution>), content: {} })).toBe('*Nothing written yet.*');
  });
});

describe('retention and privacy', () => {
  it('reports, then deletes, a person\'s own mediation data without breaking other people\'s cases', async () => {
    const data = await makeCase({ co_mediator_ids: [B, N] }, [
      {
        discord_id: R, role: 'REPORTER', status: 'SUBMITTED', channel_id: 'c1', message_id: 'm1',
      },
      {
        discord_id: B, role: 'RESPONDENT', status: 'SUBMITTED', channel_id: 'c2',
      },
      { discord_id: C, role: 'RESPONDENT', status: 'PENDING' },
    ]);
    const reporter = person(data, R);
    const statement = await db.mediation_statements.create({
      data: {
        case_id: data.case.id, participant_id: reporter.id, version: 1, account: 'Mine',
      } as never,
    });
    await med.addEvidence(data, reporter, { kind: 'TEXT', description: 'Log', text: 'Text' });
    const item = await med.addItem(data, 'AGREED_FACT', 'Fact', null, R);
    await med.acknowledgeItem(data, item, reporter);
    await med.addNote(data, R, 'A note R wrote as a mediator elsewhere');
    await med.addNote(data, M, 'The mediator\'s note');
    await med.saveDocument(data.case.id, 'OVERVIEW', { background: 'x' }, R);
    const overview = await med.publishDocument(data.case.id, 'OVERVIEW', R);
    await med.respond(data, reporter, overview?.id as string, 'AGREE', null);
    await db.mediation_follow_ups.create({ data: { case_id: data.case.id, due_at: new Date(), mediator_id: R } as never });

    expect(await med.mediationChannelIds(R)).toEqual(['c1']);
    expect(await med.mediationPrivacyCounts(R)).toEqual({ cases: 1, submissions: 2 });
    expect(await med.mediationPrivacyCounts(C)).toEqual({ cases: 0, submissions: 0 });

    await db.$transaction(async tx => med.deleteMediationData(tx, R));
    expect(store.tables.mediation_statements.some(row => row.id === statement.id)).toBe(false);
    expect(store.tables.mediation_evidence).toHaveLength(0);
    expect(store.tables.mediation_responses).toHaveLength(0);
    expect(store.tables.mediation_item_acks).toHaveLength(0);
    expect(store.tables.mediation_notes.map(row => row.author_id)).toEqual([M]);
    expect(store.tables.mediation_participants.find(row => row.id === reporter.id))
      .toMatchObject({ discord_id: null, channel_id: null, message_id: null });
    expect(store.tables.mediation_participants.find(row => row.discord_id === B)?.channel_id).toBe('c2');
    expect(store.tables.mediation_cases[0]).toMatchObject({ reporter_id: null, draft_key: null, mediator_id: M });
    expect(store.tables.mediation_items[0].created_by).toBeNull();
    expect(store.tables.mediation_documents[0].created_by).toBeNull();
    expect(store.tables.mediation_events.some(row => row.actor_id === R)).toBe(false);
    expect(store.tables.mediation_follow_ups[0].mediator_id).toBeNull();

    await db.$transaction(async tx => med.deleteMediationData(tx, B));
    await db.$transaction(async tx => med.deleteMediationData(tx, M));
    expect(store.tables.mediation_cases[0]).toMatchObject({ mediator_id: null, co_mediator_ids: [N] });
  });

  it('counts nothing when the database has nothing', async () => {
    dbMock.mediation_participants.count.mockResolvedValueOnce(undefined as never);
    dbMock.mediation_statements.count.mockResolvedValueOnce(undefined as never);
    dbMock.mediation_evidence.count.mockResolvedValueOnce(undefined as never);
    expect(await med.mediationPrivacyCounts(R)).toEqual({ cases: 0, submissions: 0 });
  });

  it('purges expired cases only after their channels are gone, and keeps everything at retention 0', async () => {
    const now = new Date();
    const old = await makeCase({ status: 'CLOSED', closed_at: new Date(now.getTime() - 400 * DAY), channel_id: 's1' }, [
      {
        discord_id: R, role: 'REPORTER', status: 'SUBMITTED', channel_id: 'c1',
      },
    ]);
    await makeCase({ status: 'CLOSED', closed_at: new Date(now.getTime() - 10 * DAY) });
    const deleteChannels = vi.fn(async () => false);
    expect(await med.purgeExpiredCases(now, 0, deleteChannels)).toEqual([]);
    expect(await med.purgeExpiredCases(now, Number.NaN, deleteChannels)).toEqual([]);
    expect(await med.purgeExpiredCases(now, 365, deleteChannels)).toEqual([]);
    expect(deleteChannels).toHaveBeenCalledWith(GUILD, ['s1', 'c1']);
    deleteChannels.mockResolvedValue(true);
    expect(await med.purgeExpiredCases(now, 365, deleteChannels)).toEqual([old.case.case_number]);
    expect(store.tables.mediation_cases[0]).toMatchObject({ channel_id: null, content_purged_at: now });
    expect(await med.purgeExpiredCases(now, 365, deleteChannels)).toEqual([]);
  });
});
