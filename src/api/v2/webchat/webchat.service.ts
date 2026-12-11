import { createHash, randomBytes } from 'crypto';
import {
  ChannelType, Client, DiscordAPIError, Guild, Message, MessageFlags, SnowflakeUtil, TextChannel, ThreadChannel, Webhook, escapeMarkdown,
} from 'discord.js';
import { discord_guilds, user_tickets, webchat_sessions } from '@db/tripbot';
import { getOrCreateGuild } from '../../../global/utils/dbRecords';
import { ticketExpiryDates } from '../../../global/utils/tickets';
import {
  createTripSitThread, GuestBrowserContext, GUEST_INTAKE_TITLE, GUEST_INTAKE_FOOTER, GUEST_TAKEN_LABEL, GUEST_ISSUE_LABEL,
} from '../../../discord/utils/tripsitme';
import { retagTicketChannelName, setTicketChannelName } from '../../../discord/utils/ticketIcons';

import { notifyGuestChange } from './webchat.events';

const F = f(__filename);

export const WEBCHAT_WEBHOOK = 'TripSit Guest Webchat';
export const NOT_DELIVERED = 'Your message wasn’t delivered. You can send it again.';
export const UNAVAILABLE = 'Guest chat can’t open new conversations right now.';
// Discord creates a message before it answers, and the guest lock makes a retry wait for the attempt it
// repeats. This margin covers clock skew and a request Discord may still have been finishing.
const DELIVERY_MARGIN = 15000;
// The guest can no longer write and may start a new conversation. A team "resolved" ticket is not here:
// as for Discord members, the guest can keep talking until they end the conversation.
const ENDED = new Set(['CLOSED', 'ARCHIVED', 'DELETED']);
export const TEAM_RESOLVED_MESSAGE = 'It looks like you’re doing better! This conversation stays open if you want to keep talking: just reply here. '
  + 'When you’re ready, press “I’m good now!” to end it.';
const TTL = 6 * 24 * 60 * 60 * 1000;
export class WebchatError extends Error {
  constructor(public status: number, message: string, public code?: string) { super(message); }
}
export const hashSecret = (value: string): string => createHash('sha256').update(value).digest('hex');
export const guestLabel = (name: string): string => `${escapeMarkdown(name).replace(/@/g, '@\u200b')} (web guest)`;
export type GuestSession = webchat_sessions;
export type ChatMessage = { id: string; author: string; text: string; at: string; guest: boolean };
// Bounded, short-lived display cache only. Discord remains the transcript store.
export type GuestIntake = { triage: string; intro: string; sharedContext?: { requestNumber: string; localTime: string } };
type GuestConversation = { messages: ChatMessage[]; intake: GuestIntake | null };
const snapshots = new Map<string, GuestConversation & { until: number }>();
const webhooks = new Map<string, Promise<Webhook>>();
let snapshotVersion = 0;
function invalidateSnapshot(threadId?: string): void {
  snapshotVersion += 1;
  if (threadId) snapshots.delete(threadId); else snapshots.clear();
}
const cacheCleanup = setInterval(() => {
  snapshots.forEach((value, key) => { if (value.until <= Date.now()) snapshots.delete(key); });
}, 10000);
cacheCleanup.unref();

export async function sessionFromSecret(secret: string | undefined): Promise<GuestSession | null> {
  if (!secret || !/^[a-f0-9]{64}$/.test(secret)) return null;
  return db.webchat_sessions.findFirst({
    where: {
      secret_hash: hashSecret(secret), guild_id: env.DISCORD_GUILD_ID, revoked_at: null, expires_at: { gt: new Date() },
    },
  });
}

// The last write of shared thread creation: the welcome and the staff announcement were delivered.
const creationFinished = (ticket: user_tickets | null | undefined): boolean => Boolean(ticket?.thread_id && ticket.first_message_id);

/**
 * Restart only a missing/expired session, an ended ticket, or a request that never finished opening (see
 * discardFailedRequest); never bypass a revocation.
 */
export async function canRestartGuestSession(secret: string): Promise<boolean> {
  const previous = await db.webchat_sessions.findUnique({ where: { secret_hash: hashSecret(secret) } });
  if (!previous) return true;
  if (previous.guild_id !== env.DISCORD_GUILD_ID || previous.revoked_at) return false;
  if (previous.expires_at <= new Date()) return true;
  if (previous.failed_at && !previous.ready_at && previous.ticket_id) {
    return !creationFinished(await db.user_tickets.findUnique({ where: { id: previous.ticket_id } }));
  }
  if (!previous.ready_at || !previous.ticket_id) return false;
  const ticket = await db.user_tickets.findUnique({ where: { id: previous.ticket_id } });
  return Boolean(ticket && ticket.user_id === previous.user_id && ticket.type === 'TRIPSIT'
    && (['ARCHIVED', 'CLOSED'].includes(ticket.status) || (!ENDED.has(ticket.status) && ticket.archived_at <= new Date())));
}

export async function newGuestSession(network?: string): Promise<{ secret: string; session: GuestSession }> {
  const secret = randomBytes(32).toString('hex');
  const session = await db.webchat_sessions.create({
    data: {
      secret_hash: hashSecret(secret),
      network_key: network,
      guild_id: env.DISCORD_GUILD_ID as string,
      expires_at: new Date(Date.now() + TTL),
      users: { create: {} },
    },
  });
  return { secret, session };
}

// Prisma's default pool has ten connections. Lock holders also issue ordinary queries;
// bound holders/queued work so they cannot exhaust that pool waiting on each other.
let activeLocks = 0;
const lockQueue: (() => void)[] = [];
async function acquireLockSlot(): Promise<() => void> {
  if (activeLocks >= 3) {
    if (lockQueue.length >= 30) throw new WebchatError(503, 'Chat is busy. Please try again shortly.');
    await new Promise<void>(resolve => { lockQueue.push(resolve); });
  } else activeLocks += 1;
  return () => {
    const next = lockQueue.shift();
    if (next) next();
    else activeLocks -= 1;
  };
}

/** Serialize sends and closure across API workers and helper controls. */
export async function withGuestLock<T>(sessionId: string, action: () => Promise<T>): Promise<T> {
  const release = await acquireLockSlot();
  try {
    const result: T = await db.$transaction(async tx => {
      await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${sessionId}, 0))`;
      return action();
    }, { timeout: 60000 });
    return result;
  } finally { release(); }
}

export async function guestTicket(session: GuestSession, writable = false) {
  const current = await db.webchat_sessions.findUnique({ where: { id: session.id } });
  if (!current || current.revoked_at || current.expires_at <= new Date() || current.guild_id !== env.DISCORD_GUILD_ID) {
    throw new WebchatError(401, 'This chat session has expired.');
  }
  const ticket = current.ticket_id ? await db.user_tickets.findUnique({ where: { id: current.ticket_id } }) : null;
  if (!ticket || ticket.user_id !== current.user_id || ticket.type !== 'TRIPSIT') throw new WebchatError(409, 'Your chat is not ready.');
  if (writable && (!current.ready_at || ENDED.has(ticket.status) || ticket.archived_at <= new Date())) {
    throw new WebchatError(409, 'This conversation is closed.');
  }
  return { session: current, ticket };
}

export async function guestThread(session: GuestSession, writable = false): Promise<ThreadChannel> {
  const { ticket } = await guestTicket(session, writable);
  if (!ticket.thread_id || ticket.status === 'DELETED') throw new WebchatError(410, 'This conversation has been deleted.');
  const guildData = await getOrCreateGuild(session.guild_id);
  const channel = await discordClient.channels.fetch(ticket.thread_id);
  if (!channel?.isThread() || channel.type !== ChannelType.PrivateThread
    || channel.guildId !== session.guild_id || channel.parentId !== guildData.channel_tripsit) {
    throw new WebchatError(410, 'This conversation is unavailable.');
  }
  return channel;
}

type SupportSetup = { guild: Guild; config: discord_guilds; parent: TextChannel; meta: TextChannel };

/** The configured support and coordination channels, checked the way a guest request needs them. */
async function supportSetup(guildId: string): Promise<SupportSetup> {
  const guild = await discordClient.guilds.fetch(guildId);
  const config = await getOrCreateGuild(guild.id);
  if (!config.channel_tripsit || !config.channel_tripsitmeta || !config.role_tripsitter) throw new Error('Support is not configured');
  const [parent, meta] = await Promise.all([
    guild.channels.fetch(config.channel_tripsit), guild.channels.fetch(config.channel_tripsitmeta),
  ]);
  if (!(parent instanceof TextChannel) || !(meta instanceof TextChannel) || parent.id === meta.id) throw new Error('Invalid support channels');
  const bot = await guild.members.fetchMe();
  const required = ['ViewChannel', 'ReadMessageHistory', 'CreatePrivateThreads', 'SendMessagesInThreads', 'ManageThreads', 'ManageWebhooks'] as const;
  if (!parent.permissionsFor(bot)?.has([...required])) throw new Error('Support permissions missing');
  // Helpers must be able to discover private threads, as in the existing Discord workflow.
  const helperRoles = [config.role_tripsitter, config.role_helper].filter((id): id is string => Boolean(id));
  const roles = await Promise.all(helperRoles.map(id => guild.roles.fetch(id)));
  if (!roles.some(role => role && parent.permissionsFor(role)?.has(['ViewChannel', 'ManageThreads', 'SendMessagesInThreads']))) {
    throw new Error('Helpers cannot access private support threads');
  }
  return {
    guild, config, parent, meta,
  };
}

// Cached so page views stay cheap. A failed check expires sooner, so recovery shows quickly.
let readiness: { until: number; ready: Promise<boolean> } | null = null;

/**
 * Whether a guest request could open a support thread now. Checked before a visitor writes theirs, so
 * a broken setup sends them to the website's backup chat instead of failing after they've typed it.
 */
export async function supportReady(): Promise<boolean> {
  if (readiness && readiness.until > Date.now()) return readiness.ready;
  const ready = discordClient.isReady()
    ? supportSetup(env.DISCORD_GUILD_ID as string).then(() => true, () => false)
    : Promise.resolve(false);
  const entry = { until: Date.now() + 60000, ready };
  readiness = entry;
  ready.then(ok => { if (!ok) entry.until = Date.now() + 15000; });
  return ready;
}

export async function startGuestRequest(session: GuestSession, displayName: string, triage: string, intro: string, context?: GuestBrowserContext): Promise<void> {
  // Claim and persist before Discord calls: an uncertain create must never be blindly repeated.
  const claimed = await withGuestLock(session.id, async () => {
    const current = await db.webchat_sessions.findUniqueOrThrow({ where: { id: session.id } });
    if (current.started_at) return false;
    if (current.revoked_at || current.expires_at <= new Date()) throw new WebchatError(401, 'This chat session has expired.');
    const expiry = ticketExpiryDates();
    await db.$transaction(async tx => {
      const ticket = await tx.user_tickets.create({
        data: {
          user_id: current.user_id,
          type: 'TRIPSIT',
          status: 'OPEN',
          archived_at: expiry.archivedAt,
          deleted_at: expiry.deletedAt,
        },
      });
      await tx.webchat_sessions.update({
        where: { id: session.id },
        data: {
          ticket_id: ticket.id, display_name: displayName, started_at: new Date(), expires_at: expiry.deletedAt,
        },
      });
    });
    return true;
  });
  if (!claimed) return;
  try {
    const current = await db.webchat_sessions.findUniqueOrThrow({ where: { id: session.id } });
    const {
      guild, config, parent, meta,
    } = await supportSetup(session.guild_id);
    await createTripSitThread(guild, config, parent, meta, {
      userId: current.user_id,
      displayName: `${displayName} (web)`,
      mention: guestLabel(displayName),
      buttonId: `web:${current.id}`,
      guest: true,
      ticketId: current.ticket_id as string,
    }, { triage, intro, browserContext: context });
    await db.webchat_sessions.update({ where: { id: session.id }, data: { ready_at: new Date(), failed_at: null } });
  } catch {
    await db.webchat_sessions.update({ where: { id: session.id }, data: { failed_at: new Date() } });
    throw new WebchatError(503, 'We couldn’t finish opening your chat. Please try again.');
  }
}

async function parentWebhook(thread: ThreadChannel): Promise<Webhook> {
  const { parent } = thread;
  if (!(parent instanceof TextChannel)) throw new WebchatError(503, 'Chat is unavailable.');
  let promise = webhooks.get(parent.id);
  if (!promise) {
    promise = (async () => {
      const found = (await parent.fetchWebhooks()).find(hook => hook.name === WEBCHAT_WEBHOOK && hook.owner?.id === discordClient.user?.id);
      return found ?? parent.createWebhook({ name: WEBCHAT_WEBHOOK, reason: 'Guest support chat' });
    })();
    webhooks.set(parent.id, promise);
    promise.catch(() => webhooks.delete(parent.id));
  }
  return promise;
}

/** The message this webhook posted for a reserved request, found by its text after the reservation. */
async function findDelivery(thread: ThreadChannel, webhook: Webhook, reservedAt: Date, text: string): Promise<string | null> {
  const after = SnowflakeUtil.generate({ timestamp: reservedAt.getTime() - DELIVERY_MARGIN }).toString();
  const recent = await thread.messages.fetch({ after, limit: 100, cache: false });
  return recent.find(message => message.webhookId === webhook.id && message.content === text)?.id ?? null;
}

/**
 * Posts the guest's message once per request ID. A repeat of a request whose first attempt got no
 * answer looks for that message in the thread instead of posting a second copy.
 */
export async function sendGuestMessage(session: GuestSession, requestId: string, text: string) {
  return withGuestLock(session.id, async () => {
    const { session: current } = await guestTicket(session, true);
    const thread = await guestThread(current, true);
    const where = { session_id_request_id: { session_id: current.id, request_id: requestId } };
    const existing = await db.webchat_requests.findUnique({ where });
    if (existing?.message_id) return { messageId: existing.message_id, uncertain: false };
    const webhook = await parentWebhook(thread);
    if (existing) {
      const found = await findDelivery(thread, webhook, existing.created_at, text);
      if (found) {
        await db.webchat_requests.update({ where, data: { message_id: found } });
        invalidateSnapshot(thread.id);
        return { messageId: found, uncertain: false };
      }
      if (Date.now() - existing.created_at.getTime() < DELIVERY_MARGIN) return { messageId: null, uncertain: true };
      // It isn't there, so it wasn't posted. The visitor decides whether to send it again.
      await db.webchat_requests.delete({ where });
      throw new WebchatError(502, NOT_DELIVERED, 'NOT_SENT');
    }
    // Reserve first. If the process dies after Discord accepts, a retry finds the message.
    await db.webchat_requests.create({ data: { session_id: current.id, request_id: requestId } });
    try {
      const sent = await webhook.send({
        threadId: thread.id,
        username: `${current.display_name} (web)`,
        content: text,
        allowedMentions: { parse: [] },
        // A guest's links must not unfurl images or previews in front of volunteers.
        flags: MessageFlags.SuppressEmbeds,
      });
      await db.webchat_requests.update({ where, data: { message_id: sent.id } });
      invalidateSnapshot(thread.id);
      return { messageId: sent.id, uncertain: false };
    } catch (error) {
      if (thread.parentId) webhooks.delete(thread.parentId);
      // Discord answered with a rejection, so nothing was posted and the visitor can send it again.
      if (error instanceof DiscordAPIError && error.status < 500) {
        await db.webchat_requests.delete({ where });
        throw new WebchatError(502, NOT_DELIVERED, 'NOT_SENT');
      }
      // No answer, or a Discord server error: the webhook may have posted it. Never resend automatically.
      return { messageId: null, uncertain: true };
    }
  });
}

/** Ends the conversation: the guest's "I'm good now!", or the team's Block guest with `revoke`. */
export async function resolveGuest(session: GuestSession, revoke = false): Promise<void> {
  await withGuestLock(session.id, async () => {
    const { ticket } = await guestTicket(session);
    if (ticket.status === 'DELETED') return;
    const thread = await guestThread(session);
    const alreadyClosed = ENDED.has(ticket.status);
    if (!alreadyClosed) {
      await db.user_tickets.update({ where: { id: ticket.id }, data: { status: 'CLOSED', closed_at: new Date() } });
    }
    // Commit access changes before Discord calls; webhook posting cannot reopen a closed session.
    if (revoke) await db.webchat_sessions.update({ where: { id: session.id }, data: { revoked_at: new Date() } });
    notifyGuestChange(thread.id);
    if (!alreadyClosed && !revoke) {
      await thread.send({ content: 'This webchat conversation has ended.', allowedMentions: { parse: [] } });
    }
    // Revocation must not wait on Discord's slow thread-rename bucket.
    if (!revoke) await setTicketChannelName(thread, retagTicketChannelName(thread.name, 'closed'));
    await thread.edit({ archived: true, locked: true });
    invalidateSnapshot(thread.id);
  });
}

/**
 * The team's Resolve button. As for Discord members, the thread stays open and the guest can keep writing;
 * only the guest's "I'm good now!" (or Block guest) ends the conversation.
 */
export async function teamResolveGuest(session: GuestSession): Promise<void> {
  await withGuestLock(session.id, async () => {
    const { ticket } = await guestTicket(session, true);
    if (ticket.status === 'RESOLVED') return;
    const thread = await guestThread(session, true);
    // As for a Discord member, resolving restarts the archive clock, so the guest has time to reply.
    const expiry = ticketExpiryDates();
    await db.user_tickets.update({
      where: { id: ticket.id }, data: { status: 'RESOLVED', archived_at: expiry.archivedAt, deleted_at: expiry.deletedAt },
    });
    await db.webchat_sessions.update({ where: { id: session.id }, data: { expires_at: expiry.deletedAt } });
    notifyGuestChange(thread.id);
    await thread.send({ content: TEAM_RESOLVED_MESSAGE, allowedMentions: { parse: [] } });
    await setTicketChannelName(thread, retagTicketChannelName(thread.name, 'resolved'));
    invalidateSnapshot(thread.id);
  });
}

export function visibleMessage(message: Message): ChatMessage | null {
  if (message.system) return null;
  const guest = Boolean(message.webhookId);
  // Webhooks are filtered against the dedicated webhook in guestMessages below.
  const text = message.cleanContent || (message.attachments.size ? '[An attachment was shared in Discord. Attachments are not shown here.]' : '');
  if (!text) return null;
  return {
    id: message.id,
    author: guest ? message.author.username : message.member?.displayName ?? message.author.displayName,
    text,
    at: message.createdAt.toISOString(),
    guest,
  };
}

function guestIntakeCard(message: Message) {
  return message.embeds.find(embed => embed.title === GUEST_INTAKE_TITLE && embed.footer?.text === GUEST_INTAKE_FOOTER);
}

function plainIntake(text: string): string {
  return text.trim().replace(/\\([\\`*_{}[\]()#+\-.!|>~])/g, '$1');
}

function compactIntake(message: Message): GuestIntake | null {
  const embed = guestIntakeCard(message);
  const content = embed?.description ?? '';
  const separator = content.indexOf(GUEST_ISSUE_LABEL, GUEST_TAKEN_LABEL.length);
  if (!content.startsWith(GUEST_TAKEN_LABEL) || separator < 0) return null;
  const triage = plainIntake(content.slice(GUEST_TAKEN_LABEL.length, separator));
  const requestNumber = embed?.fields.find(field => field.name === 'Browser request')?.value;
  const localTime = embed?.fields.find(field => field.name === 'Local time at request')?.value;
  return {
    triage: triage === '*Not provided*' ? '' : triage,
    intro: plainIntake(content.slice(separator + GUEST_ISSUE_LABEL.length)),
    ...(requestNumber && localTime ? { sharedContext: { requestNumber, localTime } } : {}),
  };
}

function isGuestWelcome(message: Message, session: GuestSession): boolean {
  return message.author.id === discordClient.user?.id
    && (Boolean(guestIntakeCard(message)) || message.content.startsWith(`Hey ${guestLabel(session.display_name ?? 'Visitor')}, thank you for asking for assistance!`));
}

function isGuestSetup(message: Message, session: GuestSession): boolean {
  return isGuestWelcome(message, session) || (message.author.id === discordClient.user?.id
    && message.content === 'This is a webchat guest session. Replies here are shared with the visitor. Keep staff coordination in the meta thread.');
}

function welcomeIntake(message: Message, session: GuestSession): GuestIntake | null {
  if (!isGuestWelcome(message, session)) return null;
  const compact = compactIntake(message);
  if (compact) return compact;
  const takenLabel = "\n\nYou've taken: ";
  const issueLabel = '\n\nYour issue: ';
  const taken = message.content.indexOf(takenLabel);
  const issue = message.content.indexOf(issueLabel, taken + takenLabel.length);
  const end = message.content.lastIndexOf('\n\nSomeone from the ');
  if (taken < 0 || issue < taken || end < issue) return null;
  // Discord's escaped markdown is plain text in webchat; undo only its escape characters.
  const triage = plainIntake(message.content.slice(taken + takenLabel.length, issue));
  return { triage: triage === '*No info given*' ? '' : triage, intro: plainIntake(message.content.slice(issue + issueLabel.length, end)) };
}

export async function guestMessages(session: GuestSession): Promise<GuestConversation> {
  const thread = await guestThread(session);
  const cached = snapshots.get(thread.id);
  if (cached && cached.until > Date.now()) return cached;
  const version = snapshotVersion;
  const webhook = await parentWebhook(thread);
  const collection = await thread.messages.fetch({ limit: 100, cache: false });
  const recent = [...collection.values()];
  let intake = recent.map(message => welcomeIntake(message, session)).find(value => value !== null) ?? null;
  // The pinned welcome retains the intake when it falls outside the latest 100 messages.
  if (!intake) {
    const pins = await thread.messages.fetchPins({ limit: 50, cache: false });
    intake = pins.items.map(pin => welcomeIntake(pin.message, session)).find(value => value !== null) ?? null;
  }
  const deliveries = await db.webchat_requests.findMany({ where: { session_id: session.id, message_id: { in: [...collection.keys()] } }, select: { message_id: true } });
  const deliveredIds = new Set((deliveries ?? []).map(delivery => delivery.message_id));
  const messages = recent
    .filter(message => !isGuestSetup(message, session))
    .filter(message => !message.webhookId || message.webhookId === webhook.id || deliveredIds.has(message.id))
    .map(visibleMessage).filter((message): message is ChatMessage => message !== null)
    .sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1));
  // shortcut: one process owns the bot today; use shared cache/invalidation before scaling API workers.
  if (snapshots.size >= 200) snapshots.delete(snapshots.keys().next().value as string);
  // A Discord event may invalidate this transcript while its REST read is still in flight.
  if (version === snapshotVersion) snapshots.set(thread.id, { until: Date.now() + 5000, messages, intake });
  return { messages, intake };
}

export function registerGuestChatEvents(client: Client): void {
  const invalidate = (message: { channelId: string }) => { invalidateSnapshot(message.channelId); notifyGuestChange(message.channelId); };
  client.on('messageCreate', invalidate);
  client.on('messageUpdate', (_old, message) => invalidate(message));
  client.on('messageDelete', invalidate);
  client.on('messageDeleteBulk', (_messages, channel) => { invalidateSnapshot(channel.id); notifyGuestChange(channel.id); });
  client.on('threadDelete', thread => { invalidateSnapshot(thread.id); notifyGuestChange(thread.id); });
  client.on('threadUpdate', (_old, thread) => notifyGuestChange(thread.id));
  client.on('shardDisconnect', () => { invalidateSnapshot(); notifyGuestChange(); });
  client.on('shardResume', () => { invalidateSnapshot(); notifyGuestChange(); });
}

export async function guestState(session: GuestSession) {
  const current = await db.webchat_sessions.findUniqueOrThrow({ where: { id: session.id } });
  if (!current.started_at) return { status: 'NEW', displayName: null, messages: [] };
  if (!current.ready_at && current.ticket_id) {
    const ticket = await db.user_tickets.findUnique({ where: { id: current.ticket_id } });
    // Creation finished, even if a slow or interrupted finish was already reported as failed.
    if (creationFinished(ticket)) {
      current.ready_at = new Date();
      current.failed_at = null;
      await db.webchat_sessions.update({ where: { id: current.id }, data: { ready_at: current.ready_at, failed_at: null } });
    } else if (!current.failed_at && Date.now() - current.started_at.getTime() > 120000) {
      current.failed_at = new Date();
      await db.webchat_sessions.update({ where: { id: current.id }, data: { failed_at: current.failed_at } });
    }
  }
  if (current.failed_at) return { status: 'FAILED', displayName: current.display_name, messages: [] };
  if (!current.ready_at) return { status: 'PREPARING', displayName: current.display_name, messages: [] };
  const { ticket } = await guestTicket(current);
  if (ticket.status === 'DELETED' || !ticket.thread_id) return { status: 'DELETED', displayName: current.display_name, messages: [] };
  const { messages, intake } = await guestMessages(current);
  const status = ticket.archived_at <= new Date() && !ENDED.has(ticket.status) ? 'ARCHIVED' : ticket.status;
  // Said outright, so the website needn't know which statuses accept messages (a resolved one does).
  return {
    status, writable: !ENDED.has(status), displayName: current.display_name, messages, intake,
  };
}

async function deleteThread(id: string, guildId: string): Promise<void> {
  invalidateSnapshot(id);
  const channel = await discordClient.channels.fetch(id).catch(error => {
    if (error.code === 10003) return null;
    throw error;
  });
  if (!channel) return;
  if (!channel.isThread() || channel.guildId !== guildId) throw new Error('Invalid cleanup target');
  await channel.delete();
}

/**
 * Before a visitor retries a request that never finished opening, close it and delete its partial support
 * thread, so nobody answers into a conversation the visitor can no longer see.
 */
export async function discardFailedRequest(session: GuestSession): Promise<void> {
  await withGuestLock(session.id, async () => {
    const current = await db.webchat_sessions.findUnique({ where: { id: session.id } });
    const ticket = current?.ticket_id ? await db.user_tickets.findUnique({ where: { id: current.ticket_id } }) : null;
    if (!current?.failed_at || current.ready_at || !ticket || creationFinished(ticket)) return;
    if (ticket.thread_id) await deleteThread(ticket.thread_id, current.guild_id);
    await db.user_tickets.update({ where: { id: ticket.id }, data: { status: 'CLOSED', closed_at: new Date(), thread_id: null } });
  });
}

/** Tells staff, beside the records they keep, that the guest deleted the conversation. */
async function noteGuestDeletion(guildId: string, ticket: user_tickets): Promise<void> {
  const config = await getOrCreateGuild(guildId);
  const target = ticket.meta_thread_id ?? config.channel_tripsitmeta;
  if (!target) return;
  try {
    const channel = await discordClient.channels.fetch(target);
    if (!channel || channel.isDMBased() || !channel.isSendable() || channel.guildId !== guildId) return;
    const reply = !ticket.meta_thread_id && ticket.first_message_id
      ? { reply: { messageReference: ticket.first_message_id, failIfNotExists: false } }
      : {};
    await channel.send({
      content: 'The web guest deleted their support conversation. Staff notes about it are kept for moderation and removed on the normal ticket schedule.',
      allowedMentions: { parse: [] },
      ...reply,
    });
  } catch {
    // The note is a courtesy; it must not stop the guest's deletion.
    log.error(F, 'Could not tell staff that a guest deleted their conversation.');
  }
}

/**
 * The guest's "Delete my conversation". Deletes the support thread, delivery records, and anything that
 * ties the session to the browser or the chosen name. The staff discussion, coordination announcement and
 * network record stay with the team for dealing with abuse; the ticket row is kept so the normal retention
 * schedule deletes those staff records, then the guest's remaining rows.
 */
export async function deleteGuestData(session: GuestSession): Promise<void> {
  await withGuestLock(session.id, async () => {
    const current = await db.webchat_sessions.findUniqueOrThrow({ where: { id: session.id } });
    const ticket = current.ticket_id ? await db.user_tickets.findUnique({ where: { id: current.ticket_id } }) : null;
    if (!ticket) {
      // Never asked for help, so there are no staff records: remove the guest user and, with it, the session.
      await db.users.delete({ where: { id: current.user_id } });
      notifyGuestChange();
      return;
    }
    if (ticket.user_id !== current.user_id || ticket.type !== 'TRIPSIT') throw new WebchatError(409, 'Your chat is not ready.');
    // Thread creation runs outside this lock; deleting now could leave a thread nothing tracks.
    if (current.started_at && !current.ready_at && !current.failed_at) {
      throw new WebchatError(409, 'Your conversation is still opening. Please try again in a moment.');
    }
    if (ticket.thread_id) await deleteThread(ticket.thread_id, current.guild_id);
    await noteGuestDeletion(current.guild_id, ticket);
    await db.$transaction(async tx => {
      await tx.user_tickets.update({
        where: { id: ticket.id },
        data: {
          status: ENDED.has(ticket.status) ? ticket.status : 'CLOSED', closed_at: ticket.closed_at ?? new Date(), thread_id: null,
        },
      });
      await tx.webchat_requests.deleteMany({ where: { session_id: current.id } });
      // The browser's secret no longer opens anything.
      await tx.webchat_sessions.update({
        where: { id: current.id },
        data: { secret_hash: hashSecret(randomBytes(32).toString('hex')), display_name: null },
      });
    });
    notifyGuestChange();
  });
}
