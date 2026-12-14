import { mediationTimer } from '../../utils/mediation';
import {
  ACCOUNT,
  NOTE,
  OVERVIEW_PARTS,
  RESOLUTION_PARTS,
  approved,
  cid,
  currentResolution,
  drafted,
  invited,
  ready,
  resolutionPublished,
  sharedStarted,
  staffId,
  submitted,
} from '../../../vitest/utils/mediationStages';
import {
  FakeChannel,
  FakeMessage,
  GUILD_ID,
  Harness,
  USERS,
  access,
  answerOf,
  cdnFile,
  createHarness,
  daysFromNow,
  idsOf,
  modalOf,
  repliesOf,
  textOf,
} from '../../../vitest/utils/mediationHarness';

const {
  reporter: R, blake: B, casey: C, primary: M, second: N, outsider: O,
} = USERS;
const DAY = 86400000;
const LINK = `https://discord.com/channels/${GUILD_ID}/111111111111111111/222222222222222222`;
const NOT_FOUND = 'could not be found';
const REASON = 'Not a team matter.';
const SAFETY = 'Safety concern';
const GONE = 'no longer available';
const STALE_CONTROL = 'no longer valid';
const COMMITMENT_TEXT = 'Explain removals.';

let h: Harness;

beforeEach(() => {
  h = createHarness();
});

afterEach(() => h.restore());

const pid = (userId: string): string => h.participant(userId)?.id;
const channel = (userId: string): FakeChannel => h.channelOf(userId) as FakeChannel;
const shared = (): FakeChannel => h.shared() as FakeChannel;
const last = (target: FakeChannel) => target.sent[target.sent.length - 1];
const withButton = (target: FakeChannel, prefix: string): FakeMessage => {
  const found = [...target.sent].reverse().find(message => idsOf(message).some(id => id.startsWith(prefix)));
  if (!found) throw new Error(`No message has a ${prefix} button`);
  return found;
};

describe('requesting mediation', () => {
  it('opens a private intake channel only the reporter can see, and reuses it', async () => {
    const first = await h.button(R, 'med~start');
    expect(answerOf(first)).toContain('Your private intake space for Case #0001 is ready');
    const intake = channel(R);
    expect(intake.name).toBe('mediation-0001-p1');
    expect(intake.parentId).toBe('category');
    expect(access(intake, R)).toBe('write');
    expect(access(intake, M)).toBe('none');
    expect(intake.sent[0].content).toBe(`<@${R}>`);
    expect(textOf(intake.sent[0])).toContain('Discord server administrators can technically see every channel');
    const controls = intake.sent[1];
    expect(controls.pinned).toBe(true);
    expect(idsOf(controls)).toContain(cid('who', h.caseId()));

    await h.button(R, 'med~start');
    expect(h.guild.channels.create).toHaveBeenCalledTimes(1);
    expect(h.store.tables.mediation_cases).toHaveLength(1);
    expect(intake.sent).toHaveLength(2);
  });

  it('keeps a draft private, versions statements and asks for what is missing', async () => {
    await h.button(R, 'med~start');
    const caseId = h.caseId();
    const missing = await h.button(R, cid('submit', caseId));
    expect(answerOf(missing)).toContain('Please fill in: Who is involved, What happened, How this affected you');

    const picked = await h.pickUsers(R, cid('who', caseId), [B, C]);
    expect(answerOf(picked)).toContain('2 people named');
    await h.pickUsers(R, cid('who', caseId), [B]);
    expect(h.store.tables.mediation_participants.map(row => row.discord_id)).toEqual([R, B]);

    const form = await h.button(R, cid('field', caseId, 'account'));
    expect(modalOf(form).id).toBe(cid('field', caseId, 'account'));
    await h.modal(R, cid('field', caseId, 'account'), { value: ACCOUNT });
    const prefilled = await h.button(R, cid('field', caseId, 'account'));
    expect(modalOf(prefilled).values.value).toBe(ACCOUNT);
    const empty = await h.modal(R, cid('field', caseId, 'impact'), { value: '   ' });
    expect(answerOf(empty)).toContain('Please write something');

    const full = await h.button(R, cid('full', caseId, pid(R)));
    expect(answerOf(full)).toContain('draft, not submitted');
    expect(h.alerts.sent).toHaveLength(0);
    expect(access(channel(R), M)).toBe('none');
  });

  it('submits for review: the mediator gets access and a content-free alert', async () => {
    const caseId = await drafted(h);
    const confirm = await h.button(R, cid('submit', caseId));
    expect(idsOf(repliesOf(confirm)[0])).toEqual([cid('submitYes', caseId)]);
    const done = await h.button(R, cid('submitYes', caseId));
    expect(answerOf(done)).toContain('Submitted. Your mediator can now see this channel');

    const row = h.caseRow();
    expect(row.status).toBe('AWAITING_MEDIATOR_REVIEW');
    expect(row.mediator_id).toBe(M);
    expect(row.draft_key).toBeNull();
    expect(access(channel(R), M)).toBe('write');
    expect(access(channel(R), B)).toBe('none');
    expect(h.channelOf(B)).toBeUndefined();
    const alert = last(h.alerts);
    expect(alert.content).toBe(`<@${M}>`);
    expect(textOf(alert)).toContain('A mediation request is waiting for review.');
    expect(textOf(alert)).not.toContain(ACCOUNT);
    expect(textOf(alert)).not.toContain(`<@${R}>`);
    expect(textOf(last(channel(R)))).toContain('submitted a mediation request for your review');

    const again = await h.button(R, cid('submitYes', caseId));
    expect(answerOf(again)).toContain('cannot be submitted at this stage');
  });

  it('lets the reporter withdraw a draft or a submitted request', async () => {
    const draftCase = await drafted(h);
    const form = await h.button(R, cid('withdraw', draftCase));
    expect(modalOf(form).id).toBe(cid('withdraw', draftCase));
    const withdrawn = await h.modal(R, cid('withdraw', draftCase), { text: '' });
    expect(answerOf(withdrawn)).toContain('You have withdrawn');
    expect(h.caseRow().status).toBe('CLOSED');
    expect(h.caseRow().outcome).toBe('WITHDRAWN');
    expect(h.alerts.sent).toHaveLength(0);

    await h.button(R, 'med~start');
    expect(h.store.tables.mediation_cases).toHaveLength(2);
    const second = h.caseId(1);
    await h.pickUsers(R, cid('who', second), [B]);
    await h.modal(R, cid('field', second, 'account'), { value: ACCOUNT });
    await h.modal(R, cid('field', second, 'impact'), { value: 'Impact' });
    await h.modal(R, cid('field', second, 'desired_resolution'), { value: 'Talk' });
    await h.button(R, cid('submitYes', second));
    await h.modal(R, cid('withdraw', second), { text: 'I sorted it out myself.' });
    expect(h.caseRow(1).status).toBe('CLOSED');
    expect(textOf(last(h.alerts))).toContain('withdrawn, and the case is closed');
    expect(textOf(last(h.channelOf(R, 1) as FakeChannel))).toContain('> I sorted it out myself.');
  });
});

describe('evidence', () => {
  it('stores links and written logs, re-posts Discord files privately and removes draft evidence', async () => {
    await h.button(R, 'med~start');
    const caseId = h.caseId();
    const list = await h.button(R, cid('ev', caseId));
    expect(idsOf(repliesOf(list)[0])).toEqual([
      cid('evAdd', caseId, 'TEXT'), cid('evAdd', caseId, 'LINK'), cid('evAdd', caseId, 'FILE'),
    ]);
    const form = await h.button(R, cid('evAdd', caseId, 'LINK'));
    expect(modalOf(form).fields).toEqual(['link', 'description']);

    const badLink = await h.modal(R, cid('evAdd', caseId, 'LINK'), { link: 'https://example.com/x', description: 'x' });
    expect(answerOf(badLink)).toContain('Please give a link to a message in this server');
    const added = await h.modal(R, cid('evAdd', caseId, 'LINK'), { link: LINK, description: 'The thread' });
    expect(answerOf(added)).toContain('Added to your evidence.');
    await h.modal(R, cid('evAdd', caseId, 'TEXT'), { description: 'Log', text: 'line one\nline two' });

    const intake = channel(R);
    const before = intake.sent.length;
    const file = await h.modal(R, cid('evAdd', caseId, 'FILE'), { description: '' }, {}, [cdnFile()]);
    expect(answerOf(file)).toContain('Added the file.');
    const posted = last(intake);
    expect(intake.sent).toHaveLength(before + 1);
    expect(posted.files).toEqual([{ attachment: cdnFile().url, name: 'shot.png' }]);
    const two = await h.modal(R, cid('evAdd', caseId, 'FILE'), { description: 'Two shots' }, {}, [
      cdnFile('a.png'), cdnFile('b.pdf', 'application/pdf'),
    ]);
    expect(answerOf(two)).toContain('Added 2 files.');
    expect(h.store.tables.mediation_evidence).toHaveLength(5);

    const fileRow = h.store.tables.mediation_evidence.find(row => row.file_name === 'shot.png');
    const removed = await h.select(R, cid('evDel', caseId), [fileRow?.id]);
    expect(removed.deferUpdate).toHaveBeenCalled();
    expect(intake.sent.some(message => message.id === fileRow?.message_id)).toBe(false);
    expect(h.store.tables.mediation_evidence).toHaveLength(4);
  });

  it('refuses unsafe or unsuitable files without adding any of them', async () => {
    await h.button(R, 'med~start');
    const caseId = h.caseId();
    const id = cid('evAdd', caseId, 'FILE');
    const none = await h.modal(R, id, { description: '' }, {}, null);
    expect(answerOf(none)).toContain('Please attach at least one file.');
    const offsite = { ...cdnFile('evil.png'), url: 'https://example.com/evil.png' };
    const mixed = await h.modal(R, id, { description: '' }, {}, [cdnFile(), offsite, cdnFile('big.png', 'image/png', 11 * 1024 * 1024)]);
    expect(answerOf(mixed)).toContain('Nothing was added.');
    expect(answerOf(mixed)).toContain('evil.png: this file could not be accepted.');
    expect(answerOf(mixed)).toContain('big.png: files can be at most 10 MB.');
    const exe = await h.modal(R, id, { description: '' }, {}, [cdnFile('run.exe', 'application/x-msdownload')]);
    expect(answerOf(exe)).toContain('only images, PDFs and plain text files');
    expect(h.store.tables.mediation_evidence).toHaveLength(0);

    channel(R).failSend = new Error('Missing Permissions');
    const failed = await h.modal(R, id, { description: '' }, {}, [cdnFile('one.png'), cdnFile('two.png')]);
    expect(answerOf(failed)).toContain('one.png could not be posted in the channel');
    expect(answerOf(failed)).toContain('0 earlier file(s)');
  });

  it('keeps evidence on record once the request was submitted', async () => {
    const caseId = await drafted(h);
    await h.modal(R, cid('evAdd', caseId, 'FILE'), { description: 'Proof' }, {}, [cdnFile()]);
    await h.button(R, cid('submitYes', caseId));
    const row = h.store.tables.mediation_evidence[0];
    const messages = channel(R).sent.length;
    await h.select(R, cid('evDel', caseId), [row.id]);
    expect(h.store.tables.mediation_evidence[0].removed_at).toBeInstanceOf(Date);
    expect(channel(R).sent.length).toBeGreaterThanOrEqual(messages);
    expect(channel(R).sent.some(message => message.id === row.message_id)).toBe(true);
    const mediatorView = await h.button(M, staffId(caseId, 'ev'));
    expect(answerOf(mediatorView)).toContain('No evidence on record.');
  });
});

describe('mediator review', () => {
  it('shows submissions, evidence and private notes to the mediator only', async () => {
    const caseId = await drafted(h);
    await h.modal(R, cid('evAdd', caseId, 'TEXT'), { description: 'Chat log', text: 'line one\nline two' });
    await h.button(R, cid('submitYes', caseId));

    const panel = await h.button(M, cid('staff', caseId));
    expect(idsOf(repliesOf(panel)[0])).toEqual(expect.arrayContaining([
      staffId(caseId, 'approve'), staffId(caseId, 'info'), staffId(caseId, 'lead'), staffId(caseId, 'decline'),
    ]));
    expect(answerOf(await h.button(M, staffId(caseId, 'sub')))).toContain(ACCOUNT);
    const evidence = answerOf(await h.button(M, staffId(caseId, 'ev')));
    expect(evidence).toContain(`Evidence from <@${R}>`);
    expect(evidence).toContain('> line two');

    expect(answerOf(await h.button(M, staffId(caseId, 'notes')))).toContain('No private notes yet.');
    const form = await h.button(M, staffId(caseId, 'note'));
    expect(modalOf(form).id).toBe(staffId(caseId, 'note'));
    await h.modal(M, staffId(caseId, 'note'), { text: NOTE });
    expect(answerOf(await h.button(M, staffId(caseId, 'notes')))).toContain(NOTE);

    expect(answerOf(await h.button(R, cid('staff', caseId)))).toContain(NOT_FOUND);
    expect(answerOf(await h.button(R, staffId(caseId, 'notes')))).toContain(NOT_FOUND);
    expect(answerOf(await h.button(O, staffId(caseId, 'sub')))).toContain(NOT_FOUND);
    expect(answerOf(await h.button(B, cid('full', caseId, pid(R))))).toContain(NOT_FOUND);
  });

  it('asks the reporter for more information and takes a new statement version', async () => {
    const caseId = await submitted(h);
    await h.modal(M, staffId(caseId, 'info'), { text: 'When did this happen?' });
    expect(h.caseRow().status).toBe('AWAITING_REPORTER_INFORMATION');
    const intake = channel(R);
    expect(textOf(last(intake))).toContain('Your mediator asked for more information.');
    const pinned = intake.sent.find(message => message.id === h.participant(R)?.message_id);
    expect(textOf(pinned)).toContain('> When did this happen?');

    await h.modal(R, cid('field', caseId, 'account'), { value: `${ACCOUNT} It was on 1 March.` });
    await h.button(R, cid('submitYes', caseId));
    expect(h.caseRow().status).toBe('AWAITING_MEDIATOR_REVIEW');
    expect(h.caseRow().info_request).toBeNull();
    expect(h.store.tables.mediation_statements.map(row => row.version)).toEqual([1, 2]);
    const submissions = answerOf(await h.button(M, staffId(caseId, 'sub')));
    expect(submissions).toContain('version 2 (submitted)');
    expect(submissions).toContain('version 1 (submitted)');
  });

  it('approves once, and assigns and reassigns uninvolved mediators', async () => {
    const caseId = await submitted(h, [B, N]);
    const assignForm = await h.button(M, staffId(caseId, 'assign'));
    const modal = modalOf(assignForm);
    expect(modal.fields).toEqual(['lead', 'co']);
    const offered = JSON.stringify(assignForm.showModal.mock.calls[0][0].toJSON());
    expect(offered).toContain(USERS.third);
    expect(offered).not.toContain(`"value":"${N}"`);

    const conflict = await h.modal(M, staffId(caseId, 'assign'), {}, { lead: [N], co: [] });
    expect(answerOf(conflict)).toContain('Someone involved in this dispute cannot mediate it.');
    const notMediator = await h.modal(M, staffId(caseId, 'assign'), {}, { lead: [O], co: [] });
    expect(answerOf(notMediator)).toContain('Only authorized mediators can be assigned.');

    const assigned = await h.modal(M, staffId(caseId, 'assign'), {}, { lead: [USERS.third], co: [M, USERS.third] });
    expect(answerOf(assigned)).toContain('Assigned.');
    expect(h.caseRow().mediator_id).toBe(USERS.third);
    expect(h.caseRow().co_mediator_ids).toEqual([M]);
    expect(access(channel(R), USERS.third)).toBe('write');
    expect(last(h.alerts).content).toBe(`<@${USERS.third}> <@${M}>`);

    await h.button(USERS.third, staffId(caseId, 'approve'));
    expect(h.caseRow().status).toBe('AWAITING_RESPONDENT');
    expect(textOf(last(channel(R)))).toContain('Your mediator approved your request.');
    expect(answerOf(await h.button(M, staffId(caseId, 'approve')))).toContain('This case has moved on');
  });

  it('declines a request with the reason kept for mediators only', async () => {
    const caseId = await submitted(h);
    const form = await h.button(M, staffId(caseId, 'decline'));
    expect(modalOf(form).id).toBe(staffId(caseId, 'decline'));
    const declined = await h.modal(M, staffId(caseId, 'decline'), { text: REASON });
    expect(answerOf(declined)).toContain('Closed as **Declined**');
    expect(h.caseRow()).toMatchObject({ status: 'CLOSED', outcome: 'DECLINED', outcome_reason: REASON });
    expect(access(channel(R), R)).toBe('read');
    const told = textOf(last(channel(R)));
    expect(told).toContain('This case has closed: **Declined**');
    expect(told).not.toContain(REASON);
  });

  it('redirects to leadership review without sharing details', async () => {
    const caseId = await submitted(h);
    const form = await h.button(M, staffId(caseId, 'lead'));
    expect(modalOf(form).id).toBe(staffId(caseId, 'lead'));
    const sent = await h.modal(M, staffId(caseId, 'lead'), { text: SAFETY });
    expect(answerOf(sent)).toContain('Referred to leadership review.');
    expect(h.caseRow().status).toBe('ESCALATED');
    expect(textOf(last(h.leadership))).toContain('referred this mediation case to leadership review');
    expect(textOf(last(h.leadership))).not.toContain(SAFETY);
    expect(textOf(last(channel(R)))).not.toContain(SAFETY);

    const panel = await h.button(M, cid('staff', caseId));
    expect(idsOf(repliesOf(panel)[0])).toContain(staffId(caseId, 'end'));
    await h.select(M, staffId(caseId, 'outcome'), ['ESCALATED']);
    await h.modal(M, staffId(caseId, 'close', 'ESCALATED'), { text: '', date: '' });
    expect(h.caseRow().outcome).toBe('ESCALATED');
  });

  it('warns when leadership cannot be reached', async () => {
    const caseId = await submitted(h);
    env.CHANNEL_MEDIATION_LEADERSHIP = '';
    const sent = await h.modal(M, staffId(caseId, 'lead'), { text: 'Reason' });
    expect(answerOf(sent)).toContain('please contact leadership directly');
  });
});

describe('invitations and respondents', () => {
  it('has the reporter check the summary, then invites the respondent into their own private channel', async () => {
    const caseId = await approved(h);
    const early = await h.button(M, staffId(caseId, 'invsend'));
    expect(answerOf(early)).toContain('Write the summary of concerns and show it to the reporter');
    expect(answerOf(await h.button(M, staffId(caseId, 'invpub')))).toContain('There is no new draft to publish');

    const form = await h.button(M, staffId(caseId, 'doc', 'INVITATION', '0'));
    expect(modalOf(form).fields).toEqual(['concerns']);
    const saved = await h.modal(M, staffId(caseId, 'doc', 'INVITATION', '0'), { concerns: 'Posts were removed.' });
    expect(answerOf(saved)).toContain('Saved the draft of the summary of concerns (version 1)');
    expect(answerOf(await h.button(R, cid('concerns', caseId)))).toContain('has not shared a summary');

    const shown = await h.button(M, staffId(caseId, 'invpub'));
    expect(answerOf(shown)).toContain('Shown to the reporter for review.');
    const summary = withButton(channel(R), cid('resp', caseId));
    expect(idsOf(summary)).toHaveLength(2);
    const correction = await h.button(R, idsOf(summary)[1], { message: summary });
    expect(modalOf(correction).id).toBe(idsOf(summary)[1]);
    await h.modal(R, idsOf(summary)[1], { text: 'Mention the date.' }, {}, null, { message: summary });
    expect(textOf(last(channel(R)))).toContain('> Mention the date.');
    const agreed = await h.button(R, idsOf(summary)[0], { message: summary });
    expect(answerOf(agreed)).toContain('Recorded for version 1: you agree');
    expect(summary.edit).toHaveBeenCalled();
    expect(textOf(last(h.alerts))).toContain('Every participant has answered summary of concerns version 1.');

    const sent = await h.button(M, staffId(caseId, 'invsend'));
    expect(answerOf(sent)).toContain('Sent 1 invitation(s).');
    const invitation = channel(B);
    expect(invitation.name).toBe('mediation-0001-p2');
    expect(access(invitation, B)).toBe('write');
    expect(access(invitation, M)).toBe('write');
    expect(access(invitation, R)).toBe('none');
    const pinned = invitation.sent.find(message => message.pinned);
    expect(textOf(pinned)).toContain('A team member has requested mediation concerning a situation involving you.');
    expect(idsOf(pinned)).toEqual([
      cid('concerns', caseId), cid('accept', caseId), cid('clarify', caseId), cid('decline', caseId),
    ]);
    expect(textOf(last(channel(R)))).toContain('Your mediator has invited the other participants.');
    expect(answerOf(await h.button(M, staffId(caseId, 'invsend')))).toContain('Everyone named has already been invited.');
  });

  it('lets a respondent review, ask, accept and submit a statement the reporter never sees', async () => {
    const caseId = await invited(h);
    expect(answerOf(await h.button(B, cid('concerns', caseId)))).toContain('Posts were removed without explanation.');
    const clarify = await h.button(B, cid('clarify', caseId));
    expect(modalOf(clarify).id).toBe(cid('clarify', caseId));
    await h.modal(B, cid('clarify', caseId), { text: 'Which posts?' });
    expect(textOf(last(channel(B)))).toContain('asked for clarification:\n> Which posts?');
    expect(last(channel(B)).content).toBe(`<@${M}>`);

    expect(answerOf(await h.button(B, cid('accept', caseId)))).toContain('Thank you.');
    expect(answerOf(await h.button(B, cid('accept', caseId)))).toContain('You have already answered this invitation.');
    await h.modal(B, cid('field', caseId, 'account'), { value: 'I removed posts that broke the rules.' });
    await h.modal(B, cid('field', caseId, 'context'), { value: 'The rules were posted.' });
    const incomplete = await h.button(B, cid('submit', caseId));
    expect(answerOf(incomplete)).toContain('Please fill in: Desired resolution.');
    await h.modal(B, cid('field', caseId, 'desired_resolution'), { value: 'Agree on removals.' });
    await h.button(B, cid('submitYes', caseId));
    expect(h.caseRow().status).toBe('READY_FOR_MEDIATION');
    expect(textOf(last(h.alerts))).toContain('ready for the shared overview');
    expect(access(channel(B), R)).toBe('none');
    expect(answerOf(await h.button(R, cid('full', caseId, pid(B))))).toContain(NOT_FOUND);
    expect(answerOf(await h.button(M, cid('full', caseId, pid(B))))).toContain('The rules were posted.');
  });

  it('records declining without drawing conclusions, and tells the mediator when nobody takes part', async () => {
    const caseId = await invited(h);
    const form = await h.button(B, cid('decline', caseId));
    expect(modalOf(form).id).toBe(cid('decline', caseId));
    const declined = await h.modal(B, cid('decline', caseId), { text: 'I would rather not.' });
    expect(answerOf(declined)).toContain('Declining is not treated as an admission of anything');
    expect(h.participant(B)?.status).toBe('DECLINED');
    expect(textOf(last(h.alerts))).toContain('none of them is taking part');
    const again = await h.modal(B, cid('decline', caseId), { text: '' });
    expect(answerOf(again)).toContain('You have already answered this invitation.');
  });

  it('becomes ready when a respondent withdraws and another submitted', async () => {
    const caseId = await invited(h, [B, C]);
    await (await import('../../../vitest/utils/mediationStages')).respondentSubmits(h, caseId, B);
    expect(h.caseRow().status).toBe('AWAITING_RESPONDENT');
    await h.button(C, cid('accept', caseId));
    const withdrawn = await h.modal(C, cid('withdraw', caseId), { text: '' });
    expect(answerOf(withdrawn)).toContain('You have withdrawn.');
    expect(h.caseRow().status).toBe('READY_FOR_MEDIATION');
    expect(textOf(h.alerts.sent[h.alerts.sent.length - 2])).toContain('A participant withdrew from this case.');
    const again = await h.modal(C, cid('withdraw', caseId), { text: '' });
    expect(answerOf(again)).toContain('You are no longer taking part in this case.');
  });
});

describe('shared mediation', () => {
  it('reviews the overview privately, then opens the shared channel to participants and mediators only', async () => {
    const caseId = await ready(h);
    expect(answerOf(await h.button(M, staffId(caseId, 'start')))).toContain('Share the case overview');
    const form = await h.button(M, staffId(caseId, 'doc', 'OVERVIEW', '0'));
    expect(modalOf(form).fields).toEqual(['background', 'agreed_facts', 'disputed_claims', 'concerns', 'desired_outcomes']);
    await h.modal(M, staffId(caseId, 'doc', 'OVERVIEW', '0'), OVERVIEW_PARTS[0]);
    const second = await h.button(M, staffId(caseId, 'doc', 'OVERVIEW', '1'));
    expect(modalOf(second).fields).toEqual(['questions', 'common_ground']);
    await h.modal(M, staffId(caseId, 'doc', 'OVERVIEW', '1'), OVERVIEW_PARTS[1]);
    const published = await h.button(M, staffId(caseId, 'ovpub'));
    expect(answerOf(published)).toContain('Shared privately with each participant');
    const review = withButton(channel(B), cid('resp', caseId));
    expect(textOf(review)).toContain('A disagreement about removed posts.');
    await h.button(B, idsOf(review)[0], { message: review });

    const started = await h.button(M, staffId(caseId, 'start'));
    expect(answerOf(started)).toContain('Shared mediation started in');
    const room = shared();
    expect(room.name).toBe('mediation-0001');
    expect([access(room, R), access(room, B), access(room, M)]).toEqual(['write', 'write', 'write']);
    expect(access(room, O)).toBe('none');
    expect(textOf(room.sent[0])).toContain('Welcome to your mediation session.');
    expect(textOf(room.sent[0])).toContain('/team agreement');
    expect(room.sent[1].pinned).toBe(true);
    expect(idsOf(room.sent[1])).toContain(cid('sig', caseId, 'break'));
    expect(textOf(room.sent[2])).toContain('Shared case overview · version 1');
    expect(textOf(last(channel(R)))).toContain('Shared mediation has started');
    expect(answerOf(await h.button(M, staffId(caseId, 'start')))).toContain(GONE);
  });

  it('gives participants their controls and tells the mediator about breaks once', async () => {
    const caseId = await sharedStarted(h);
    expect(answerOf(await h.button(R, cid('pov', caseId)))).toContain('Background');
    expect(answerOf(await h.button(R, cid('pprop', caseId)))).toContain('No records yet.');
    const asked = await h.button(R, cid('sig', caseId, 'break'));
    expect(answerOf(asked)).toContain('This does not pause the discussion');
    expect(textOf(last(channel(R)))).toContain('is asking for a break.');
    expect(answerOf(await h.button(R, cid('sig', caseId, 'break')))).toContain('already told a few minutes ago');
    expect(answerOf(await h.button(R, cid('sig', caseId, 'private')))).toContain('talk with you privately');
    expect(answerOf(await h.button(B, cid('sig', caseId, 'ready')))).toContain('ready to discuss a resolution');
    expect(answerOf(await h.button(B, cid('sig', caseId, 'nope')))).toContain(STALE_CONTROL);
    expect(answerOf(await h.button(O, cid('sig', caseId, 'break')))).toContain(NOT_FOUND);
    expect(answerOf(await h.button(R, cid('ev', caseId)))).toContain('Your evidence');
  });

  it('records facts, claims and commitments with acknowledgments', async () => {
    const caseId = await sharedStarted(h);
    const factForm = await h.button(M, staffId(caseId, 'item', 'AGREED_FACT'));
    expect(modalOf(factForm).id).toBe(staffId(caseId, 'item', 'AGREED_FACT'));
    await h.modal(M, staffId(caseId, 'item', 'AGREED_FACT'), { text: 'Posts were removed on 1 March.' });
    const fact = last(shared());
    expect(fact.content).toBe(`<@${R}> <@${B}>`);
    expect(idsOf(fact)).toHaveLength(1);
    const ack = await h.button(R, idsOf(fact)[0], { message: fact });
    expect(ack.deferUpdate).toHaveBeenCalled();
    expect(textOf(repliesOf(ack)[0])).toContain('Acknowledged by 1 of 2.');
    await h.button(R, idsOf(fact)[0], { message: fact });
    expect(h.store.tables.mediation_item_acks).toHaveLength(1);
    const both = await h.button(B, idsOf(fact)[0], { message: fact });
    expect(textOf(repliesOf(both)[0])).toContain('Acknowledged by everyone asked.');

    const commitmentForm = await h.button(M, staffId(caseId, 'item', 'COMMITMENT'));
    expect(modalOf(commitmentForm).fields).toEqual(['who', 'text']);
    const noOne = await h.modal(M, staffId(caseId, 'item', 'COMMITMENT'), { text: COMMITMENT_TEXT }, { who: [] });
    expect(answerOf(noOne)).toContain('Choose the participant responsible');
    await h.modal(M, staffId(caseId, 'item', 'COMMITMENT'), { text: COMMITMENT_TEXT }, { who: [pid(B)] });
    const commitment = last(shared());
    expect(commitment.content).toBe(`<@${B}>`);
    expect(answerOf(await h.button(R, idsOf(commitment)[0]))).toContain('does not ask you to acknowledge it');
    await h.button(B, idsOf(commitment)[0]);

    await h.modal(M, staffId(caseId, 'item', 'DISPUTED_CLAIM'), { text: 'Whether a warning was given.' });
    expect(idsOf(last(shared()))).toEqual([]);
    const proposals = answerOf(await h.button(R, cid('pprop', caseId)));
    expect(proposals).toContain('1. **Agreed fact (acknowledged)** Posts were removed on 1 March.');
    expect(proposals).toContain(`**Proposed commitment (acknowledged)** <@${B}>: Explain removals.`);
    expect(answerOf(await h.button(M, staffId(caseId, 'item', 'NOPE')))).toContain(STALE_CONTROL);
  });

  it('lets the mediator edit, reorder and remove records', async () => {
    const caseId = await sharedStarted(h);
    await h.modal(M, staffId(caseId, 'item', 'AGREED_FACT'), { text: 'First fact.' });
    await h.modal(M, staffId(caseId, 'item', 'UNRESOLVED_CONCERN'), { text: 'Second concern.' });
    const [first, second] = h.store.tables.mediation_items;
    await h.button(R, cid('ack', caseId, first.id));

    const records = await h.button(M, staffId(caseId, 'recs'));
    expect(idsOf(repliesOf(records)[0])).toEqual([staffId(caseId, 'rec')]);
    const picked = await h.select(M, staffId(caseId, 'rec'), [first.id]);
    expect(idsOf(repliesOf(picked)[0])).toEqual([
      staffId(caseId, 'recedit', first.id),
      staffId(caseId, 'recmove', first.id, 'up'),
      staffId(caseId, 'recmove', first.id, 'down'),
      staffId(caseId, 'recdel', first.id),
    ]);
    const moved = await h.button(M, staffId(caseId, 'recmove', second.id, 'up'));
    expect(textOf(repliesOf(moved)[0])).toContain('1. **Unresolved concern** Second concern.');
    await h.button(M, staffId(caseId, 'recmove', second.id, 'up'));

    const editForm = await h.button(M, staffId(caseId, 'recedit', first.id));
    expect(modalOf(editForm).values.text).toBe('First fact.');
    const edited = await h.modal(M, staffId(caseId, 'recedit', first.id), { text: 'First fact, corrected.' });
    expect(answerOf(edited)).toContain('needs to do so again');
    expect(h.store.tables.mediation_item_acks).toHaveLength(0);
    const redrawn = shared().sent.find(message => message.id === first.message_id);
    expect(textOf(redrawn)).toContain('First fact, corrected.');

    await h.button(M, staffId(caseId, 'recdel', second.id));
    const removed = shared().sent.find(message => message.id === second.message_id);
    expect(textOf(removed)).toContain('This record was removed.');
    expect(answerOf(await h.button(M, staffId(caseId, 'recedit', second.id)))).toContain('That record no longer exists.');
    expect(answerOf(await h.button(R, staffId(caseId, 'recdel', first.id)))).toContain(NOT_FOUND);
  });

  it('posts questions and response requests, and pauses and resumes the discussion', async () => {
    const caseId = await sharedStarted(h);
    const questionForm = await h.button(M, staffId(caseId, 'q'));
    expect(modalOf(questionForm).id).toBe(staffId(caseId, 'q'));
    expect(answerOf(await h.modal(M, staffId(caseId, 'q'), { text: 'What would help?' }))).toBe('Posted in the shared channel.');
    expect(textOf(last(shared()))).toContain('Question from the mediator');

    const requestForm = await h.button(M, staffId(caseId, 'req'));
    expect(modalOf(requestForm).fields).toEqual(['who', 'text']);
    await h.modal(M, staffId(caseId, 'req'), { text: 'Your view on warnings?' }, { who: [pid(B)] });
    expect(last(shared()).content).toBe(`<@${B}>`);
    expect(answerOf(await h.modal(M, staffId(caseId, 'req'), { text: 'x' }, { who: ['nobody'] }))).toContain(STALE_CONTROL);

    const pauseForm = await h.button(M, staffId(caseId, 'pause'));
    expect(modalOf(pauseForm).id).toBe(staffId(caseId, 'pause'));
    expect(answerOf(await h.modal(M, staffId(caseId, 'pause'), { text: 'Ten minutes.' }))).toBe('Paused.');
    expect(h.caseRow()).toMatchObject({ status: 'PAUSED', paused_from: 'IN_MEDIATION' });
    expect(access(shared(), R)).toBe('read');
    expect(access(shared(), M)).toBe('write');
    expect(textOf(last(shared()))).toContain('> Ten minutes.');
    expect(answerOf(await h.button(M, staffId(caseId, 'q')))).toBe('');
    expect(answerOf(await h.modal(M, staffId(caseId, 'q'), { text: 'x' }))).toContain(GONE);
    expect(answerOf(await h.button(B, cid('sig', caseId, 'ready')))).toContain('ready to discuss');

    expect(answerOf(await h.button(M, staffId(caseId, 'resume')))).toBe('Resumed.');
    expect(h.caseRow()).toMatchObject({ status: 'IN_MEDIATION', paused_from: null });
    expect(access(shared(), R)).toBe('write');
    expect(answerOf(await h.button(M, staffId(caseId, 'resume')))).toContain('This case has moved on');
  });

  it('keeps read access for someone who withdraws during shared mediation', async () => {
    const caseId = await sharedStarted(h);
    await h.modal(B, cid('withdraw', caseId), { text: 'I need to step back.' });
    expect(access(shared(), B)).toBe('read');
    expect(access(shared(), R)).toBe('write');
    expect(textOf(last(channel(B)))).toContain('> I need to step back.');
    expect(answerOf(await h.button(B, cid('sig', caseId, 'break')))).toContain('no longer taking part');
  });
});

describe('resolution and closing', () => {
  it('versions the resolution, takes individual answers and refuses stale ones', async () => {
    const caseId = await sharedStarted(h);
    await h.modal(M, staffId(caseId, 'item', 'AGREED_FACT'), { text: 'Posts were removed on 1 March.' });
    await h.modal(M, staffId(caseId, 'item', 'COMMITMENT'), { text: COMMITMENT_TEXT }, { who: [pid(B)] });
    const seeded = await h.button(M, staffId(caseId, 'doc', 'RESOLUTION', '0'));
    expect(modalOf(seeded).values.agreements).toBe('- Posts were removed on 1 March.');
    expect(modalOf(seeded).values.commitments).toBe(`- <@${B}>: Explain removals.`);
    expect(answerOf(await h.button(M, staffId(caseId, 'respub')))).toContain('There is no new draft');

    const followUp = daysFromNow(30);
    const [first, second] = RESOLUTION_PARTS(followUp);
    await h.modal(M, staffId(caseId, 'doc', 'RESOLUTION', '0'), first);
    expect(h.caseRow().status).toBe('PROPOSING_RESOLUTION');
    const badDate = await h.modal(M, staffId(caseId, 'doc', 'RESOLUTION', '1'), { ...second, follow_up: '2020-01-01' });
    expect(answerOf(badDate)).toContain('must be in the future');
    await h.modal(M, staffId(caseId, 'doc', 'RESOLUTION', '1'), second);
    const published = await h.button(M, staffId(caseId, 'respub'));
    expect(answerOf(published)).toContain('Published version 1 in the shared channel.');
    expect(h.caseRow().status).toBe('AWAITING_RESOLUTION_RESPONSES');
    const v1 = withButton(shared(), cid('resp', caseId));
    const v1Ids = idsOf(v1);
    expect(v1Ids).toHaveLength(3);
    expect(v1.content).toBe(`<@${R}> <@${B}>`);

    const change = idsOf(v1)[1];
    expect(modalOf(await h.button(R, change, { message: v1 })).id).toBe(change);
    await h.modal(R, change, { text: 'Please add a timeline.' }, {}, null, { message: v1 });
    expect(textOf(last(channel(R)))).toContain('asked for changes to proposed resolution version 1.');
    await h.button(B, idsOf(v1)[2], { message: v1 });
    expect(textOf(last(channel(B)))).toContain('does not agree with proposed resolution version 1.');

    await h.modal(M, staffId(caseId, 'doc', 'RESOLUTION', '0'), { ...first, summary: 'Updated summary with a timeline.' });
    expect(answerOf(await h.button(M, staffId(caseId, 'respub')))).toContain('Published version 2');
    expect(idsOf(v1)).toEqual([]);
    const v2 = withButton(shared(), cid('resp', caseId));
    expect(textOf(v2)).toContain('Changed since version 1:** Summary of the issue');
    const stale = await h.button(R, v1Ids[0], { message: v1 });
    expect(answerOf(stale)).toContain('That version is no longer current');

    await h.button(M, staffId(caseId, 'end'));
    const early = await h.select(M, staffId(caseId, 'outcome'), ['RESOLVED']);
    expect(answerOf(early)).toContain('Not every participant has agreed to resolution version 2.');
    await h.button(R, idsOf(v2)[0], { message: v2 });
    await h.button(B, idsOf(v2)[0], { message: v2 });
    expect(textOf(last(h.alerts))).toContain('Every participant has answered proposed resolution version 2.');
    const agreements = answerOf(await h.button(B, cid('pprop', caseId)));
    expect(agreements).toContain('Responses to version 2');
    expect(agreements).toContain(`<@${R}>: Agrees`);
  });

  it('closes as resolved: locks the channels, posts the report and keeps private material out of it', async () => {
    const followUp = daysFromNow(30);
    const caseId = await resolutionPublished(h, followUp);
    const resolution = currentResolution(h) as string;
    await h.button(R, cid('resp', caseId, resolution, 'A'));
    await h.button(B, cid('resp', caseId, resolution, 'A'));
    await h.modal(M, staffId(caseId, 'note'), { text: NOTE });

    const outcomes = await h.button(M, staffId(caseId, 'end'));
    expect(idsOf(repliesOf(outcomes)[0])).toEqual([staffId(caseId, 'outcome')]);
    const form = await h.select(M, staffId(caseId, 'outcome'), ['RESOLVED']);
    expect(modalOf(form)).toMatchObject({ id: staffId(caseId, 'close', 'RESOLVED'), values: { date: followUp } });
    const closed = await h.modal(M, staffId(caseId, 'close', 'RESOLVED'), { text: 'Done', date: followUp });
    expect(answerOf(closed)).toContain('Closed as **Resolved**');

    expect(h.caseRow()).toMatchObject({ status: 'CLOSED', outcome: 'RESOLVED', outcome_reason: 'Done' });
    expect(h.store.tables.mediation_documents.find(row => row.id === resolution)?.status).toBe('FINAL');
    expect(h.store.tables.mediation_follow_ups).toHaveLength(1);
    expect([access(shared(), R), access(shared(), M), access(channel(B), B)]).toEqual(['read', 'read', 'read']);
    const report = shared().sent.slice(-1).map(textOf).join('\n');
    expect(report).toContain('Case #0001: mediation report');
    expect(report).toContain('accepted by every participant');
    expect(report).not.toContain(ACCOUNT);
    expect(report).not.toContain(NOTE);
    expect(textOf(last(channel(R)))).toContain('This case has closed: **Resolved**');

    expect(answerOf(await h.button(R, cid('rep', caseId)))).toContain('mediation report');
    expect(answerOf(await h.modal(M, staffId(caseId, 'close', 'RESOLVED'), { text: '', date: '' })))
      .toContain('This case is already closed.');
    expect(answerOf(await h.button(R, cid('pov', caseId)))).toContain('Background');
    expect(answerOf(await h.button(R, cid('ev', caseId)))).toContain('Evidence can no longer be added');
    expect(answerOf(await h.button(M, staffId(caseId, 'end')))).toContain(GONE);
  });

  it('refuses a partial resolution until a record is acknowledged, and closes as unresolved', async () => {
    const caseId = await sharedStarted(h);
    expect(answerOf(await h.select(M, staffId(caseId, 'outcome'), ['PARTIALLY_RESOLVED'])))
      .toContain('needs at least one record');
    await h.modal(M, staffId(caseId, 'item', 'COMMITMENT'), { text: COMMITMENT_TEXT }, { who: [pid(B)] });
    await h.button(B, cid('ack', caseId, h.store.tables.mediation_items[0].id));
    const form = await h.select(M, staffId(caseId, 'outcome'), ['PARTIALLY_RESOLVED']);
    expect(modalOf(form).id).toBe(staffId(caseId, 'close', 'PARTIALLY_RESOLVED'));
    await h.modal(M, staffId(caseId, 'close', 'PARTIALLY_RESOLVED'), { text: '', date: '' });
    expect(h.caseRow().outcome).toBe('PARTIALLY_RESOLVED');
    expect(shared().sent.map(textOf).join('\n')).toContain('Accepted commitments');
    expect(answerOf(await h.select(M, staffId(caseId, 'outcome'), ['NOT_AN_OUTCOME']))).toContain(STALE_CONTROL);
  });
});

describe('follow-up, dashboards and retention', () => {
  async function closedWithFollowUp(): Promise<string> {
    const followUp = daysFromNow(30);
    const caseId = await resolutionPublished(h, followUp);
    const resolution = currentResolution(h) as string;
    await h.button(R, cid('resp', caseId, resolution, 'A'));
    await h.button(B, cid('resp', caseId, resolution, 'A'));
    await h.modal(M, staffId(caseId, 'close', 'RESOLVED'), { text: '', date: followUp });
    return caseId;
  }

  it('reminds the mediator once on the follow-up date and records how it went', async () => {
    const caseId = await closedWithFollowUp();
    const alerts = h.alerts.sent.length;
    await mediationTimer(new Date(Date.now() + 10 * DAY));
    expect(h.alerts.sent).toHaveLength(alerts);
    await mediationTimer(new Date(Date.now() + 31 * DAY));
    expect(h.alerts.sent).toHaveLength(alerts + 1);
    expect(last(h.alerts).content).toBe(`<@${M}>`);
    expect(textOf(last(h.alerts))).toContain('A follow-up is due for this case.');
    expect(h.store.tables.mediation_follow_ups[0].status).toBe('NOTIFIED');
    await mediationTimer(new Date(Date.now() + 32 * DAY));
    expect(h.alerts.sent).toHaveLength(alerts + 1);

    const panel = await h.button(M, cid('staff', caseId));
    expect(repliesOf(panel).length).toBeGreaterThan(1);
    expect(idsOf(repliesOf(panel)[0])).toContain(staffId(caseId, 'fu', 'FULFILLED'));
    expect(answerOf(panel)).toContain('Case #0001: mediation report');

    const reschedule = await h.button(M, staffId(caseId, 'fu', 'RESCHEDULED'));
    expect(modalOf(reschedule).id).toBe(staffId(caseId, 'fu', 'RESCHEDULED'));
    expect(answerOf(await h.modal(M, staffId(caseId, 'fu', 'RESCHEDULED'), { date: '' }))).toContain('Choose the new');
    await h.modal(M, staffId(caseId, 'fu', 'RESCHEDULED'), { date: daysFromNow(60) });
    expect(h.store.tables.mediation_follow_ups.map(row => row.status)).toEqual(['COMPLETED', 'SCHEDULED']);
    expect(answerOf(await h.button(M, staffId(caseId, 'fu', 'FULFILLED')))).toBe('Recorded: Commitments fulfilled.');
    expect(answerOf(await h.button(M, staffId(caseId, 'fu', 'NO_ACTION')))).toBe('This case has no open follow-up.');
    expect(answerOf(await h.button(M, staffId(caseId, 'fu', 'NOPE')))).toContain(STALE_CONTROL);
  });

  it('lists cases on the personal and mediator dashboards', async () => {
    const caseId = await closedWithFollowUp();
    await h.button(C, 'med~start');

    const own = await h.command(R, 'status');
    expect(own.result).toBe(true);
    expect(answerOf(own)).toContain('**Case #0001** · Closed · Resolved');
    expect(answerOf(own)).toContain('you requested it (submitted)');
    expect(idsOf(repliesOf(own)[0])).toEqual(['med~mine~-']);
    const summary = await h.select(R, 'med~mine~-', [caseId]);
    expect(answerOf(summary)).toContain('**Your part:** you requested mediation (submitted)');
    expect(idsOf(repliesOf(summary)[0])).toEqual([cid('pov', caseId), cid('pprop', caseId), cid('rep', caseId)]);
    expect(answerOf(await h.command(O, 'status'))).toContain('You are not part of any mediation case.');

    const dashboard = await h.command(M, 'manage');
    expect(answerOf(dashboard)).toContain('**Closed cases**');
    expect(answerOf(dashboard)).not.toContain('Case #0002');
    const opened = await h.select(M, 'med~open~-', [caseId]);
    expect(answerOf(opened)).toContain('Mediator controls');
    const byNumber = await h.command(M, 'manage', { case: 1 });
    expect(answerOf(byNumber)).toContain('Case #0001 · Mediator controls');
    expect(answerOf(await h.command(M, 'manage', { case: 2 }))).toContain(NOT_FOUND);
    const filtered = await h.command(M, 'manage', {
      status: 'followup', mediator: { id: M }, participant: { id: B }, outcome: 'RESOLVED', since: '2020-01-01',
    });
    expect(answerOf(filtered)).toContain('No cases match.');
    const page = await h.button(M, `med~page~-~1~${'closed....'}`);
    expect(page.deferUpdate).toHaveBeenCalled();
    expect(answerOf(page)).toContain('Page 1 of 1');
    expect(answerOf(await h.command(M, 'manage', { since: '1 March' }))).toContain('YYYY-MM-DD');
    expect(answerOf(await h.command(R, 'manage'))).toContain('Only mediators can use the mediation dashboard.');
    expect(answerOf(await h.select(R, 'med~open~-', [caseId]))).toContain(NOT_FOUND);
  });

  it('deletes the channels and content after retention, keeping the case record', async () => {
    const caseId = await closedWithFollowUp();
    const channels = [h.caseRow().channel_id, h.participant(R)?.channel_id, h.participant(B)?.channel_id];
    await mediationTimer(new Date(Date.now() + 300 * DAY));
    expect(h.caseRow().content_purged_at).toBeNull();
    await mediationTimer(new Date(Date.now() + 400 * DAY));
    channels.forEach(id => expect(h.guild.channelMap.has(id)).toBe(false));
    expect(h.caseRow()).toMatchObject({ status: 'CLOSED', outcome: 'RESOLVED', channel_id: null });
    expect(h.caseRow().content_purged_at).toBeInstanceOf(Date);
    ['mediation_statements', 'mediation_evidence', 'mediation_items', 'mediation_documents', 'mediation_responses',
      'mediation_notes', 'mediation_follow_ups'].forEach(table => {
      expect(h.store.tables[table as keyof typeof h.store.tables].filter(row => row.case_id === caseId)).toHaveLength(0);
    });
    expect(h.store.tables.mediation_events.some(row => row.type === 'CONTENT_PURGED')).toBe(true);
  });
});
