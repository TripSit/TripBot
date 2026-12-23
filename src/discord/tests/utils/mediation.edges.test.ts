import { MessageFlags } from 'discord.js';
import {
  decodeFilters, encodeFilters, isDiscordCdn, mediationTimer,
} from '../../utils/mediation';
import {
  ACCOUNT,
  approved,
  cid,
  drafted,
  invited,
  overviewShared,
  ready,
  resolutionPublished,
  sharedStarted,
  staffId,
  submitted,
} from '../../../vitest/utils/mediationStages';
import {
  FakeChannel,
  GUILD_ID,
  Harness,
  USERS,
  access,
  answerOf,
  cdnFile,
  createHarness,
  discordError,
  fakeGuild,
  idsOf,
  modalOf,
  repliesOf,
  textOf,
} from '../../../vitest/utils/mediationHarness';
import { dbMock } from '../../../vitest/utils/mockDb';

const {
  reporter: R, blake: B, casey: C, primary: M, second: N, outsider: O, stranger: S,
} = USERS;
const DAY = 86400000;
const NO_ACCESS = 'could not be found, or you do not have access to it';
const INVALID = 'This control is no longer valid.';
const FAILED = 'Something went wrong, so this may not have been saved. Please check the case and try again.';
const NOT_POSTED = 'could not be posted in the channel';
const ACCESS_WARNING = 'Channel access could not be updated just now.';
const NOTE_TEXT = 'Very private mediator note';
const INVALID_FULL = 'This control is no longer valid. Please use the latest message.';
const TEAM_ONLY = 'Only TripSit team members';
const GONE = 'no longer available';
const MOVED_ON = 'This case has moved on';
const NO_RECORD = 'That record no longer exists.';
const PIN_LIMIT = 'Maximum pins';
const MISSING_ACCESS = 'Missing Access';

let h: Harness;

beforeEach(() => {
  h = createHarness();
});

afterEach(() => h.restore());

const pid = (userId: string): string => h.participant(userId)?.id;
const channel = (userId: string): FakeChannel => h.channelOf(userId) as FakeChannel;
const shared = (): FakeChannel => h.shared() as FakeChannel;
/** Makes every later permission update on this channel fail, as a Discord outage would. */
const breakAccessUpdates = (target: FakeChannel) => target.permissionOverwrites.set
  .mockRejectedValue(discordError(50013, 'DiscordAPIError[50013]'));

describe('who may use team mediation', () => {
  it('is only for team members in the TripSit server, and needs a configured mediator', async () => {
    expect(answerOf(await h.button(S, 'med~start'))).toContain(TEAM_ONLY);
    expect(answerOf(await h.button(R, 'med~start', { guild: null }))).toContain(TEAM_ONLY);
    expect(answerOf(await h.button(R, 'med~start', { guild: fakeGuild('900000000000000002') })))
      .toContain(TEAM_ONLY);
    expect(answerOf(await h.command(S, 'status'))).toContain(TEAM_ONLY);
    expect(answerOf(await h.command(R, 'nope'))).toContain(INVALID);
    env.MEDIATION_PRIMARY_MEDIATOR_ID = '';
    env.MEDIATION_MEDIATOR_IDS = [];
    expect(answerOf(await h.button(R, 'med~start'))).toContain('no mediators are configured');
    expect(h.store.tables.mediation_cases).toHaveLength(0);
  });

  it('only accepts current team members as the people named', async () => {
    await h.button(R, 'med~start');
    const caseId = h.caseId();
    h.guild.addMember(USERS.bot, true, true);
    for (const named of [[S], ['100000000000000077'], [USERS.bot]]) { // eslint-disable-line no-restricted-syntax
      const refused = await h.pickUsers(R, cid('who', caseId), named); // eslint-disable-line no-await-in-loop
      expect(answerOf(refused)).toContain('Everyone you name must be a current TripSit team member.');
    }
    expect(answerOf(await h.pickUsers(R, cid('who', caseId), [R]))).toContain('You cannot name yourself.');
    expect(answerOf(await h.pickUsers(R, cid('who', caseId), [B, C, N, O, M, USERS.third])))
      .toContain('Choose between 1 and 5 people.');
    expect(answerOf(await h.select(R, cid('who', caseId), [B]))).toContain(INVALID);
  });

  it('never lets anyone open a case from another server, or a forged id', async () => {
    const caseId = await submitted(h);
    const elsewhere = fakeGuild('900000000000000002');
    elsewhere.addMember(M);
    expect(answerOf(await h.button(M, cid('staff', caseId), { guild: elsewhere }))).toContain(NO_ACCESS);
    expect(answerOf(await h.button(M, cid('staff', caseId), { guild: null }))).toContain(NO_ACCESS);
    expect(answerOf(await h.button(M, cid('staff', 'not-a-case')))).toContain(NO_ACCESS);
    expect(answerOf(await h.button(M, cid('staff', '00000000-0000-4000-8000-000000000000')))).toContain(NO_ACCESS);
    expect(answerOf(await h.button(M, cid('bogus', caseId)))).toContain(INVALID);
    expect(answerOf(await h.button(M, 'med~constructor~x'))).toContain(INVALID);
    expect(answerOf(await h.modal(M, staffId(caseId, 'outcome'), {}))).toContain(INVALID);
    expect(answerOf(await h.select(M, 'med~mine~-', [caseId]))).toContain(NO_ACCESS);
    expect(answerOf(await h.select(M, 'med~open~-', []))).toContain(NO_ACCESS);
    expect(answerOf(await h.button(M, 'med~mine~-'))).toContain(NO_ACCESS);
  });

  it('keeps a draft from every mediator, and a named person out until they are invited', async () => {
    const caseId = await drafted(h);
    expect(answerOf(await h.button(M, cid('staff', caseId)))).toContain(NO_ACCESS);
    expect(answerOf(await h.command(M, 'manage', { case: 1 }))).toContain(NO_ACCESS);
    await h.button(R, cid('submitYes', caseId));
    expect(answerOf(await h.button(B, cid('concerns', caseId)))).toContain(NO_ACCESS);
    expect(answerOf(await h.command(B, 'status'))).toContain('You are not part of any mediation case.');
    expect(answerOf(await h.button(N, cid('staff', caseId)))).toContain(NO_ACCESS);
    expect(answerOf(await h.button(USERS.third, cid('staff', caseId)))).toContain(NO_ACCESS);
  });

  it('never lets someone involved in the dispute manage it, even the primary mediator', async () => {
    env.MEDIATION_MEDIATOR_IDS = [B];
    const caseId = await submitted(h);
    expect(h.caseRow().mediator_id).toBe(M);
    const asRespondent = await h.button(B, cid('staff', caseId));
    expect(answerOf(asRespondent)).toContain(NO_ACCESS);

    h.restore();
    h = createHarness();
    env.MEDIATION_PRIMARY_MEDIATOR_ID = B;
    env.MEDIATION_MEDIATOR_IDS = [];
    const unmanaged = await submitted(h);
    expect(h.caseRow().mediator_id).toBeNull();
    expect(textOf(h.leadership.sent[0])).toContain('every configured mediator is involved in it');
    expect(answerOf(await h.button(B, cid('staff', unmanaged)))).toContain(NO_ACCESS);
  });
});

describe('controls that no longer apply', () => {
  it('refuses statement edits and submissions outside their stage', async () => {
    const caseId = await submitted(h);
    expect(answerOf(await h.button(R, cid('field', caseId, 'context')))).toContain('That is not part of your statement.');
    expect(answerOf(await h.button(R, cid('field', caseId, 'account')))).toContain('cannot be edited at this stage');
    expect(answerOf(await h.button(R, cid('submit', caseId)))).toContain('cannot be submitted at this stage');
    expect(answerOf(await h.button(R, cid('evAdd', caseId, 'BOGUS')))).toContain(INVALID);
    expect(answerOf(await h.button(R, cid('pov', caseId)))).toContain('There is no shared case overview yet.');
    expect(answerOf(await h.button(R, cid('rep', caseId)))).toContain('available once the case closes');
    expect(answerOf(await h.button(R, cid('sig', caseId, 'break')))).toContain(GONE);
    expect(answerOf(await h.button(M, staffId(caseId, 'doc', 'BOGUS', '0')))).toContain(INVALID);
    expect(answerOf(await h.button(M, staffId(caseId, 'doc', 'OVERVIEW', '7')))).toContain(INVALID);
    expect(answerOf(await h.button(M, staffId(caseId, 'doc', 'OVERVIEW', '0')))).toContain(GONE);
    expect(answerOf(await h.button(M, staffId(caseId, 'invpub')))).toContain(GONE);
    expect(answerOf(await h.button(M, staffId(caseId, 'recs')))).toContain(GONE);
  });

  it('answers a double submission or withdrawal only once', async () => {
    const caseId = await drafted(h);
    const clicks = await Promise.all([
      h.button(R, cid('submitYes', caseId)),
      h.button(R, cid('submitYes', caseId)),
    ]);
    expect(clicks.map(answerOf).join('\n')).toContain('This was already submitted.');
    expect(h.alerts.sent).toHaveLength(1);

    const leaving = await Promise.all([
      h.modal(R, cid('withdraw', caseId), { text: '' }),
      h.modal(R, cid('withdraw', caseId), { text: '' }),
    ]);
    expect(leaving.map(answerOf).join('\n')).toContain('You have already withdrawn.');
  });

  it('refuses a second information request or referral once the case moved on', async () => {
    const caseId = await submitted(h);
    expect(modalOf(await h.button(M, staffId(caseId, 'info'))).id).toBe(staffId(caseId, 'info'));
    await h.modal(M, staffId(caseId, 'info'), { text: 'More please.' });
    expect(answerOf(await h.modal(M, staffId(caseId, 'info'), { text: 'Again.' }))).toContain(MOVED_ON);
    await h.modal(M, staffId(caseId, 'decline'), { text: '' });
    expect(answerOf(await h.modal(M, staffId(caseId, 'lead'), { text: 'Late.' }))).toContain(MOVED_ON);
    expect(answerOf(await h.button(M, staffId(caseId, 'assign')))).toContain(GONE);
  });

  it('rejects a response to an unknown or foreign document, and from someone not asked', async () => {
    const caseId = await resolutionPublished(h);
    const resolution = h.store.tables.mediation_documents.find(row => row.kind === 'RESOLUTION');
    expect(answerOf(await h.button(R, cid('resp', caseId, resolution?.id, 'Z')))).toContain(INVALID);
    expect(answerOf(await h.button(R, cid('resp', caseId, 'nope', 'A')))).toContain('not part of this case');
    const summary = h.store.tables.mediation_documents.find(row => row.kind === 'INVITATION');
    expect(answerOf(await h.button(B, cid('resp', caseId, summary?.id, 'A'))))
      .toContain('Only the participants asked to review this can answer it.');
    expect(answerOf(await h.button(M, cid('resp', caseId, resolution?.id, 'A')))).toContain(NO_ACCESS);
  });

  it('refuses records that do not exist and acknowledgments outside active mediation', async () => {
    const caseId = await sharedStarted(h);
    await h.modal(M, staffId(caseId, 'item', 'AGREED_FACT'), { text: 'Fact.' });
    const [item] = h.store.tables.mediation_items;
    expect(answerOf(await h.select(M, staffId(caseId, 'rec'), []))).toContain(NO_RECORD);
    expect(answerOf(await h.button(R, cid('ack', caseId, 'x')))).toContain(NO_RECORD);
    const moved = await h.button(M, staffId(caseId, 'recmove', item.id, 'down'));
    expect(textOf(repliesOf(moved)[0])).toContain('1. **Agreed fact');
    await h.button(M, staffId(caseId, 'pause'));
    await h.modal(M, staffId(caseId, 'pause'), {});
    expect(answerOf(await h.button(R, cid('ack', caseId, item.id)))).toContain(GONE);
    expect(answerOf(await h.button(M, staffId(caseId, 'respub')))).toContain(GONE);
  });

  it('refuses invalid dates for the resolution follow-up and the case close', async () => {
    const caseId = await sharedStarted(h);
    const badFormat = await h.modal(M, staffId(caseId, 'doc', 'RESOLUTION', '1'), { follow_up: '2027-02-30' });
    expect(answerOf(badFormat)).toContain('Write the follow-up date as YYYY-MM-DD');
    expect(answerOf(await h.modal(M, staffId(caseId, 'close', 'UNRESOLVED'), { text: '', date: 'soon' })))
      .toContain('Write the follow-up date as YYYY-MM-DD');
    await h.modal(M, staffId(caseId, 'doc', 'RESOLUTION', '0'), { summary: 'Summary.' });
    dbMock.mediation_documents.update.mockResolvedValueOnce({} as never);
    const draft = h.store.tables.mediation_documents.find(row => row.kind === 'RESOLUTION');
    if (draft) draft.content = { ...draft.content, follow_up: 'not a date' };
    expect(answerOf(await h.button(M, staffId(caseId, 'respub')))).toContain('Write the follow-up date');
    expect(answerOf(await h.modal(M, staffId(caseId, 'close', 'BOGUS'), {}))).toContain(INVALID);
  });

  it('needs two people taking part before shared mediation starts', async () => {
    const caseId = await approved(h);
    await h.modal(R, cid('withdraw', caseId), { text: '' });
    expect(h.caseRow().status).toBe('AWAITING_RESPONDENT');
    await h.modal(M, staffId(caseId, 'doc', 'INVITATION', '0'), { concerns: 'Concerns.' });
    await h.button(M, staffId(caseId, 'invpub'));
    await h.button(M, staffId(caseId, 'invsend'));
    await (await import('../../../vitest/utils/mediationStages')).respondentSubmits(h, caseId, B);
    expect(h.caseRow().status).toBe('READY_FOR_MEDIATION');
    await h.modal(M, staffId(caseId, 'doc', 'OVERVIEW', '0'), { background: 'Background.' });
    await h.button(M, staffId(caseId, 'ovpub'));
    expect(answerOf(await h.button(M, staffId(caseId, 'start')))).toContain('needs at least two participants');
    expect(answerOf(await h.button(M, staffId(caseId, 'ovpub')))).toContain('There is no new draft to publish');
  });

  it('refuses publishing a document without its required section', async () => {
    const caseId = await ready(h);
    await h.modal(M, staffId(caseId, 'doc', 'OVERVIEW', '1'), { questions: 'Questions?', common_ground: '' });
    expect(answerOf(await h.button(M, staffId(caseId, 'ovpub')))).toContain('Please fill in: Background.');
  });
});

describe('when Discord or the database fails', () => {
  it('reports unexpected errors without logging what was written', async () => {
    const caseId = await submitted(h);
    const errors = vi.spyOn(log, 'error');
    h.store.failNext.set('mediation_notes.create', Object.assign(new Error(NOTE_TEXT), { code: 'P2010' }));
    const failed = await h.modal(M, staffId(caseId, 'note'), { text: NOTE_TEXT });
    expect(answerOf(failed)).toBe(FAILED);
    expect(errors).toHaveBeenCalledWith(expect.any(String), 'Team mediation interaction failed: Error P2010');
    expect(JSON.stringify(errors.mock.calls)).not.toContain(NOTE_TEXT);

    h.store.failNext.set('mediation_notes.create', {} as Error);
    await h.modal(M, staffId(caseId, 'note'), { text: 'x' });
    expect(errors).toHaveBeenLastCalledWith(expect.any(String), 'Team mediation interaction failed: unknown error');
  });

  it('still tries to answer when the first reply fails, and logs when that fails too', async () => {
    const caseId = await submitted(h);
    const warn = vi.spyOn(log, 'warn');
    const interaction = await h.button(M, cid('staff', caseId), {});
    expect(interaction.editReply).toHaveBeenCalled();

    const broken = await (async () => {
      const { mediationInteraction } = await import('../../utils/mediation');
      const fake = {
        customId: cid('staff', caseId),
        guild: h.guild,
        user: { id: M },
        member: null,
        message: null,
        deferred: false,
        replied: false,
        isModalSubmit: () => false,
        isMessageComponent: () => true,
        isUserSelectMenu: () => false,
        isStringSelectMenu: () => false,
        isAnySelectMenu: () => false,
        deferReply: vi.fn(async () => { throw new Error('Unknown interaction'); }),
        editReply: vi.fn(),
        followUp: vi.fn(),
        reply: vi.fn(async () => { throw new Error('Unknown interaction'); }),
      };
      await mediationInteraction(fake as never);
      return fake;
    })();
    expect(broken.reply).toHaveBeenCalledWith({ content: FAILED, flags: MessageFlags.Ephemeral });
    expect(warn).toHaveBeenCalledWith(expect.any(String), 'Could not report a team mediation error: Error');
  });

  it('follows up instead of replacing a list when an update fails', async () => {
    const caseId = await sharedStarted(h);
    const updating = await h.select(M, staffId(caseId, 'rec'), ['missing']);
    expect(updating.deferUpdate).toHaveBeenCalled();
    expect(updating.followUp).toHaveBeenCalledWith({
      content: NO_RECORD, flags: MessageFlags.Ephemeral,
    });
  });

  it('warns the mediator when channel access could not be updated, and keeps the case moving', async () => {
    const caseId = await drafted(h);
    breakAccessUpdates(channel(R));
    const submittedReply = await h.button(R, cid('submitYes', caseId));
    expect(answerOf(submittedReply)).toContain(ACCESS_WARNING);
    expect(h.caseRow().status).toBe('AWAITING_MEDIATOR_REVIEW');
    channel(R).permissionOverwrites.set.mockReset();
    channel(R).permissionOverwrites.set.mockImplementation(async (list: unknown[]) => {
      const { PermissionsBitField } = await import('discord.js');
      channel(R).permissionOverwrites.cache = new Map((list as Array<{ id: string; allow?: never; deny?: never }>)
        .map(entry => [entry.id, {
          allow: { bitfield: PermissionsBitField.resolve(entry.allow ?? []) },
          deny: { bitfield: PermissionsBitField.resolve(entry.deny ?? []) },
        }]));
    });
    await mediationTimer(new Date());
    expect(access(channel(R), M)).toBe('write');
  });

  it('treats a passing error as an error, never as a deleted channel or a member who left', async () => {
    await h.button(R, 'med~start');
    h.guild.failChannelFetch = discordError(500, 'HTTPError');
    expect(answerOf(await h.button(R, 'med~start'))).toBe(FAILED);
    h.guild.failChannelFetch = null;
    expect(h.guild.channels.create).toHaveBeenCalledTimes(1);

    const caseId = await submitted(h);
    h.guild.failMemberFetch = discordError(500, 'HTTPError');
    const reply = await h.modal(M, staffId(caseId, 'assign'), {}, { lead: [M] });
    expect(answerOf(reply)).toContain('Assigned.');
    expect(answerOf(reply)).toContain(ACCESS_WARNING);
    h.guild.failMemberFetch = null;
    expect(access(channel(R), R)).toBe('write');
    expect(access(channel(R), M)).toBe('write');
  });

  it('recreates a deleted private channel and control message when they are next needed', async () => {
    await h.button(R, 'med~start');
    const first = channel(R);
    h.guild.channelMap.delete(first.id);
    await h.button(R, 'med~start');
    const second = channel(R);
    expect(second.id).not.toBe(first.id);
    second.sent.splice(second.sent.findIndex(message => message.pinned), 1);
    h.guild.failPin = new Error(PIN_LIMIT);
    await h.pickUsers(R, cid('who', h.caseId()), [B]);
    expect(h.participant(R)?.message_id).toBe(second.sent[second.sent.length - 1].id);
    second.sent.splice(0, second.sent.length);
    second.failSend = new Error(MISSING_ACCESS);
    const saved = await h.modal(R, cid('field', h.caseId(), 'account'), { value: ACCOUNT });
    expect(answerOf(saved)).toContain('Saved "What happened"');
  });

  it('deletes a duplicate channel created by a concurrent click', async () => {
    await drafted(h);
    const caseId = h.caseId();
    const reporterRow = h.store.tables.mediation_participants.find(row => row.discord_id === R);
    const realUpdate = dbMock.mediation_participants.updateMany.getMockImplementation();
    dbMock.mediation_participants.updateMany.mockResolvedValueOnce({ count: 0 });
    if (reporterRow) h.guild.channelMap.delete(reporterRow.channel_id);
    const clicked = await h.button(R, 'med~start');
    expect(answerOf(clicked)).toContain('Someone else just set this up. Please try again.');
    const created = h.guild.channels.create.mock.results.at(-1)?.value;
    expect((await created).delete).toHaveBeenCalledWith('Duplicate mediation channel');
    dbMock.mediation_participants.updateMany.mockImplementation(realUpdate as never);
    expect(h.caseId()).toBe(caseId);
  });

  it('falls back to the mediators channel when a participant channel cannot be reached', async () => {
    const caseId = await sharedStarted(h);
    h.guild.channelMap.delete(h.participant(R)?.channel_id);
    await h.button(R, cid('sig', caseId, 'break'));
    expect(textOf(h.alerts.sent[h.alerts.sent.length - 1]))
      .toContain('A participant in this case is waiting for a mediator in their private channel.');
  });

  async function invitedWithBlockedChannel(): Promise<string> {
    h.restore();
    h = createHarness();
    const caseId = await approved(h);
    await h.modal(M, staffId(caseId, 'doc', 'INVITATION', '0'), { concerns: 'Concerns.' });
    await h.button(M, staffId(caseId, 'invpub'));
    const create = h.guild.channels.create.getMockImplementation() as (options: unknown) => Promise<FakeChannel>;
    h.guild.channels.create.mockImplementationOnce(async (options: unknown) => {
      const created = await create(options);
      created.failSend = new Error(MISSING_ACCESS);
      return created;
    });
    const reply = answerOf(await h.button(M, staffId(caseId, 'invsend')));
    expect(h.participant(B)?.status).toBe('INVITED');
    expect(h.participant(B)?.message_id).toBeNull();
    channel(B).failSend = null;
    expect(answerOf(await h.button(M, staffId(caseId, 'invsend')))).toContain('Sent 1 invitation(s).');
    return reply;
  }

  it('says when an invitation, overview, record, question or resolution could not be posted', async () => {
    const caseId = await approved(h, [B, C]);
    await h.modal(M, staffId(caseId, 'doc', 'INVITATION', '0'), { concerns: 'Concerns.' });
    channel(R).failSend = new Error(MISSING_ACCESS);
    expect(answerOf(await h.button(M, staffId(caseId, 'invpub')))).toContain(`Published, but the summary ${NOT_POSTED}`);
    channel(R).failSend = null;

    const createChannel = h.guild.channels.create.getMockImplementation();
    h.guild.channels.create.mockImplementationOnce(async () => { throw discordError(50013, 'DiscordAPIError[50013]'); });
    const partial = await h.button(M, staffId(caseId, 'invsend'));
    expect(answerOf(partial)).toContain('Sent 1 of 2 invitation(s).');
    h.guild.channels.create.mockImplementation(createChannel as never);
    h.guild.failPin = new Error(PIN_LIMIT);
    expect(answerOf(await h.button(M, staffId(caseId, 'invsend')))).toContain('Sent 1 invitation(s).');
    h.guild.failPin = null;

    const blocked = await invitedWithBlockedChannel();
    expect(blocked).toContain('Sent 0 of 1 invitation(s).');
  });

  it('reports shared-channel posts that fail', async () => {
    const caseId = await overviewShared(h);
    channel(B).failSend = new Error(MISSING_ACCESS);
    await h.modal(M, staffId(caseId, 'doc', 'OVERVIEW', '1'), { questions: 'New question?' });
    expect(answerOf(await h.button(M, staffId(caseId, 'ovpub')))).toContain("in at least one participant's channel");
    channel(B).failSend = null;
    h.guild.failPin = new Error(PIN_LIMIT);
    await h.button(M, staffId(caseId, 'start'));
    h.guild.failPin = null;
    expect(h.caseRow().status).toBe('IN_MEDIATION');

    shared().failSend = new Error(MISSING_ACCESS);
    await h.modal(M, staffId(caseId, 'doc', 'OVERVIEW', '1'), { questions: 'Another question?' });
    expect(answerOf(await h.button(M, staffId(caseId, 'ovpub')))).toContain(`Published, but the overview ${NOT_POSTED}`);
    expect(answerOf(await h.modal(M, staffId(caseId, 'q'), { text: 'Q?' }))).toContain(`The question ${NOT_POSTED}`);
    expect(answerOf(await h.modal(M, staffId(caseId, 'req'), { text: 'R?' }, { who: [pid(B)] })))
      .toContain(`The request ${NOT_POSTED}`);
    expect(answerOf(await h.modal(M, staffId(caseId, 'item', 'AGREED_FACT'), { text: 'Fact.' })))
      .toContain(`Recorded, but the record ${NOT_POSTED}`);
    await h.modal(M, staffId(caseId, 'doc', 'RESOLUTION', '0'), { summary: 'Summary.' });
    expect(answerOf(await h.button(M, staffId(caseId, 'respub')))).toContain(`Published version 1, but it ${NOT_POSTED}`);
    shared().failSend = null;
    expect(answerOf(await h.modal(M, staffId(caseId, 'q'), { text: 'Q?' }))).toBe('Posted in the shared channel.');
  });

  it('keeps the case where it was when it moved on while shared mediation was starting', async () => {
    const caseId = await overviewShared(h);
    const find = dbMock.mediation_cases.findUnique.getMockImplementation();
    dbMock.mediation_cases.findUnique
      .mockImplementationOnce(find as never)
      .mockImplementationOnce((async () => ({ status: 'CLOSED' })) as never);
    expect(answerOf(await h.button(M, staffId(caseId, 'start')))).toContain(MOVED_ON);
    expect(h.caseRow().status).toBe('READY_FOR_MEDIATION');
  });

  it('ignores a document message it cannot update, and private copies', async () => {
    const caseId = await resolutionPublished(h);
    const resolution = h.store.tables.mediation_documents.find(row => row.kind === 'RESOLUTION');
    const ephemeral = { flags: { has: () => true }, edit: vi.fn() };
    await h.button(R, cid('resp', caseId, resolution?.id, 'A'), { message: ephemeral });
    expect(ephemeral.edit).not.toHaveBeenCalled();
    const gone = { flags: { has: () => false }, edit: vi.fn(async () => { throw new Error('Unknown Message'); }) };
    const answered = await h.button(B, cid('resp', caseId, resolution?.id, 'A'), { message: gone });
    expect(answerOf(answered)).toContain('Recorded for version 1: you agree');
  });
});

describe('participants who left', () => {
  it('keeps working for the others when a participant deleted their data', async () => {
    const caseId = await submitted(h);
    const reporterRow = h.store.tables.mediation_participants.find(row => row.discord_id === R);
    Object.assign(reporterRow ?? {}, { discord_id: null, channel_id: null, message_id: null });
    expect(answerOf(await h.button(M, staffId(caseId, 'approve')))).toContain('Approved.');
    expect(answerOf(await h.button(M, staffId(caseId, 'sub')))).toContain('[deleted participant]');
  });

  it('tells the mediators once when a participant leaves the server', async () => {
    await sharedStarted(h);
    h.guild.memberMap.delete(B);
    const before = h.alerts.sent.length;
    await mediationTimer(new Date());
    expect(h.alerts.sent).toHaveLength(before + 1);
    expect(textOf(h.alerts.sent[before])).toContain('A participant in this case is no longer in the server.');
    expect(access(shared(), B)).toBe('none');
    await mediationTimer(new Date());
    expect(h.alerts.sent).toHaveLength(before + 1);
  });
});

describe('the hourly job', () => {
  it('skips cases whose server TripBot cannot reach, and logs each failing part without content', async () => {
    const caseId = await submitted(h);
    h.caseRow().guild_id = '900000000000000002';
    await mediationTimer(new Date());
    expect(h.guild.members.fetch).toHaveBeenCalled();

    const errors = vi.spyOn(log, 'error');
    dbMock.mediation_follow_ups.findMany.mockRejectedValueOnce(new Error('connection lost'));
    dbMock.mediation_cases.findMany.mockRejectedValueOnce(Object.assign(new Error('timeout'), { code: 'P1008' }));
    await mediationTimer(new Date());
    expect(errors).toHaveBeenCalledWith(expect.any(String), 'Team mediation follow-up reminders failed: Error');
    expect(errors).toHaveBeenCalledWith(expect.any(String), 'Team mediation access reconciliation failed: Error P1008');
    expect(caseId).toBeTruthy();
  });

  it('tries an undelivered follow-up reminder again, and reminds a configured mediator', async () => {
    const caseId = await sharedStarted(h);
    await h.modal(M, staffId(caseId, 'close', 'UNRESOLVED'), {
      text: '', date: new Date(Date.now() + 5 * DAY).toISOString().slice(0, 10),
    });
    h.alerts.failSend = new Error(MISSING_ACCESS);
    await mediationTimer(new Date(Date.now() + 6 * DAY));
    expect(h.store.tables.mediation_follow_ups[0].status).toBe('SCHEDULED');
    h.alerts.failSend = null;
    env.MEDIATION_PRIMARY_MEDIATOR_ID = N;
    env.MEDIATION_MEDIATOR_IDS = [];
    await mediationTimer(new Date(Date.now() + 6 * DAY));
    expect(h.store.tables.mediation_follow_ups[0].status).toBe('NOTIFIED');
    expect(h.alerts.sent[h.alerts.sent.length - 1].content).toBe(`<@${N}>`);
  });

  it('reminds in the shared channel without a mediators channel, and skips unreachable cases', async () => {
    const caseId = await sharedStarted(h);
    await h.modal(M, staffId(caseId, 'close', 'UNRESOLVED'), {
      text: '', date: new Date(Date.now() + 5 * DAY).toISOString().slice(0, 10),
    });
    env.CHANNEL_MEDIATION = '';
    env.MEDIATION_PRIMARY_MEDIATOR_ID = B;
    env.MEDIATION_MEDIATOR_IDS = [];
    await mediationTimer(new Date(Date.now() + 6 * DAY));
    expect(shared().sent[shared().sent.length - 1].content).toBeUndefined();
    expect(h.store.tables.mediation_follow_ups[0].status).toBe('NOTIFIED');

    h.store.tables.mediation_follow_ups[0].status = 'SCHEDULED';
    h.caseRow().guild_id = '900000000000000002';
    await mediationTimer(new Date(Date.now() + 6 * DAY));
    expect(h.store.tables.mediation_follow_ups[0].status).toBe('SCHEDULED');
  });

  it('keeps an expired case whose channels could not be deleted, and keeps everything at retention 0', async () => {
    const caseId = await submitted(h);
    await h.modal(M, staffId(caseId, 'decline'), { text: '' });
    env.MEDIATION_RETENTION_DAYS = 0;
    await mediationTimer(new Date(Date.now() + 400 * DAY));
    expect(h.caseRow().content_purged_at).toBeNull();
    env.MEDIATION_RETENTION_DAYS = 365;
    channel(R).delete.mockRejectedValueOnce(new Error('Missing Permissions'));
    await mediationTimer(new Date(Date.now() + 400 * DAY));
    expect(h.caseRow().content_purged_at).toBeNull();
    h.caseRow().guild_id = '900000000000000002';
    await mediationTimer(new Date(Date.now() + 400 * DAY));
    expect(h.caseRow().content_purged_at).toBeNull();
    h.caseRow().guild_id = GUILD_ID;
    const info = vi.spyOn(log, 'info');
    await mediationTimer(new Date(Date.now() + 400 * DAY));
    expect(h.caseRow().content_purged_at).toBeInstanceOf(Date);
    expect(info).toHaveBeenCalledWith(expect.any(String), 'Removed the content of 1 mediation case(s) past retention');
  });
});

describe('/team mediation panel and dashboard filters', () => {
  it('posts the panel for mediators only, where TripBot can post', async () => {
    const send = vi.fn();
    const posted = await h.command(M, 'panel', {}, { channel: { isSendable: () => true, send } });
    expect(answerOf(posted)).toContain('Posted the team mediation panel');
    expect(idsOf(send.mock.calls[0][0])).toEqual(['med~start']);
    expect(textOf(send.mock.calls[0][0])).toContain('Mediation is not an automated disciplinary process.');
    expect(answerOf(await h.command(M, 'panel', {}, { channel: { isSendable: () => false } })))
      .toContain('I cannot post in this channel.');
    expect(answerOf(await h.command(M, 'panel'))).toContain('I cannot post in this channel.');
    expect(answerOf(await h.command(R, 'panel'))).toContain('Only mediators can post the mediation panel.');
  });

  it('carries dashboard filters in paging buttons without trusting them', () => {
    const since = new Date(Date.UTC(2026, 2, 1));
    const token = encodeFilters({
      group: 'closed', mediatorId: M, participantId: B, outcome: 'RESOLVED', since,
    });
    expect(token).toBe(`closed.${M}.${B}.RESOLVED.20260301`);
    expect(decodeFilters(token)).toEqual({
      group: 'closed', mediatorId: M, participantId: B, outcome: 'RESOLVED', since,
    });
    expect(encodeFilters({})).toBe('....');
    expect(decodeFilters('constructor.<@1>.x.toString.2026-03-01')).toEqual({
      group: undefined, mediatorId: undefined, participantId: undefined, outcome: undefined, since: undefined,
    });
    expect(decodeFilters('')).toEqual(decodeFilters('....'));
  });

  it('pages through many cases', async () => {
    for (let index = 0; index < 12; index += 1) { // eslint-disable-line no-plusplus
      h.store.tables.mediation_cases.push({
        id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
        case_number: 100 + index,
        guild_id: GUILD_ID,
        status: 'AWAITING_MEDIATOR_REVIEW',
        outcome: null,
        mediator_id: M,
        co_mediator_ids: [],
        channel_id: null,
        submitted_at: new Date(),
        created_at: new Date(),
      });
    }
    const first = await h.command(M, 'manage');
    expect(answerOf(first)).toContain('Page 1 of 2 · 12 case(s)');
    const next = idsOf(repliesOf(first)[0]).find(id => id.startsWith('med~page~-~1'));
    const second = await h.button(M, next as string);
    expect(answerOf(second)).toContain('Page 2 of 2');
    expect(answerOf(await h.button(M, 'med~page~-~x~....'))).toContain('Page 1 of 2');
    expect(answerOf(await h.button(R, 'med~page~-~0~....'))).toContain('Only mediators can use the mediation dashboard.');
  });
});

describe('helpers', () => {
  it('only accepts files from Discord\'s own file servers', () => {
    expect(isDiscordCdn('https://cdn.discordapp.com/attachments/1/2/a.png')).toBe(true);
    expect(isDiscordCdn('https://media.discordapp.net/attachments/1/2/a.png')).toBe(true);
    expect(isDiscordCdn('http://cdn.discordapp.com/attachments/1/2/a.png')).toBe(false);
    expect(isDiscordCdn('https://cdn.discordapp.com.evil.example/a.png')).toBe(false);
    expect(isDiscordCdn('https://169.254.169.254/latest/meta-data')).toBe(false);
    expect(isDiscordCdn('not a url')).toBe(false);
    expect(cdnFile().url).toMatch(/^https:\/\/cdn\.discordapp\.com\//);
  });
});

it('opens the evidence list from a stale button without removing anything', async () => {
  await h.button(R, 'med~start');
  const caseId = h.caseId();
  const reply = await h.button(R, cid('evDel', caseId));
  expect(reply.deferUpdate).toHaveBeenCalled();
  expect(answerOf(reply)).toContain('Your evidence');
  expect(answerOf(await h.select(R, cid('evDel', caseId), ['not-an-id']))).toContain('Your evidence');
});

it('shows the invitation again to someone invited, when the case is referred', async () => {
  const caseId = await invited(h);
  await h.modal(M, staffId(caseId, 'lead'), { text: 'Reason' });
  const pinned = channel(B).sent.find(message => message.id === h.participant(B)?.message_id);
  expect(idsOf(pinned)).toContain(cid('accept', caseId));
  expect(textOf(channel(B).sent[channel(B).sent.length - 1])).toContain('referred this case to leadership review');
});

it('names a mediator who left the server by their ID in the assign form', async () => {
  const caseId = await submitted(h);
  h.guild.memberMap.delete(USERS.third);
  const form = await h.button(M, staffId(caseId, 'assign'));
  expect(JSON.stringify(form.showModal.mock.calls[0][0].toJSON())).toContain(`"label":"${USERS.third}"`);
});

it('refuses controls whose custom id is missing a part', async () => {
  const caseId = await sharedStarted(h);
  const refused = [
    await h.button(R, cid('ack', caseId)),
    await h.button(R, cid('sig', caseId)),
    await h.button(M, staffId(caseId, 'recedit')),
    await h.button(M, staffId(caseId, 'item')),
    await h.modal(M, staffId(caseId, 'close'), {}),
    await h.button(M, staffId(caseId, 'fu')),
    await h.button(M, 'med~open~-'),
  ].map(answerOf);
  expect(refused).toEqual([
    NO_RECORD, INVALID_FULL, NO_RECORD, INVALID_FULL, INVALID_FULL,
    INVALID_FULL, expect.stringContaining(NO_ACCESS),
  ]);
});

it('alerts another mediator when the case has none left, and publishes a new overview to the shared channel', async () => {
  const caseId = await sharedStarted(h);
  await h.modal(M, staffId(caseId, 'note'), { text: 'Note' });
  h.store.tables.mediation_notes[0].author_id = null;
  expect(answerOf(await h.button(M, staffId(caseId, 'notes')))).toContain('a former mediator');
  await h.modal(M, staffId(caseId, 'doc', 'OVERVIEW', '1'), { questions: 'New?' });
  expect(answerOf(await h.button(M, staffId(caseId, 'ovpub')))).toBe('Published in the shared channel.');

  env.MEDIATION_PRIMARY_MEDIATOR_ID = N;
  env.MEDIATION_MEDIATOR_IDS = [];
  await h.button(R, cid('sig', caseId, 'private'));
  expect(h.alerts.sent[h.alerts.sent.length - 1].content).toBe(`<@${N}>`);
  env.CHANNEL_MEDIATION = '';
  const alerts = h.alerts.sent.length;
  expect(answerOf(await h.button(R, cid('sig', caseId, 'break')))).toContain('would like a break');
  expect(h.alerts.sent).toHaveLength(alerts);
});

it('still accepts a request when no leadership channel is configured', async () => {
  env.MEDIATION_PRIMARY_MEDIATOR_ID = B;
  env.MEDIATION_MEDIATOR_IDS = [];
  env.CHANNEL_MEDIATION_LEADERSHIP = '';
  await submitted(h);
  expect(h.leadership.sent).toHaveLength(0);
});

it('reports an error with no details as an unknown error', async () => {
  const caseId = await submitted(h);
  const errors = vi.spyOn(log, 'error');
  dbMock.mediation_notes.create.mockRejectedValueOnce(undefined);
  expect(answerOf(await h.modal(M, staffId(caseId, 'note'), { text: 'x' }))).toBe(FAILED);
  expect(errors).toHaveBeenLastCalledWith(expect.any(String), 'Team mediation interaction failed: unknown error');
});
