import supertest from 'supertest';
import { dbMock } from '../vitest/utils/mockDb';
import app from './app';

const endpoint = '/api/v2/combo-feedback';

beforeEach(() => vi.stubEnv('DISCORD_GUILD_ID', '123456789012345678'));
afterEach(() => vi.unstubAllEnvs());

it.each([
  [null, true],
  [{ combo_feedback_enabled: true }, true],
  [{ combo_feedback_enabled: false }, false],
])('tells the website, without a login, whether the form is on: %j', async (row, enabled) => {
  dbMock.discord_guilds.findUnique.mockResolvedValueOnce(row as never);
  const result = await supertest(app).get(endpoint).expect(200);
  expect(result.body).toEqual({ enabled });
  expect(result.headers['cache-control']).toBe('no-store');
});

it('answers an error, not a state, when the database is down', async () => {
  dbMock.discord_guilds.findUnique.mockRejectedValueOnce(new Error('database down'));
  const result = await supertest(app).get(endpoint);
  expect(result.status).toBeGreaterThanOrEqual(500);
  expect(result.body).not.toHaveProperty('enabled');
});
