import getTripSitStatistics from '../../commands/g.tripsitstats';
import { dbMock } from '../../../vitest/utils/mockDb';

const asMock = (fn: unknown) => fn as ReturnType<typeof vi.fn>;

type Waits = Awaited<ReturnType<typeof dbMock.user_tickets.findMany>>;
const at = (minute: number, second = 0) => new Date(Date.UTC(2026, 11, 1, 12, minute, second));
// A wait that started at minute 0: response_due_at is five minutes later.
const wait = (respondedAt: Date | null, teamRemindedAt: Date | null = null) => ({
  response_due_at: at(5), responded_at: respondedAt, team_reminded_at: teamRemindedAt,
});
const mockCounts = (...counts: number[]) => counts.forEach(n => dbMock.user_tickets.count.mockResolvedValueOnce(n));
const mockWaits = (waits: ReturnType<typeof wait>[]) => dbMock.user_tickets.findMany
  .mockResolvedValueOnce(waits as unknown as Waits);

describe('getTripSitStatistics', () => {
  it('summarises ticket counts and signs the differences', async () => {
    mockCounts(5, 3, 10, 12);
    mockWaits([]);
    const out = await getTripSitStatistics('session');
    expect(out).toContain('Tickets this month: 5');
    expect(out).toContain('Tickets last month: 3 (+2)');
    expect(out).toContain('Tickets last year: 12 (-2)');
    expect(out).toContain('- No tracked sessions yet.');
  });

  it('counts last year up to the first instant of this year', async () => {
    mockCounts(0, 0, 0, 0);
    mockWaits([]);
    await getTripSitStatistics('session');
    const lastYear = dbMock.user_tickets.count.mock.calls[3][0] as { where: { created_at: { gte: Date; lt: Date } } };
    const { gte, lt } = lastYear.where.created_at;
    expect(lt.getFullYear()).toBe(gte.getFullYear() + 1);
    expect([lt.getMonth(), lt.getDate(), lt.getHours(), lt.getMinutes(), lt.getSeconds()]).toEqual([0, 1, 0, 0, 0]);
  });

  it('reports response times from timestamps only', async () => {
    mockCounts(0, 0, 0, 0);
    mockWaits([
      wait(at(1)),
      wait(at(3)),
      wait(at(8), at(5)),
      wait(null, at(5)),
    ]);
    const out = await getTripSitStatistics('session');
    expect(dbMock.user_tickets.findMany).toHaveBeenLastCalledWith({
      where: {
        type: 'TRIPSIT',
        response_due_at: { gte: expect.any(Date), lte: expect.any(Date) },
        // Team test requests from the website are left out
        NOT: { webchat_session: { is: { test_by: { not: null } } } },
      },
      select: { response_due_at: true, responded_at: true, team_reminded_at: true },
    });
    expect(out).toContain('Response times (TripSit sessions, last 30 days):');
    expect(out).toContain('- Sessions tracked: 4');
    expect(out).toContain('- Answered: 3 (median 3m 0s, average 4m 0s)');
    expect(out).toContain('- Answered within 5 minutes: 2 (50%)');
    expect(out).toContain('- Team pinged after 5 minutes: 2 (50%)');
    expect(out).toContain('- No response recorded: 1');
  });

  it('takes the middle pair for an even number of answers and formats short and long waits', async () => {
    mockCounts(0, 0, 0, 0);
    mockWaits([wait(at(0, 20)), wait(at(0, 40))]);
    expect(await getTripSitStatistics('session')).toContain('- Answered: 2 (median 30s, average 30s)');

    mockCounts(0, 0, 0, 0);
    mockWaits([wait(new Date(at(0).getTime() + 75 * 60 * 1000))]);
    expect(await getTripSitStatistics('session')).toContain('- Answered: 1 (median 1h 15m, average 1h 15m)');
  });

  it('reports tracked sessions that nobody answered', async () => {
    mockCounts(0, 0, 0, 0);
    mockWaits([wait(null, at(5))]);
    const out = await getTripSitStatistics('session');
    expect(out).toContain('- Answered: 0\n');
    expect(out).toContain('- Answered within 5 minutes: 0 (0%)');
    expect(out).toContain('- No response recorded: 1');
  });

  it('reports when no commands were used, with filters', async () => {
    asMock(dbMock.command_usage.findMany).mockResolvedValueOnce([] as never);
    expect(await getTripSitStatistics('command')).toBe('No command usage found.');
    asMock(dbMock.command_usage.findMany).mockResolvedValueOnce([] as never);
    expect(await getTripSitStatistics('command', 'ping', 7)).toBe(
      'No command usage found for `ping` among commands last used in the past 7 days.',
    );
  });

  it('lists the top 25 commands, or all when filtered', async () => {
    const stats = Array.from({ length: 30 }, (_, i) => ({
      command: `c${i}`, usage_count: 30 - i, last_used_at: new Date('2026-11-24T12:00:00.000Z'),
    }));
    asMock(dbMock.command_usage.findMany).mockResolvedValueOnce(stats as never);
    const all = await getTripSitStatistics('command');
    expect(all.split('\n')).toHaveLength(26);
    expect(all).toContain('📊 **Command Stats**');
    expect(all).toContain('last used 2026-11-24T12:00:00.000Z');

    asMock(dbMock.command_usage.findMany).mockResolvedValueOnce(stats as never);
    const filtered = await getTripSitStatistics('command', 'c', 3);
    expect(filtered.split('\n')).toHaveLength(31);
    expect(filtered).toContain('for `c` (Last used within 3 days; totals are lifetime)');
    expect(dbMock.command_usage.findMany).toHaveBeenLastCalledWith({
      where: {
        command: { contains: 'c', mode: 'insensitive' },
        last_used_at: { gte: expect.any(Date) },
      },
      orderBy: { usage_count: 'desc' },
    });
  });

  describe('helpers', () => {
    const reply = (responder: string | null, respondedAt: Date | null, dueAt: Date | null = at(5)) => ({
      responded_by: responder, responded_at: respondedAt, response_due_at: dueAt,
    });
    const mockReplies = (replies: ReturnType<typeof reply>[]) => dbMock.user_tickets.findMany
      .mockResolvedValueOnce(replies as unknown as Waits);

    it('lists first responders by sessions answered, then by speed, without reading message content', async () => {
      mockReplies([
        reply('fast', at(1)), reply('slow', at(4)), reply('slow', at(6)), reply('fast2', at(0, 30)),
        reply(null, at(1)), reply('fast', null),
      ]);
      dbMock.users.findMany.mockResolvedValueOnce([
        { id: 'fast', discord_id: '111' }, { id: 'slow', discord_id: '222' }, { id: 'fast2', discord_id: null },
      ] as never);
      const out = await getTripSitStatistics('helpers');
      expect(dbMock.user_tickets.findMany).toHaveBeenLastCalledWith({
        where: {
          type: 'TRIPSIT',
          responded_by: { not: null },
          responded_at: { gte: expect.any(Date) },
          NOT: { webchat_session: { is: { test_by: { not: null } } } },
        },
        select: { responded_by: true, responded_at: true, response_due_at: true },
      });
      expect(out.split('\n')).toEqual([
        '🙋 First responders (TripSit sessions, last 30 days):',
        '- <@222>: 2 answered first (median 5m 0s)',
        '- Unknown user: 1 answered first (median 30s)',
        '- <@111>: 1 answered first (median 1m 0s)',
        '',
        'Counts only who replied first, not who carried the session.',
      ]);
    });

    it('clamps the window to the attribution retention period', async () => {
      vi.useFakeTimers({ now: at(0) });
      try {
        mockReplies([]);
        expect(await getTripSitStatistics('helpers', null, 365))
          .toBe('🙋 First responders (TripSit sessions, last 90 days):\n- Nobody has been recorded as first to reply yet.');
        const where = dbMock.user_tickets.findMany.mock.calls[0][0] as { where: { responded_at: { gte: Date } } };
        expect(where.where.responded_at.gte).toEqual(new Date(at(0).getTime() - 90 * 24 * 60 * 60 * 1000));
        mockReplies([]);
        expect(await getTripSitStatistics('helpers', null, 7)).toContain('last 7 days');
      } finally {
        vi.useRealTimers();
      }
    });

    it('caps the list at 25 helpers', async () => {
      mockReplies(Array.from({ length: 27 }, (_, i) => reply(`h${i}`, at(1))));
      dbMock.users.findMany.mockResolvedValueOnce([]);
      const out = await getTripSitStatistics('helpers');
      expect(out.match(/answered first/g)).toHaveLength(25);
      expect(out).toContain('- …and 2 more');
    });
  });

  it('falls back on unknown features and database errors', async () => {
    expect(await getTripSitStatistics('bogus')).toBe('No stats found.');
    dbMock.user_tickets.count.mockRejectedValueOnce(new Error('db'));
    expect(await getTripSitStatistics('session')).toBe('No stats found.');
  });
});
