import { PermissionFlagsBits, TextChannel } from 'discord.js';
import guestHelperButton, { guestBanButton } from '../../utils/webchatControls';
import { dbMock } from '../../../vitest/utils/mockDb';

const mocks = vi.hoisted(() => ({
  ticket: vi.fn(), thread: vi.fn(), resolve: vi.fn(), teamResolve: vi.fn(), lock: vi.fn(), rename: vi.fn(), buttons: vi.fn(), note: vi.fn(), ban: vi.fn(),
}));
vi.mock('../../../api/v2/webchat/webchat.service', () => ({
  guestTicket: mocks.ticket,
  guestThread: mocks.thread,
  resolveGuest: mocks.resolve,
  teamResolveGuest: mocks.teamResolve,
  withGuestLock: mocks.lock,
  guestLabel: (name: string) => name,
  noteToStaff: mocks.note,
  WebchatError: class extends Error { constructor(public status: number, message: string) { super(message); } },
}));
vi.mock('../../../api/v2/webchat/webchat.moderation', () => ({ banGuestSession: mocks.ban }));
vi.mock('../../utils/tripsitme', () => ({ tripsitterButtons: mocks.buttons }));
vi.mock('../../utils/ticketIcons', async original => ({ ...await original<object>(), setTicketChannelName: mocks.rename }));
const id = '11111111-1111-4111-8111-111111111111';
const UNAVAILABLE = 'This guest session is unavailable.';
const session = { id, guild_id: 'guild', display_name: 'Guest' };
let row: { id: string; meta_thread_id: string | null };
const metaSend = vi.fn();
const createMeta = vi.fn();
const fetchChannel = vi.fn();
const fetchActor = vi.fn();
const memberHas = vi.fn();
const permission = vi.fn();
const thread = { id: 'support', name: 'Support' };
let channel: { isSendable: () => boolean; send: typeof metaSend; threads: { create: typeof createMeta } };
const setup = (action = 'tripsitmeOwned', changes: object = {}) => ({
  customId: `${action}~web:${id}`,
  guildId: 'guild',
  channelId: 'meta',
  user: { id: 'helper' },
  guild: { members: { fetch: fetchActor }, channels: { fetch: fetchChannel } },
  deferReply: vi.fn(),
  editReply: vi.fn(),
  ...changes,
});
beforeEach(() => {
  vi.stubGlobal('env', { ...env, DISCORD_GUILD_ID: 'guild' });
  row = { id: 'ticket', meta_thread_id: null };
  dbMock.webchat_sessions.findUnique.mockResolvedValue(session as never);
  dbMock.discord_guilds.upsert.mockResolvedValue({ channel_tripsitmeta: 'meta', role_tripsitter: 'team', role_helper: 'helper' } as never);
  mocks.ticket.mockResolvedValue({ ticket: row }); mocks.thread.mockResolvedValue(thread);
  mocks.lock.mockImplementation(async (_id: string, fn: () => Promise<void>) => fn());
  mocks.rename.mockReset(); mocks.buttons.mockReturnValue({});
  permission.mockReturnValue(true); memberHas.mockReturnValue(false);
  fetchActor.mockResolvedValue({ displayName: 'Helper', permissions: { has: permission }, roles: { cache: { has: memberHas } } });
  metaSend.mockReset(); createMeta.mockReset();
  createMeta.mockResolvedValue({ id: 'staff-thread', send: metaSend });
  channel = { isSendable: () => true, send: metaSend, threads: { create: createMeta } };
  Object.setPrototypeOf(channel, TextChannel.prototype);
  fetchChannel.mockReset(); fetchChannel.mockResolvedValue(channel);
});
afterEach(() => vi.unstubAllGlobals());

it.each([{ guildId: 'other' }, { guild: null }, { customId: 'tripsitmeOwned~wrong' }])('denies invalid guild/session context: %o', async change => {
  const i = setup('tripsitmeOwned', change); await guestHelperButton(i as never);
  expect(i.editReply).toHaveBeenCalledWith(UNAVAILABLE);
});
it('denies missing sessions and sessions for another guild', async () => {
  dbMock.webchat_sessions.findUnique.mockResolvedValueOnce(null);
  const i = setup(); await guestHelperButton(i as never);
  expect(i.editReply).toHaveBeenCalledWith(UNAVAILABLE);
  dbMock.webchat_sessions.findUnique.mockResolvedValueOnce({ ...session, guild_id: 'other' } as never);
  await guestHelperButton(i as never); expect(mocks.lock).not.toHaveBeenCalled();
});
it('denies ordinary members and controls copied outside coordination', async () => {
  permission.mockReturnValue(false);
  const i = setup(); await guestHelperButton(i as never);
  expect(i.editReply).toHaveBeenCalledWith('Only the support team can use this control.');
  permission.mockReturnValue(true);
  const other = setup('tripsitmeOwned', { channelId: 'other' }); await guestHelperButton(other as never);
  expect(other.editReply).toHaveBeenCalledWith('Use this control in the support coordination room.');
});
it('uses fresh actor membership and supports helper-role authorization', async () => {
  permission.mockReturnValue(false); memberHas.mockReturnValue(true);
  const i = setup(); await guestHelperButton(i as never);
  expect(fetchActor).toHaveBeenCalledWith({ user: 'helper', force: true });
  expect(dbMock.user_tickets.update).toHaveBeenCalledWith({ where: { id: 'ticket' }, data: { status: 'OWNED' } });
  expect(metaSend).toHaveBeenCalledWith(expect.objectContaining({ content: expect.stringContaining('<#support>') }));
});
it('revokes a blocked guest\'s access through the shared service', async () => {
  const i = setup('webchatBlock'); await guestHelperButton(i as never);
  expect(mocks.resolve).toHaveBeenCalledWith(session, true);
  expect(i.editReply).toHaveBeenCalledWith('Guest access revoked.');
});
it('resolves without ending the guest\'s chat, and tells the team the guest can still reply', async () => {
  const i = setup('tripsitmeTeamClose'); await guestHelperButton(i as never);
  expect(mocks.teamResolve).toHaveBeenCalledWith(session);
  expect(mocks.resolve).not.toHaveBeenCalled();
  expect(metaSend).toHaveBeenCalledWith(expect.objectContaining({ content: expect.stringContaining('can still reply until they end the chat'), allowedMentions: { parse: [] } }));
  expect(i.editReply).toHaveBeenCalledWith('Conversation resolved. The guest can still reply until they end the chat.');
});
it('creates and records a private staff discussion, and reuses existing discussions', async () => {
  const i = setup('tripsitmeMeta'); await guestHelperButton(i as never);
  expect(createMeta).toHaveBeenCalledWith(expect.objectContaining({ type: 12, invitable: false }));
  expect(dbMock.user_tickets.update).toHaveBeenCalledWith({ where: { id: 'ticket' }, data: { meta_thread_id: 'staff-thread' } });
  expect(metaSend).toHaveBeenCalledWith(expect.objectContaining({ content: expect.stringContaining('not shown to the guest') }));
  row.meta_thread_id = 'existing'; await guestHelperButton(i as never); expect(createMeta).toHaveBeenCalledTimes(1);
});
it('fails safely for absent configuration, invalid discussion parents, and Discord errors', async () => {
  const i = setup('tripsitmeMeta');
  dbMock.discord_guilds.upsert.mockResolvedValueOnce({ channel_tripsitmeta: null } as never);
  await guestHelperButton(i as never);
  fetchChannel.mockResolvedValueOnce({}); await guestHelperButton(i as never);
  fetchActor.mockRejectedValueOnce(new Error('offline')); await guestHelperButton(i as never);
  expect(i.editReply).toHaveBeenCalledWith('This action could not be completed. Refresh the ticket state before trying again.');
});
it('sends scoped backup alerts and tolerates unavailable message destinations', async () => {
  row.meta_thread_id = 'existing'; const i = setup('tripsitmeBackup'); await guestHelperButton(i as never);
  expect(fetchChannel).toHaveBeenCalledWith('existing');
  expect(metaSend).toHaveBeenCalledWith(expect.objectContaining({ allowedMentions: { parse: [], roles: ['team', 'helper'] } }));
  channel.isSendable = () => false; await guestHelperButton(setup() as never);
  await guestHelperButton(i as never); expect(i.editReply).toHaveBeenCalledWith('Done.');
});
it('uses a safe fallback name and rejects unknown actions', async () => {
  dbMock.webchat_sessions.findUnique.mockResolvedValueOnce({ ...session, display_name: null } as never);
  const i = setup('unknown'); await guestHelperButton(i as never);
  expect(i.editReply).toHaveBeenCalledWith('This action could not be completed. Refresh the ticket state before trying again.');
});

describe('Ban from webchat', () => {
  const submitReply = vi.fn();
  const banSetup = (changes: object = {}, reason = '  Spamming the form  ') => {
    submitReply.mockReset();
    const submit = {
      customId: 'webchatBanSubmit~click', deferReply: vi.fn(), editReply: submitReply, fields: { getTextInputValue: () => reason },
    };
    return {
      ...setup('webchatBan'),
      id: 'click',
      channelId: 'support',
      showModal: vi.fn(),
      awaitModalSubmit: vi.fn(async ({ filter }: { filter: (value: typeof submit) => boolean }) => (filter(submit) ? submit : new Promise(() => {}))),
      ...changes,
    };
  };
  beforeEach(() => {
    Object.assign(row, { thread_id: 'support' });
    mocks.ban.mockReset(); mocks.ban.mockResolvedValue({ ban: { id: 'ban-1' } });
    mocks.resolve.mockReset(); mocks.note.mockReset();
    // A tripsitter without Ban Members.
    permission.mockReturnValue(false); memberHas.mockImplementation(roleId => roleId === 'team');
  });
  it('asks why, then bans the guest’s network, ends their conversation and tells the team', async () => {
    const i = banSetup(); await guestBanButton(i as never);
    expect(i.showModal).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ custom_id: 'webchatBanSubmit~click', title: 'Ban from webchat' }) }));
    expect(mocks.ban).toHaveBeenCalledWith(session, 'helper', 'Spamming the form');
    expect(mocks.resolve).toHaveBeenCalledWith(session, true);
    expect(mocks.note).toHaveBeenCalledWith('guild', row, 'Helper banned Guest from webchat (ban ID: ban-1). Reason: Spamming the form');
    expect(submitReply).toHaveBeenCalledWith(expect.stringContaining('ban ID: ban-1'));
  });
  it('lets a moderator ban too', async () => {
    memberHas.mockReturnValue(false); permission.mockImplementation(flag => flag === PermissionFlagsBits.BanMembers);
    await guestBanButton(banSetup() as never);
    expect(mocks.ban).toHaveBeenCalled();
  });
  it('is not for helpers', async () => {
    memberHas.mockImplementation(roleId => roleId === 'helper');
    await guestBanButton(banSetup() as never);
    expect(submitReply).toHaveBeenCalledWith('Only tripsitters and moderators can ban someone from webchat.');
    expect(mocks.ban).not.toHaveBeenCalled();
    expect(mocks.resolve).not.toHaveBeenCalled();
  });
  it('works only in that guest’s threads', async () => {
    await guestBanButton(banSetup({ channelId: 'another-guests-thread' }) as never);
    expect(submitReply).toHaveBeenCalledWith('Use this control in the guest’s support thread.');
    expect(mocks.ban).not.toHaveBeenCalled();
  });
  it('still blocks the browser when no network was recorded', async () => {
    const { WebchatError } = await import('../../../api/v2/webchat/webchat.service');
    mocks.ban.mockRejectedValue(new WebchatError(409, 'No network'));
    await guestBanButton(banSetup() as never);
    expect(mocks.resolve).toHaveBeenCalledWith(session, true);
    expect(submitReply).toHaveBeenCalledWith(expect.stringContaining('No network was recorded'));
  });
  it('reports the ban once it is in force, even if closing the conversation fails', async () => {
    mocks.resolve.mockRejectedValue(new Error('Discord unavailable'));
    await guestBanButton(banSetup() as never);
    expect(mocks.note).toHaveBeenCalled();
    expect(submitReply).toHaveBeenCalledWith(expect.stringContaining('Done: banned Guest from webchat'));
  });
  it('bans nobody when the ban itself fails', async () => {
    mocks.ban.mockRejectedValue(new Error('database down'));
    await guestBanButton(banSetup() as never);
    expect(mocks.resolve).not.toHaveBeenCalled();
    expect(submitReply).toHaveBeenCalledWith('The ban could not be completed. Check /webchat bans before trying again.');
  });
  it('refuses a control for a session that is gone', async () => {
    dbMock.webchat_sessions.findUnique.mockResolvedValueOnce(null);
    await guestBanButton(banSetup() as never);
    expect(submitReply).toHaveBeenCalledWith(UNAVAILABLE);
    expect(mocks.ban).not.toHaveBeenCalled();
  });
});
