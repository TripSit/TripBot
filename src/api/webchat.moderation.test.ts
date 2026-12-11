import { createHmac } from 'node:crypto';
import {
  networkKey, guestAccess, bindGuestNetwork, banGuestNetwork, banGuestSession, setWebchatMode, webchatMode,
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
    create: { guild_id: 'guild', mode: 'ALL_PAUSED', updated_by: 'mod' },
    update: { mode: 'ALL_PAUSED', updated_by: 'mod' },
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
