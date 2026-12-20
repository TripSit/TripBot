import express from 'express';
import supertest from 'supertest';
import users from './v2/users/users.routes';
import { getDiscordIdFromFederatedIdentity } from '../global/utils/keycloak';
import { env } from '../global/utils/env.config';

vi.mock('../global/utils/keycloak', () => ({ getDiscordIdFromFederatedIdentity: vi.fn() }));

const app = express();
app.use('/users', users);
const endpoint = '/users/team';
const authorization = 'Authorization';
const bearer = 'Bearer token';
const memberFetch = vi.fn();
const hasRole = vi.fn();
const guildFetch = vi.fn();

beforeEach(() => {
  vi.stubEnv('DISCORD_GUILD_ID', '123456789012345678');
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({ sub: 'user' }) }));
  vi.mocked(getDiscordIdFromFederatedIdentity).mockResolvedValue('member');
  hasRole.mockReturnValue(true);
  memberFetch.mockResolvedValue({ roles: { cache: { has: hasRole } } });
  guildFetch.mockResolvedValue({ members: { fetch: memberFetch } });
  vi.stubGlobal('discordClient', { guilds: { fetch: guildFetch } });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('requires a valid bearer token before fetching Discord membership', async () => {
  await supertest(app).get(endpoint).expect(401);
  vi.mocked(fetch).mockResolvedValueOnce({ ok: false, status: 401 } as Response);
  await supertest(app).get(endpoint).set(authorization, bearer).expect(401);
  expect(memberFetch).not.toHaveBeenCalled();
});

it.each([true, false])('uses the configured TeamTripSit role with fresh membership: %s', async allowed => {
  hasRole.mockReturnValue(allowed);
  const result = await supertest(app).get(endpoint).set(authorization, bearer).expect(200);
  expect(result.body).toEqual({ isTeamMember: allowed });
  expect(memberFetch).toHaveBeenCalledWith({ user: 'member', force: true });
  expect(hasRole).toHaveBeenCalledWith(env.ROLE_TEAMTRIPSIT);
  expect(guildFetch).toHaveBeenCalledWith(process.env.DISCORD_GUILD_ID);
  expect(result.headers['cache-control']).toBe('private, no-store');
});

it('ignores client-supplied identity and roles', async () => {
  hasRole.mockReturnValue(false);
  const result = await supertest(app).get(`${endpoint}?discord_id=admin&isTeamMember=true`)
    .set(authorization, bearer).expect(200);
  expect(result.body).toEqual({ isTeamMember: false });
  expect(memberFetch).toHaveBeenCalledWith({ user: 'member', force: true });
});

it('returns false for an unlinked account without contacting Discord', async () => {
  vi.mocked(getDiscordIdFromFederatedIdentity).mockResolvedValueOnce(null);
  const result = await supertest(app).get(endpoint).set(authorization, bearer).expect(200);
  expect(result.body).toEqual({ isTeamMember: false });
  expect(memberFetch).not.toHaveBeenCalled();
});

it('returns false for a user who is not in the guild', async () => {
  memberFetch.mockRejectedValueOnce({ code: 10007 });
  const result = await supertest(app).get(endpoint).set(authorization, bearer).expect(200);
  expect(result.body).toEqual({ isTeamMember: false });
});

it('fails closed and hides internal errors when Discord is unavailable', async () => {
  memberFetch.mockRejectedValueOnce(new Error('private details'));
  const result = await supertest(app).get(endpoint).set(authorization, bearer).expect(503);
  expect(result.body).toEqual({ error: 'Unable to verify TeamTripSit membership' });
});

it('observes a removed role on the next request', async () => {
  await supertest(app).get(endpoint).set(authorization, bearer).expect(200);
  hasRole.mockReturnValue(false);
  const result = await supertest(app).get(endpoint).set(authorization, bearer).expect(200);
  expect(result.body).toEqual({ isTeamMember: false });
  expect(memberFetch).toHaveBeenCalledTimes(2);
});
