/* eslint-disable sonarjs/no-duplicate-string */
import type { Prisma } from '@db/tripbot';
import {
  privacy, pruneFirstResponders, pruneModerationActions, pruneModThreads, purgeInactiveUsers, reconcileLiftedBans, SCRUBBED_LAST_SEEN,
} from '../../commands/g.privacy';
import { dbMock } from '../../../vitest/utils/mockDb';

type Upsert = Awaited<ReturnType<typeof dbMock.users.upsert>>;
const rows = (n: number) => Array.from({ length: n }, () => ({})) as never[];

function seed(user: object, doses = 0, exp = 0, reminders = 0) {
  dbMock.users.upsert.mockResolvedValueOnce(user as unknown as Upsert);
  dbMock.user_drug_doses.findMany.mockResolvedValueOnce(rows(doses));
  dbMock.user_experience.findMany.mockResolvedValueOnce(rows(exp));
  dbMock.user_reminders.findMany.mockResolvedValueOnce(rows(reminders));
}

beforeEach(() => {
  dbMock.webchat_bans.count.mockResolvedValue(0);
  dbMock.webchat_controls.count.mockResolvedValue(0);
  dbMock.discord_guilds.findMany.mockResolvedValue([]);
  dbMock.user_tickets.findMany.mockResolvedValue([]);
  dbMock.appeals.findMany.mockResolvedValue([]);
  dbMock.best_of.findMany.mockResolvedValue([]);
  dbMock.team_document_acceptances.count.mockResolvedValue(0);
  dbMock.werewolf_players.count.mockResolvedValue(0);
  dbMock.mediation_participants.count.mockResolvedValue(0);
  dbMock.mediation_statements.count.mockResolvedValue(0);
  dbMock.mediation_evidence.count.mockResolvedValue(0);
  dbMock.mediation_participants.findMany.mockResolvedValue([]);
  dbMock.$transaction.mockImplementation(async callback => {
    if (typeof callback !== 'function') throw new Error('Expected an interactive transaction');
    return callback(dbMock);
  });
});
describe('privacy get', () => {
  it('lists stored fields while hiding ids and bans', async () => {
    seed({
      id: 'u',
      discord_id: '1',
      discord_bot_ban: true,
      ticket_ban: true,
      email: 'a@b.c',
      username: '',
      timezone: null,
      roles: 'x',
      mindset_role: 'm',
      mindset_role_expires_at: new Date(0),
    }, 1, 2, 3);
    const out = await privacy('get', '1');
    expect(out).toContain('**email**: a@b.c');
    expect(out).not.toContain('discord_bot_ban');
    expect(out).not.toContain('**id**');
    expect(out).not.toContain('**username**');
    expect(out).toContain('Roles are only stored');
    expect(out).toContain('Mindset role is only stored');
    expect(out).toContain('You have 1 Idose records');
    expect(out).toContain('You have 2 experience records');
    // Points at commands that exist: /levels and /remind_me get
    expect(out).toContain('Use /levels to see your levels!');
    expect(out).toContain('You have 3 reminders');
    expect(out).toContain('Use /remind_me get to see specifics!');
    expect(dbMock.users.update).not.toHaveBeenCalled();
  });

  it('serializes structured values instead of printing [object Object]', async () => {
    seed({ id: 'u', discord_id: '1', preferences: { theme: 'dark' } });
    expect(await privacy('get', '1')).toContain('**preferences**: {"theme":"dark"}');
  });

  it('is empty for a user with nothing stored', async () => {
    seed({ id: 'u', discord_id: '1' });
    expect(await privacy('get', '1')).toBe('');
  });

  it('reports team mediation cases the person is part of, without pending requests', async () => {
    seed({ id: 'u', discord_id: '1' });
    dbMock.mediation_participants.count.mockResolvedValueOnce(1);
    dbMock.mediation_statements.count.mockResolvedValueOnce(2);
    const out = await privacy('get', '1');
    expect(dbMock.mediation_participants.count).toHaveBeenCalledWith({
      where: { discord_id: '1', status: { not: 'PENDING' } },
    });
    expect(out).toContain('You are part of 1 team mediation case(s), with 2 statement version(s)');
  });

  it('reports stored ticket and appeal records', async () => {
    seed({ id: 'u', discord_id: '1' });
    dbMock.user_tickets.findMany.mockResolvedValueOnce([{ thread_id: 't', meta_thread_id: null }] as never);
    dbMock.appeals.findMany.mockResolvedValueOnce([{ id: 'a' }] as never);
    dbMock.best_of.findMany.mockResolvedValueOnce([{ message_id: 'best-of' }] as never);
    const out = await privacy('get', '1');
    expect(out).toContain('1 support ticket lifecycle records and any remaining Discord threads');
    expect(out).toContain('1 moderation appeal records');
    expect(out).toContain('1 saved messages in the Best Of archive');
  });

  it('reports team document acceptances', async () => {
    seed({ id: 'u', discord_id: '1' });
    dbMock.team_document_acceptances.count.mockResolvedValueOnce(3);
    expect(await privacy('get', '1'))
      .toContain('You have 3 team document acceptance records from /team agreement and /team terms.');
    expect(dbMock.team_document_acceptances.deleteMany).not.toHaveBeenCalled();
  });
});

describe('first responder attribution', () => {
  it('is reported by /privacy get', async () => {
    seed({ id: 'u', discord_id: '1' });
    dbMock.user_tickets.count.mockResolvedValueOnce(4);
    expect(await privacy('get', '1')).toContain(
      'You were the first to reply in 4 TripSit sessions in the last 90 days. This is kept for first-responder stats and cleared after 90 days.',
    );
    expect(dbMock.user_tickets.count).toHaveBeenCalledWith({ where: { responded_by: 'u' } });
  });

  it('is cleared 90 days after the reply', async () => {
    dbMock.user_tickets.updateMany.mockResolvedValueOnce({ count: 2 });
    expect(await pruneFirstResponders(new Date('2026-12-21T00:00:00Z'))).toBe(2);
    expect(dbMock.user_tickets.updateMany).toHaveBeenCalledWith({
      where: {
        responded_by: { not: null },
        OR: [{ responded_at: null }, { responded_at: { lt: new Date('2026-09-22T00:00:00Z') } }],
      },
      data: { responded_by: null },
    });
  });
});

describe('privacy delete', () => {
  it('deletes the user row and related records', async () => {
    seed({
      id: 'u', discord_id: '1', email: 'a@b.c', roles: 'r',
    }, 1, 1, 1);
    const out = await privacy('delete', '1');
    expect(dbMock.users.delete).toHaveBeenCalledWith({ where: { id: 'u' } });
    expect(dbMock.user_drug_doses.deleteMany).toHaveBeenCalledWith({ where: { user_id: 'u' } });
    expect(dbMock.user_experience.deleteMany).toHaveBeenCalledWith({ where: { user_id: 'u' } });
    expect(dbMock.user_reminders.deleteMany).toHaveBeenCalledWith({ where: { user_id: 'u' } });
    expect(dbMock.watch_request.deleteMany).toHaveBeenCalledWith({
      where: { OR: [{ usersId: 'u' }, { caller_id: '1' }, { watched_user_id: '1' }] },
    });
    expect(dbMock.user_tickets.deleteMany).toHaveBeenCalledWith({ where: { user_id: 'u' } });
    expect(dbMock.appeals.deleteMany).toHaveBeenCalledWith({ where: { user_id: 'u' } });
    expect(out).toContain('I removed your TripBot profile data and feature data');
    expect(out).toContain('I deleted 1 Idose records');
    expect(out).toContain('I deleted 1 experience records');
    expect(out).toContain('I deleted 1 reminders');
    expect(out).toContain('aggregate totals');
    expect(out).toContain('moderation history');
    expect(out).not.toContain('a@b.c');
  });

  it('deletes quotes, scores, RPG data, linked accounts and moderation data', async () => {
    seed({
      id: 'u', discord_id: '1', lastfm_username: 'fm', irc_id: 'i', matrix_id: 'm', moodle_id: '7', password_hash: 'h',
    });
    const out = await privacy('delete', '1');
    expect(dbMock.users.delete).toHaveBeenCalledWith({ where: { id: 'u' } });
    [dbMock.wordle_scores, dbMock.connections_scores, dbMock.mini_scores, dbMock.personas]
      .forEach(table => expect(table.deleteMany).toHaveBeenCalledWith({ where: { user_id: 'u' } }));
    expect(dbMock.quotes.deleteMany).toHaveBeenCalledWith({
      where: { OR: [{ user_id: 'u' }, { created_by: 'u' }] },
    });
    expect(dbMock.rpg_inventory.deleteMany).toHaveBeenCalledWith({ where: { personas: { user_id: 'u' } } });
    expect(dbMock.best_of.deleteMany).toHaveBeenCalledWith({ where: { user_id: '1' } });
    expect(dbMock.claimed_bounties.deleteMany).toHaveBeenCalledWith({ where: { user_id: '1' } });
    expect(dbMock.members.deleteMany).toHaveBeenCalledWith({ where: { id: '1' } });
    expect(dbMock.user_actions.updateMany).toHaveBeenCalledWith({
      where: { created_by: 'u', NOT: { user_id: 'u' } },
      data: { created_by: null, internal_note: '', description: null },
    });
    expect(dbMock.user_actions.updateMany).toHaveBeenCalledWith({
      where: { OR: [{ repealed_by: 'u' }, { ban_evasion_related_user: 'u' }] },
      data: { repealed_by: null, ban_evasion_related_user: null },
    });
    expect(dbMock.drug_articles.updateMany).toHaveBeenCalledWith({
      where: { OR: [{ posted_by: 'u' }, { last_modified_by: 'u' }] },
      data: { posted_by: null, last_modified_by: null },
    });
    expect(dbMock.drug_variants.updateMany).toHaveBeenCalledWith({ where: { last_updated_by: 'u' }, data: { last_updated_by: null } });
    expect(dbMock.drugs.updateMany).toHaveBeenCalledWith({ where: { last_updated_by: 'u' }, data: { last_updated_by: null } });
    // Every action about the user goes, including a temporary ban that has not ended: no ban record is kept
    expect(dbMock.user_actions.deleteMany).toHaveBeenCalledWith({
      where: { OR: [{ user_id: 'u' }, { target_discord_id: '1' }] },
    });
    expect(dbMock.user_actions.findMany).not.toHaveBeenCalled();
    expect(dbMock.user_actions.updateMany).toHaveBeenCalledTimes(2);
    expect(dbMock.appeals.deleteMany).toHaveBeenCalledWith({ where: { user_id: 'u' } });
    expect(out).toContain('quotes, game scores');
    expect(out).toContain('stays in place until a moderator lifts it');
    expect(out).not.toContain('AI consent');
  });

  it('deletes ticket threads before database rows and clears the user’s ticket and appeal data', async () => {
    seed({ id: 'u', discord_id: '1', mod_thread_id: 'mod-thread' });
    dbMock.user_tickets.findMany.mockResolvedValueOnce([
      { thread_id: 'ticket', meta_thread_id: 'meta' },
    ] as never);
    dbMock.discord_guilds.findMany.mockResolvedValueOnce([
      { channel_mod_log: 'mod-log' }, { channel_mod_log: null },
    ] as never);
    dbMock.user_tickets.count.mockResolvedValueOnce(2);
    const deleteDiscordData = vi.fn().mockResolvedValue(undefined);
    const out = await privacy('delete', '1', deleteDiscordData);
    expect(deleteDiscordData).toHaveBeenCalledWith('1', ['mod-thread', 'ticket', 'meta'], [], ['mod-log'], [], []);
    // Each attribution is cleared separately, so other people's attribution on the same ticket is kept
    expect(dbMock.user_tickets.updateMany).toHaveBeenCalledWith({ where: { closed_by: 'u' }, data: { closed_by: null } });
    expect(dbMock.user_tickets.updateMany).toHaveBeenCalledWith({
      where: { reopened_by: 'u' }, data: { reopened_by: null },
    });
    expect(dbMock.user_tickets.updateMany).toHaveBeenCalledWith({
      where: { responded_by: 'u' }, data: { responded_by: null },
    });
    expect(dbMock.user_tickets.deleteMany).toHaveBeenCalledWith({ where: { user_id: 'u' } });
    expect(dbMock.appeals.deleteMany).toHaveBeenCalledWith({ where: { user_id: 'u' } });
    expect(out).toContain('support ticket records and Discord threads');
    expect(out).toContain('I removed your name from 2 TripSit sessions you were first to reply in.');
  });

  it('requires Discord cleanup and supplies saved archive message IDs', async () => {
    seed({ id: 'u', discord_id: '1', mod_thread_id: 'thread' });
    await expect(privacy('delete', '1')).rejects.toThrow('Discord thread cleanup is required');
    expect(dbMock.users.delete).not.toHaveBeenCalled();
    seed({ id: 'u', discord_id: '1' });
    dbMock.best_of.findMany.mockResolvedValueOnce([{ message_id: 'source' }] as never);
    dbMock.appeals.findMany.mockResolvedValueOnce([{ id: 'appeal' }] as never);
    const cleanup = vi.fn().mockResolvedValue(undefined);
    expect(await privacy('delete', '1', cleanup)).toContain('1 saved messages');
    expect(cleanup).toHaveBeenCalledWith('1', [], ['source'], [], [], []);
  });

  it('does not delete database records if Discord thread cleanup fails', async () => {
    seed({ id: 'u', discord_id: '1' });
    dbMock.user_tickets.findMany.mockResolvedValueOnce([{ thread_id: 'ticket', meta_thread_id: null }] as never);
    await expect(privacy('delete', '1', vi.fn().mockRejectedValue(new Error('missing permissions'))))
      .rejects.toThrow('missing permissions');
    expect(dbMock.$transaction).not.toHaveBeenCalled();
  });

  it('propagates a mid-delete failure from the transaction without writing through the root client', async () => {
    seed({ id: 'u', discord_id: '1' });
    const tx = {
      users: { delete: vi.fn() },
      user_drug_doses: { deleteMany: vi.fn() },
      user_experience: { deleteMany: vi.fn().mockRejectedValue(new Error('delete failed')) },
    };
    dbMock.$transaction.mockImplementationOnce(async callback => {
      if (typeof callback !== 'function') throw new Error('Expected an interactive transaction');
      return callback(tx as unknown as Prisma.TransactionClient);
    });

    await expect(privacy('delete', '1')).rejects.toThrow('delete failed');
    expect(tx.user_drug_doses.deleteMany).toHaveBeenCalled();
    expect(dbMock.user_drug_doses.deleteMany).not.toHaveBeenCalled();
    expect(dbMock.quotes.deleteMany).not.toHaveBeenCalled();
  });

  it('skips the Discord-ID tables for a user without a Discord ID', async () => {
    seed({ id: 'u', discord_id: null });
    await privacy('delete', 'x');
    expect(dbMock.best_of.deleteMany).not.toHaveBeenCalled();
    expect(dbMock.team_document_acceptances.count).not.toHaveBeenCalled();
    expect(dbMock.team_document_acceptances.deleteMany).not.toHaveBeenCalled();
  });

  it('deletes team document acceptances and reports how many', async () => {
    seed({ id: 'u', discord_id: '1' });
    dbMock.team_document_acceptances.count.mockResolvedValueOnce(2);
    const out = await privacy('delete', '1');
    expect(dbMock.team_document_acceptances.count).toHaveBeenCalledWith({ where: { discord_id: '1' } });
    expect(dbMock.team_document_acceptances.deleteMany).toHaveBeenCalledWith({ where: { discord_id: '1' } });
    expect(out).toContain('I deleted 2 team document acceptance records.');
  });

  it('reports a Werewolf seat on get and removes every werewolf record on delete', async () => {
    seed({ id: 'u', discord_id: '1' });
    dbMock.werewolf_players.count.mockResolvedValue(1);
    expect(await privacy('get', '1')).toContain('You are a player in 1 Werewolf lobby or game.');

    seed({ id: 'u', discord_id: '1' });
    const out = await privacy('delete', '1');
    expect(dbMock.werewolf_players.count).toHaveBeenCalledWith({ where: { discord_id: '1' } });
    expect(dbMock.werewolf_diary_entries.deleteMany).toHaveBeenCalledWith({ where: { discord_id: '1' } });
    expect(dbMock.werewolf_votes.deleteMany).toHaveBeenCalledWith({
      where: { OR: [{ voter_id: '1' }, { target_id: '1' }] },
    });
    expect(dbMock.werewolf_night_actions.deleteMany).toHaveBeenCalledWith({
      where: { OR: [{ actor_id: '1' }, { target_id: '1' }] },
    });
    expect(dbMock.werewolf_players.deleteMany).toHaveBeenCalledWith({ where: { discord_id: '1' } });
    expect(out).toContain('I removed you from 1 Werewolf lobby or game');
  });

  it('deletes team mediation data and the person\'s private mediation channels', async () => {
    seed({ id: 'u', discord_id: '1' });
    dbMock.mediation_participants.count.mockResolvedValueOnce(2);
    dbMock.mediation_statements.count.mockResolvedValueOnce(3);
    dbMock.mediation_evidence.count.mockResolvedValueOnce(1);
    dbMock.mediation_participants.findMany.mockResolvedValueOnce([{ channel_id: 'intake' }, { channel_id: null }] as never);
    const cleanup = vi.fn().mockResolvedValue(undefined);
    const out = await privacy('delete', '1', cleanup);
    expect(cleanup).toHaveBeenCalledWith('1', [], [], [], ['intake'], []);
    expect(dbMock.mediation_statements.deleteMany).toHaveBeenCalledWith({ where: { participant: { discord_id: '1' } } });
    expect(dbMock.mediation_participants.updateMany).toHaveBeenCalledWith({
      where: { discord_id: '1' },
      data: { discord_id: null, channel_id: null, message_id: null },
    });
    expect(out).toContain('I deleted your 4 team mediation statement version(s) and evidence item(s)');
    expect(out).toContain('removed your Discord ID from 2 case(s)');
  });

  it('requires Discord cleanup when only private mediation channels remain', async () => {
    seed({ id: 'u', discord_id: '1' });
    dbMock.mediation_participants.findMany.mockResolvedValueOnce([{ channel_id: 'intake' }] as never);
    await expect(privacy('delete', '1')).rejects.toThrow('Discord thread cleanup is required');
    expect(dbMock.$transaction).not.toHaveBeenCalled();
  });

  it('deletes recorded member and legacy guest intake announcements before removing ticket rows', async () => {
    seed({ id: 'u', discord_id: '1' });
    dbMock.user_tickets.findMany.mockResolvedValueOnce([
      {
        id: 'member-t', thread_id: null, meta_thread_id: null, first_message_id: 'msg-1', first_message_channel_id: 'meta-1',
      },
      {
        id: 'dup-t', thread_id: null, meta_thread_id: null, first_message_id: 'msg-1', first_message_channel_id: 'meta-1',
      },
      {
        id: 'guest-t', thread_id: null, meta_thread_id: null, first_message_id: 'msg-guest', first_message_channel_id: null,
      },
      {
        id: 'orphan-t', thread_id: null, meta_thread_id: null, first_message_id: 'msg-orphan', first_message_channel_id: null,
      },
      {
        id: 'no-meta-t', thread_id: null, meta_thread_id: null, first_message_id: 'msg-nometa', first_message_channel_id: null,
      },
    ] as never);
    dbMock.webchat_sessions.findUnique
      .mockResolvedValueOnce({ guild_id: 'g-guest' } as never)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ guild_id: 'g-nometa' } as never);
    dbMock.discord_guilds.upsert
      .mockResolvedValueOnce({ channel_tripsitmeta: 'meta-guest' } as never)
      .mockResolvedValueOnce({ channel_tripsitmeta: null } as never);
    const cleanup = vi.fn().mockResolvedValue(undefined);
    await privacy('delete', '1', cleanup);
    expect(cleanup).toHaveBeenCalledWith('1', [], [], [], [], [
      { channelId: 'meta-1', messageId: 'msg-1' },
      { channelId: 'meta-guest', messageId: 'msg-guest', guildId: 'g-guest' },
    ]);
  });

  it('requires Discord cleanup and aborts database deletion when only intake announcements remain', async () => {
    seed({ id: 'u', discord_id: '1' });
    dbMock.user_tickets.findMany.mockResolvedValueOnce([
      {
        id: 'member-t', thread_id: null, meta_thread_id: null, first_message_id: 'msg-1', first_message_channel_id: 'meta-1',
      },
    ] as never);
    await expect(privacy('delete', '1')).rejects.toThrow('Discord thread cleanup is required');
    expect(dbMock.$transaction).not.toHaveBeenCalled();

    seed({ id: 'u', discord_id: '1' });
    dbMock.user_tickets.findMany.mockResolvedValueOnce([
      {
        id: 'member-t', thread_id: null, meta_thread_id: null, first_message_id: 'msg-1', first_message_channel_id: 'meta-1',
      },
    ] as never);
    await expect(privacy('delete', '1', vi.fn().mockRejectedValue(new Error('missing permissions'))))
      .rejects.toThrow('missing permissions');
    expect(dbMock.$transaction).not.toHaveBeenCalled();
  });

  it('omits record summaries when there were none', async () => {
    seed({ id: 'u', discord_id: '1' });
    expect(await privacy('delete', '1')).not.toContain('I deleted 0');
  });
});

describe('purgeInactiveUsers', () => {
  const now = new Date('2026-11-12T00:00:00Z');

  it('looks for unbanned users unseen for six months, skipping already-scrubbed ones', async () => {
    dbMock.users.findMany.mockResolvedValueOnce([]);
    expect(await purgeInactiveUsers(now)).toBe(0);
    const { where } = dbMock.users.findMany.mock.calls[0][0] as { where: Record<string, unknown> };
    expect(where.last_seen_at).toEqual({ lt: new Date('2026-05-12T00:00:00Z'), gt: SCRUBBED_LAST_SEEN });
    expect(where.user_actions_user_actions_user_idTousers).toEqual({ none: { type: 'FULL_BAN', repealed_at: null } });
    expect(dbMock.user_actions.deleteMany).not.toHaveBeenCalled();
  });

  it('deletes each inactive user and their linked moderation data', async () => {
    dbMock.users.findMany.mockResolvedValueOnce([
      { id: 'u1', discord_id: 'd1' }, { id: 'u2', discord_id: null },
    ] as never);
    seed({ id: 'u1', discord_id: 'd1', email: 'a@b.c' });
    expect(await purgeInactiveUsers(now)).toBe(1);
    expect(dbMock.users.delete).toHaveBeenCalledWith({ where: { id: 'u1' } });
    expect(dbMock.user_actions.deleteMany).toHaveBeenCalled();
  });

  it('keeps going when one user fails', async () => {
    dbMock.users.findMany.mockResolvedValueOnce([
      { id: 'u1', discord_id: 'd1' }, { id: 'u2', discord_id: 'd2' },
    ] as never);
    dbMock.users.upsert.mockRejectedValueOnce(new Error('boom'));
    seed({ id: 'u2', discord_id: 'd2' });
    vi.spyOn(global.log, 'error').mockReturnValue(undefined as never);
    expect(await purgeInactiveUsers()).toBe(1);
    expect(global.log.error).toHaveBeenCalledWith('g.privacy', 'Retention purge failed for one account');
  });
});

describe('pruneModerationActions', () => {
  it('deletes actions older than two years, keeping permanent bans and the actions of banned users', async () => {
    dbMock.user_actions.deleteMany.mockResolvedValueOnce({ count: 4 });
    expect(await pruneModerationActions(new Date('2026-11-12T00:00:00Z'))).toBe(4);
    expect(dbMock.user_actions.deleteMany).toHaveBeenCalledWith({
      where: {
        created_at: { lt: new Date('2024-11-12T00:00:00Z') },
        type: { notIn: ['FULL_BAN', 'BAN_EVASION'] },
        users_user_actions_user_idTousers: {
          is: { user_actions_user_actions_user_idTousers: { none: { type: 'FULL_BAN', repealed_at: null } } },
        },
      },
    });
  });
});

describe('pruneModThreads', () => {
  const now = new Date('2026-11-27T00:00:00Z');
  const cutoff = new Date('2026-08-29T00:00:00Z');

  it('only considers users with no action in force and no recent action', async () => {
    dbMock.users.findMany.mockResolvedValueOnce([]);
    expect(await pruneModThreads(vi.fn(), now)).toBe(0);
    expect(dbMock.users.findMany).toHaveBeenCalledWith({
      where: {
        mod_thread_id: { not: null },
        user_actions_user_actions_user_idTousers: {
          none: {
            OR: [
              { created_at: { gte: cutoff } },
              {
                type: { in: ['FULL_BAN', 'TICKET_BAN', 'DISCORD_BOT_BAN', 'HELPER_BAN', 'CONTRIBUTOR_BAN', 'TIMEOUT'] },
                repealed_at: null,
                OR: [{ expires_at: null }, { expires_at: { gt: now } }],
              },
            ],
          },
        },
      },
      select: { id: true, mod_thread_id: true },
    });
  });

  it('clears the thread reference only for threads that are gone', async () => {
    dbMock.users.findMany.mockResolvedValueOnce([
      { id: 'u1', mod_thread_id: 't1' }, { id: 'u2', mod_thread_id: 't2' }, { id: 'u3', mod_thread_id: 't3' },
      { id: 'u4', mod_thread_id: null },
    ] as never);
    const deleteStale = vi.fn(async (id: string) => {
      if (id === 't3') throw new Error('Missing Permissions');
      return id === 't1';
    });
    expect(await pruneModThreads(deleteStale, now)).toBe(1);
    expect(deleteStale).toHaveBeenCalledWith('t1', cutoff);
    expect(dbMock.users.update).toHaveBeenCalledTimes(1);
    expect(dbMock.users.update).toHaveBeenCalledWith({ where: { id: 'u1' }, data: { mod_thread_id: null } });
  });
});

describe('reconcileLiftedBans', () => {
  const now = new Date('2026-11-25T00:00:00Z');
  const ban = (id: string, over: object = {}) => ({
    id,
    guild_id: 'g1',
    user_id: `u-${id}`,
    target_discord_id: `d-${id}`,
    users_user_actions_user_idTousers: { discord_id: `d-${id}` },
    ...over,
  });

  it('repeals bans Discord no longer enforces and keeps the ones still in force', async () => {
    dbMock.user_actions.findMany.mockResolvedValueOnce([
      ban('active'),
      ban('lifted'),
      // An older record without a target ID falls back to the linked profile's Discord ID
      ban('legacy', { target_discord_id: null, users_user_actions_user_idTousers: { discord_id: 'd-legacy' } }),
    ] as never);
    const fetchBans = vi.fn(async () => new Set(['d-active']));

    expect(await reconcileLiftedBans(fetchBans, now)).toBe(2);
    expect(fetchBans).toHaveBeenCalledWith('g1');
    expect(dbMock.user_actions.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { type: 'FULL_BAN', repealed_at: null },
    }));
    expect(dbMock.user_actions.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['lifted', 'legacy'] }, repealed_at: null },
      data: { repealed_at: now },
    });
    expect(dbMock.user_actions.deleteMany).not.toHaveBeenCalled();
  });

  it('deletes timer-only records whose ban was already lifted', async () => {
    dbMock.user_actions.findMany.mockResolvedValueOnce([
      ban('timer', { user_id: null, users_user_actions_user_idTousers: null }),
      ban('pending', { user_id: null, users_user_actions_user_idTousers: null }),
    ] as never);

    expect(await reconcileLiftedBans(async () => new Set(['d-pending']), now)).toBe(1);
    expect(dbMock.user_actions.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ['timer'] }, user_id: null, repealed_at: null },
    });
    expect(dbMock.user_actions.updateMany).not.toHaveBeenCalled();
  });

  it('leaves a guild untouched when its ban list cannot be read', async () => {
    dbMock.user_actions.findMany.mockResolvedValueOnce([
      ban('unknown', { guild_id: 'g-unreadable' }),
      ban('lifted', { guild_id: 'g2' }),
    ] as never);
    const fetchBans = vi.fn(async (guildId: string) => (guildId === 'g2' ? new Set<string>() : null));

    expect(await reconcileLiftedBans(fetchBans)).toBe(1);
    expect(fetchBans).toHaveBeenCalledTimes(2);
    expect(dbMock.user_actions.updateMany).toHaveBeenCalledTimes(1);
    expect(dbMock.user_actions.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: { in: ['lifted'] }, repealed_at: null },
    }));
  });

  it('skips records with no Discord ID to check', async () => {
    dbMock.user_actions.findMany.mockResolvedValueOnce([
      ban('anonymous', { target_discord_id: null, users_user_actions_user_idTousers: null }),
    ] as never);

    expect(await reconcileLiftedBans(async () => new Set<string>(), now)).toBe(0);
    expect(dbMock.user_actions.updateMany).not.toHaveBeenCalled();
    expect(dbMock.user_actions.deleteMany).not.toHaveBeenCalled();
  });
});

it('reports webchat moderator attribution without exposing visitor network keys', async () => {
  seed({ id: 'mod-user', discord_id: 'mod' });
  dbMock.webchat_bans.count.mockResolvedValue(2); dbMock.webchat_controls.count.mockResolvedValue(1);
  expect(await privacy('get', 'mod')).toContain('2 active webchat network bans and 1 webchat pause settings');
  expect(dbMock.webchat_bans.count).toHaveBeenCalledWith({ where: { created_by: 'mod' } });
  expect(dbMock.webchat_controls.count).toHaveBeenCalledWith({ where: { updated_by: 'mod' } });
});
it('anonymizes webchat moderator attribution while preserving bans and pause settings', async () => {
  seed({ id: 'mod-user', discord_id: 'mod' });
  await privacy('delete', 'mod');
  expect(dbMock.webchat_bans.updateMany).toHaveBeenCalledWith({ where: { created_by: 'mod' }, data: { created_by: null } });
  expect(dbMock.webchat_controls.updateMany).toHaveBeenCalledWith({ where: { updated_by: 'mod' }, data: { updated_by: null } });
  expect(dbMock.webchat_bans.deleteMany).not.toHaveBeenCalled();
});
