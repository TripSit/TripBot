import { user_tickets } from '@db/tripbot';
import { getOrCreateGuild } from '../../global/utils/dbRecords';

const ALREADY_GONE_CODES = new Set([10003, 10004, 10008]);

/**
 * Deletes a recorded support intake announcement message; ignores already-removed targets
 * and keeps other errors retryable.
 */
export async function deleteAnnouncementMessage(
  channelId: string,
  messageId: string,
  expectedGuildId?: string,
): Promise<void> {
  try {
    const channel = await discordClient.channels.fetch(channelId);
    if (!channel?.isTextBased() || channel.isDMBased()) return;
    if (expectedGuildId && channel.guildId !== expectedGuildId) return;
    await channel.messages.delete(messageId);
  } catch (error) {
    if (!ALREADY_GONE_CODES.has((error as { code?: number }).code ?? -1)) throw error;
  }
}

/**
 * Deletes the staff coordination announcement saved on a ticket.
 * Legacy guest rows without `first_message_channel_id` fall back to the guild's configured meta channel.
 */
export default async function deleteGuestAnnouncement(ticket: user_tickets): Promise<void> {
  if (!ticket.first_message_id) return;
  if (ticket.first_message_channel_id) {
    await deleteAnnouncementMessage(ticket.first_message_channel_id, ticket.first_message_id);
    return;
  }
  const session = await db.webchat_sessions.findUnique({ where: { ticket_id: ticket.id } });
  if (!session) return;
  const config = await getOrCreateGuild(session.guild_id);
  if (!config.channel_tripsitmeta) return;
  await deleteAnnouncementMessage(config.channel_tripsitmeta, ticket.first_message_id, session.guild_id);
}
