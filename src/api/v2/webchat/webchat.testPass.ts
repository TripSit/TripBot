import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/*
 * The website's /team/webchat page lets team members try the guest webchat. The team API issues a pass after checking
 * the Team TripSit role, and a guest request that carries it is a test: it alerts Tripsitters only and is marked TEST.
 * The key exists only in this process, so a restart ends every pass; the page gets a new one when it is reloaded.
 */
const key = randomBytes(32);
const LIFETIME = 60 * 60 * 1000;
const sign = (body: string) => createHmac('sha256', key).update(body).digest('base64url');

export function issueTestPass(discordId: string, now = Date.now()): string {
  const body = `${discordId}.${now + LIFETIME}`;
  return `${body}.${sign(body)}`;
}

/** The Discord ID a valid, unexpired pass was issued to, or null. */
export function testPassHolder(pass: unknown, now = Date.now()): string | null {
  if (typeof pass !== 'string' || pass.length > 200) return null;
  const parts = pass.split('.');
  if (parts.length !== 3) return null;
  const [discordId, expires, signature] = parts;
  if (!discordId || !/^\d{1,15}$/.test(expires) || Number(expires) <= now) return null;
  const expected = Buffer.from(sign(`${discordId}.${expires}`));
  const given = Buffer.from(signature);
  return given.length === expected.length && timingSafeEqual(given, expected) ? discordId : null;
}
