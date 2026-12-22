import express, { Request, RequestHandler, Response } from 'express';
import RateLimit from 'express-rate-limit';
import type { GuestBrowserContext } from '../../../discord/utils/tripsitme';
import {
  GuestSession, UNAVAILABLE, WebchatError, guestState, newGuestSession, sessionFromSecret,
  startGuestRequest, sendGuestMessage, resolveGuest, deleteGuestData, canRestartGuestSession, supportReady, discardFailedRequest,
  reopenGuestTicket, guestMedia,
} from './webchat.service';

import { networkKey, guestAccess, bindGuestNetwork } from './webchat.moderation';
import openGuestStream from './webchat.stream';
import { testPassHolder } from './webchat.testPass';

function browserContext(value: unknown): GuestBrowserContext | undefined {
  if (value === undefined) return undefined;
  const { requestNumber, utcOffsetMinutes } = (value ?? {}) as Partial<GuestBrowserContext>;
  if (typeof requestNumber !== 'number' || !Number.isSafeInteger(requestNumber) || requestNumber < 1 || requestNumber > 1000000
    || typeof utcOffsetMinutes !== 'number' || !Number.isInteger(utcOffsetMinutes) || Math.abs(utcOffsetMinutes) > 840) {
    throw new WebchatError(400, 'Browser context is invalid. You can submit without sharing it.');
  }
  return { requestNumber, utcOffsetMinutes };
}

/**
 * A visitor about to write a request is told when no conversation could be opened now (the bot is offline,
 * or the support channels, roles or permissions are wrong), so the website can offer its backup chat first.
 * An open conversation keeps working.
 */
async function withAvailability<T extends { status: string }>(state: T): Promise<T> {
  if (state.status !== 'NEW' || await supportReady()) return state;
  return { ...state, status: 'UNAVAILABLE' };
}

const router = express.Router();
const production = () => process.env.NODE_ENV === 'production';
const secureCookie = () => production() || process.env.WEBCHAT_ORIGIN?.startsWith('https:') === true;
const cookieName = () => (secureCookie() ? '__Host-tripsit-webchat' : 'tripsit-webchat');
/** A new guest identity, bound to the visitor's network and handed to the browser as an HttpOnly cookie. */
async function issueSession(res: Response): Promise<GuestSession> {
  const created = await newGuestSession(res.locals.networkKey);
  res.cookie(cookieName(), created.secret, {
    httpOnly: true, secure: secureCookie(), sameSite: 'strict', path: '/', maxAge: 6 * 24 * 60 * 60 * 1000,
  });
  return created.session;
}
const limit = (max: number, windowMs = 60000, session = false) => RateLimit({
  max,
  windowMs,
  standardHeaders: true,
  legacyHeaders: false,
  ...(session ? { keyGenerator: (_req, res) => (res.locals.guest as GuestSession).id } : {}),
  handler: (_req, res) => res.status(429).json({ error: 'Please wait before trying again.' }),
});
const createLimit = limit(10, 60 * 60 * 1000);
const writeLimit = limit(20, 60000, true);
const readLimit = limit(40, 60000, true);
// Pictures in a conversation load together, and the browser keeps them, so they have their own budget.
const mediaLimit = limit(120, 60000, true);
const preAuthLimit = limit(120);
const wrap = (handler: RequestHandler): RequestHandler => async (req, res, next) => {
  try { await handler(req, res, next); } catch (error) {
    if (error instanceof WebchatError) res.status(error.status).json({ error: error.message, ...(error.code ? { code: error.code } : {}) });
    else next(Object.assign(new Error('Chat is temporarily unavailable. Please try again.'), { status: 503 }));
  }
};

export function sessionCookie(req: express.Request): string | undefined {
  const parts = (req.headers.cookie ?? '').split(';').map(part => part.trim());
  return parts.find(part => part.startsWith(`${cookieName()}=`))?.slice(cookieName().length + 1);
}

router.use((req, res, next) => {
  res.set({ 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex, nofollow' });
  if (process.env.WEBCHAT_ENABLED !== 'true' || !process.env.WEBCHAT_ORIGIN || !env.DISCORD_GUILD_ID) {
    res.status(503).json({ error: 'Guest chat is not available yet.' }); return;
  }
  if (!URL.canParse(process.env.WEBCHAT_ORIGIN)) {
    res.status(503).json({ error: 'Guest chat is not configured.' }); return;
  }
  const origin = new URL(process.env.WEBCHAT_ORIGIN);
  if (origin.origin !== process.env.WEBCHAT_ORIGIN
    || (origin.protocol !== 'https:' && (origin.protocol !== 'http:' || production() || !['localhost', '127.0.0.1'].includes(origin.hostname)))) {
    res.status(503).json({ error: 'Guest chat is not configured.' }); return;
  }
  // Same-origin browser API only. No origin is accepted for read-only requests.
  if ((req.headers.origin && req.headers.origin !== origin.origin)
    || (req.method !== 'GET' && req.headers.origin !== origin.origin)) {
    res.status(403).json({ error: 'Open chat from the TripSit website.' }); return;
  }
  next();
});
router.use(wrap(async (req, res, next) => {
  res.locals.guest = await sessionFromSecret(sessionCookie(req));
  next();
}));
// Shared-IP visitors have independent authenticated budgets; only unauthenticated access uses the IP limiter.
router.use((req, res, next) => {
  if (!res.locals.guest) { preAuthLimit(req, res, next); return; }
  // Apply budgets before restricted-state responses too, so a paused/blocked cookie cannot flood database reads.
  if (req.method === 'GET' && req.path.startsWith('/media/')) mediaLimit(req, res, next);
  else if (req.method === 'GET') readLimit(req, res, next);
  else writeLimit(req, res, next);
});
router.use(wrap(async (req, res, next) => {
  // Privacy access, deletion and ending a conversation remain available during moderation restrictions.
  if (req.path === '/privacy' || req.method === 'DELETE' || req.path === '/resolve') { next(); return; }
  const key = networkKey(req.ip);
  let session = res.locals.guest as GuestSession | null;
  res.locals.networkKey = key;
  if (session) { session = await bindGuestNetwork(session, key); res.locals.guest = session; }
  const access = await guestAccess(key, session, req.path === '/request' || (req.path === '/session' && req.body?.restart === true) || !session?.started_at);
  if (!access) { next(); return; }
  if (session && req.path === '/session') {
    res.json({
      ...access, displayName: session.display_name, messages: [], privacyAvailable: true,
    }); return;
  }
  throw new WebchatError(access.status === 'BLOCKED' ? 403 : 503, access.notice, access.status);
}));
router.post('/session', createLimit, wrap(async (req, res) => {
  const previous = res.locals.guest as GuestSession | null;
  let session = previous;
  const previousCookie = sessionCookie(req);
  // Asking for help again after a conversation ended picks the same support thread back up while it still exists.
  if (session?.started_at && req.body?.restart === true && await reopenGuestTicket(session)) {
    res.json(await guestState(session)); return;
  }
  if (session?.started_at && req.body?.restart === true && previousCookie && await canRestartGuestSession(previousCookie)) session = null;
  if (!session) {
    if (previousCookie && (req.body?.restart !== true || !await canRestartGuestSession(previousCookie))) {
      throw new WebchatError(401, 'This chat session has expired.');
    }
    // A request that never finished opening is closed, and its partial thread deleted, before a new one starts.
    if (previous) await discardFailedRequest(previous);
    session = await issueSession(res);
  }
  res.json(await withAvailability(await guestState(session)));
}));
// Opening the page creates nothing. A visitor without a cookie gets a session with their first request
// (or POST /session), so page views neither fill the database nor use up a shared network's session budget.
const firstRequest = (req: Request, res: Response) => !res.locals.guest && !sessionCookie(req)
  && req.method === 'POST' && req.path === '/request';
router.get('/session', wrap(async (req, res, next) => {
  if (res.locals.guest || sessionCookie(req)) { next(); return; }
  res.json(await withAvailability({ status: 'NEW', displayName: null, messages: [] }));
}));
router.post('/request', (req, res, next) => {
  if (firstRequest(req, res)) createLimit(req, res, next);
  else next();
});
router.use(wrap(async (req, res, next) => {
  const session = res.locals.guest as GuestSession | null;
  if (!session && !firstRequest(req, res)) throw new WebchatError(401, 'This chat session has expired.');
  next();
}));
router.get('/events', wrap(async (req, res) => {
  await openGuestStream(res, res.locals.guest, sessionCookie(req) as string, res.locals.networkKey);
}));
router.get('/session', wrap(async (_req, res) => {
  res.json(await withAvailability(await guestState(res.locals.guest)));
}));
router.get('/media/:messageId/:index', wrap(async (req, res) => {
  const { messageId, index } = req.params;
  const media = await guestMedia(res.locals.guest, String(messageId), /^\d$/.test(String(index)) ? Number(index) : -1);
  res.set({
    'Content-Type': media.type,
    'Cache-Control': 'private, max-age=3600',
    'Content-Disposition': 'inline',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Cross-Origin-Resource-Policy': 'same-origin',
  });
  res.send(media.body);
}));
router.post('/request', wrap(async (req, res) => {
  const {
    displayName, triage, intro, testPass,
  } = req.body ?? {};
  if (typeof displayName !== 'string' || displayName.trim().length < 1 || displayName.trim().length > 32
    || /[\p{Cc}\p{Cf}@]/u.test(displayName) || /discord|clyde/i.test(displayName)
    || typeof triage !== 'string' || triage.length > 120
    || typeof intro !== 'string' || intro.trim().length < 1 || intro.length > 1100) {
    throw new WebchatError(400, 'Enter a name (1–32 characters), substance details (up to 120), and your situation (1–1,100).');
  }
  const context = browserContext(req.body?.browserContext);
  // A team member's test from the website's team portal. A pass that doesn't check out never becomes a real request.
  const testBy = testPass === undefined ? null : testPassHolder(testPass);
  if (testPass !== undefined && !testBy) {
    throw new WebchatError(400, 'This test page has expired. Reload it to send a test request.');
  }
  // Checked again before anything is written, in case support stopped being available.
  if (!(res.locals.guest as GuestSession | null)?.started_at && !await supportReady()) throw new WebchatError(503, UNAVAILABLE, 'UNAVAILABLE');
  const session = (res.locals.guest as GuestSession | null) ?? await issueSession(res);
  await startGuestRequest(session, displayName.trim(), triage.trim(), intro.trim(), context, testBy);
  res.json(await guestState(session));
}));
router.post('/messages', wrap(async (req, res) => {
  const { requestId, text } = req.body ?? {};
  if (typeof requestId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId)
    || typeof text !== 'string' || !text.trim() || text.length > 2000) throw new WebchatError(400, 'Enter a message up to 2,000 characters.');
  const result = await sendGuestMessage(res.locals.guest, requestId, text.trim());
  res.status(result.uncertain ? 202 : 200).json(result);
}));
router.get('/privacy', wrap(async (_req, res) => {
  const session = res.locals.guest as GuestSession;
  const ban = session.network_key ? await db.webchat_bans.findUnique({
    where: {
      guild_id_network_key: { guild_id: session.guild_id, network_key: session.network_key },
    },
  }) : null;
  res.json({
    protection: { networkRecorded: Boolean(session.network_key), networkBanActive: Boolean(ban), banRetention: 'Active bans remain until a moderator removes them, including after conversation deletion.' },
    displayName: session.display_name,
    startedAt: session.started_at,
    expiresAt: session.expires_at,
    // When a volunteer last used "Get their attention", which made this page play a sound and flash its tab.
    attentionRequestedAt: session.attention_at,
    conversation: await guestState(session),
    note: 'The conversation view contains the latest 100 Discord messages. No support transcript is stored in the TripBot database. '
      + 'If you delete your conversation, the support team keeps its own notes about it, and this session\'s network record, '
      + 'for moderation until the ticket is removed on its normal schedule.',
  });
}));
router.delete('/session', wrap(async (_req, res) => {
  await deleteGuestData(res.locals.guest);
  res.clearCookie(cookieName(), {
    httpOnly: true, secure: secureCookie(), sameSite: 'strict', path: '/',
  });
  res.json({ deleted: true });
}));
router.post('/resolve', wrap(async (_req, res) => {
  await resolveGuest(res.locals.guest);
  res.json(await guestState(res.locals.guest));
}));

export default router;
