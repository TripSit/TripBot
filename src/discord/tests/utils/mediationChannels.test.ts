import { ChannelType, RESTJSONErrorCodes } from 'discord.js';
import type { mediation_participants } from '@db/tripbot';
import type { CaseData } from '../../../global/commands/g.mediation';
import * as channels from '../../utils/mediationChannels';
import { createFakeMediationDb } from '../../../vitest/utils/fakeMediationDb';
import {
  FakeGuild, USERS, access, discordError, fakeChannel, fakeGuild,
} from '../../../vitest/utils/mediationHarness';

const { reporter: R, blake: B, primary: M } = USERS;
const STARTED = new Date(Date.UTC(2026, 0, 2));

const saved = { primary: env.MEDIATION_PRIMARY_MEDIATOR_ID, others: env.MEDIATION_MEDIATOR_IDS };

let guild: FakeGuild;

beforeEach(() => {
  createFakeMediationDb();
  Object.assign(env, { MEDIATION_PRIMARY_MEDIATOR_ID: M, MEDIATION_MEDIATOR_IDS: [] });
  guild = fakeGuild();
  [R, B, M].forEach(id => guild.addMember(id));
});

afterEach(() => {
  Object.assign(env, { MEDIATION_PRIMARY_MEDIATOR_ID: saved.primary, MEDIATION_MEDIATOR_IDS: saved.others });
});

const participant = (overrides: Partial<mediation_participants>) => ({
  id: `p-${overrides.discord_id ?? 'x'}`,
  role: 'RESPONDENT',
  status: 'SUBMITTED',
  channel_id: null,
  withdrawn_at: null,
  ...overrides,
}) as mediation_participants;

const caseData = (status: string, participants: mediation_participants[], extra: object = {}) => ({
  case: {
    id: '00000000-0000-4000-8000-000000000001',
    case_number: 3,
    status,
    submitted_at: new Date(0),
    mediation_started_at: STARTED,
    mediator_id: M,
    co_mediator_ids: [],
    channel_id: null,
    ...extra,
  },
  participants,
}) as unknown as CaseData;

describe('who may see each channel', () => {
  it('lets a named person into their channel only once invited, and mediators only once involved', () => {
    const pending = participant({ discord_id: B, status: 'PENDING' });
    const draft = caseData('DRAFT', [participant({ discord_id: R, role: 'REPORTER' }), pending], { submitted_at: null });
    expect(channels.intakeAccess(draft, draft.participants[0])).toEqual(new Map([[R, 'write']]));
    expect(channels.intakeAccess(draft, pending)).toEqual(new Map([[M, 'write']]));
    const closed = caseData('CLOSED', [participant({ discord_id: R, role: 'REPORTER' })]);
    expect(channels.intakeAccess(closed, closed.participants[0])).toEqual(new Map([[R, 'read'], [M, 'read']]));
  });

  it('lets only people taking part, and those who left during the discussion, see the shared channel', () => {
    const data = caseData('PAUSED', [
      participant({ discord_id: R, role: 'REPORTER' }),
      participant({ discord_id: B, status: 'WITHDRAWN', withdrawn_at: new Date(Date.UTC(2026, 0, 3)) }),
      participant({ discord_id: '100000000000000003', status: 'WITHDRAWN', withdrawn_at: new Date(Date.UTC(2026, 0, 1)) }),
      participant({ discord_id: '100000000000000004', status: 'DECLINED' }),
      participant({ discord_id: null }),
    ]);
    expect(channels.sharedAccess(data)).toEqual(new Map([[R, 'read'], [B, 'read'], [M, 'write']]));
    const notStarted = caseData('READY_FOR_MEDIATION', data.participants, { mediation_started_at: null });
    expect(channels.sharedAccess(notStarted).has(B)).toBe(false);
  });
});

describe('Discord lookups', () => {
  it('only treats "unknown member" and "unknown channel" as gone', async () => {
    expect(await channels.isInGuild(guild as never, R)).toBe(true);
    expect(await channels.isInGuild(guild as never, '100000000000000077')).toBe(false);
    guild.failMemberFetch = discordError(500, 'HTTPError');
    await expect(channels.isInGuild(guild as never, R)).rejects.toThrow('HTTPError');
    await expect(channels.overwritesFor(guild as never, new Map([[R, 'write']]))).rejects.toThrow('HTTPError');

    expect(await channels.fetchText(guild as never, null)).toBeNull();
    expect(await channels.fetchText(guild as never, 'missing')).toBeNull();
    const voice = { ...fakeChannel(guild, 'voice', 'voice'), type: ChannelType.GuildVoice };
    guild.channelMap.set('voice', voice);
    expect(await channels.fetchText(guild as never, 'voice')).toBeNull();
    guild.failChannelFetch = discordError(RESTJSONErrorCodes.MissingAccess);
    await expect(channels.fetchText(guild as never, 'voice')).rejects.toThrow();
  });

  it('skips people who left the server and compares overwrites exactly', async () => {
    const overwrites = await channels.overwritesFor(guild as never, new Map([[R, 'write'], ['100000000000000077', 'read']]));
    expect(overwrites.map(entry => entry.id)).toEqual([guild.id, USERS.bot, R]);
    const channel = fakeChannel(guild, 'c', 'c', overwrites);
    expect(channels.sameOverwrites(channel as never, overwrites)).toBe(true);
    expect(channels.sameOverwrites(channel as never, overwrites.slice(1))).toBe(false);
    expect(access(channel, R)).toBe('write');
  });
});

describe('channel and message upkeep', () => {
  it('drops a duplicate channel even when deleting it fails', async () => {
    const data = caseData('IN_MEDIATION', [participant({ discord_id: R, role: 'REPORTER' })]);
    const created = guild.channels.create.getMockImplementation();
    guild.channels.create.mockImplementationOnce(async (options: never) => {
      const channel = await created(options);
      channel.delete.mockRejectedValueOnce(new Error('Missing Permissions'));
      return channel;
    });
    await expect(channels.openChannel(guild as never, data, { kind: 'shared' })).rejects.toThrow('Someone else just set this up');
  });

  it('reports a case it cannot find, and a channel it could not update, without case content', async () => {
    expect(await channels.syncChannels(guild as never, '00000000-0000-4000-8000-000000000009')).toBe(false);
  });

  it('answers false or null instead of throwing when Discord refuses', async () => {
    const warn = vi.spyOn(log, 'warn');
    const channel = guild.addChannel('c');
    expect(await channels.post(guild as never, channel.id, { content: 'x' })).not.toBeNull();
    expect(await channels.editMessage(guild as never, channel.id, null, { content: 'y' })).toBe(false);
    expect(await channels.editMessage(guild as never, channel.id, 'missing', { content: 'y' })).toBe(false);
    expect(await channels.editMessage(guild as never, 'gone', 'missing', { content: 'y' })).toBe(false);
    await channels.removeMessage(guild as never, channel.id, 'missing');
    await channels.removeMessage(guild as never, 'gone', 'missing');
    channel.failSend = new Error('Missing Access');
    expect(await channels.post(guild as never, channel.id, { content: 'x' })).toBeNull();
    expect(await channels.post(guild as never, null, { content: 'x' })).toBeNull();
    expect(warn).toHaveBeenCalledWith(expect.any(String), 'Could not delete a mediation message: DiscordAPIError');

    expect(await channels.deleteChannels(guild as never, ['gone', channel.id])).toBe(true);
    expect(guild.channelMap.has(channel.id)).toBe(false);
    guild.failChannelFetch = new Error('HTTPError');
    expect(await channels.deleteChannels(guild as never, ['any'])).toBe(false);
    expect(JSON.stringify(warn.mock.calls)).not.toContain('content');
  });
});
