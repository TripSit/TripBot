import { Response } from 'express';
import {
  GuestSession, guestState, sessionFromSecret, WebchatError,
} from './webchat.service';
import { guestAccess } from './webchat.moderation';
import { subscribeGuestChanges } from './webchat.events';

const connections = new Map<string, number>();
let total = 0;

/** Whether the guest's page has a live connection, so a volunteer knows if a nudge will reach them now. */
export function guestPageOpen(sessionId: string): boolean {
  return (connections.get(sessionId) ?? 0) > 0;
}

async function streamSession(secret: string, key: string): Promise<GuestSession | null> {
  const session = await sessionFromSecret(secret);
  if (!session || !discordClient.isReady() || process.env.WEBCHAT_ENABLED !== 'true') return null;
  return await guestAccess(key, session) ? null : session;
}

/** One-process stream ownership matches the bot/API deployment; signals never carry transcript data. */
export default async function openGuestStream(res: Response, session: GuestSession, secret: string, key: string): Promise<void> {
  if (!discordClient.isReady()) throw new WebchatError(503, 'Live updates are reconnecting.');
  const ticket = session.ticket_id ? await db.user_tickets.findUnique({ where: { id: session.ticket_id } }) : null;
  if (!session.ready_at || !ticket?.thread_id || ticket.user_id !== session.user_id || ticket.status === 'DELETED') {
    throw new WebchatError(409, 'Open a conversation before connecting live updates.');
  }
  const count = connections.get(session.id) ?? 0;
  if (count >= 2 || total >= 200) throw new WebchatError(429, 'Live updates are busy. Polling will continue.');
  connections.set(session.id, count + 1); total += 1;
  let closed = false;
  let running = false;
  let pending = false;
  let scheduled: ReturnType<typeof setTimeout> | undefined;
  let heartbeat: ReturnType<typeof setInterval>;
  let unsubscribe = () => {};
  const close = () => {
    if (closed) return;
    closed = true; clearTimeout(scheduled); clearInterval(heartbeat); unsubscribe();
    const remaining = (connections.get(session.id) ?? 1) - 1;
    if (remaining) connections.set(session.id, remaining); else connections.delete(session.id);
    total -= 1;
    res.end();
  };
  let refresh: (changed: boolean) => Promise<void>;
  function schedule() {
    pending = true;
    if (!scheduled && !closed) {
      scheduled = setTimeout(() => {
        scheduled = undefined; refresh(true).catch(close);
      }, 100);
    }
  }
  refresh = async (changed: boolean) => {
    pending ||= changed;
    if (closed || running) return;
    running = true;
    try {
      const current = await streamSession(secret, key);
      if (closed) return;
      if (!current) { close(); return; }
      if (pending) {
        pending = false;
        const state = await guestState(current);
        if (closed) return;
        if (!await streamSession(secret, key)) { close(); return; }
        if (!res.write(`event: state\ndata: ${JSON.stringify(state)}\n\n`)) close();
      } else if (!res.write(': keepalive\n\n')) close();
    } catch { close(); } finally {
      running = false;
      if (pending && !closed) schedule();
    }
  };
  unsubscribe = subscribeGuestChanges(ticket.thread_id, schedule);
  res.once('close', close);
  res.once('error', close);
  if (res.destroyed || res.writableEnded) { close(); return; }
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'private, no-store, no-transform', 'X-Accel-Buffering': 'no' });
  res.flushHeaders();
  heartbeat = setInterval(() => { refresh(false).catch(close); }, 15000);
  heartbeat.unref();
  if (!res.write('retry: 5000\n\n')) { close(); return; }
  await refresh(true);
}
