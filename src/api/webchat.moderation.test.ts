import { createHmac } from 'node:crypto';
import {
  networkKey, guestAccess, bindGuestNetwork, banGuestNetwork, banGuestSession, setWebchatMode, webchatMode, webchatControl,
  alertModerators, describePause,
} from './v2/webchat/webchat.moderation';
import { GuestSession } from './v2/webchat/webchat.service';
import { dbMock } from '../vitest/utils/mockDb';

const secret = 'a'.repeat(64);
const session = { id: 'session', network_key: 'original', guild_id: 'guild' } as GuestSession;
beforeEach(() => {
  vi.stubGlobal('env', { ...env, DISCORD_GUILD_ID: 'guild' });
  vi.stubEnv('WEBCHAT_ABUSE_SECRET', secret);
  dbMock.webchat_bans.findFirst.mockResolvedValue(null);
  dbMock.webchat_controls.findUnique.mockResolvedValue(null);
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

it('uses a guild-scoped keyed IPv4 network hash, with canonical mapped IPv6 equivalence', () => {
  const expected = createHmac('sha256', secret).update('guild:192.0.2.3/32').digest('hex');
  expect(networkKey('192.0.2.3')).toBe(expected);
  expect(networkKey('::ffff:192.0.2.3')).toBe(expected);
  expect(networkKey('::ffff:c000:203')).toBe(expected);
  expect(networkKey('192.0.2.4')).not.toBe(expected);
  vi.stubGlobal('env', { ...env, DISCORD_GUILD_ID: 'other' });
  expect(networkKey('192.0.2.3')).not.toBe(expected);
});
it.each([
  ['2001:db8:1234:5678::1', '2001:0db8:1234:5678:ffff:ffff:ffff:ffff'],
  ['::1', '0:0:0:0:0:0:0:2'],
  ['2001:db8::', '2001:db8:0:0:abcd:0:0:1'],
])('groups IPv6 interface addresses within one /64: %s', (a, b) => {
  expect(networkKey(a)).toBe(networkKey(b));
  expect(networkKey(a)).toMatch(/^[a-f0-9]{64}$/);
});
it('separates IPv6 prefixes and keys', () => {
  const key = networkKey('2001:db8:0:1::1');
  expect(networkKey('2001:db8:0:2::1')).not.toBe(key);
  vi.stubEnv('WEBCHAT_ABUSE_SECRET', 'b'.repeat(64));
  expect(networkKey('2001:db8:0:1::1')).not.toBe(key);
});
it.each([undefined, '', 'hostname', '192.0.2.3:123', 'fe80::1%eth0', '2001::db8::1'])('fails closed for invalid network input: %s', ip => {
  expect(() => networkKey(ip)).toThrow('Webchat protection is not configured');
});
it.each(['', 'short', 'g'.repeat(64)])('fails closed without a valid persistent secret', value => {
  vi.stubEnv('WEBCHAT_ABUSE_SECRET', value);
  expect(() => networkKey('192.0.2.3')).toThrow('Webchat protection is not configured');
});
it('enforces bans on either the current network or the original session network', async () => {
  dbMock.webchat_bans.findFirst.mockResolvedValue({ id: 'ban' } as never);
  expect(await guestAccess('current', session)).toMatchObject({ status: 'BLOCKED' });
  expect(dbMock.webchat_bans.findFirst).toHaveBeenCalledWith({ where: { guild_id: 'guild', network_key: { in: ['current', 'original'] } } });
  await guestAccess('current', null);
  expect(dbMock.webchat_bans.findFirst).toHaveBeenLastCalledWith({ where: { guild_id: 'guild', network_key: { in: ['current'] } } });
});
it.each([
  ['OPEN', true, null], ['NEW_REQUESTS_PAUSED', true, 'PAUSED'],
  ['NEW_REQUESTS_PAUSED', false, null], ['ALL_PAUSED', false, 'PAUSED'], ['ALL_PAUSED', true, 'PAUSED'],
])('enforces %s with creating=%s', async (mode, creating, expected) => {
  dbMock.webchat_controls.findUnique.mockResolvedValue({ mode } as never);
  const access = await guestAccess('current', session, creating);
  expect(access?.status ?? null).toBe(expected);
});
it('defaults to open and persists controls with moderator attribution', async () => {
  expect(await webchatMode()).toBe('OPEN');
  await setWebchatMode('ALL_PAUSED', 'mod');
  expect(dbMock.webchat_controls.upsert).toHaveBeenCalledWith({
    where: { guild_id: 'guild' },
    create: {
      guild_id: 'guild', mode: 'ALL_PAUSED', paused_until: null, updated_by: 'mod',
    },
    update: { mode: 'ALL_PAUSED', paused_until: null, updated_by: 'mod' },
  });
});
describe('a timed pause', () => {
  const hour = 60 * 60 * 1000;
  it('records when it ends, and resuming clears it', async () => {
    const until = new Date(Date.now() + hour);
    await setWebchatMode('NEW_REQUESTS_PAUSED', 'tripsitter', until);
    expect(dbMock.webchat_controls.upsert).toHaveBeenLastCalledWith(expect.objectContaining({
      update: { mode: 'NEW_REQUESTS_PAUSED', paused_until: until, updated_by: 'tripsitter' },
    }));
    await setWebchatMode('OPEN', 'mod', until);
    expect(dbMock.webchat_controls.upsert).toHaveBeenLastCalledWith(expect.objectContaining({
      update: { mode: 'OPEN', paused_until: null, updated_by: 'mod' },
    }));
  });
  it('is in force until its time, then webchat is open again by itself', async () => {
    const until = new Date(Date.now() + hour);
    dbMock.webchat_controls.findUnique.mockResolvedValue({ mode: 'ALL_PAUSED', paused_until: until } as never);
    expect(await webchatControl()).toEqual({ mode: 'ALL_PAUSED', until });
    expect((await guestAccess('current', session))?.status).toBe('PAUSED');
    dbMock.webchat_controls.findUnique.mockResolvedValue({ mode: 'ALL_PAUSED', paused_until: new Date(Date.now() - 1) } as never);
    expect(await webchatControl()).toEqual({ mode: 'OPEN', until: null });
    expect(await guestAccess('current', session, true)).toBeNull();
  });
  it('says what stopped and when it ends', () => {
    const until = new Date('2026-12-11T13:00:00Z');
    const at = until.getTime() / 1000;
    expect(describePause('NEW_REQUESTS_PAUSED', until, '1 hour'))
      .toBe(`paused new webchat requests (open conversations continue) for 1 hour, until <t:${at}:t> (<t:${at}:R>)`);
    expect(describePause('ALL_PAUSED', null)).toBe('paused all of webchat, including open conversations until someone resumes it');
  });
});
describe('alerting moderators', () => {
  const alert = 'Guest banned';
  const send = vi.fn();
  const fetchChannel = vi.fn();
  const room = (guildId = 'guild') => ({
    isDMBased: () => false, isSendable: () => true, guildId, send,
  });
  beforeEach(() => {
    send.mockReset(); fetchChannel.mockReset();
    fetchChannel.mockImplementation(async (id: string) => room(id === 'elsewhere' ? 'other' : 'guild'));
    vi.stubGlobal('discordClient', { channels: { fetch: fetchChannel } });
    dbMock.discord_guilds.upsert.mockResolvedValue({ channel_moderators: 'mods', channel_mod_log: 'modlog', role_moderator: 'moderator' } as never);
  });
  it('pings moderators in their room and records it in the mod log', async () => {
    await alertModerators('guild', alert);
    expect(fetchChannel).toHaveBeenCalledWith('mods');
    expect(fetchChannel).toHaveBeenCalledWith('modlog');
    expect(send).toHaveBeenCalledWith({ content: `<@&moderator> ${alert}`, allowedMentions: { parse: [], roles: ['moderator'] } });
    expect(send).toHaveBeenCalledWith({ content: alert, allowedMentions: { parse: [], roles: [] } });
  });
  it('skips rooms that are not set up or not in this server', async () => {
    dbMock.discord_guilds.upsert.mockResolvedValue({ channel_moderators: 'elsewhere', channel_mod_log: null, role_moderator: null } as never);
    await alertModerators('guild', alert);
    expect(fetchChannel).toHaveBeenCalledTimes(1);
    expect(send).not.toHaveBeenCalled();
  });
  it('never fails the action it reports', async () => {
    fetchChannel.mockRejectedValue(new Error('Missing Access'));
    await expect(alertModerators('guild', alert)).resolves.toBeUndefined();
  });
});
it('binds legacy sessions once without overwriting a concurrent binding', async () => {
  expect(await bindGuestNetwork(session, 'new')).toBe(session);
  expect(dbMock.webchat_sessions.updateMany).not.toHaveBeenCalled();
  dbMock.webchat_sessions.findUniqueOrThrow.mockResolvedValue(session);
  expect(await bindGuestNetwork({ ...session, network_key: null }, 'new')).toBe(session);
  expect(dbMock.webchat_sessions.updateMany).toHaveBeenCalledWith({ where: { id: 'session', network_key: null }, data: { network_key: 'new' } });
});
it('creates an idempotent ban from a scoped support or staff thread without retaining intake or raw IP', async () => {
  dbMock.webchat_sessions.findFirst.mockResolvedValue(session);
  dbMock.webchat_bans.upsert.mockResolvedValue({ id: 'ban' } as never);
  expect(await banGuestNetwork('thread', 'mod')).toEqual({ ban: { id: 'ban' }, session });
  expect(dbMock.webchat_sessions.findFirst).toHaveBeenCalledWith({
    where: {
      guild_id: 'guild', ticket: { OR: [{ thread_id: 'thread' }, { meta_thread_id: 'thread' }] },
    },
  });
  expect(dbMock.webchat_bans.upsert).toHaveBeenCalledWith({
    where: { guild_id_network_key: { guild_id: 'guild', network_key: 'original' } },
    create: {
      guild_id: 'guild', network_key: 'original', created_by: 'mod', reason: null,
    },
    update: {},
  });
});
it('keeps the reason given for a ban, trimmed', async () => {
  dbMock.webchat_bans.upsert.mockResolvedValue({ id: 'ban' } as never);
  await banGuestSession(session as never, 'tripsitter', '  Spamming the form  ');
  expect(dbMock.webchat_bans.upsert).toHaveBeenCalledWith(expect.objectContaining({
    create: {
      guild_id: 'guild', network_key: 'original', created_by: 'tripsitter', reason: 'Spamming the form',
    },
    // A network that's already banned keeps its first reason.
    update: {},
  }));
});
it.each([null, { ...session, network_key: null }])('does not invent a network ban for a missing or legacy target', async value => {
  dbMock.webchat_sessions.findFirst.mockResolvedValue(value);
  await expect(banGuestNetwork('thread', 'mod')).rejects.toMatchObject({ status: 409 });
  expect(dbMock.webchat_bans.upsert).not.toHaveBeenCalled();
});
