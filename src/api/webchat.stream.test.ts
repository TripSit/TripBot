import { EventEmitter } from 'node:events';
import express from 'express';
import type { AddressInfo } from 'node:net';
import openGuestStream from './v2/webchat/webchat.stream';
import { notifyGuestChange } from './v2/webchat/webchat.events';
import { dbMock } from '../vitest/utils/mockDb';

const mocks = vi.hoisted(() => ({ session: vi.fn(), state: vi.fn(), access: vi.fn() }));
vi.mock('./v2/webchat/webchat.service', () => ({
  sessionFromSecret: mocks.session,
  guestState: mocks.state,
  WebchatError: class extends Error { constructor(public status: number, message: string) { super(message); } },
}));
vi.mock('./v2/webchat/webchat.moderation', () => ({ guestAccess: mocks.access }));
const session = {
  id: 'guest', user_id: 'user', ticket_id: 'ticket', ready_at: new Date(),
};
const ready = vi.fn();
const responses: EventEmitter[] = [];
function response() {
  const res = Object.assign(new EventEmitter(), {
    set: vi.fn(), flushHeaders: vi.fn(), write: vi.fn(() => true), end: vi.fn(),
  });
  responses.push(res); return res;
}
const open = (res = response(), value = session) => openGuestStream(res as never, value as never, 'secret', 'network');
beforeEach(() => {
  vi.useFakeTimers(); vi.stubEnv('WEBCHAT_ENABLED', 'true');
  vi.stubGlobal('discordClient', { isReady: ready }); ready.mockReturnValue(true);
  dbMock.user_tickets.findUnique.mockResolvedValue({ user_id: 'user', thread_id: 'thread', status: 'OPEN' } as never);
  mocks.session.mockResolvedValue(session); mocks.access.mockResolvedValue(null);
  mocks.state.mockResolvedValue({ status: 'OPEN', messages: [] });
});
afterEach(() => { responses.splice(0).forEach(res => res.emit('close')); vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
it('sends a private initial state and coalesces only the matching thread updates', async () => {
  const res = response(); await open(res);
  expect(res.set).toHaveBeenCalledWith(expect.objectContaining({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'private, no-store, no-transform' }));
  expect(res.write).toHaveBeenCalledWith('event: state\ndata: {"status":"OPEN","messages":[]}\n\n');
  notifyGuestChange('other'); await vi.advanceTimersByTimeAsync(100); expect(mocks.state).toHaveBeenCalledTimes(1);
  notifyGuestChange('thread'); notifyGuestChange('thread'); await vi.advanceTimersByTimeAsync(100);
  expect(mocks.state).toHaveBeenCalledTimes(2);
  expect(mocks.access).toHaveBeenLastCalledWith('network', session);
});
it('revalidates access on heartbeats without fetching or retaining another transcript', async () => {
  const res = response(); await open(res); await vi.advanceTimersByTimeAsync(15000);
  expect(mocks.session).toHaveBeenCalledTimes(3); expect(mocks.state).toHaveBeenCalledTimes(1);
  expect(res.write).toHaveBeenLastCalledWith(': keepalive\n\n');
});
it.each(['BLOCKED', 'PAUSED'])('stops sending state immediately after a %s notification', async status => {
  const res = response(); await open(res); mocks.access.mockResolvedValue({ status });
  notifyGuestChange(); await vi.advanceTimersByTimeAsync(100);
  expect(res.end).toHaveBeenCalledTimes(1); expect(mocks.state).toHaveBeenCalledTimes(1);
});
it('closes expired or revoked sessions, lost Gateway connections, and disabled chat', async () => {
  const res = response(); await open(res); mocks.session.mockResolvedValue(null);
  await vi.advanceTimersByTimeAsync(15000); expect(res.end).toHaveBeenCalledOnce();
  mocks.session.mockResolvedValue(session); const other = response(); await open(other);
  ready.mockReturnValue(false); await vi.advanceTimersByTimeAsync(15000); expect(other.end).toHaveBeenCalledOnce();
  ready.mockReturnValue(true); const third = response(); await open(third);
  vi.stubEnv('WEBCHAT_ENABLED', 'false'); await vi.advanceTimersByTimeAsync(15000); expect(third.end).toHaveBeenCalledOnce();
});
it('bounds per-session connections and releases the slots on disconnect', async () => {
  const a = response(); const
    b = response(); await open(a); await open(b);
  await expect(open()).rejects.toMatchObject({ status: 429 });
  a.emit('close'); a.emit('close'); await expect(open()).resolves.toBeUndefined();
  expect(a.end).toHaveBeenCalledOnce();
});
it('closes slow or broken clients and stops listening after disconnect', async () => {
  const res = response(); res.write.mockReturnValue(false); await open(res); expect(res.end).toHaveBeenCalledOnce();
  const other = response(); await open(other); other.emit('error', new Error('socket closed'));
  const before = mocks.state.mock.calls.length; notifyGuestChange('thread'); await vi.advanceTimersByTimeAsync(15000);
  expect(mocks.state).toHaveBeenCalledTimes(before);
});
it('fails closed before opening for missing ownership, preparation, deletion, or Gateway readiness', async () => {
  ready.mockReturnValue(false); await expect(open()).rejects.toMatchObject({ status: 503 }); ready.mockReturnValue(true);
  await expect(open(response(), { ...session, ready_at: null } as never)).rejects.toMatchObject({ status: 409 });
  dbMock.user_tickets.findUnique.mockResolvedValue({ user_id: 'other', thread_id: 'thread' } as never);
  await expect(open()).rejects.toMatchObject({ status: 409 });
  dbMock.user_tickets.findUnique.mockResolvedValue({ user_id: 'user', thread_id: 'thread', status: 'DELETED' } as never);
  await expect(open()).rejects.toMatchObject({ status: 409 });
});
it('closes safely after a failed snapshot without exposing the internal error', async () => {
  mocks.state.mockRejectedValue(new Error('private internal detail')); const res = response(); await open(res);
  expect(res.end).toHaveBeenCalledOnce(); expect(res.write).toHaveBeenCalledWith('retry: 5000\n\n');
});

it('rechecks a ban applied while the Discord snapshot was in flight', async () => {
  let release: (value: object) => void = () => {};
  mocks.state.mockImplementation(() => new Promise(resolve => { release = resolve; }));
  const res = response(); const opening = open(res);
  await vi.advanceTimersByTimeAsync(0);
  mocks.access.mockResolvedValue({ status: 'BLOCKED' }); release({ status: 'OPEN', messages: [{ text: 'private' }] });
  await opening;
  expect(res.end).toHaveBeenCalledOnce(); expect(res.write).toHaveBeenCalledTimes(1);
});

it('bounds total live connections across distinct sessions', async () => {
  for (let index = 0; index < 200; index += 1) {
    // Opening order is intentional: this checks the exact capacity boundary.
    await open(response(), { ...session, id: `guest-${index}` }); // eslint-disable-line no-await-in-loop
  }
  await expect(open(response(), { ...session, id: 'overflow' })).rejects.toMatchObject({ status: 429 });
});

it('delivers real HTTP event frames and closes the connection after a ban', async () => {
  vi.useRealTimers();
  const app = express();
  app.get('/events', (_req, res) => { openGuestStream(res, session as never, 'secret', 'network').catch(() => res.end()); });
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => { server.once('listening', resolve); });
  const controller = new AbortController();
  try {
    const address = server.address() as AddressInfo;
    const result = await fetch(`http://127.0.0.1:${address.port}/events`, { signal: controller.signal });
    expect(result.headers.get('content-type')).toContain('text/event-stream');
    const reader = result.body?.getReader(); if (!reader) throw new Error('Missing event body');
    let buffer = '';
    const until = async (text: string) => {
      while (!buffer.includes(text)) {
        const item = await reader.read(); if (item.done) throw new Error('Unexpected stream end'); // eslint-disable-line no-await-in-loop
        buffer += new TextDecoder().decode(item.value);
      }
    };
    await until('event: state');
    mocks.state.mockResolvedValue({ status: 'OPEN', messages: [{ text: 'Immediate helper reply' }] });
    notifyGuestChange('thread'); await until('Immediate helper reply');
    expect(buffer).toContain('data: {"status":"OPEN"');
    mocks.access.mockResolvedValue({ status: 'BLOCKED' }); notifyGuestChange();
    expect((await reader.read()).done).toBe(true);
  } finally {
    controller.abort(); await new Promise<void>(resolve => { server.close(() => resolve()); });
  }
});

it('releases a slot if the client disconnected during the initial database lookup', async () => {
  const res = Object.assign(response(), { destroyed: true }); await open(res);
  expect(res.end).toHaveBeenCalledOnce(); expect(res.flushHeaders).not.toHaveBeenCalled();
  expect(mocks.state).not.toHaveBeenCalled();
});
