import deleteGuestAnnouncement from '../../utils/guestRetention';
import { dbMock } from '../../../vitest/utils/mockDb';

const fetchChannel = vi.fn();
const remove = vi.fn();
const ticket = { id: 'ticket', first_message_id: 'announcement' };
beforeEach(() => {
  dbMock.webchat_sessions.findUnique.mockResolvedValue({ guild_id: 'guild' } as never);
  dbMock.discord_guilds.upsert.mockResolvedValue({ channel_tripsitmeta: 'meta' } as never);
  fetchChannel.mockReset(); remove.mockReset();
  fetchChannel.mockResolvedValue({
    isTextBased: () => true, isDMBased: () => false, guildId: 'guild', messages: { delete: remove },
  });
  vi.stubGlobal('discordClient', { channels: { fetch: fetchChannel } });
});
afterEach(() => vi.unstubAllGlobals());
it('removes only the recorded guest announcement from the configured coordination channel', async () => {
  await deleteGuestAnnouncement(ticket as never);
  expect(fetchChannel).toHaveBeenCalledWith('meta'); expect(remove).toHaveBeenCalledWith('announcement');
});
it('ignores tickets without a recorded announcement or guest session', async () => {
  await deleteGuestAnnouncement({ ...ticket, first_message_id: null } as never);
  expect(dbMock.webchat_sessions.findUnique).not.toHaveBeenCalled();
  dbMock.webchat_sessions.findUnique.mockResolvedValueOnce(null);
  await deleteGuestAnnouncement(ticket as never); expect(remove).not.toHaveBeenCalled();
  expect(dbMock.webchat_sessions.findUnique).toHaveBeenCalledWith({ where: { ticket_id: 'ticket' } });
});
it('skips missing configuration or a destination outside the guild', async () => {
  dbMock.discord_guilds.upsert.mockResolvedValueOnce({ channel_tripsitmeta: null } as never);
  await deleteGuestAnnouncement(ticket as never);
  fetchChannel.mockResolvedValueOnce({ isTextBased: () => true, isDMBased: () => false, guildId: 'other' });
  await deleteGuestAnnouncement(ticket as never); expect(remove).not.toHaveBeenCalled();
  expect(fetchChannel).toHaveBeenCalledTimes(1);
});
const memberTicket = { id: 'member-ticket', first_message_id: 'member-msg', first_message_channel_id: 'member-meta' };
it('deletes a recorded announcement directly using first_message_channel_id without needing a webchat session', async () => {
  await deleteGuestAnnouncement(memberTicket as never);
  expect(dbMock.webchat_sessions.findUnique).not.toHaveBeenCalled();
  expect(fetchChannel).toHaveBeenCalledWith('member-meta');
  expect(remove).toHaveBeenCalledWith('member-msg');
});
it.each([
  null,
  { isTextBased: () => false, isDMBased: () => false },
  { isTextBased: () => true, isDMBased: () => true },
])('skips missing, non-text, or DM announcement channels: %o', async channel => {
  fetchChannel.mockResolvedValueOnce(channel);
  await expect(deleteGuestAnnouncement(memberTicket as never)).resolves.toBeUndefined();
  expect(remove).not.toHaveBeenCalled();
});
it.each([10003, 10004, 10008])('treats already-removed messages/channels/guilds as deleted: %s', async code => {
  fetchChannel.mockRejectedValueOnce({ code });
  await expect(deleteGuestAnnouncement(ticket as never)).resolves.toBeUndefined();
});
it('preserves retryability for unexpected Discord failure', async () => {
  fetchChannel.mockRejectedValueOnce(new Error('offline'));
  await expect(deleteGuestAnnouncement(ticket as never)).rejects.toThrow('offline');
});
