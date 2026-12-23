import express from 'express';
import supertest from 'supertest';
import moderation from './v2/moderation/moderation.routes';
import { getDiscordIdFromFederatedIdentity } from '../global/utils/keycloak';
import { dbMock } from '../vitest/utils/mockDb';

vi.mock('../global/utils/keycloak', () => ({ getDiscordIdFromFederatedIdentity: vi.fn() }));

const app = express();
app.use('/moderation', moderation);
const e = env as unknown as Record<string, string>;
const roles = new Set<string>();
const memberFetch = vi.fn();
const row = {
  id: 'action',
  type: 'WARNING',
  target_discord_id: '123',
  description: 'Please stop',
  internal_note: 'Second time',
  created_at: new Date('2026-01-01'),
  expires_at: null,
  repealed_at: null,
  users_user_actions_user_idTousers: { discord_id: '123', username: 'member' },
  users_user_actions_created_byTousers: { discord_id: '456', username: 'moderator' },
  users_user_actions_repealed_byTousers: null,
};
const get = (query = '') => supertest(app).get(`/moderation/actions${query}`).set('Authorization', 'Bearer token');

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({ sub: 'keycloak-user' }) }));
  vi.mocked(getDiscordIdFromFederatedIdentity).mockResolvedValue('456');
  roles.clear();
  roles.add(e.ROLE_MODERATOR);
  memberFetch.mockResolvedValue({ id: '456', roles: { cache: { has: (id: string) => roles.has(id) } } });
  vi.stubGlobal('discordClient', {
    guilds: { fetch: vi.fn().mockResolvedValue({ id: 'guild', members: { fetch: memberFetch } }) },
  });
  dbMock.user_actions.findMany.mockResolvedValue([row] as never);
});
afterEach(() => vi.unstubAllGlobals());

it('reads nothing without a token or the live Moderator role', async () => {
  await supertest(app).get('/moderation/actions').expect(401);
  roles.clear();
  roles.add(e.ROLE_TEAMTRIPSIT);
  const denied = await get().expect(403);
  expect(denied.body).toEqual({ error: 'The Moderator role is required to read moderation records' });
  memberFetch.mockRejectedValueOnce({ code: 10007 });
  await get().expect(403);
  memberFetch.mockRejectedValueOnce(new Error('Discord unavailable'));
  await get().expect(503);
  expect(dbMock.user_actions.findMany).not.toHaveBeenCalled();
});

it('returns the guild log, newest first, with only the selected identity fields', async () => {
  const result = await get().expect(200);
  expect(result.headers['cache-control']).toBe('private, no-store');
  expect(memberFetch).toHaveBeenCalledWith({ user: '456', force: true });
  expect(result.body).toEqual({
    actions: [{
      id: 'action',
      type: 'WARNING',
      description: 'Please stop',
      internal_note: 'Second time',
      created_at: '2026-01-01T00:00:00.000Z',
      expires_at: null,
      repealed_at: null,
      member: { discord_id: '123', username: 'member' },
      created_by: { discord_id: '456', username: 'moderator' },
      repealed_by: null,
    }],
    hasMore: false,
  });
  const query = dbMock.user_actions.findMany.mock.calls[0][0];
  expect(query).toMatchObject({
    where: { guild_id: 'guild', type: undefined }, orderBy: [{ created_at: 'desc' }, { id: 'desc' }], skip: 0, take: 26,
  });
  expect(query?.select?.users_user_actions_user_idTousers).toEqual({ select: { discord_id: true, username: true } });
});

it('filters by type, pages, and keeps the Discord ID of a deleted user record', async () => {
  dbMock.user_actions.findMany.mockResolvedValue(Array.from({ length: 26 }, () => ({
    ...row, users_user_actions_user_idTousers: null,
  })) as never);
  const result = await get('?type=FULL_BAN&page=2').expect(200);
  expect(result.body.actions).toHaveLength(25);
  expect(result.body.hasMore).toBe(true);
  expect(result.body.actions[0].member).toEqual({ discord_id: '123', username: null });
  expect(dbMock.user_actions.findMany).toHaveBeenCalledWith(expect.objectContaining({
    where: { guild_id: 'guild', type: 'FULL_BAN' }, skip: 50,
  }));
});

it.each(['?type=OTHER', '?type=toString', '?type=NOTE&type=KICK', '?page=-1', '?page=x'])('rejects %s', async query => {
  await get(query).expect(400);
  expect(dbMock.user_actions.findMany).not.toHaveBeenCalled();
});

it('passes a database failure to the error handler', async () => {
  dbMock.user_actions.findMany.mockRejectedValue(new Error('database down'));
  const result = await get();
  expect(result.status).toBe(500);
});
