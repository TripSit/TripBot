import { createHmac } from 'node:crypto';
import { isIP, SocketAddress } from 'node:net';
import type { webchat_mode } from '@db/tripbot';
import { getOrCreateGuild } from '../../../global/utils/dbRecords';
import { notifyGuestChange } from './webchat.events';
import { GuestSession, WebchatError } from './webchat.service';

const F = f(__filename);

export const BLOCKED_NOTICE = 'Webchat access from this network has been blocked. Contact discord@tripsit.me if you think this is a mistake.';
export const PAUSED_NOTICE = 'Webchat is temporarily paused to protect our volunteers. Please check back later.';
export const INTAKE_PAUSED_NOTICE = 'New webchat requests are temporarily paused. Existing conversations can continue.';

/** Use only Express req.ip behind the configured trusted proxies, never a client-supplied header directly. */
export function networkKey(ip: string | undefined): string {
  const secret = process.env.WEBCHAT_ABUSE_SECRET;
  if (!secret || !/^[a-f0-9]{64}$/i.test(secret) || !ip || ip.includes('%') || !isIP(ip)) {
    throw new WebchatError(503, 'Webchat protection is not configured. Please try again later.');
  }
  const address = SocketAddress.parse(ip.includes(':') ? `[${ip}]:0` : `${ip}:0`)?.address;
  if (!address) throw new WebchatError(503, 'Webchat protection is unavailable.');
  let network = address.replace(/^::ffff:/, '');
  if (network.includes(':')) {
    const [left, right = ''] = network.split('::');
    const first = left ? left.split(':') : [];
    const last = right ? right.split(':') : [];
    network = [...first, ...Array<string>(8 - first.length - last.length).fill('0'), ...last]
      .slice(0, 4).map(part => part.padStart(4, '0')).join(':');
    network = `${network}::/64`;
  } else network = `${network}/32`;
  return createHmac('sha256', secret).update(`${env.DISCORD_GUILD_ID}:${network}`).digest('hex');
}

/** How long the team can pause webchat for at once, from the Pause webchat button or /webchat pause. */
export const PAUSE_LENGTHS = [
  { name: '15 minutes', minutes: 15 },
  { name: '1 hour', minutes: 60 },
  { name: '6 hours', minutes: 360 },
  { name: '24 hours', minutes: 1440 },
] as const;

export type WebchatControl = { mode: webchat_mode; until: Date | null };

/** The pause in force. A timed pause ends by itself: once its time has passed, webchat is open again. */
export async function webchatControl(): Promise<WebchatControl> {
  const row = await db.webchat_controls.findUnique({ where: { guild_id: env.DISCORD_GUILD_ID as string } });
  const until = row?.paused_until ?? null;
  if (!row || row.mode === 'OPEN' || (until && until <= new Date())) return { mode: 'OPEN', until: null };
  return { mode: row.mode, until };
}

export async function webchatMode(): Promise<webchat_mode> {
  return (await webchatControl()).mode;
}

/** `until`: when a pause ends by itself. Without it, a pause lasts until someone resumes webchat. */
export async function setWebchatMode(mode: webchat_mode, actorId: string, until: Date | null = null): Promise<void> {
  const guildId = env.DISCORD_GUILD_ID as string;
  const pausedUntil = mode === 'OPEN' ? null : until;
  await db.webchat_controls.upsert({
    where: { guild_id: guildId },
    create: {
      guild_id: guildId, mode, paused_until: pausedUntil, updated_by: actorId,
    },
    update: { mode, paused_until: pausedUntil, updated_by: actorId },
  });
  notifyGuestChange();
}

/** "paused new webchat requests for 1 hour, until <time>", for the team's notes and the moderators' alert. */
export function describePause(mode: webchat_mode, until: Date | null, length?: string): string {
  const what = mode === 'ALL_PAUSED' ? 'all of webchat, including open conversations' : 'new webchat requests (open conversations continue)';
  if (!until) return `paused ${what} until someone resumes it`;
  const at = Math.floor(until.getTime() / 1000);
  const span = length ? ` for ${length}` : '';
  return `paused ${what}${span}, until <t:${at}:t> (<t:${at}:R>)`;
}

/**
 * Tells moderators about a webchat ban or pause: in the moderators' room with a ping, and in the mod log for the
 * record. A failure is logged and never undoes the action itself.
 */
export async function alertModerators(guildId: string, content: string): Promise<void> {
  try {
    const config = await getOrCreateGuild(guildId);
    const roles = config.role_moderator ? [config.role_moderator] : [];
    const posts = [
      { channelId: config.channel_moderators, text: [...roles.map(id => `<@&${id}>`), content].join(' '), roles },
      { channelId: config.channel_mod_log, text: content, roles: [] as string[] },
    ];
    await Promise.all(posts.filter(post => post.channelId).map(async post => {
      const channel = await discordClient.channels.fetch(post.channelId as string);
      if (!channel || channel.isDMBased() || !channel.isSendable() || channel.guildId !== guildId) return;
      await channel.send({ content: post.text, allowedMentions: { parse: [], roles: post.roles } });
    }));
  } catch {
    log.error(F, 'Could not alert moderators about a webchat action.');
  }
}

export type GuestAccess = { status: 'BLOCKED' | 'PAUSED'; notice: string };
export async function guestAccess(key: string, session: GuestSession | null, creating = false): Promise<GuestAccess | null> {
  const ban = await db.webchat_bans.findFirst({
    where: {
      guild_id: env.DISCORD_GUILD_ID,
      network_key: { in: [...new Set([key, ...(session?.network_key ? [session.network_key] : [])])] },
    },
  });
  if (ban) return { status: 'BLOCKED', notice: BLOCKED_NOTICE };
  const mode = await webchatMode();
  if (mode === 'ALL_PAUSED') return { status: 'PAUSED', notice: PAUSED_NOTICE };
  if (mode === 'NEW_REQUESTS_PAUSED' && creating) return { status: 'PAUSED', notice: INTAKE_PAUSED_NOTICE };
  return null;
}

export async function bindGuestNetwork(session: GuestSession, key: string): Promise<GuestSession> {
  if (session.network_key) return session;
  // Bind legacy sessions once; a new network must not overwrite the network a moderator can block.
  await db.webchat_sessions.updateMany({ where: { id: session.id, network_key: null }, data: { network_key: key } });
  return db.webchat_sessions.findUniqueOrThrow({ where: { id: session.id } });
}

export const NO_NETWORK = 'No network is recorded for this webchat. Use Block guest to revoke this session, or pause webchat.';

/** Bans the session's network until a moderator removes it. An existing ban keeps its first reason. */
export async function banGuestSession(session: GuestSession, actorId: string, reason?: string) {
  if (!session.network_key) throw new WebchatError(409, NO_NETWORK);
  // A blank reason is stored as no reason.
  const note = reason?.trim();
  const ban = await db.webchat_bans.upsert({
    where: { guild_id_network_key: { guild_id: session.guild_id, network_key: session.network_key } },
    create: {
      guild_id: session.guild_id, network_key: session.network_key, created_by: actorId, reason: note?.length ? note : null,
    },
    update: {},
  });
  notifyGuestChange();
  return { ban, session };
}

export async function banGuestNetwork(threadId: string, actorId: string, reason?: string) {
  const session = await db.webchat_sessions.findFirst({
    where: {
      guild_id: env.DISCORD_GUILD_ID,
      ticket: { OR: [{ thread_id: threadId }, { meta_thread_id: threadId }] },
    },
  });
  if (!session) throw new WebchatError(409, NO_NETWORK);
  return banGuestSession(session, actorId, reason);
}
