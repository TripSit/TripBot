/* eslint-disable sonarjs/no-duplicate-string */
import {
  afterEach, beforeEach, describe, expect, it, vi,
} from 'vitest';
import express from 'express';
import supertest from 'supertest';
import router from './v2/webchat/webchat.routes';
import { WebchatError } from './v2/webchat/webchat.service';
import { dbMock } from '../vitest/utils/mockDb';
import { issueTestPass } from './v2/webchat/webchat.testPass';

const mocks = vi.hoisted(() => ({
  stream: vi.fn(), access: vi.fn(), bind: vi.fn(), network: vi.fn(), canRestart: vi.fn(), session: vi.fn(), newSession: vi.fn(), state: vi.fn(), start: vi.fn(), send: vi.fn(), resolve: vi.fn(), remove: vi.fn(), ready: vi.fn(), discard: vi.fn(), reopen: vi.fn(), media: vi.fn(),
}));
vi.mock('./v2/webchat/webchat.service', () => ({
  WebchatError: class extends Error { constructor(public status: number, message: string, public code?: string) { super(message); } },
  sessionFromSecret: mocks.session,
  canRestartGuestSession: mocks.canRestart,
  newGuestSession: mocks.newSession,
  guestState: mocks.state,
  startGuestRequest: mocks.start,
  sendGuestMessage: mocks.send,
  resolveGuest: mocks.resolve,
  deleteGuestData: mocks.remove,
  supportReady: mocks.ready,
  discardFailedRequest: mocks.discard,
  reopenGuestTicket: mocks.reopen,
  guestMedia: mocks.media,
  UNAVAILABLE: 'Guest chat can’t open new conversations right now.',
}));
vi.mock('./v2/webchat/webchat.moderation', () => ({
  networkKey: mocks.network, bindGuestNetwork: mocks.bind, guestAccess: mocks.access,
}));
vi.mock('./v2/webchat/webchat.stream', () => ({ default: mocks.stream }));
const origin = 'http://localhost:3000';
const secret = 'a'.repeat(64);
let counter = 0;
let guest: { id: string; started_at?: Date };
let app: express.Express;
beforeEach(() => {
  counter += 1;
  // Each test starts a fresh rate-limit window, so the per-network budgets don't carry from test to test.
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + counter * 2 * 60 * 60 * 1000 });
  vi.stubGlobal('env', { ...env, DISCORD_GUILD_ID: 'guild' });
  mocks.network.mockReturnValue('network-key'); mocks.access.mockResolvedValue(null);
  mocks.bind.mockImplementation(async value => value);
  mocks.canRestart.mockReset(); mocks.canRestart.mockResolvedValue(false);
  vi.stubEnv('WEBCHAT_ENABLED', 'true'); vi.stubEnv('WEBCHAT_ORIGIN', origin); vi.stubEnv('NODE_ENV', 'development');
  guest = { id: `guest-${counter}` };
  mocks.session.mockReset(); mocks.session.mockResolvedValue(guest);
  mocks.newSession.mockReset(); mocks.newSession.mockResolvedValue({ secret, session: guest });
  mocks.state.mockResolvedValue({ status: 'OPEN', displayName: 'Ally', messages: [] });
  mocks.send.mockResolvedValue({ messageId: '1', uncertain: false });
  mocks.ready.mockReset(); mocks.ready.mockResolvedValue(true);
  mocks.start.mockReset(); mocks.discard.mockReset();
  mocks.reopen.mockReset(); mocks.reopen.mockResolvedValue(false); mocks.media.mockReset();
  app = express(); app.use(express.json()); app.use('/chat', router);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
const get = () => supertest(app).get('/chat/session').set('Cookie', `tripsit-webchat=${secret}`);
const post = (route: string) => supertest(app).post(`/chat/${route}`).set('Origin', origin).set('Cookie', `tripsit-webchat=${secret}`);

it('fails closed until enabled and denies foreign mutation origins', async () => {
  vi.stubEnv('WEBCHAT_ENABLED', 'false'); await get().expect(503);
  vi.stubEnv('WEBCHAT_ENABLED', 'true');
  await supertest(app).post('/chat/request').set('Origin', 'https://attacker.example').send({})
    .expect(403);
  await supertest(app).post('/chat/request').send({}).expect(403);
  expect(mocks.start).not.toHaveBeenCalled();
});
it('requires a valid session for reads and writes', async () => {
  mocks.session.mockResolvedValue(null);
  expect((await get()).status).toBe(401);
  expect((await post('messages').send({ text: 'x' })).status).toBe(401);
});
it('issues an HttpOnly session cookie and never returns its secret in JSON', async () => {
  mocks.session.mockResolvedValue(null);
  const result = await supertest(app).post('/chat/session').set('Origin', origin).send({})
    .expect(200);
  expect(result.headers['set-cookie'][0]).toContain('HttpOnly');
  expect(result.headers['set-cookie'][0]).toContain('SameSite=Strict');
  expect(result.body).not.toHaveProperty('secret');
  expect(result.headers['cache-control']).toBe('private, no-store');
});
it('does not replace a revoked or invalid cookie with a fresh guest identity', async () => {
  mocks.session.mockResolvedValue(null);
  await post('session').send({}).expect(401);
  expect(mocks.newSession).not.toHaveBeenCalled();
});
it.each([
  { displayName: '', triage: '', intro: 'Help' },
  { displayName: '@everyone', triage: '', intro: 'Help' },
  { displayName: 'Ally', triage: 'x'.repeat(121), intro: 'Help' },
  { displayName: 'Ally', triage: '', intro: '' },
])('validates intake before ticket creation: %o', async body => {
  await post('request').send(body).expect(400);
  expect(mocks.start).not.toHaveBeenCalled();
});
it('allows non-substance requests and ignores client-selected thread IDs', async () => {
  await post('request').send({
    displayName: 'Ally', triage: '', intro: 'Feeling anxious', threadId: 'staff-room',
  }).expect(200);
  expect(mocks.start).toHaveBeenCalledWith(guest, 'Ally', '', 'Feeling anxious', undefined, null);
  await get().query({ threadId: 'other-guest', after: 'staff-room' }).expect(200);
  expect(mocks.state).toHaveBeenLastCalledWith(guest);
});
it('rejects oversized messages and requires a client request ID', async () => {
  await post('messages').send({ text: 'hi' }).expect(400);
  await post('messages').send({ requestId: '11111111-1111-4111-8111-111111111111', text: 'x'.repeat(2001) }).expect(400);
  expect(mocks.send).not.toHaveBeenCalled();
});
it('routes a valid message only through the authenticated session', async () => {
  const requestId = '11111111-1111-4111-8111-111111111111';
  await post('messages').send({ requestId, text: 'hello', threadId: 'staff-room' }).expect(200);
  expect(mocks.send).toHaveBeenCalledWith(guest, requestId, 'hello');
  mocks.send.mockResolvedValueOnce({ messageId: null, uncertain: true });
  await post('messages').send({ requestId, text: 'hello' }).expect(202);
  mocks.send.mockRejectedValueOnce(new WebchatError(502, 'Your message wasn’t delivered. You can send it again.', 'NOT_SENT'));
  expect((await post('messages').send({ requestId, text: 'hello' }).expect(502)).body).toMatchObject({ code: 'NOT_SENT' });
});
it('resolves and deletes only the cookie-owned conversation', async () => {
  await post('resolve').send({ ticketId: 'other-ticket' }).expect(200);
  expect(mocks.resolve).toHaveBeenCalledWith(guest);
  const result = await supertest(app).delete('/chat/session').set('Origin', origin).set('Cookie', `tripsit-webchat=${secret}`)
    .expect(200);
  expect(mocks.remove).toHaveBeenCalledWith(guest);
  expect(result.headers['set-cookie'][0]).toContain('Expires=Thu, 01 Jan 1970');
});
it('limits writes per guest rather than allowing unbounded webhook spam', async () => {
  for (let i = 0; i < 20; i += 1) {
    await post('messages').send({}).expect(400); // eslint-disable-line no-await-in-loop
  }
  expect((await post('messages').send({})).status).toBe(429);
});

it('uses a host-prefixed Secure cookie on HTTPS, including the development domain', async () => {
  vi.stubEnv('WEBCHAT_ORIGIN', 'https://tripsit.io');
  mocks.session.mockResolvedValue(null);
  const result = await supertest(app).post('/chat/session').set('Origin', 'https://tripsit.io').send({})
    .expect(200);
  expect(result.headers['set-cookie'][0]).toMatch(/^__Host-tripsit-webchat=/);
  expect(result.headers['set-cookie'][0]).toContain('Secure');
});

it('replaces an expired cookie only on an explicit permitted restart', async () => {
  mocks.session.mockResolvedValue(null);
  mocks.canRestart.mockResolvedValue(true);
  const result = await post('session').send({ restart: true }).expect(200);
  expect(mocks.canRestart).toHaveBeenCalledWith(secret);
  expect(mocks.newSession).toHaveBeenCalledTimes(1);
  expect(result.headers['set-cookie'][0]).toContain('HttpOnly');
});
it('never replaces a blocked or still-valid guest identity on restart', async () => {
  mocks.session.mockResolvedValue(null);
  await post('session').send({ restart: true }).expect(401);
  expect(mocks.newSession).not.toHaveBeenCalled();
  mocks.session.mockResolvedValue(guest);
  await post('session').send({ restart: true }).expect(200);
  expect(mocks.newSession).not.toHaveBeenCalled();
});

it('passes only bounded, voluntarily supplied browser context to the helper intake', async () => {
  await post('request').send({
    displayName: 'Ally', triage: '', intro: 'Help', browserContext: { requestNumber: 4, utcOffsetMinutes: 300, deviceId: 'must-not-be-used' },
  }).expect(200);
  expect(mocks.start).toHaveBeenCalledWith(guest, 'Ally', '', 'Help', { requestNumber: 4, utcOffsetMinutes: 300 }, null);
});
it.each([
  null, 'tracking', {}, { requestNumber: 0, utcOffsetMinutes: 0 },
  { requestNumber: 1.5, utcOffsetMinutes: 0 }, { requestNumber: 1000001, utcOffsetMinutes: 0 },
  { requestNumber: 1, utcOffsetMinutes: 841 }, { requestNumber: 1, utcOffsetMinutes: -841 },
  { requestNumber: 1, utcOffsetMinutes: 0.5 },
])('rejects invalid browser context without opening a request: %j', async context => {
  await post('request').send({
    displayName: 'Ally', triage: '', intro: 'Help', browserContext: context,
  }).expect(400);
  expect(mocks.start).not.toHaveBeenCalled();
});

it.each(['PAUSED', 'BLOCKED'])('returns a lightweight %s state without fetching Discord, preserving privacy access', async status => {
  mocks.access.mockResolvedValue({ status, notice: 'Restricted' });
  const response = await get().expect(200);
  expect(response.body).toMatchObject({
    status, notice: 'Restricted', messages: [], privacyAvailable: true,
  });
  expect(mocks.state).not.toHaveBeenCalled();
  await post('messages').send({}).expect(status === 'BLOCKED' ? 403 : 503);
  expect(mocks.send).not.toHaveBeenCalled();
  await supertest(app).get('/chat/privacy').expect(200);
  await supertest(app).delete('/chat/session').set('Origin', origin).expect(200);
  expect(mocks.remove).toHaveBeenCalledWith(guest);
});
describe('a team member’s test from the website’s /team/webchat page', () => {
  it('marks the request as that member’s test', async () => {
    await post('request').send({
      displayName: 'Ally', triage: '', intro: 'Help', testPass: issueTestPass('123'),
    }).expect(200);
    expect(mocks.start).toHaveBeenCalledWith(guest, 'Ally', '', 'Help', undefined, '123');
  });
  it.each([null, 42, 'forged', '123.99999999999999.made-up'])('never turns a pass that doesn’t check out into a real request: %j', async testPass => {
    mocks.session.mockResolvedValue(null);
    const response = await supertest(app).post('/chat/request').set('Origin', origin).send({
      displayName: 'Ally', triage: '', intro: 'Help', testPass,
    })
      .expect(400);
    expect(response.body.error).toBe('This test page has expired. Reload it to send a test request.');
    expect(response.headers['set-cookie']).toBeUndefined();
    expect(mocks.newSession).not.toHaveBeenCalled();
    expect(mocks.start).not.toHaveBeenCalled();
  });
});
it('reports a machine-readable restriction before creating an anonymous session', async () => {
  mocks.session.mockResolvedValue(null);
  mocks.access.mockResolvedValue({ status: 'PAUSED', notice: 'Paused' });
  const response = await supertest(app).get('/chat/session').expect(503);
  expect(response.body).toEqual({ error: 'Paused', code: 'PAUSED' });
  await supertest(app).post('/chat/session').set('Origin', origin).send({})
    .expect(503);
  expect(mocks.newSession).not.toHaveBeenCalled();
});
it('binds the issued session to the server-derived network key', async () => {
  mocks.session.mockResolvedValue(null);
  await supertest(app).post('/chat/session').set('Origin', origin).send({})
    .expect(200);
  expect(mocks.newSession).toHaveBeenCalledWith('network-key');
  expect(mocks.network).toHaveBeenCalledWith(expect.any(String));
});

it('keeps privacy access/deletion independent of missing protection configuration and reports a retained ban', async () => {
  Object.assign(guest, { network_key: 'private-key', guild_id: 'guild' });
  dbMock.webchat_bans.findUnique.mockResolvedValue({ id: 'private-ban-id' } as never);
  mocks.network.mockImplementation(() => { throw new Error('missing secret'); });
  const result = await supertest(app).get('/chat/privacy').expect(200);
  expect(result.body.protection).toMatchObject({ networkRecorded: true, networkBanActive: true });
  expect(JSON.stringify(result.body)).not.toContain('private-key');
  await supertest(app).delete('/chat/session').set('Origin', origin).expect(200);
  expect(mocks.network).not.toHaveBeenCalled();
  expect(dbMock.webchat_bans.deleteMany).not.toHaveBeenCalled();
});

it('retains the authenticated read limit on early restricted-state responses', async () => {
  mocks.access.mockResolvedValue({ status: 'BLOCKED', notice: 'Blocked' });
  await Promise.all(Array.from({ length: 40 }, () => get().expect(200)));
  await get().expect(429);
  expect(mocks.access).toHaveBeenCalledTimes(40);
});

it('opens live updates only for the authenticated session and server-derived network', async () => {
  mocks.stream.mockImplementation(async (res: express.Response) => { res.json({ streaming: true }); });
  await supertest(app).get('/chat/events').set('Cookie', `tripsit-webchat=${secret}`).query({ threadId: 'other-thread' })
    .expect(200);
  expect(mocks.stream).toHaveBeenCalledWith(expect.anything(), guest, secret, 'network-key');
  mocks.stream.mockClear(); mocks.session.mockResolvedValue(null);
  await supertest(app).get('/chat/events').expect(401);
  expect(mocks.stream).not.toHaveBeenCalled();
});

it('rotates an archived session into fresh intake without reusing its ticket', async () => {
  Object.assign(guest, { started_at: new Date() });
  mocks.canRestart.mockResolvedValue(true);
  const fresh = { id: 'fresh-guest' };
  mocks.newSession.mockResolvedValue({ secret: 'b'.repeat(64), session: fresh });
  mocks.state.mockResolvedValue({ status: 'NEW', displayName: null, messages: [] });
  const result = await post('session').send({ restart: true }).expect(200);
  expect(result.body.status).toBe('NEW');
  expect(result.headers['set-cookie'][0]).toContain('b'.repeat(64));
  expect(mocks.state).toHaveBeenCalledWith(fresh);
  expect(mocks.start).not.toHaveBeenCalled();
  // A request that never finished opening is cleared up before the new session starts.
  expect(mocks.discard).toHaveBeenCalledWith(guest);
  expect(mocks.discard.mock.invocationCallOrder[0]).toBeLessThan(mocks.newSession.mock.invocationCallOrder[0]);
});
it('picks an ended conversation back up when the guest asks for help again, instead of starting another', async () => {
  Object.assign(guest, { started_at: new Date() });
  mocks.reopen.mockResolvedValue(true);
  mocks.canRestart.mockResolvedValue(true);
  const result = await post('session').send({ restart: true }).expect(200);
  expect(result.body.status).toBe('OPEN');
  expect(mocks.reopen).toHaveBeenCalledWith(guest);
  expect(mocks.state).toHaveBeenCalledWith(guest);
  // Same session and cookie: nothing new is created.
  expect(result.headers['set-cookie']).toBeUndefined();
  expect(mocks.canRestart).not.toHaveBeenCalled();
  expect(mocks.newSession).not.toHaveBeenCalled();
  expect(mocks.discard).not.toHaveBeenCalled();
});
it('only tries to reopen for a restart of a conversation that started', async () => {
  await post('session').send({ restart: true }).expect(200);
  Object.assign(guest, { started_at: new Date() });
  await post('session').send({}).expect(200);
  expect(mocks.reopen).not.toHaveBeenCalled();
});
it.each(['PAUSED', 'BLOCKED'])('applies new-request protection to an archived restart: %s', async status => {
  Object.assign(guest, { started_at: new Date() });
  mocks.access.mockResolvedValue({ status, notice: 'Restricted' });
  await post('session').send({ restart: true }).expect(200);
  expect(mocks.access).toHaveBeenCalledWith('network-key', guest, true);
  expect(mocks.canRestart).not.toHaveBeenCalled();
  expect(mocks.newSession).not.toHaveBeenCalled();
});

it('sends a visitor to the backup chat before they write a request if support cannot take one', async () => {
  mocks.ready.mockResolvedValue(false);
  mocks.state.mockResolvedValue({ status: 'NEW', displayName: null, messages: [] });
  expect((await get().expect(200)).body.status).toBe('UNAVAILABLE');
  const intake = { displayName: 'Ally', triage: '', intro: 'Help' };
  expect((await post('request').send(intake).expect(503)).body).toMatchObject({ code: 'UNAVAILABLE' });
  expect(mocks.start).not.toHaveBeenCalled();
  // A conversation that already opened keeps working.
  mocks.state.mockResolvedValue({ status: 'OPEN', displayName: 'Ally', messages: [] });
  expect((await get().expect(200)).body.status).toBe('OPEN');
  guest.started_at = new Date();
  await post('request').send(intake).expect(200);
  expect(mocks.start).toHaveBeenCalledTimes(1);
});

it('creates nothing when a visitor without a cookie opens the page', async () => {
  mocks.session.mockResolvedValue(null);
  const result = await supertest(app).get('/chat/session').expect(200);
  expect(result.body).toEqual({ status: 'NEW', displayName: null, messages: [] });
  expect(result.headers['set-cookie']).toBeUndefined();
  expect(mocks.newSession).not.toHaveBeenCalled();
  mocks.ready.mockResolvedValue(false);
  expect((await supertest(app).get('/chat/session').expect(200)).body.status).toBe('UNAVAILABLE');
  // An unknown or expired cookie is still reported, so the browser can start again.
  await get().expect(401);
  expect(mocks.newSession).not.toHaveBeenCalled();
});
it('creates the session with a visitor\'s first request, so an older website keeps working', async () => {
  mocks.session.mockResolvedValue(null);
  const fresh = { id: 'fresh-guest' };
  mocks.newSession.mockResolvedValue({ secret: 'c'.repeat(64), session: fresh });
  mocks.state.mockResolvedValue({ status: 'OPEN', displayName: 'Ally', messages: [] });
  const intake = { displayName: 'Ally', triage: '', intro: 'Help' };
  const result = await supertest(app).post('/chat/request').set('Origin', origin).send(intake)
    .expect(200);
  expect(result.headers['set-cookie'][0]).toContain('c'.repeat(64));
  expect(mocks.start).toHaveBeenCalledWith(fresh, 'Ally', '', 'Help', undefined, null);
  // Nothing is created for an invalid request, or past an unknown cookie.
  await supertest(app).post('/chat/request').set('Origin', origin).send({ ...intake, intro: '' })
    .expect(400);
  await post('request').send(intake).expect(401);
  expect(mocks.newSession).toHaveBeenCalledTimes(1);
});

describe('pictures volunteers share', () => {
  const media = (path: string) => supertest(app).get(`/chat/media/${path}`).set('Cookie', `tripsit-webchat=${secret}`);
  it('serves them from TripBot as inert, privately cached files', async () => {
    mocks.media.mockResolvedValue({ type: 'image/png', body: Buffer.from('png') });
    const result = await media('123456789012345678/1').expect(200);
    expect(mocks.media).toHaveBeenCalledWith(guest, '123456789012345678', 1);
    expect(result.headers['content-type']).toBe('image/png');
    expect(result.headers['cache-control']).toBe('private, max-age=3600');
    expect(result.headers['x-content-type-options']).toBe('nosniff');
    expect(result.headers['content-security-policy']).toBe("default-src 'none'; sandbox");
    expect(result.body).toEqual(Buffer.from('png'));
  });
  it('passes on only a single-digit index', async () => {
    mocks.media.mockRejectedValue(new WebchatError(404, 'This image isn’t available.'));
    expect((await media('123456789012345678/12').expect(404)).body).toEqual({ error: 'This image isn’t available.' });
    expect(mocks.media).toHaveBeenCalledWith(guest, '123456789012345678', -1);
  });
  it('needs the guest’s session', async () => {
    mocks.session.mockResolvedValue(null);
    await supertest(app).get('/chat/media/123456789012345678/0').expect(401);
    expect(mocks.media).not.toHaveBeenCalled();
  });
});
