import express from 'express';
import supertest from 'supertest';
import team from './v2/team/team.routes';
import { getDiscordIdFromFederatedIdentity } from '../global/utils/keycloak';
import { testPassHolder } from './v2/webchat/webchat.testPass';

type LimiterOptions = { limit: number; windowMs: number; keyGenerator: (req: unknown) => string };
const limiter = vi.hoisted(() => ({ options: undefined as LimiterOptions | undefined }));

vi.mock('../global/utils/keycloak', () => ({ getDiscordIdFromFederatedIdentity: vi.fn() }));
// Capture the limiter's settings instead of sending 121 real requests through it.
vi.mock('express-rate-limit', () => ({
  default: (options: LimiterOptions) => {
    limiter.options = options;
    return (_req: unknown, _res: unknown, next: () => void) => next();
  },
}));

const authorization = 'Authorization';
const bearerToken = 'Bearer token';
const session = '/team/session';
const webchatTest = '/team/webchat-test';
const displayName = 'Team Member';
const e = env as unknown as Record<string, string>;
const app = express();
app.use('/team', team);
const memberFetch = vi.fn();
const roles = new Set<string>();
const guild = { id: 'guild', members: { fetch: memberFetch } };
let identity = 0;

beforeEach(() => {
  identity += 1;
  roles.clear();
  roles.add(e.ROLE_TEAMTRIPSIT);
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({ sub: 'keycloak-user' }) }));
  vi.mocked(getDiscordIdFromFederatedIdentity).mockResolvedValue(`member-${identity}`);
  memberFetch.mockResolvedValue({
    id: `member-${identity}`,
    displayName,
    roles: { cache: { has: (id: string) => roles.has(id) } },
  });
  vi.stubGlobal('discordClient', { guilds: { fetch: vi.fn().mockResolvedValue(guild) } });
});
afterEach(() => vi.unstubAllGlobals());

it('requires a validated Keycloak token', async () => {
  await supertest(app).get(session).expect(401);
  vi.mocked(fetch).mockResolvedValueOnce({ ok: false, status: 401 } as Response);
  const result = await supertest(app).get(session).set(authorization, 'Bearer invalid').expect(401);
  expect(result.body).toEqual({ error: 'Invalid or expired token' });
  expect(memberFetch).not.toHaveBeenCalled();
});

it('fetches fresh membership and returns a minimal team session', async () => {
  const result = await supertest(app).get(session).set(authorization, bearerToken).expect(200);
  expect(memberFetch).toHaveBeenCalledWith({ user: `member-${identity}`, force: true });
  expect(result.body).toEqual({ isTeamMember: true, isModerator: false, displayName });
  expect(result.headers['cache-control']).toBe('private, no-store');
});

it('reports the Moderator role for the portal\'s moderator section', async () => {
  roles.add(e.ROLE_MODERATOR);
  const result = await supertest(app).get(session).set(authorization, bearerToken).expect(200);
  expect(result.body).toEqual({ isTeamMember: true, isModerator: true, displayName });
});

it('denies a member without the Team TripSit role, even with other team roles', async () => {
  roles.clear();
  roles.add(e.ROLE_TRIPSITTER);
  const result = await supertest(app).get(session).set(authorization, bearerToken).expect(403);
  expect(result.body).toEqual({ error: 'The Team TripSit role is required' });
});

it('denies a user with no linked Discord account', async () => {
  vi.mocked(getDiscordIdFromFederatedIdentity).mockResolvedValueOnce(null);
  const result = await supertest(app).get(session).set(authorization, bearerToken).expect(403);
  expect(result.body).toEqual({ error: 'A linked Discord account is required' });
  expect(memberFetch).not.toHaveBeenCalled();
});

it('denies someone who is not in the guild', async () => {
  memberFetch.mockRejectedValueOnce(Object.assign(new Error('Unknown Member'), { code: 10007 }));
  const result = await supertest(app).get(session).set(authorization, bearerToken).expect(403);
  expect(result.body).toEqual({ error: 'TripSit guild membership is required' });
});

it('fails closed when membership cannot be fetched', async () => {
  memberFetch.mockRejectedValueOnce(new Error('member unavailable'));
  const result = await supertest(app).get(session).set(authorization, bearerToken).expect(503);
  expect(result.body).toEqual({ error: 'Unable to verify current team roles' });
});

it('rate limits each verified member', () => {
  expect(limiter.options).toMatchObject({ limit: 120, windowMs: 60_000 });
  expect(limiter.options?.keyGenerator({ user: { discord_id: 'member-1' } })).toBe('member-1');
  expect(limiter.options?.keyGenerator({})).toBe('unknown');
});

it('gives a team member a pass for the website\'s webchat test page, and nobody else', async () => {
  const result = await supertest(app).post(webchatTest).set(authorization, bearerToken).expect(200);
  expect(testPassHolder(result.body.pass)).toBe(`member-${identity}`);
  roles.clear();
  await supertest(app).post(webchatTest).set(authorization, bearerToken).expect(403);
  await supertest(app).post(webchatTest).expect(401);
});
