import { TextChannel } from 'discord.js';
import guestHelperButton from '../../utils/webchatControls';
import { dbMock } from '../../../vitest/utils/mockDb';

const mocks = vi.hoisted(() => ({
  ticket: vi.fn(), thread: vi.fn(), resolve: vi.fn(), teamResolve: vi.fn(), lock: vi.fn(), rename: vi.fn(), buttons: vi.fn(),
}));
vi.mock('../../../api/v2/webchat/webchat.service', () => ({
  guestTicket: mocks.ticket,
  guestThread: mocks.thread,
  resolveGuest: mocks.resolve,
  teamResolveGuest: mocks.teamResolve,
  withGuestLock: mocks.lock,
  guestLabel: (name: string) => name,
}));
vi.mock('../../utils/tripsitme', () => ({ tripsitterButtons: mocks.buttons }));
vi.mock('../../utils/ticketIcons', async original => ({ ...await original<object>(), setTicketChannelName: mocks.rename }));
const id = '11111111-1111-4111-8111-111111111111';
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
  expect(i.editReply).toHaveBeenCalledWith('This guest session is unavailable.');
});
it('denies missing sessions and sessions for another guild', async () => {
  dbMock.webchat_sessions.findUnique.mockResolvedValueOnce(null);
  const i = setup(); await guestHelperButton(i as never);
  expect(i.editReply).toHaveBeenCalledWith('This guest session is unavailable.');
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
