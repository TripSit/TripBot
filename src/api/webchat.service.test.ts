import { EventEmitter } from 'node:events';
import {
  ChannelType, Client, Collection, DiscordAPIError, MessageFlags, TextChannel,
} from 'discord.js';
import {
  GuestSession, WEBCHAT_WEBHOOK, deleteGuestData, guestMessages, guestState, guestThread, guestTicket,
  canRestartGuestSession, hashSecret, newGuestSession, registerGuestChatEvents, resolveGuest, sendGuestMessage, sessionFromSecret, startGuestRequest,
  supportReady, withGuestLock, discardFailedRequest, teamResolveGuest, TEAM_RESOLVED_MESSAGE,
} from './v2/webchat/webchat.service';
import { dbMock } from '../vitest/utils/mockDb';
import { ticketExpiryDates } from '../global/utils/tickets';

const id = '11111111-1111-4111-8111-111111111111';
const requestId = '22222222-2222-4222-8222-222222222222';
const session = (): GuestSession => ({
  id,
  network_key: null,
  secret_hash: hashSecret('a'.repeat(64)),
  user_id: 'guest-user',
  ticket_id: 'ticket',
  guild_id: 'guild',
  display_name: 'Ally',
  started_at: new Date(),
  ready_at: new Date(),
  failed_at: null,
  expires_at: new Date(Date.now() + 86400000),
  revoked_at: null,
});
let current: GuestSession;
let ticket: {
  id: string; user_id: string; type: string; status: string; thread_id: string | null; archived_at: Date; meta_thread_id: string | null; first_message_id: string | null;
};
const send = vi.fn();
const fetchChannel = vi.fn();
let thread: Record<string, unknown>;

beforeEach(() => {
  vi.stubGlobal('env', { ...env, DISCORD_GUILD_ID: 'guild' });
  current = session();
  ticket = {
    id: 'ticket', user_id: 'guest-user', type: 'TRIPSIT', status: 'OPEN', thread_id: 'thread', archived_at: new Date(Date.now() + 86400000), meta_thread_id: null, first_message_id: null,
  };
  dbMock.$transaction.mockImplementation((async (fn: (tx: typeof dbMock) => Promise<unknown>) => fn(dbMock)) as never);
  dbMock.webchat_sessions.findUnique.mockImplementation((async () => current) as never);
  dbMock.webchat_sessions.findUniqueOrThrow.mockImplementation((async () => current) as never);
  dbMock.user_tickets.findUnique.mockImplementation((async () => ticket) as never);
  dbMock.discord_guilds.upsert.mockResolvedValue({ channel_tripsit: 'parent' } as never);
  const webhook = {
    id: 'webhook', name: WEBCHAT_WEBHOOK, owner: { id: 'bot' }, send,
  };
  const parent = Object.assign(Object.create(TextChannel.prototype), { id: 'parent', fetchWebhooks: vi.fn(async () => new Collection([['webhook', webhook]])) });
  thread = {
    id: 'thread',
    guildId: 'guild',
    parentId: 'parent',
    parent,
    type: ChannelType.PrivateThread,
    isThread: () => true,
    send: vi.fn(),
    edit: vi.fn(),
    delete: vi.fn(),
    name: 'Support',
    client: {},
    messages: { fetch: vi.fn(async () => new Collection()), fetchPins: vi.fn(async () => ({ items: [], hasMore: false })) },
  };
  fetchChannel.mockReset(); fetchChannel.mockResolvedValue(thread);
  send.mockReset(); send.mockResolvedValue({ id: '99' });
  vi.stubGlobal('discordClient', { user: { id: 'bot' }, channels: { fetch: fetchChannel } });
});
afterEach(() => vi.unstubAllGlobals());

it('uses hashed secrets and never looks up a guest by display name', async () => {
  expect(await sessionFromSecret('Ally')).toBeNull();
  expect(dbMock.webchat_sessions.findFirst).not.toHaveBeenCalled();
  await sessionFromSecret('a'.repeat(64));
  expect(dbMock.webchat_sessions.findFirst).toHaveBeenCalledWith({ where: expect.objectContaining({ secret_hash: hashSecret('a'.repeat(64)), revoked_at: null, guild_id: 'guild' }) });
  dbMock.webchat_sessions.create.mockResolvedValue(current);
  const created = await newGuestSession();
  expect(created.secret).toMatch(/^[a-f0-9]{64}$/);
  expect(dbMock.webchat_sessions.create).toHaveBeenCalledWith({ data: expect.objectContaining({ secret_hash: hashSecret(created.secret), users: { create: {} } }) });
});

it.each(['CLOSED', 'ARCHIVED', 'DELETED'])('rejects webhook sends for a %s ticket', async status => {
  ticket.status = status;
  await expect(sendGuestMessage(current, requestId, 'hello')).rejects.toMatchObject({ status: 409 });
  expect(send).not.toHaveBeenCalled();
});
it('rejects mismatched ticket ownership, expired sessions, and unfinished requests', async () => {
  ticket.user_id = 'other-guest';
  await expect(guestTicket(current)).rejects.toMatchObject({ status: 409 });
  ticket.user_id = current.user_id; current.expires_at = new Date(0);
  await expect(guestTicket(current)).rejects.toMatchObject({ status: 401 });
  current.expires_at = new Date(Date.now() + 86400000); current.ready_at = null;
  await expect(guestTicket(current, true)).rejects.toMatchObject({ status: 409 });
});
it.each([{ parentId: 'staff-meta' }, { guildId: 'other-guild' }, { type: ChannelType.PublicThread }])('denies a thread outside the guest scope: %o', async change => {
  Object.assign(thread, change);
  await expect(guestThread(current)).rejects.toMatchObject({ status: 410 });
});
it('posts only to the stored thread, disables mentions, and reuses delivery IDs', async () => {
  dbMock.webchat_requests.findUnique.mockResolvedValue(null);
  expect(await sendGuestMessage(current, requestId, '@everyone hello')).toEqual({ messageId: '99', uncertain: false });
  expect(send).toHaveBeenCalledWith({
    threadId: 'thread', username: 'Ally (web)', content: '@everyone hello', allowedMentions: { parse: [] }, flags: MessageFlags.SuppressEmbeds,
  });
  expect(dbMock.webchat_requests.create).toHaveBeenCalledWith({ data: { session_id: id, request_id: requestId } });
  dbMock.webchat_requests.findUnique.mockResolvedValue({ message_id: '99' } as never);
  expect(await sendGuestMessage(current, requestId, 'changed text')).toEqual({ messageId: '99', uncertain: false });
  expect(send).toHaveBeenCalledTimes(1);
});
const where = { session_id_request_id: { session_id: id, request_id: requestId } };
const posted = (messageId: string, text: string, webhookId = 'webhook') => new Collection([[messageId, { id: messageId, webhookId, content: text }]]);

it('never repeats an ambiguous webhook send, and finds the message if it was posted', async () => {
  dbMock.webchat_requests.findUnique.mockResolvedValue(null);
  send.mockRejectedValueOnce(new Error('lost response'));
  expect(await sendGuestMessage(current, requestId, 'hello')).toEqual({ messageId: null, uncertain: true });
  expect(dbMock.webchat_requests.delete).not.toHaveBeenCalled();
  dbMock.webchat_requests.findUnique.mockResolvedValue({ message_id: null, created_at: new Date() } as never);
  // Not in the thread yet, and too soon to rule out: still uncertain.
  expect(await sendGuestMessage(current, requestId, 'hello')).toEqual({ messageId: null, uncertain: true });
  // Another guest message with the same text came from a different webhook, so it is not this one.
  const fetchMessages = (thread.messages as { fetch: ReturnType<typeof vi.fn> }).fetch;
  fetchMessages.mockResolvedValueOnce(posted('97', 'hello', 'other-hook'));
  expect(await sendGuestMessage(current, requestId, 'hello')).toEqual({ messageId: null, uncertain: true });
  fetchMessages.mockResolvedValueOnce(posted('98', 'hello'));
  expect(await sendGuestMessage(current, requestId, 'hello')).toEqual({ messageId: '98', uncertain: false });
  expect(fetchMessages).toHaveBeenLastCalledWith(expect.objectContaining({ after: expect.any(String), cache: false }));
  expect(dbMock.webchat_requests.update).toHaveBeenCalledWith({ where, data: { message_id: '98' } });
  expect(send).toHaveBeenCalledTimes(1);
});
it('reports a message that never reached the thread as not delivered, so it can be sent again', async () => {
  dbMock.webchat_requests.findUnique.mockResolvedValue({ message_id: null, created_at: new Date(Date.now() - 60000) } as never);
  await expect(sendGuestMessage(current, requestId, 'hello')).rejects.toMatchObject({ status: 502, code: 'NOT_SENT' });
  expect(dbMock.webchat_requests.delete).toHaveBeenCalledWith({ where });
  expect(send).not.toHaveBeenCalled();
});
it('treats a Discord rejection as not delivered, and a Discord server error as uncertain', async () => {
  dbMock.webchat_requests.findUnique.mockResolvedValue(null);
  const rejection = (status: number) => new DiscordAPIError({ message: 'No', code: 0 }, 0, status, 'POST', '/webhooks', {});
  send.mockRejectedValueOnce(rejection(400));
  await expect(sendGuestMessage(current, requestId, 'hello')).rejects.toMatchObject({ status: 502, code: 'NOT_SENT' });
  expect(dbMock.webchat_requests.delete).toHaveBeenCalledWith({ where });
  send.mockRejectedValueOnce(rejection(502));
  expect(await sendGuestMessage(current, requestId, 'hello')).toEqual({ messageId: null, uncertain: true });
  expect(dbMock.webchat_requests.delete).toHaveBeenCalledTimes(1);
});
it('does not create a second thread when intake was already claimed', async () => {
  await startGuestRequest(current, 'Ally', '', 'Help');
  expect(dbMock.user_tickets.create).not.toHaveBeenCalled();
});
it('stores closed state before Discord work and stops later guest messages', async () => {
  dbMock.user_tickets.update.mockImplementation((async (args: { data: { status?: string } }) => { ticket.status = args.data.status as string; return ticket; }) as never);
  // Avoid a real rename queue; no client channel fetch makes the existing queue a no-op.
  thread.client = { channels: { fetch: vi.fn(async () => null) } };
  await resolveGuest(current);
  expect(dbMock.user_tickets.update.mock.invocationCallOrder[0]).toBeLessThan((thread.send as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0]);
  expect(thread.edit).toHaveBeenCalledWith({ archived: true, locked: true });
  await expect(sendGuestMessage(current, requestId, 'no')).rejects.toMatchObject({ status: 409 });
});
it('returns one scoped snapshot, including edits, without staff meta messages', async () => {
  const message = {
    id: '100',
    system: false,
    embeds: [],
    webhookId: null,
    author: { displayName: 'Helper' },
    member: null,
    cleanContent: '<script>plain text</script>',
    attachments: new Collection(),
    createdAt: new Date(),
  };
  (thread.messages as { fetch: ReturnType<typeof vi.fn> }).fetch.mockResolvedValue(new Collection([['100', message]]));
  expect((await guestMessages(current)).messages).toEqual([expect.objectContaining({ text: '<script>plain text</script>', author: 'Helper', guest: false })]);
  expect(fetchChannel).toHaveBeenCalledWith('thread');
  expect(fetchChannel).not.toHaveBeenCalledWith('staff-meta');
});
it('does not expose raw secrets or routing IDs in browser state', async () => {
  current.started_at = null;
  expect(await guestState(current)).toEqual({ status: 'NEW', displayName: null, messages: [] });
});
it('deletes the support thread before the guest\'s records, keeps staff records, and can be retried', async () => {
  const metaThreadId = 'staff-discussion';
  ticket.meta_thread_id = metaThreadId;
  current.network_key = 'network';
  const meta = {
    id: metaThreadId, guildId: 'guild', isThread: () => true, isDMBased: () => false, isSendable: () => true, send: vi.fn(), delete: vi.fn(),
  };
  fetchChannel.mockImplementation(async channelId => (channelId === metaThreadId ? meta : thread));
  (thread.delete as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('Discord unavailable'));
  await expect(deleteGuestData(current)).rejects.toThrow('Discord unavailable');
  expect(dbMock.webchat_sessions.update).not.toHaveBeenCalled();
  await deleteGuestData(current);
  expect(thread.delete).toHaveBeenCalledTimes(2);
  // The staff discussion stays for moderation, with a note that the guest deleted the conversation.
  expect(meta.delete).not.toHaveBeenCalled();
  expect(meta.send).toHaveBeenCalledWith(expect.objectContaining({ content: expect.stringContaining('deleted their support conversation'), allowedMentions: { parse: [] } }));
  expect(dbMock.user_tickets.update).toHaveBeenCalledWith({ where: { id: 'ticket' }, data: { status: 'CLOSED', closed_at: expect.any(Date), thread_id: null } });
  expect(dbMock.webchat_requests.deleteMany).toHaveBeenCalledWith({ where: { session_id: id } });
  // The browser's secret and the chosen name go. The network record stays so moderators can still ban it,
  // and the ticket row stays so retention removes the staff records.
  const { data } = dbMock.webchat_sessions.update.mock.calls[0][0] as { data: Record<string, unknown> };
  expect(data).toEqual({ secret_hash: expect.stringMatching(/^[a-f0-9]{64}$/), display_name: null });
  expect(data.secret_hash).not.toBe(current.secret_hash);
  expect(dbMock.user_tickets.deleteMany).not.toHaveBeenCalled();
  expect(dbMock.users.delete).not.toHaveBeenCalled();
});
it('removes a guest who never asked for help completely', async () => {
  current.ticket_id = null; current.started_at = null;
  await deleteGuestData(current);
  expect(dbMock.users.delete).toHaveBeenCalledWith({ where: { id: current.user_id } });
  expect(fetchChannel).not.toHaveBeenCalled();
});
it('refuses to delete a conversation that is still opening', async () => {
  current.ready_at = null;
  await expect(deleteGuestData(current)).rejects.toMatchObject({ status: 409 });
  expect(thread.delete).not.toHaveBeenCalled();
});

it('recovers a completed thread after a crash before readiness without creating another ticket', async () => {
  current.ready_at = null;
  Object.assign(ticket, { first_message_id: 'announcement' });
  expect((await guestState(current)).status).toBe('OPEN');
  expect(dbMock.webchat_sessions.update).toHaveBeenCalledWith(expect.objectContaining({ data: { ready_at: expect.any(Date), failed_at: null } }));
  expect(dbMock.user_tickets.create).not.toHaveBeenCalled();
});
it('reports an interrupted partial create instead of remaining in preparing forever', async () => {
  current.ready_at = null; current.started_at = new Date(Date.now() - 180000);
  expect((await guestState(current)).status).toBe('FAILED');
  expect(dbMock.user_tickets.create).not.toHaveBeenCalled();
});
it('revokes guest access before Discord work, even if Discord is unavailable', async () => {
  (thread.edit as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('offline'));
  await expect(resolveGuest(current, true)).rejects.toThrow('offline');
  expect(dbMock.webchat_sessions.update).toHaveBeenCalledWith({ where: { id }, data: { revoked_at: expect.any(Date) } });
  expect(dbMock.webchat_sessions.update.mock.invocationCallOrder[0]).toBeLessThan((thread.edit as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0]);
});

it('bounds advisory-lock holders so normal queries retain database pool capacity', async () => {
  const entered: number[] = [];
  const release: (() => void)[] = [];
  const jobs = Array.from({ length: 4 }, (_unused, index) => withGuestLock(`session-${index}`, async () => {
    entered.push(index);
    await new Promise<void>(resolve => { release.push(resolve); });
  }));
  await vi.waitFor(() => expect(entered).toHaveLength(3));
  release.splice(0).forEach(resolve => resolve());
  await vi.waitFor(() => expect(entered).toHaveLength(4));
  release.splice(0).forEach(resolve => resolve());
  await Promise.all(jobs);
});

it('moves only the bot welcome/setup out of the feed and restores intake from its pin beyond recent history', async () => {
  ticket.thread_id = 'presentation-thread';
  thread.id = ticket.thread_id;
  const setup = 'This is a webchat guest session. Replies here are shared with the visitor. Keep staff coordination in the meta thread.';
  const welcome = "Hey Ally (web guest), thank you for asking for assistance!\n\nYou've taken: \nTea\n\nYour issue: \nFeeling \\*anxious\\*\n\nSomeone from the team will be with you.";
  const message = (messageId: string, author: string, content: string) => ({
    id: messageId,
    embeds: [],
    content,
    cleanContent: content,
    author: { id: author, displayName: author },
    member: null,
    webhookId: null,
    system: false,
    attachments: new Collection(),
    createdAt: new Date(),
  });
  const messages = thread.messages as { fetch: ReturnType<typeof vi.fn>; fetchPins: ReturnType<typeof vi.fn> };
  messages.fetch.mockResolvedValue(new Collection([
    ['1', message('1', 'bot', setup)], ['2', message('2', 'bot', welcome)],
    ['3', message('3', 'helper', setup)], ['4', message('4', 'bot', 'An ordinary helper reply')],
  ]));
  const result = await guestMessages(current);
  expect(result.intake).toEqual({ triage: 'Tea', intro: 'Feeling *anxious*' });
  expect(result.messages.map(value => value.id)).toEqual(['3', '4']);
  expect(messages.fetchPins).not.toHaveBeenCalled();
  ticket.thread_id = 'long-presentation-thread'; thread.id = ticket.thread_id;
  messages.fetch.mockResolvedValue(new Collection([['4', message('4', 'helper', 'Still here with you')]]));
  messages.fetchPins.mockResolvedValue({ items: [{ message: message('2', 'bot', welcome) }], hasMore: false });
  expect((await guestMessages(current)).intake).toEqual(result.intake);
  expect(messages.fetchPins).toHaveBeenCalledWith({ limit: 50, cache: false });
});

it('permits only missing or expired sessions to be deliberately restarted', async () => {
  dbMock.webchat_sessions.findUnique.mockResolvedValueOnce(null);
  expect(await canRestartGuestSession('a'.repeat(64))).toBe(true);
  current.expires_at = new Date(0);
  expect(await canRestartGuestSession('a'.repeat(64))).toBe(true);
  current.revoked_at = new Date();
  expect(await canRestartGuestSession('a'.repeat(64))).toBe(false);
  current.revoked_at = null; current.expires_at = new Date(Date.now() + 86400000);
  expect(await canRestartGuestSession('a'.repeat(64))).toBe(false);
  current.expires_at = new Date(0); current.guild_id = 'other-guild';
  expect(await canRestartGuestSession('a'.repeat(64))).toBe(false);
  expect(dbMock.webchat_sessions.findUnique).toHaveBeenCalledWith({ where: { secret_hash: hashSecret('a'.repeat(64)) } });
});

it('reads compact pinned intake and privacy context without putting the helper card in the guest feed', async () => {
  ticket.thread_id = 'compact-intake-thread'; thread.id = ticket.thread_id;
  const card = {
    id: '100',
    author: { id: 'bot', displayName: 'TripBot' },
    content: '<@&team>',
    cleanContent: '@team',
    system: false,
    webhookId: null,
    member: null,
    attachments: new Collection(),
    createdAt: new Date(),
    embeds: [{
      title: 'Webchat request',
      footer: { text: 'Webchat · Replies in this thread are shown to the guest' },
      description: "**What they've taken**\n*Not provided*\n\n**Their issue**\nFeeling anxious",
      fields: [
        { name: 'Browser request', value: '#4 (resettable; not verified user history)' },
        { name: 'Local time at request', value: '2026-12-09 20:30 (UTC-05:00; browser-reported)' },
      ],
    }],
  };
  const messages = thread.messages as { fetch: ReturnType<typeof vi.fn>; fetchPins: ReturnType<typeof vi.fn> };
  messages.fetch.mockResolvedValue(new Collection([['100', card]]));
  const result = await guestMessages(current);
  expect(result.messages).toEqual([]);
  expect(result.intake).toEqual({
    triage: '',
    intro: 'Feeling anxious',
    sharedContext: {
      requestNumber: '#4 (resettable; not verified user history)', localTime: '2026-12-09 20:30 (UTC-05:00; browser-reported)',
    },
  });
  ticket.thread_id = 'compact-pinned-thread'; thread.id = ticket.thread_id;
  messages.fetch.mockResolvedValue(new Collection());
  messages.fetchPins.mockResolvedValue({ items: [{ message: card }], hasMore: false });
  expect((await guestMessages(current)).intake).toEqual(result.intake);
  ticket.thread_id = 'compact-escaped-thread'; thread.id = ticket.thread_id;
  card.embeds[0].description = "**What they've taken**\n\\*\\*Their issue\\*\\*\n\n**Their issue**\n\\*anxious\\*";
  card.embeds[0].fields = [];
  messages.fetch.mockResolvedValue(new Collection([['100', card]]));
  expect((await guestMessages(current)).intake).toEqual({ triage: '**Their issue**', intro: '*anxious*' });
});

it('does not let an older in-flight read cache over a Discord message event', async () => {
  ticket.thread_id = 'in-flight-message-thread'; thread.id = ticket.thread_id;
  const events = new EventEmitter();
  registerGuestChatEvents(events as Client);
  const messages = thread.messages as { fetch: ReturnType<typeof vi.fn> };
  let finishOldRead: (value: Collection<string, never>) => void = () => {};
  messages.fetch.mockImplementationOnce(() => new Promise(resolve => { finishOldRead = resolve; }));
  const oldRead = guestMessages(current);
  await vi.waitFor(() => expect(messages.fetch).toHaveBeenCalledOnce());
  events.emit('messageCreate', { channelId: ticket.thread_id });
  finishOldRead(new Collection());
  await oldRead;
  const text = 'Here to help';
  const reply = {
    id: '101',
    system: false,
    embeds: [],
    webhookId: null,
    content: text,
    cleanContent: text,
    author: { id: 'helper', displayName: 'Helper' },
    member: null,
    attachments: new Collection(),
    createdAt: new Date(),
  };
  messages.fetch.mockResolvedValue(new Collection([['101', reply]]));
  expect((await guestMessages(current)).messages).toEqual([expect.objectContaining({ text })]);
});

it.each(['ARCHIVED', 'OPEN', 'OWNED'])('permits a fresh request after an archived %s ticket', async status => {
  ticket.status = status; ticket.archived_at = new Date(0);
  expect(await canRestartGuestSession('a'.repeat(64))).toBe(true);
  ticket.user_id = 'other-guest';
  expect(await canRestartGuestSession('a'.repeat(64))).toBe(false);
});
it('keeps a team-resolved conversation open until its archive date, so it is not restarted', async () => {
  ticket.status = 'RESOLVED';
  expect(await canRestartGuestSession('a'.repeat(64))).toBe(false);
  ticket.archived_at = new Date(0);
  expect(await canRestartGuestSession('a'.repeat(64))).toBe(true);
});
it.each(['CLOSED'])('permits fresh intake after a %s conversation', async status => {
  ticket.status = status;
  expect(await canRestartGuestSession('a'.repeat(64))).toBe(true);
  current.revoked_at = new Date();
  expect(await canRestartGuestSession('a'.repeat(64))).toBe(false);
});
it.each(['DELETED'])('does not treat a %s ticket as restartable', async status => {
  ticket.status = status; ticket.archived_at = new Date(0);
  expect(await canRestartGuestSession('a'.repeat(64))).toBe(false);
});

it('does not restart an unfinished request into another ticket', async () => {
  current.ready_at = null;
  expect(await canRestartGuestSession('a'.repeat(64))).toBe(false);
  current.ready_at = new Date(); current.ticket_id = null;
  expect(await canRestartGuestSession('a'.repeat(64))).toBe(false);
});

it('checks the support setup before a visitor writes their request, caching the answer', async () => {
  const now = Date.now();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
  vi.stubGlobal('discordClient', { isReady: () => false });
  expect(await supportReady()).toBe(false);
  const allowed = { has: () => true };
  const channel = (channelId: string) => Object.assign(Object.create(TextChannel.prototype), { id: channelId, permissionsFor: () => allowed });
  const guild = {
    id: 'guild',
    channels: { fetch: vi.fn(async (channelId: string) => channel(channelId)) },
    members: { fetchMe: vi.fn(async () => ({})) },
    roles: { fetch: vi.fn(async () => ({})) },
  };
  vi.stubGlobal('discordClient', { isReady: () => true, guilds: { fetch: vi.fn(async () => guild) } });
  dbMock.discord_guilds.upsert.mockResolvedValue({ channel_tripsit: 'parent', channel_tripsitmeta: 'meta', role_tripsitter: 'team' } as never);
  // A failure is cached briefly, so a fixed setup shows quickly.
  expect(await supportReady()).toBe(false);
  clock.mockReturnValue(now + 16000);
  expect(await supportReady()).toBe(true);
  clock.mockReturnValue(now + 30000);
  expect(await supportReady()).toBe(true);
  expect(guild.members.fetchMe).toHaveBeenCalledTimes(1);
  allowed.has = () => false;
  clock.mockReturnValue(now + 90000);
  expect(await supportReady()).toBe(false);
  clock.mockRestore();
});

it('opens a conversation that was reported failed but whose thread was finished after all', async () => {
  current.ready_at = null; current.failed_at = new Date();
  Object.assign(ticket, { first_message_id: 'announcement' });
  expect(await canRestartGuestSession('a'.repeat(64))).toBe(false);
  expect((await guestState(current)).status).toBe('OPEN');
});
it('lets the visitor retry a failed request, deleting its partial thread first', async () => {
  current.ready_at = null; current.failed_at = new Date();
  expect(await canRestartGuestSession('a'.repeat(64))).toBe(true);
  await discardFailedRequest(current);
  expect(thread.delete).toHaveBeenCalledTimes(1);
  expect(dbMock.user_tickets.update).toHaveBeenCalledWith({ where: { id: 'ticket' }, data: { status: 'CLOSED', closed_at: expect.any(Date), thread_id: null } });
  // A conversation that did open is never discarded.
  current.failed_at = null; current.ready_at = new Date();
  await discardFailedRequest(current);
  expect(thread.delete).toHaveBeenCalledTimes(1);
});

it('keeps a team-resolved conversation open for the guest, as for Discord members', async () => {
  dbMock.user_tickets.update.mockImplementation((async (args: { data: Partial<typeof ticket> }) => {
    Object.assign(ticket, args.data); return ticket;
  }) as never);
  thread.client = { channels: { fetch: vi.fn(async () => null) } };
  let sessionExpiry = new Date(0);
  dbMock.webchat_sessions.update.mockImplementation((async (args: { data: { expires_at: Date } }) => {
    sessionExpiry = args.data.expires_at; return current;
  }) as never);
  // Opened a while ago: without a fresh clock it would archive a minute after being resolved.
  ticket.archived_at = new Date(Date.now() + 60000);
  await teamResolveGuest(current);
  const expiry = ticketExpiryDates();
  expect(dbMock.user_tickets.update).toHaveBeenCalledWith({
    where: { id: 'ticket' }, data: { status: 'RESOLVED', archived_at: expect.any(Date), deleted_at: expect.any(Date) },
  });
  expect(Math.abs(ticket.archived_at.getTime() - expiry.archivedAt.getTime())).toBeLessThan(5000);
  expect(dbMock.webchat_sessions.update).toHaveBeenCalledWith({ where: { id }, data: { expires_at: expect.any(Date) } });
  expect(Math.abs(sessionExpiry.getTime() - expiry.deletedAt.getTime())).toBeLessThan(5000);
  expect(thread.send).toHaveBeenCalledWith({ content: TEAM_RESOLVED_MESSAGE, allowedMentions: { parse: [] } });
  expect(thread.edit).not.toHaveBeenCalled();
  expect(await guestState(current)).toMatchObject({ status: 'RESOLVED', writable: true });
  dbMock.webchat_requests.findUnique.mockResolvedValue(null);
  expect(await sendGuestMessage(current, requestId, 'Still here')).toEqual({ messageId: '99', uncertain: false });
  // Resolving twice does not repeat the message; the guest's own "I'm good now!" then ends it.
  await teamResolveGuest(current);
  expect(thread.send).toHaveBeenCalledTimes(1);
  await resolveGuest(current);
  expect(ticket.status).toBe('CLOSED');
  expect(thread.edit).toHaveBeenCalledWith({ archived: true, locked: true });
  expect(await guestState(current)).toMatchObject({ status: 'CLOSED', writable: false });
});
