/* eslint-disable @typescript-eslint/no-explicit-any, sonarjs/no-duplicate-string */
import {
  ChannelType, Collection, DiscordAPIError, RESTJSONErrorCodes,
} from 'discord.js';
import runTimer from '../../utils/timer';
import { dbMock } from '../../../vitest/utils/mockDb';

const mocks = vi.hoisted(() => ({
  updateDb: vi.fn(),
  checkPerms: vi.fn(),
  experience: vi.fn(),
  profile: vi.fn(),
  stats: vi.fn(),
  parseURL: vi.fn(),
  remindTicket: vi.fn(async (): Promise<void> => undefined),
  werewolfAdvance: vi.fn(async (): Promise<void> => undefined),
  mediationTimer: vi.fn(async (): Promise<void> => undefined),
}));

vi.mock('../../utils/updateDb', () => ({ default: mocks.updateDb }));
vi.mock('../../../discord/utils/mediation', () => ({ mediationTimer: mocks.mediationTimer }));
vi.mock('../../../discord/utils/tripsitResponseReminder', async importOriginal => ({
  ...(await importOriginal<object>()), remindUnansweredTripSitTicket: mocks.remindTicket,
}));
vi.mock('../../../discord/utils/checkPermissions', () => ({ checkChannelPermissions: mocks.checkPerms }));
vi.mock('../../utils/experience', () => ({ experience: mocks.experience }));
vi.mock('../../commands/g.learn', () => ({ profile: mocks.profile }));
vi.mock('../../commands/g.tripsitstats', () => ({ default: mocks.stats }));
vi.mock('rss-parser', () => ({ default: class { parseURL = mocks.parseURL; } }));
vi.mock('axios');
vi.mock('../../../discord/utils/werewolf', () => ({ werewolfAdvancePhase: mocks.werewolfAdvance }));

const e = env as unknown as Record<string, string>;
const originalEnv = e.NODE_ENV;

// `env` is untyped, so a misspelled key is undefined on both sides of a role check and the tests would still pass.
it.each(['ROLE_NEEDSHELP', 'ROLE_TS100'])('has a configured ID for %s', key => {
  expect(e[key]).toMatch(/^\d+$/);
});

type Scheduled = { fn: () => Promise<void>; ms: number };
let scheduled: Scheduled[] = [];

// Timer order inside runTimer
const T = {
  reminders: 0, tickets: 1, mindsets: 2, rss: 3, voice: 4, moodle: 5, updateDb: 6, bans: 7, monthly: 8, birthdays: 9, retention: 10, werewolf: 11, mediation: 12,
};

const flush = async () => {
  for (let i = 0; i < 5; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    await new Promise(resolve => { setImmediate(resolve); });
  }
};

async function start() {
  scheduled.length = 0;
  await runTimer();
  const initial = scheduled.slice();
  const run = async (index: keyof typeof T) => {
    await initial[T[index]].fn();
    await flush();
  };
  return { initial, run };
}

const past = () => new Date(Date.now() - 60_000);
const future = () => new Date(Date.now() + 3_600_000);

function makeGuild(overrides: Record<string, unknown> = {}) {
  const role = (id: string) => ({ id, name: `role-${id}`, comparePositionTo: () => -1 });
  const member = {
    displayName: 'Member',
    guild: { id: 'g1', name: 'Guild' },
    user: { username: 'member', send: vi.fn() },
    roles: { cache: new Set<string>(), add: vi.fn(), remove: vi.fn() },
  };
  const guild = {
    id: 'g1',
    name: 'Guild',
    channels: { fetch: vi.fn(async (): Promise<any> => ({ send: vi.fn(), name: 'chan' })) },
    members: {
      search: vi.fn(async () => ({ size: 1 })),
      fetch: vi.fn(async (): Promise<any> => member),
      me: { roles: { highest: {} } },
    },
    roles: { fetch: vi.fn(async (id: string): Promise<any> => role(id)) },
    bans: { remove: vi.fn() },
    ...overrides,
  };
  return { guild, member, role };
}

let sendBot: ReturnType<typeof vi.fn>;

beforeEach(() => {
  scheduled = [];
  vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => Promise<void>, ms: number) => {
    scheduled.push({ fn, ms });
    return 0;
  }) as never);
  e.NODE_ENV = 'test';
  sendBot = vi.fn();
  (global as unknown as { discordClient: unknown }).discordClient = {
    user: { setActivity: vi.fn() },
    users: { fetch: vi.fn(async (id: string) => ({ id, username: 'user', send: sendBot })) },
    guilds: { fetch: vi.fn(async () => makeGuild().guild) },
    channels: { fetch: vi.fn(async () => ({ send: sendBot })), cache: new Collection() },
    ws: { ping: 42 },
  };
  (global as unknown as { moodleConnection?: unknown }).moodleConnection = undefined;
  mocks.checkPerms.mockResolvedValue({ hasPermission: true });
});

afterEach(() => {
  vi.restoreAllMocks();
  e.NODE_ENV = originalEnv;
});

const client = () => (global as unknown as { discordClient: Record<string, any> }).discordClient;

describe('runTimer', () => {
  it('sets presence and schedules every job', async () => {
    await runTimer();
    expect(client().user.setActivity).toHaveBeenCalled();
    expect(scheduled).toHaveLength(13);
    expect(scheduled.map(s => s.ms)).toEqual([
      5000, 10000, 5000, 5000, 5000, 5000, 48 * 3600000, 10000, 3600000, 3600000, 3600000, 5000, 3600000,
    ]);
  });

  it('uses production intervals in production', async () => {
    e.NODE_ENV = 'production';
    await runTimer();
    expect(scheduled.map(s => s.ms)).toEqual([
      10000, 60000, 60000, 30000, 60000, 60000, 24 * 3600000, 3600000, 3600000, 3600000, 3600000, 10000, 3600000,
    ]);
  });

  it('runs team mediation upkeep hourly', async () => {
    const { run } = await start();
    await run('mediation');
    expect(mocks.mediationTimer).toHaveBeenCalledOnce();
  });

  it('re-arms a job after it finishes', async () => {
    dbMock.user_reminders.findMany.mockResolvedValue([]);
    const { initial } = await (async () => { await runTimer(); return { initial: scheduled.slice() }; })();
    await initial[T.reminders].fn();
    expect(scheduled).toHaveLength(14);
    expect(scheduled[13].ms).toBe(5000);
  });

  it('re-arms a failed job and succeeds on its next run', async () => {
    dbMock.user_reminders.findMany.mockRejectedValueOnce(new Error('temporary database failure'))
      .mockResolvedValue([]);
    const { initial } = await start();
    await expect(initial[T.reminders].fn()).resolves.toBeUndefined();
    expect(scheduled).toHaveLength(14);
    await scheduled[13].fn();
    expect(dbMock.user_reminders.findMany).toHaveBeenCalledTimes(2);
    expect(scheduled).toHaveLength(15);
  });

  it('runs the retention purge on its schedule', async () => {
    dbMock.user_actions.findMany.mockResolvedValue([]);
    dbMock.users.findMany.mockResolvedValue([]);
    dbMock.user_actions.deleteMany.mockResolvedValue({ count: 0 });
    const { run } = await start();
    await run('retention');
    // Ban records are reconciled with Discord before the purge decides who still counts as banned
    expect(dbMock.user_actions.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { type: 'FULL_BAN', repealed_at: null },
    }));
    expect(dbMock.user_actions.findMany.mock.invocationCallOrder[0])
      .toBeLessThan(dbMock.users.findMany.mock.invocationCallOrder[0]);
    expect(dbMock.users.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ last_seen_at: expect.objectContaining({ lt: expect.any(Date) }) }),
    }));
    expect(dbMock.user_actions.deleteMany).toHaveBeenCalled();
  });

  describe('retention schedule', () => {
    beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); });
    afterEach(() => { vi.useRealTimers(); });

    it('runs at the first poll of each UTC day, whatever the hour, and only once that day', async () => {
      dbMock.user_actions.findMany.mockResolvedValue([]);
      dbMock.users.findMany.mockResolvedValue([]);
      dbMock.user_actions.deleteMany.mockResolvedValue({ count: 0 });
      dbMock.user_tickets.updateMany.mockResolvedValue({ count: 0 });
      vi.setSystemTime(Date.UTC(2026, 10, 25, 3, 15));
      const { run } = await start();

      await run('retention');
      // Each daily run queries users twice: the inactive-account purge and the moderator thread prune
      expect(dbMock.users.findMany).toHaveBeenCalledTimes(2);

      vi.setSystemTime(Date.UTC(2026, 10, 25, 23, 59));
      await run('retention');
      expect(dbMock.users.findMany).toHaveBeenCalledTimes(2);

      vi.setSystemTime(Date.UTC(2026, 10, 26, 0, 5));
      await run('retention');
      expect(dbMock.users.findMany).toHaveBeenCalledTimes(4);
    });

    it('still purges when the ban reconciliation fails', async () => {
      vi.setSystemTime(Date.UTC(2026, 10, 25, 3, 15));
      vi.spyOn(global.log, 'error').mockReturnValue(undefined as never);
      dbMock.user_actions.findMany.mockRejectedValueOnce(new Error('database unavailable'));
      dbMock.users.findMany.mockResolvedValue([]);
      dbMock.user_actions.deleteMany.mockResolvedValue({ count: 0 });
      dbMock.user_tickets.updateMany.mockResolvedValue({ count: 0 });
      const { run } = await start();

      await run('retention');

      expect(global.log.error).toHaveBeenCalledWith('timer', expect.stringContaining('Ban reconciliation failed'));
      expect(dbMock.users.findMany).toHaveBeenCalledTimes(2);
      expect(dbMock.user_actions.deleteMany).toHaveBeenCalled();
      expect(dbMock.user_tickets.updateMany).toHaveBeenCalledWith({
        where: { responded_by: { not: null }, OR: [{ responded_at: null }, { responded_at: { lt: expect.any(Date) } }] },
        data: { responded_by: null },
      });
    });
  });

  it('runs the database updater on its schedule', async () => {
    const { run } = await start();
    await run('updateDb');
    expect(mocks.updateDb).toHaveBeenCalled();
  });
});

describe('reminders', () => {
  const reminder = (over: object = {}) => ({
    id: 'r1', user_id: 'u1', reminder_text: 'drink water', trigger_at: past(), ...over,
  });

  it('delivers due reminders by DM then deletes them', async () => {
    dbMock.user_reminders.findMany.mockResolvedValue([reminder()] as never);
    dbMock.users.upsert.mockResolvedValue({ discord_id: 'd1' } as never);
    const { run } = await start();
    await run('reminders');
    expect(sendBot).toHaveBeenCalledWith(expect.stringContaining('drink water'));
    expect(dbMock.user_reminders.delete).toHaveBeenCalledWith({ where: { id: 'r1' } });
  });

  it('waits for every reminder even when another fails before scheduling again', async () => {
    let finishSend = () => {};
    sendBot.mockReturnValue(new Promise<void>(resolve => { finishSend = resolve; }));
    dbMock.user_reminders.findMany.mockResolvedValue([reminder(), reminder({ id: 'r2' })] as never);
    dbMock.users.upsert.mockRejectedValueOnce(new Error('temporary user lookup failure'))
      .mockResolvedValue({ discord_id: 'd1' } as never);
    const { initial } = await start();
    const pending = initial[T.reminders].fn();
    await flush();
    expect(sendBot).toHaveBeenCalledTimes(1);
    expect(scheduled).toHaveLength(13);
    expect(dbMock.user_reminders.delete).not.toHaveBeenCalled();

    finishSend();
    await pending;
    expect(scheduled).toHaveLength(14);
    expect(dbMock.user_reminders.delete).toHaveBeenCalledWith({ where: { id: 'r2' } });
  });

  it('still deletes when the DM fails or the user has no discord id', async () => {
    dbMock.user_reminders.findMany.mockResolvedValue([reminder(), reminder({ id: 'r2' })] as never);
    dbMock.users.upsert
      .mockResolvedValueOnce({ discord_id: 'd1' } as never)
      .mockResolvedValueOnce({ discord_id: null } as never);
    sendBot.mockRejectedValueOnce(new Error('DMs closed'));
    const { run } = await start();
    await run('reminders');
    expect(dbMock.user_reminders.delete).toHaveBeenCalledTimes(2);
  });

  it('leaves future reminders alone and tolerates a missing trigger date', async () => {
    dbMock.user_reminders.findMany.mockResolvedValue([reminder({ trigger_at: future() }), reminder({ trigger_at: null })] as never);
    const { run } = await start();
    await run('reminders');
    expect(dbMock.user_reminders.delete).not.toHaveBeenCalled();
    expect(sendBot).not.toHaveBeenCalled();
  });
});

describe('tickets', () => {
  const ticket = (over: object = {}) => ({
    id: 't1',
    user_id: 'u1',
    status: 'OPEN',
    archived_at: past(),
    deleted_at: null,
    thread_id: 'th',
    description: null,
    type: null,
    first_message_id: null,
    first_message_channel_id: null,
    ...over,
  });

  function discordForArchive(roles: string | null = 'r1,r2') {
    const { guild, member } = makeGuild();
    const thread = {
      name: 'thread', guild: { id: 'g1' }, setArchived: vi.fn(), delete: vi.fn(),
    };
    client().channels.fetch = vi.fn(async () => thread);
    client().guilds.fetch = vi.fn(async () => guild);
    client().users.fetch = vi.fn(async () => ({ username: 'user' }));
    dbMock.users.upsert.mockResolvedValue({ id: 'u1', discord_id: 'd1', roles } as never);
    dbMock.discord_guilds.upsert.mockResolvedValue({ id: 'g1', role_needshelp: 'nh' } as never);
    return { guild, member, thread };
  }

  beforeEach(() => {
    dbMock.discord_guilds.findMany.mockResolvedValue([]);
  });

  it('checks unanswered help requests as part of the existing ticket timer', async () => {
    const open = ticket({ archived_at: future(), type: 'TRIPSIT' });
    dbMock.user_tickets.findMany.mockResolvedValue([open] as never);
    const { run } = await start();
    await run('tickets');
    expect(mocks.remindTicket).toHaveBeenCalledWith(open);
  });

  it('waits for help reminders before scheduling another ticket check', async () => {
    const open = ticket({ archived_at: future(), type: 'TRIPSIT' });
    dbMock.user_tickets.findMany.mockResolvedValue([open] as never);
    let finish = () => {};
    mocks.remindTicket.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
    const { initial } = await start();
    const pending = initial[T.tickets].fn();
    await flush();
    expect(mocks.remindTicket).toHaveBeenCalledWith(open);
    expect(scheduled).toHaveLength(13);
    finish();
    await pending;
    expect(scheduled).toHaveLength(14);
  });

  it('archives expired tickets with sane defaults, archives the thread and restores roles', async () => {
    dbMock.user_tickets.findMany.mockResolvedValue([ticket()] as never);
    const { member, thread } = discordForArchive();
    const { run } = await start();
    await run('tickets');
    expect(dbMock.user_tickets.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 't1' },
      data: expect.objectContaining({
        status: 'ARCHIVED', type: 'TRIPSIT', first_message_id: null,
      }),
    }));
    expect(thread.setArchived).toHaveBeenCalledWith(true);
    expect(member.roles.add).toHaveBeenCalledTimes(2);
    expect(member.roles.remove).toHaveBeenCalledTimes(1);
  });

  it('waits for ticket role restoration before scheduling another ticket run', async () => {
    let finishRoles = () => {};
    const pendingRoles = new Promise<void>(resolve => { finishRoles = resolve; });
    dbMock.user_tickets.findMany.mockResolvedValue([ticket()] as never);
    const { member } = discordForArchive();
    member.roles.add.mockReturnValue(pendingRoles);
    const { initial } = await start();
    const pending = initial[T.tickets].fn();
    await flush();
    expect(member.roles.add).toHaveBeenCalledTimes(2);
    expect(scheduled).toHaveLength(13);
    expect(dbMock.users.update).not.toHaveBeenCalled();

    finishRoles();
    await pending;
    expect(scheduled).toHaveLength(14);
    expect(dbMock.users.update).toHaveBeenCalled();
  });

  it('skips role restoration for users without stored roles and when role changes fail', async () => {
    dbMock.user_tickets.findMany.mockResolvedValue([ticket({ description: 'd', type: 'TRIPSIT', first_message_id: 'f' })] as never);
    const { member } = discordForArchive(null);
    const { run } = await start();
    await run('tickets');
    expect(member.roles.add).not.toHaveBeenCalled();

    dbMock.user_tickets.findMany.mockResolvedValue([ticket()] as never);
    const failing = discordForArchive();
    failing.member.roles.add.mockRejectedValue(new Error('missing perms'));
    await run('tickets');
    expect(failing.member.roles.add).toHaveBeenCalled();
  });

  it('tolerates a missing thread, missing member and unknown user', async () => {
    dbMock.user_tickets.findMany.mockResolvedValue([ticket()] as never);
    discordForArchive();
    client().channels.fetch = vi.fn(async () => { throw new Error('Unknown Channel'); });
    const { run } = await start();
    await run('tickets');
    expect(dbMock.user_tickets.update).toHaveBeenCalledTimes(1);

    const noSearch = discordForArchive();
    noSearch.guild.members.search.mockResolvedValue({ size: 0 });
    await run('tickets');

    dbMock.users.upsert.mockResolvedValue({ id: 'u1', discord_id: null } as never);
    await run('tickets');
  });

  it('keeps the original six-day deadline when archiving a production ticket', async () => {
    e.NODE_ENV = 'production';
    const deletionDeadline = future();
    dbMock.user_tickets.findMany.mockResolvedValue([ticket({ archived_at: past(), deleted_at: deletionDeadline })] as never);
    discordForArchive();
    const { run } = await start();
    await run('tickets');
    const update = dbMock.user_tickets.update.mock.calls[0][0] as { data: { deleted_at: Date } };
    expect(update.data.deleted_at).toEqual(deletionDeadline);
  });

  it('skips role restoration when Discord returns nothing for the user, the member or the roles', async () => {
    dbMock.user_tickets.findMany.mockResolvedValue([ticket()] as never);
    const { run } = await start();

    const noUser = discordForArchive();
    client().users.fetch = vi.fn(async () => null);
    dbMock.user_tickets.findMany.mockResolvedValue([ticket()] as never);
    await run('tickets');
    expect(noUser.member.roles.add).not.toHaveBeenCalled();

    const noMember = discordForArchive();
    noMember.guild.members.fetch.mockResolvedValue(null);
    dbMock.user_tickets.findMany.mockResolvedValue([ticket()] as never);
    await run('tickets');
    expect(noMember.member.roles.add).not.toHaveBeenCalled();

    const odd = discordForArchive('gone,everyone,nh,high');
    const role = (id: string, name: string, position: number) => ({ id, name, comparePositionTo: () => position });
    odd.guild.roles.fetch.mockImplementation(async (id: string) => {
      if (id === 'gone') return null;
      if (id === 'everyone') return role(id, '@everyone', -1);
      if (id === 'nh') return role(id, 'needshelp', -1);
      if (id === 'high') return role(id, 'high', 1);
      return null;
    });
    dbMock.user_tickets.findMany.mockResolvedValue([ticket()] as never);
    await run('tickets');
    expect(odd.member.roles.add).not.toHaveBeenCalled();
    expect(odd.member.roles.remove).toHaveBeenCalledTimes(1);

    const higherNeedsHelp = discordForArchive('x');
    higherNeedsHelp.guild.roles.fetch.mockImplementation(async (id: string) => (id === 'nh' ? role(id, 'needshelp', 1) : null));
    dbMock.user_tickets.findMany.mockResolvedValue([ticket()] as never);
    await run('tickets');
    expect(higherNeedsHelp.member.roles.remove).not.toHaveBeenCalled();
  });

  it('does not touch tickets before their archive deadline or tickets already archived/deleted', async () => {
    dbMock.user_tickets.findMany.mockResolvedValue([
      ticket({ status: 'ARCHIVED', archived_at: future(), deleted_at: future() }),
      ticket({
        status: 'DELETED', archived_at: future(), deleted_at: future(), thread_id: null, first_message_id: null,
      }),
      ticket({ status: 'PAUSED', archived_at: future(), deleted_at: future() }),
    ] as never);
    const { run } = await start();
    await run('tickets');
    expect(dbMock.user_tickets.update).not.toHaveBeenCalled();
  });

  it('applies the retention deadline to paused tickets too', async () => {
    dbMock.user_tickets.findMany.mockResolvedValue([ticket({ status: 'PAUSED', archived_at: past(), deleted_at: future() })] as never);
    discordForArchive();
    const { run } = await start();
    await run('tickets');
    expect(dbMock.user_tickets.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: 'ARCHIVED' }),
    }));
  });

  it('deletes expired archived tickets and both ticket threads, then clears identifying references', async () => {
    dbMock.user_tickets.findMany.mockResolvedValue([ticket({
      status: 'ARCHIVED', deleted_at: past(), thread_id: 'ticket-thread', meta_thread_id: 'meta-thread',
    })] as never);
    const ticketThread = { isThread: () => true, delete: vi.fn() };
    const metaThread = { isThread: () => true, delete: vi.fn() };
    client().channels.fetch = vi.fn(async (id: string) => (id === 'ticket-thread' ? ticketThread : metaThread) as never);
    const { run } = await start();
    await run('tickets');
    expect(ticketThread.delete).toHaveBeenCalled();
    expect(metaThread.delete).toHaveBeenCalled();
    expect(dbMock.user_tickets.update).toHaveBeenCalledWith({
      where: { id: 't1' },
      data: {
        status: 'DELETED',
        thread_id: null,
        meta_thread_id: null,
        first_message_id: null,
        first_message_channel_id: null,
        closed_by: null,
        reopened_by: null,
      },
    });
  });

  it('deletes a Discord-member intake announcement before clearing ticket references', async () => {
    dbMock.user_tickets.findMany.mockResolvedValue([ticket({
      status: 'ARCHIVED',
      deleted_at: past(),
      thread_id: 'ticket-thread',
      meta_thread_id: 'meta-thread',
      first_message_id: 'member-announcement',
      first_message_channel_id: 'meta-channel',
    })] as never);
    const ticketThread = { isThread: () => true, delete: vi.fn() };
    const metaThread = { isThread: () => true, delete: vi.fn() };
    const deleteAnnouncement = vi.fn();
    const metaChannel = {
      isTextBased: () => true, isDMBased: () => false, messages: { delete: deleteAnnouncement },
    };
    client().channels.fetch = vi.fn(async (id: string) => {
      if (id === 'meta-channel') return metaChannel;
      return id === 'ticket-thread' ? ticketThread : metaThread;
    }) as never;
    const { run } = await start();
    await run('tickets');
    expect(deleteAnnouncement).toHaveBeenCalledWith('member-announcement');
    expect(dbMock.webchat_sessions.findUnique).not.toHaveBeenCalled();
    expect(ticketThread.delete).toHaveBeenCalled();
    expect(metaThread.delete).toHaveBeenCalled();
    expect(dbMock.user_tickets.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        status: 'DELETED',
        first_message_id: null,
        first_message_channel_id: null,
      }),
    }));
  });

  it.each(['thread_id', 'meta_thread_id', 'first_message_id', 'first_message_channel_id'])('retries legacy deleted ticket cleanup with a retained %s', async field => {
    dbMock.user_tickets.findMany.mockResolvedValue([ticket({
      status: 'DELETED', thread_id: null, meta_thread_id: null, first_message_id: null, first_message_channel_id: null, [field]: 'legacy',
    })] as never);
    client().channels.fetch = vi.fn(async () => null);
    const { run } = await start();
    await run('tickets');
    expect(dbMock.user_tickets.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        status: 'DELETED', thread_id: null, meta_thread_id: null, first_message_id: null, first_message_channel_id: null,
      }),
    }));
  });

  it('treats Discord Unknown Channel as completed cleanup but retries invalid targets', async () => {
    dbMock.user_tickets.findMany.mockResolvedValue([ticket({ status: 'ARCHIVED', deleted_at: past() })] as never);
    client().channels.fetch = vi.fn(async () => {
      throw new DiscordAPIError(
        { message: 'Unknown Channel', code: RESTJSONErrorCodes.UnknownChannel },
        RESTJSONErrorCodes.UnknownChannel,
        404,
        'GET',
        'https://discord.invalid',
        {},
      );
    });
    const { run } = await start();
    await run('tickets');
    expect(dbMock.user_tickets.update).toHaveBeenCalled();
    dbMock.user_tickets.update.mockClear();
    client().channels.fetch = vi.fn(async () => ({ isThread: () => false }));
    await run('tickets');
    expect(dbMock.user_tickets.update).not.toHaveBeenCalled();
  });

  it('clears ticket references when the bot lost access to the thread (Missing Access)', async () => {
    dbMock.user_tickets.findMany.mockResolvedValue([ticket({ status: 'ARCHIVED', deleted_at: past() })] as never);
    client().channels.fetch = vi.fn(async () => {
      throw new DiscordAPIError(
        { message: 'Missing Access', code: RESTJSONErrorCodes.MissingAccess },
        RESTJSONErrorCodes.MissingAccess,
        403,
        'GET',
        'https://discord.invalid',
        {},
      );
    });
    const logError = vi.spyOn(log, 'error');
    const { run } = await start();
    await run('tickets');
    expect(dbMock.user_tickets.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: 'DELETED', thread_id: null, meta_thread_id: null }),
    }));
    expect(logError).not.toHaveBeenCalled();
  });

  it('clears ticket references when deleting the thread is denied (Missing Access)', async () => {
    dbMock.user_tickets.findMany.mockResolvedValue([ticket({ status: 'ARCHIVED', deleted_at: past() })] as never);
    client().channels.fetch = vi.fn(async () => ({
      isThread: () => true,
      delete: vi.fn(async () => {
        throw new DiscordAPIError(
          { message: 'Missing Access', code: RESTJSONErrorCodes.MissingAccess },
          RESTJSONErrorCodes.MissingAccess,
          403,
          'DELETE',
          'https://discord.invalid',
          {},
        );
      }),
    }));
    const logError = vi.spyOn(log, 'error');
    const { run } = await start();
    await run('tickets');
    expect(dbMock.user_tickets.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: 'DELETED', thread_id: null }),
    }));
    expect(logError).not.toHaveBeenCalled();
  });

  it('clears ticket references when both threads are already gone', async () => {
    dbMock.user_tickets.findMany.mockResolvedValue([ticket({ status: 'ARCHIVED', deleted_at: past(), thread_id: null })] as never);
    const { run } = await start();
    await run('tickets');
    expect(dbMock.user_tickets.update).toHaveBeenCalledWith({
      where: { id: 't1' },
      data: {
        status: 'DELETED',
        thread_id: null,
        meta_thread_id: null,
        first_message_id: null,
        first_message_channel_id: null,
        closed_by: null,
        reopened_by: null,
      },
    });

    dbMock.user_tickets.update.mockClear();
    dbMock.user_tickets.findMany.mockResolvedValue([ticket({ status: 'ARCHIVED', deleted_at: past() })] as never);
    client().channels.fetch = vi.fn(async () => { throw new Error('gone'); });
    const logError = vi.spyOn(log, 'error');
    await run('tickets');
    expect(dbMock.user_tickets.update).not.toHaveBeenCalled();
    expect(logError).toHaveBeenCalledWith(expect.any(String), expect.stringContaining('Timer task failed'));
  });

  describe('failsafe thread pruning', () => {
    const guildRow = () => ({ id: 'g1', channel_tripsit: 'ct' });
    const messages = (items: object[]) => ({ filter: (fn: (m: object) => boolean) => ({ first: () => items.filter(fn)[0] }) });

    beforeEach(() => {
      dbMock.user_tickets.findMany.mockResolvedValue([]);
      dbMock.discord_guilds.findMany.mockResolvedValue([guildRow()] as never);
    });

    it('ignores deleted guilds', async () => {
      client().guilds.fetch = vi.fn(async () => { throw new Error('Unknown Guild'); });
      const { run } = await start();
      await run('tickets');
      expect(mocks.checkPerms).not.toHaveBeenCalled();
    });

    it('clears the stored tripsit channel when it no longer exists', async () => {
      const { guild } = makeGuild();
      guild.channels.fetch = vi.fn(async () => { throw new Error('Unknown Channel'); });
      client().guilds.fetch = vi.fn(async () => guild);
      const { run } = await start();
      await run('tickets');
      expect(dbMock.discord_guilds.update).toHaveBeenCalledWith({ where: { id: 'g1' }, data: { channel_tripsit: null } });
    });

    it('skips guilds without a tripsit channel or without permissions', async () => {
      dbMock.discord_guilds.findMany.mockResolvedValue([{ id: 'g1', channel_tripsit: null }] as never);
      const { run } = await start();
      await run('tickets');
      expect(mocks.checkPerms).not.toHaveBeenCalled();

      dbMock.discord_guilds.findMany.mockResolvedValue([guildRow()] as never);
      mocks.checkPerms.mockResolvedValue({ hasPermission: false });
      const { guild } = makeGuild();
      const threadsFetch = vi.fn();
      guild.channels.fetch = vi.fn(async () => ({ threads: { fetch: threadsFetch } }));
      client().guilds.fetch = vi.fn(async () => guild);
      await run('tickets');
      expect(threadsFetch).not.toHaveBeenCalled();
    });

    it('inspects archived threads and tolerates failures', async () => {
      const recent = { createdAt: new Date(), system: false };
      const stale = { createdAt: new Date(Date.now() - 6 * 86_400_000), system: false };
      const system = { createdAt: new Date(), system: true };
      const good = {
        name: 'a', fetch: vi.fn(), delete: vi.fn(), messages: { fetch: vi.fn(async () => messages([system, recent])) },
      };
      const idle = {
        name: 'd', fetch: vi.fn(), delete: vi.fn(), messages: { fetch: vi.fn(async () => messages([system, stale])) },
      };
      const empty = {
        name: 'b', fetch: vi.fn(), delete: vi.fn(), messages: { fetch: vi.fn(async () => messages([system])) },
      };
      const broken = { name: 'c', fetch: vi.fn(async () => { throw new Error('gone'); }), delete: vi.fn() };
      const threads = new Collection<string, any>([['1', good], ['2', empty], ['3', broken], ['4', idle]]);
      const { guild } = makeGuild();
      guild.channels.fetch = vi.fn(async () => ({ name: 'tripsit', threads: { fetch: vi.fn(async () => ({ threads })) } }));
      client().guilds.fetch = vi.fn(async () => guild);
      const { run } = await start();
      await run('tickets');
      expect(good.messages.fetch).toHaveBeenCalledWith({ limit: 10 });
      // Regression test for TripSit/TripBot#1368: only threads idle for six days are pruned, not recently active ones
      expect(idle.delete).toHaveBeenCalled();
      expect(good.delete).not.toHaveBeenCalled();
      expect(empty.delete).not.toHaveBeenCalled();
      expect(broken.delete).not.toHaveBeenCalled();
    });

    it('deletes untracked meta threads after 30 idle days and leaves ticket meta threads to the ticket cleanup', async () => {
      dbMock.discord_guilds.findMany.mockResolvedValue([{ id: 'g1', channel_tripsit: null, channel_tripsitmeta: 'cm' }] as never);
      dbMock.user_tickets.findMany.mockImplementation((async (args?: { where?: { meta_thread_id?: unknown } }) => (
        args?.where?.meta_thread_id ? [{ meta_thread_id: 'tracked' }] : []
      )) as never);
      const at = (days: number) => ({ createdAt: new Date(Date.now() - days * 86_400_000), system: false });
      const thread = (id: string, days: number) => ({
        id, name: id, fetch: vi.fn(), delete: vi.fn(), messages: { fetch: vi.fn(async () => messages([at(days)])) },
      });
      const old = thread('old', 31);
      const week = thread('week', 7);
      const tracked = thread('tracked', 60);
      const oldPrivate = thread('oldPrivate', 45);
      const threadsFetch = vi.fn(async (opts: { archived: { type: string; before: number } }) => ({
        threads: opts.archived.type === 'public'
          ? new Collection<string, any>([['old', old], ['week', week], ['tracked', tracked]])
          : new Collection<string, any>([['oldPrivate', oldPrivate]]),
      }));
      const { guild } = makeGuild();
      guild.channels.fetch = vi.fn(async () => ({ name: 'tripsit-meta', threads: { fetch: threadsFetch } }));
      client().guilds.fetch = vi.fn(async () => guild);
      const { run } = await start();
      await run('tickets');
      expect(guild.channels.fetch).toHaveBeenCalledWith('cm');
      expect(threadsFetch).toHaveBeenCalledWith(expect.objectContaining({
        archived: expect.objectContaining({ type: 'public', fetchAll: true }),
      }));
      const { before } = threadsFetch.mock.calls[0][0].archived;
      expect(Date.now() - before).toBeGreaterThanOrEqual(29 * 86_400_000);
      expect(old.delete).toHaveBeenCalled();
      expect(oldPrivate.delete).toHaveBeenCalled();
      expect(week.delete).not.toHaveBeenCalled();
      expect(tracked.delete).not.toHaveBeenCalled();
    });

    it('skips meta cleanup without a meta channel, a reachable channel, or permissions', async () => {
      dbMock.discord_guilds.findMany.mockResolvedValue([{ id: 'g1', channel_tripsit: null, channel_tripsitmeta: 'cm' }] as never);
      const { guild } = makeGuild();
      guild.channels.fetch = vi.fn(async () => { throw new Error('Unknown Channel'); });
      client().guilds.fetch = vi.fn(async () => guild);
      const { run } = await start();
      await run('tickets');
      expect(mocks.checkPerms).not.toHaveBeenCalled();
      expect(dbMock.discord_guilds.update).not.toHaveBeenCalled();

      guild.channels.fetch = vi.fn(async () => null);
      await run('tickets');
      expect(mocks.checkPerms).not.toHaveBeenCalled();

      const threadsFetch = vi.fn();
      guild.channels.fetch = vi.fn(async () => ({ threads: { fetch: threadsFetch } }));
      mocks.checkPerms.mockResolvedValue({ hasPermission: false });
      await run('tickets');
      expect(threadsFetch).not.toHaveBeenCalled();
    });
  });
});

describe('mindsets', () => {
  const user = (over: object = {}) => ({
    discord_id: 'd1', mindset_role: 'mr', mindset_role_expires_at: past(), ...over,
  });

  function setup(list: object[]) {
    dbMock.users.findMany.mockImplementation((async (args: { where?: { mindset_role?: unknown } }) => (
      args?.where?.mindset_role ? list : []
    )) as never);
  }

  it('removes expired mindset roles and clears them in the database', async () => {
    setup([user()]);
    const { guild, member } = makeGuild();
    client().guilds.fetch = vi.fn(async () => guild);
    const { run } = await start();
    await run('mindsets');
    expect(member.roles.remove).toHaveBeenCalled();
    expect(dbMock.users.update).toHaveBeenCalledWith({
      where: { discord_id: 'd1' }, data: { mindset_role: null, mindset_role_expires_at: null },
    });
  });

  it('ignores unexpired roles, users not in the guild, and missing roles', async () => {
    setup([user({ mindset_role_expires_at: future() }), user({ mindset_role_expires_at: null }), user({ discord_id: null })]);
    const { run } = await start();
    await run('mindsets');
    expect(dbMock.users.update).not.toHaveBeenCalled();

    setup([user()]);
    const none = makeGuild();
    none.guild.members.search.mockResolvedValue({ size: 0 });
    client().guilds.fetch = vi.fn(async () => none.guild);
    await run('mindsets');
    expect(dbMock.users.update).not.toHaveBeenCalled();

    const noRole = makeGuild();
    noRole.guild.roles.fetch.mockResolvedValue(null);
    client().guilds.fetch = vi.fn(async () => noRole.guild);
    await run('mindsets');
    expect(dbMock.users.update).not.toHaveBeenCalled();
  });
});

describe('rss', () => {
  const makeFeed = () => ({
    id: 'f1', url: 'https://feed', last_post_id: 'old', destination: 'dest',
  });
  const post = (over: object = {}) => ({
    id: 'new',
    title: 'A post',
    link: 'https://www.reddit.com/r/tripsit/comments/abc/a_post/',
    pubDate: '2024-01-01T00:00:00Z',
    contentSnippet: 'Hello body submitted by    /u/someone [link] [comments]',
    ...over,
  });

  function setup(items: object[] | Error) {
    dbMock.rss.findMany.mockResolvedValue([makeFeed()] as never);
    if (items instanceof Error) mocks.parseURL.mockRejectedValue(items);
    else mocks.parseURL.mockResolvedValue({ items });
    const send = vi.fn();
    const { guild } = makeGuild();
    guild.channels.fetch = vi.fn(async () => ({ send })) as never;
    client().guilds.fetch = vi.fn(async () => guild);
    return send;
  }

  it('posts new items and remembers the id', async () => {
    const send = setup([post()]);
    const { run } = await start();
    await run('rss');
    expect(send).toHaveBeenCalledTimes(1);
    const embed = send.mock.calls[0][0].embeds[0].data;
    expect(embed.author.name).toBe('New /r/tripsit post');
    expect(embed.description).toBe('Hello body');
    expect(dbMock.rss.update).toHaveBeenCalledWith({ where: { id: 'f1' }, data: { last_post_id: 'new' } });
  });

  it('omits the description for link-only posts', async () => {
    const send = setup([post({ contentSnippet: 'submitted by    /u/someone [link]' })]);
    const { run } = await start();
    await run('rss');
    expect(send.mock.calls[0][0].embeds[0].data.description).toBeUndefined();
  });

  it('skips already-seen posts, unreachable feeds and unusable items', async () => {
    let send = setup([post({ id: 'old' })]);
    const { run } = await start();
    await run('rss');
    expect(send).not.toHaveBeenCalled();

    send = setup(new Error('network'));
    await run('rss');
    expect(send).not.toHaveBeenCalled();

    send = setup([post({ pubDate: 'not a date' })]);
    await run('rss');
    expect(send).not.toHaveBeenCalled();
    expect(dbMock.rss.update).not.toHaveBeenCalled();
  });
});

describe('voice experience', () => {
  type VoiceOpts = Partial<{
    bot: boolean;
    selfDeaf: boolean;
    serverDeaf: boolean;
    selfMute: boolean;
    serverMute: boolean;
    suppress: boolean;
    stage: boolean;
    needsHelp: boolean;
  }>;
  const voiceMember = (id: string, o: VoiceOpts = {}) => ({
    id,
    displayName: id,
    user: { bot: !!o.bot },
    voice: {
      selfDeaf: !!o.selfDeaf,
      serverDeaf: !!o.serverDeaf,
      selfMute: !!o.selfMute,
      serverMute: !!o.serverMute,
      suppress: !!o.suppress,
      channel: { type: o.stage ? ChannelType.GuildStageVoice : ChannelType.GuildVoice },
    },
    roles: { cache: new Set(o.needsHelp ? [e.ROLE_NEEDSHELP] : []) },
  });

  function setup(channels: object[]) {
    const children = new Collection(channels.map((c, i) => [`c${i}`, c]));
    // Several category definitions share an id in dev, so only serve the children once per run.
    let served = false;
    client().channels.fetch = vi.fn(async (id: string) => {
      const mine = id === e.CATEGORY_CAMPGROUND && !served;
      if (mine) served = true;
      return { children: { cache: mine ? children : new Collection() } };
    });
  }
  const voice = (members: ReturnType<typeof voiceMember>[], over: object = {}) => ({
    id: 'vc', type: ChannelType.GuildVoice, members: new Collection(members.map(m => [m.id, m])), ...over,
  });

  it('awards voice xp to eligible members', async () => {
    setup([voice([voiceMember('a'), voiceMember('b')])]);
    const { run } = await start();
    await run('voice');
    expect(mocks.experience).toHaveBeenCalledTimes(2);
    expect(mocks.experience).toHaveBeenCalledWith(expect.anything(), 'GENERAL', 'VOICE', expect.anything());
  });

  it.each<[string, VoiceOpts]>([
    ['bots', { bot: true }], ['self-deafened', { selfDeaf: true }], ['server-deafened', { serverDeaf: true }],
    ['self-muted', { selfMute: true }], ['server-muted', { serverMute: true }], ['suppressed', { suppress: true }],
    ['in stage channels', { stage: true }], ['needing help', { needsHelp: true }],
  ])('excludes members who are %s', async (_label, opts) => {
    setup([voice([voiceMember('a', opts)])]);
    const { run } = await start();
    await run('voice');
    expect(mocks.experience).not.toHaveBeenCalled();
  });

  it('ignores empty, non-voice and campfire channels', async () => {
    setup([
      voice([]), voice([voiceMember('a')], { type: ChannelType.GuildText }), voice([voiceMember('b')], { id: e.CHANNEL_CAMPFIRE }),
    ]);
    const { run } = await start();
    await run('voice');
    expect(mocks.experience).not.toHaveBeenCalled();
  });

  it('requires two active humans in production', async () => {
    e.NODE_ENV = 'production';
    setup([voice([voiceMember('a')])]);
    const prod = await start();
    await prod.run('voice');
    expect(mocks.experience).not.toHaveBeenCalled();

    setup([voice([voiceMember('a'), voiceMember('b')])]);
    await prod.run('voice');
    expect(mocks.experience).toHaveBeenCalledTimes(2);
  });
});

describe('moodle', () => {
  const COURSE = 'Intro to Tripsitting';
  const moodleUser = { discord_id: 'd1' };

  function setup(opts: { users?: object[]; needsHelp?: boolean; hasRole?: boolean; contentChannel?: boolean } = {}) {
    dbMock.users.findMany.mockImplementation((async (args: { where?: { moodle_id?: unknown } }) => (
      args?.where?.moodle_id ? (opts.users ?? [moodleUser]) : []
    )) as never);
    const { guild, member } = makeGuild();
    if (opts.needsHelp) member.roles.cache.add(e.ROLE_NEEDSHELP);
    if (opts.hasRole) member.roles.cache.add(e.ROLE_TS100);
    const content = { send: vi.fn() };
    guild.channels.fetch = vi.fn(async (id: string) => (id === e.CHANNEL_CONTENT && opts.contentChannel === false ? null : content)) as never;
    (member.roles.cache as unknown as { has: (id: string) => boolean }).has = (id: string) => Set.prototype.has.call(member.roles.cache, id);
    client().guilds.fetch = vi.fn(async () => guild);
    return { guild, member, content };
  }

  it('rewards members who completed the course privately, without a channel announcement', async () => {
    mocks.profile.mockResolvedValue({ completedCourses: [COURSE] });
    const { member, content } = setup();
    const { run } = await start();
    await run('moodle');
    expect(content.send).not.toHaveBeenCalled();
    expect(member.roles.add).toHaveBeenCalledWith(expect.objectContaining({ id: e.ROLE_TS100 }));
    expect(member.user.send).toHaveBeenCalled();
  });

  it('works without a content channel and when the DM fails', async () => {
    mocks.profile.mockResolvedValue({ completedCourses: [COURSE] });
    const { member } = setup({ contentChannel: false });
    member.user.send.mockRejectedValue(new Error('DMs closed'));
    const { run } = await start();
    await run('moodle');
    expect(member.roles.add).toHaveBeenCalled();
  });

  it('skips role and completion DM while a member needs help, then rewards once removed', async () => {
    mocks.profile.mockResolvedValue({ completedCourses: [COURSE] });
    const { member } = setup({ needsHelp: true });
    const { run } = await start();
    await run('moodle');
    await run('moodle');
    expect(member.roles.add).not.toHaveBeenCalled();
    expect(member.user.send).not.toHaveBeenCalled();

    member.roles.cache.delete(e.ROLE_NEEDSHELP);
    await run('moodle');
    expect(member.roles.add).toHaveBeenCalledTimes(1);
    expect(member.user.send).toHaveBeenCalledTimes(1);
  });

  it('does nothing for members who already have the role', async () => {
    mocks.profile.mockResolvedValue({ completedCourses: [COURSE] });
    const { member } = setup({ hasRole: true });
    const { run } = await start();
    await run('moodle');
    expect(member.user.send).not.toHaveBeenCalled();
    expect(member.roles.add).not.toHaveBeenCalled();
  });

  it('skips profiles without completions and unmapped courses', async () => {
    const { member } = setup();
    const { run } = await start();
    mocks.profile.mockResolvedValue({});
    await run('moodle');
    mocks.profile.mockResolvedValue({ completedCourses: [] });
    await run('moodle');
    mocks.profile.mockResolvedValue({ completedCourses: ['Unknown course'] });
    const { guild } = setup();
    guild.roles.fetch.mockResolvedValue(null);
    await run('moodle');
    expect(member.roles.add).not.toHaveBeenCalled();
  });

  it.each([
    'Unknown course', 'Intro to Tripsitting [Moodle backend check 123]', '__proto__', 'constructor',
  ])('does not fetch or assign roles for unmapped course %s', async course => {
    mocks.profile.mockResolvedValue({ completedCourses: [course] });
    const { guild, member } = setup();
    // Discord.js returns every guild role when fetch is called without an ID.
    guild.roles.fetch.mockResolvedValue(new Collection([['admin', { id: 'admin' }]]));
    const { run } = await start();
    await run('moodle');
    expect(mocks.profile).toHaveBeenCalledWith(moodleUser.discord_id);
    expect(guild.roles.fetch).not.toHaveBeenCalled();
    expect(member.roles.add).not.toHaveBeenCalled();
    expect(member.user.send).not.toHaveBeenCalled();
  });

  it('skips a mapped course when its role ID is unconfigured', async () => {
    const originalRole = e.ROLE_TS100;
    e.ROLE_TS100 = '';
    try {
      mocks.profile.mockResolvedValue({ completedCourses: [COURSE] });
      const { guild, member } = setup();
      const { run } = await start();
      await run('moodle');
      expect(mocks.profile).toHaveBeenCalledWith(moodleUser.discord_id);
      expect(guild.roles.fetch).not.toHaveBeenCalled();
      expect(member.roles.add).not.toHaveBeenCalled();
      expect(member.user.send).not.toHaveBeenCalled();
    } finally {
      e.ROLE_TS100 = originalRole;
    }
  });

  it('survives role failures, missing members and profile errors', async () => {
    mocks.profile.mockResolvedValue({ completedCourses: [COURSE] });
    const failing = setup();
    failing.guild.roles.fetch.mockRejectedValue(new Error('discord'));
    const { run } = await start();
    await run('moodle');

    const missing = setup();
    missing.guild.members.fetch.mockRejectedValue(new Error('Unknown Member'));
    await run('moodle');

    setup();
    mocks.profile.mockRejectedValue(new Error('moodle down'));
    await run('moodle');
  });

  it('gives up on slow profile lookups after eight seconds', async () => {
    mocks.profile.mockReturnValue(new Promise(() => {}));
    const { member } = setup();
    const { initial } = await start();
    const pending = initial[T.moodle].fn();
    await flush();
    scheduled.find(s => s.ms === 8000)!.fn();
    await pending;
    expect(member.roles.add).not.toHaveBeenCalled();
  });

  it('pauses while the connection is known to be bad', async () => {
    setup();
    (global as unknown as { moodleConnection: unknown }).moodleConnection = {
      status: false, date: (await import('luxon')).DateTime.now(),
    };
    const { run } = await start();
    await run('moodle');
    expect(dbMock.users.findMany).not.toHaveBeenCalled();
  });
});

describe('expired bans', () => {
  const ban = (over: object = {}) => ({
    id: 'b1', user_id: 'u1', target_discord_id: 'd1', guild_id: 'g1', created_at: new Date(Date.now() - 4 * 86400000), expires_at: past(), ...over,
  });

  function setup(opts: { modlog?: string | null; modThread?: string | null; unbanFails?: boolean } = {}) {
    const { guild } = makeGuild();
    const modThread = { send: vi.fn() };
    const modLog = { send: vi.fn() };
    guild.channels.fetch = vi.fn(async (id: string) => (id === 'thread' ? modThread : modLog)) as never;
    if (opts.unbanFails) guild.bans.remove.mockRejectedValue(new Error('Missing Permissions'));
    client().guilds.fetch = vi.fn(async () => guild);
    dbMock.discord_guilds.findUnique.mockResolvedValue(
      { channel_mod_log: opts.modlog === undefined ? 'log' : opts.modlog } as never,
    );
    dbMock.users.findUnique.mockResolvedValue({
      discord_id: 'd1', mod_thread_id: opts.modThread === undefined ? 'thread' : opts.modThread,
    } as never);
    return { guild, modThread, modLog };
  }

  it('does nothing when there are no expired bans', async () => {
    dbMock.user_actions.findMany.mockResolvedValue([]);
    const { run } = await start();
    await run('bans');
    expect(dbMock.user_actions.update).not.toHaveBeenCalled();
  });

  it('lifts the ban, reports it and records it as repealed', async () => {
    dbMock.user_actions.findMany.mockResolvedValue([ban()] as never);
    const { guild, modThread, modLog } = setup();
    const { run } = await start();
    await run('bans');
    // Only unrepealed bans are lifted, so a lifted ban is never processed twice
    expect(dbMock.user_actions.findMany).toHaveBeenCalledWith({
      where: { expires_at: { not: null, lte: expect.any(Date) }, repealed_at: null, type: 'FULL_BAN' },
    });
    expect(guild.bans.remove).toHaveBeenCalledWith(expect.anything(), 'Temporary ban expired');
    expect(modThread.send).toHaveBeenCalled();
    expect(modLog.send.mock.calls[0][0].embeds[0].data.description).toContain('after 3 days');
    // The expiry stays for the history; the repeal stops the lifted ban counting as an active full ban
    expect(dbMock.user_actions.update).toHaveBeenCalledWith({
      where: { id: 'b1' }, data: { repealed_at: expect.any(Date) },
    });
  });

  it('treats a ban someone already lifted on Discord as lifted, without announcing it', async () => {
    dbMock.user_actions.findMany.mockResolvedValue([ban()] as never);
    const { guild, modThread, modLog } = setup();
    const unknownBan = new DiscordAPIError(
      { message: 'Unknown Ban', code: RESTJSONErrorCodes.UnknownBan },
      RESTJSONErrorCodes.UnknownBan,
      404,
      'DELETE',
      '/bans',
      {},
    );
    guild.bans.remove.mockRejectedValue(unknownBan);
    const { run } = await start();
    await run('bans');
    expect(dbMock.user_actions.update).toHaveBeenCalledWith({
      where: { id: 'b1' }, data: { repealed_at: expect.any(Date) },
    });
    expect(modThread.send).not.toHaveBeenCalled();
    expect(modLog.send).not.toHaveBeenCalled();

    // A privacy-deleted user's timer record is deleted once Discord confirms there is no ban
    dbMock.users.findUnique.mockResolvedValue(null);
    await run('bans');
    expect(dbMock.user_actions.delete).toHaveBeenCalledWith({ where: { id: 'b1' } });
  });

  it('deletes the minimal timer record after lifting a privacy-deleted user’s ban', async () => {
    dbMock.user_actions.findMany.mockResolvedValue([ban()] as never);
    const { guild, modThread, modLog } = setup();
    dbMock.users.findUnique.mockResolvedValue(null);
    const { run } = await start();
    await run('bans');
    expect(guild.bans.remove).toHaveBeenCalledWith(expect.anything(), 'Temporary ban expired');
    expect(dbMock.user_actions.delete).toHaveBeenCalledWith({ where: { id: 'b1' } });
    expect(dbMock.user_actions.update).not.toHaveBeenCalled();
    expect(modThread.send).not.toHaveBeenCalled();
    expect(modLog.send).not.toHaveBeenCalled();
  });

  it('works without a mod thread, and stops early without a mod log', async () => {
    dbMock.user_actions.findMany.mockResolvedValue([ban()] as never);
    const noThread = setup({ modThread: null });
    const { run } = await start();
    await run('bans');
    expect(noThread.modLog.send).toHaveBeenCalled();

    const noLog = setup({ modlog: null });
    await run('bans');
    expect(noLog.modLog.send).not.toHaveBeenCalled();
    expect(dbMock.user_actions.update).toHaveBeenCalledTimes(2);
  });

  it('retries a failed unban and records the repeal only after success', async () => {
    dbMock.user_actions.findMany.mockResolvedValue([ban()] as never);
    const { guild } = setup({ unbanFails: true });
    const { run } = await start();
    await run('bans');
    expect(dbMock.user_actions.update).not.toHaveBeenCalled();

    guild.bans.remove.mockResolvedValue(undefined);
    await run('bans');
    expect(guild.bans.remove).toHaveBeenCalledTimes(2);
    expect(dbMock.user_actions.update).toHaveBeenCalledTimes(1);

    dbMock.user_actions.findMany.mockResolvedValue([ban({ created_at: null })] as never);
    await run('bans');
    expect(dbMock.user_actions.update).toHaveBeenCalledTimes(2);

    dbMock.user_actions.findMany.mockResolvedValue([ban({ target_discord_id: null })] as never);
    await run('bans');
    expect(dbMock.user_actions.update).toHaveBeenCalledTimes(2);
  });

  it('records the repeal even if the notification fails after a successful unban', async () => {
    dbMock.user_actions.findMany.mockResolvedValue([ban()] as never);
    const { guild, modThread } = setup();
    modThread.send.mockRejectedValue(new Error('Notification unavailable'));
    const { run } = await start();
    await run('bans');
    expect(guild.bans.remove).toHaveBeenCalledTimes(1);
    expect(dbMock.user_actions.update).toHaveBeenCalledWith({
      where: { id: 'b1' }, data: { repealed_at: expect.any(Date) },
    });
  });

  it('preserves the expiry when a Discord lookup rejects', async () => {
    dbMock.user_actions.findMany.mockResolvedValue([ban()] as never);
    const { guild } = setup();
    client().users.fetch.mockRejectedValue(new Error('Discord unavailable'));
    const { run } = await start();
    await run('bans');
    expect(guild.bans.remove).not.toHaveBeenCalled();
    expect(dbMock.user_actions.update).not.toHaveBeenCalled();
  });

  it('preserves the expiry when the user or the guild cannot be fetched', async () => {
    dbMock.user_actions.findMany.mockResolvedValue([ban()] as never);
    setup();
    const { run } = await start();
    client().users.fetch = vi.fn(async () => null) as never;
    await run('bans');
    expect(dbMock.user_actions.update).not.toHaveBeenCalled();
    client().users.fetch = vi.fn(async () => ({ id: 'd1' })) as never;
    client().guilds.fetch = vi.fn(async () => null) as never;
    await run('bans');
    expect(dbMock.user_actions.update).not.toHaveBeenCalled();
    expect(dbMock.discord_guilds.findUnique).not.toHaveBeenCalled();
  });
});

describe('monthly session stats', () => {
  const channelFor = (guildId: string, textBased = true) => {
    const send = vi.fn();
    client().channels.cache = new Collection([[e.CHANNEL_HELPERLOUNGE, { guildId, isTextBased: () => textBased, send }]]);
    return send;
  };

  afterEach(() => vi.useRealTimers());

  it('posts on the last day of the month only', async () => {
    mocks.stats.mockResolvedValue('stats text');
    vi.useFakeTimers({ toFake: ['Date'] });

    vi.setSystemTime(new Date(Date.UTC(2024, 1, 29, 12)));
    let send = channelFor(e.DISCORD_GUILD_ID);
    const { run } = await start();
    await run('monthly');
    expect(send).toHaveBeenCalledWith({ embeds: [expect.anything()] });

    vi.setSystemTime(new Date(Date.UTC(2024, 1, 10, 12)));
    send = channelFor(e.DISCORD_GUILD_ID);
    await run('monthly');
    expect(send).not.toHaveBeenCalled();
  });

  it('does not post in other guilds or non-text channels', async () => {
    mocks.stats.mockResolvedValue('stats');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(Date.UTC(2024, 0, 31, 12)));
    const { run } = await start();
    let send = channelFor('someone-else');
    await run('monthly');
    expect(send).not.toHaveBeenCalled();
    // Another month-end, since each day only runs once
    vi.setSystemTime(new Date(Date.UTC(2024, 2, 31, 12)));
    send = channelFor(e.DISCORD_GUILD_ID, false);
    await run('monthly');
    expect(send).not.toHaveBeenCalled();
  });
});

describe('birthdays', () => {
  const noonUtc = Date.UTC(2026, 6, 15, 12);
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(noonUtc); });
  afterEach(() => vi.useRealTimers());

  // Birthdays are stored as UTC midnight dates
  const today = () => new Date(Date.UTC(2000, 6, 15));
  const user = (over: object = {}) => ({
    id: 'u', discord_id: 'd1', birthday: today(), ...over,
  });

  it('wishes members a happy birthday in the VIP lounge', async () => {
    dbMock.users.findMany.mockResolvedValue([user(), user({ discord_id: 'd2', birthday: new Date(Date.UTC(1999, 11, 31)) })] as never);
    const send = vi.fn();
    client().channels.fetch = vi.fn(async () => ({ send }));
    const { run } = await start();
    await run('birthdays');
    expect(send).toHaveBeenCalledWith('Happy Birthday, <@d1>! 🎉');
  });

  it('remembers the wish in the database and skips members already wished today', async () => {
    dbMock.users.findMany.mockResolvedValue([
      user({ id: 'u-new' }),
      user({ id: 'u-done', discord_id: 'd2', birthday_wished_at: new Date(noonUtc - 60_000) }),
      user({ id: 'u-last-year', discord_id: 'd3', birthday_wished_at: new Date(Date.UTC(2025, 6, 15, 12)) }),
    ] as never);
    const send = vi.fn();
    client().channels.fetch = vi.fn(async () => ({ send }));
    const { run } = await start();
    await run('birthdays');
    expect(send).toHaveBeenCalledTimes(2);
    expect(send).not.toHaveBeenCalledWith('Happy Birthday, <@d2>! 🎉');
    expect(dbMock.users.update).toHaveBeenCalledWith({ where: { id: 'u-new' }, data: { birthday_wished_at: expect.any(Date) } });
    expect(dbMock.users.update).toHaveBeenCalledWith({ where: { id: 'u-last-year' }, data: { birthday_wished_at: expect.any(Date) } });
    expect(dbMock.users.update).not.toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'u-done' } }));
  });

  it('only runs at 12:00 UTC and only once per day', async () => {
    dbMock.users.findMany.mockResolvedValue([user()] as never);
    const send = vi.fn();
    client().channels.fetch = vi.fn(async () => ({ send }));
    const { run } = await start();
    vi.setSystemTime(Date.UTC(2026, 6, 15, 11, 59));
    await run('birthdays');
    vi.setSystemTime(Date.UTC(2026, 6, 15, 13));
    await run('birthdays');
    expect(send).not.toHaveBeenCalled();
    vi.setSystemTime(Date.UTC(2026, 6, 15, 12, 5));
    await run('birthdays');
    vi.setSystemTime(Date.UTC(2026, 6, 15, 12, 55));
    await run('birthdays');
    expect(send).toHaveBeenCalledTimes(1);
    // The next day it runs again
    vi.setSystemTime(Date.UTC(2026, 6, 16, 12));
    dbMock.users.findMany.mockResolvedValue([user({ birthday: new Date(Date.UTC(1990, 6, 16)) })] as never);
    await run('birthdays');
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('matches a birthday stored as UTC midnight on the UTC day, whatever the server timezone', async () => {
    dbMock.users.findMany.mockResolvedValue([user({ birthday: new Date('1990-07-15T00:00:00.000Z') }), user({ discord_id: 'd9', birthday: new Date('1990-07-14T23:59:59.000Z') })] as never);
    const send = vi.fn();
    client().channels.fetch = vi.fn(async () => ({ send }));
    const { run } = await start();
    await run('birthdays');
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith('Happy Birthday, <@d1>! 🎉');
  });

  it('skips users who are missing, not in the server, or lack an id', async () => {
    dbMock.users.findMany.mockResolvedValue([user({ birthday: null }), user({ discord_id: null }), user()] as never);
    const send = vi.fn();
    client().channels.fetch = vi.fn(async () => ({ send }));
    const { guild } = makeGuild();
    guild.members.fetch = vi.fn(async () => { throw new Error('Unknown Member'); });
    client().guilds.fetch = vi.fn(async () => guild);
    const { run } = await start();
    await run('birthdays');
    expect(send).not.toHaveBeenCalled();
  });

  it('keeps going when one message fails and reschedules after lookup failures', async () => {
    dbMock.users.findMany.mockResolvedValue([user()] as never);
    client().channels.fetch = vi.fn(async () => { throw new Error('Missing Access'); });
    const { run } = await start();
    await run('birthdays');

    dbMock.users.findMany.mockRejectedValue(new Error('db down'));
    const { initial } = await start();
    await expect(initial[T.birthdays].fn()).resolves.toBeUndefined();
    expect(scheduled).toHaveLength(14);
  });
});

it('purges guest identity and delivery metadata after ticket deletion or empty-session expiry', async () => {
  dbMock.user_tickets.findMany.mockResolvedValue([]);
  dbMock.discord_guilds.findMany.mockResolvedValue([]);
  dbMock.webchat_sessions.findMany.mockResolvedValue([{ user_id: 'expired-guest' }] as never);
  dbMock.$transaction.mockImplementation((async (fn: (tx: typeof dbMock) => Promise<unknown>) => fn(dbMock)) as never);
  const { run } = await start();
  await run('tickets');
  expect(dbMock.user_tickets.deleteMany).toHaveBeenCalledWith({ where: { user_id: 'expired-guest' } });
  expect(dbMock.users.delete).toHaveBeenCalledWith({ where: { id: 'expired-guest' } });
});

describe('werewolf', () => {
  it('advances every game whose phase has run out, and only those', async () => {
    const due = [{ id: 'game-1', guild_id: 'g1' }, { id: 'game-2', guild_id: 'g2' }];
    dbMock.werewolf_games.findMany.mockResolvedValue(due as never);
    client().guilds.fetch = vi.fn(async (id: string) => ({ id }));
    const { run } = await start();
    await run('werewolf');

    expect(dbMock.werewolf_games.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { phase: { notIn: ['LOBBY', 'ENDED'] }, phase_end_time: { lte: expect.any(Date) } },
    }));
    expect(mocks.werewolfAdvance).toHaveBeenCalledTimes(2);
    expect(mocks.werewolfAdvance).toHaveBeenCalledWith(due[1], { id: 'g2' });
  });

  it('keeps advancing the other games when one guild cannot be fetched', async () => {
    dbMock.werewolf_games.findMany.mockResolvedValue([
      { id: 'game-1', guild_id: 'gone' }, { id: 'game-2', guild_id: 'g2' },
    ] as never);
    client().guilds.fetch = vi.fn(async (id: string) => {
      if (id === 'gone') throw new Error('Unknown Guild');
      return { id };
    });
    const { run } = await start();
    await run('werewolf');

    expect(mocks.werewolfAdvance).toHaveBeenCalledTimes(1);
    expect(scheduled).toHaveLength(14);
  });

  it('does nothing when no game is due', async () => {
    dbMock.werewolf_games.findMany.mockResolvedValue([]);
    client().guilds.fetch = vi.fn();
    const { run } = await start();
    await run('werewolf');

    expect(client().guilds.fetch).not.toHaveBeenCalled();
    expect(mocks.werewolfAdvance).not.toHaveBeenCalled();
  });
});
