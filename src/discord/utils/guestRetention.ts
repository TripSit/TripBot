import { user_tickets } from '@db/tripbot';
import { getOrCreateGuild } from '../../global/utils/dbRecords';

/** Guest announcements contain only a thread link; remove that link during thread cleanup too. */
export default async function deleteGuestAnnouncement(ticket: user_tickets): Promise<void> {
  if (!ticket.first_message_id) return;
  const session = await db.webchat_sessions.findUnique({ where: { ticket_id: ticket.id } });
  if (!session) return;
  const config = await getOrCreateGuild(session.guild_id);
  if (!config.channel_tripsitmeta) return;
  try {
    const channel = await discordClient.channels.fetch(config.channel_tripsitmeta);
    if (channel?.isTextBased() && !channel.isDMBased() && channel.guildId === session.guild_id) {
      await channel.messages.delete(ticket.first_message_id);
    }
  } catch (error) {
    if (![10003, 10008].includes((error as { code: number }).code)) throw error;
  }
}
