import {
  ButtonInteraction, ChannelType, MessageFlags, TextChannel,
} from 'discord.js';
import { getOrCreateGuild } from '../../global/utils/dbRecords';
import {
  guestLabel, guestThread, guestTicket, resolveGuest, teamResolveGuest, withGuestLock,
} from '../../api/v2/webchat/webchat.service';
import { tripsitterButtons } from './tripsitme';
import { retagTicketChannelName, setTicketChannelName } from './ticketIcons';

/** Routes only guest variants of the existing helper controls. No guest is a GuildMember. */
export default async function guestHelperButton(interaction: ButtonInteraction): Promise<void> {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  try {
    const [action, target] = interaction.customId.split('~');
    const sessionId = target?.slice(4);
    if (!target?.startsWith('web:') || !/^[0-9a-f-]{36}$/i.test(sessionId) || interaction.guildId !== env.DISCORD_GUILD_ID || !interaction.guild) {
      await interaction.editReply('This guest session is unavailable.'); return;
    }
    const session = await db.webchat_sessions.findUnique({ where: { id: sessionId } });
    if (!session || session.guild_id !== interaction.guildId) { await interaction.editReply('This guest session is unavailable.'); return; }
    const { guild } = interaction;
    const config = await getOrCreateGuild(interaction.guildId);
    const coordinationId = config.channel_tripsitmeta;
    if (!coordinationId) throw new Error('No coordination channel');
    const actor = await interaction.guild.members.fetch({ user: interaction.user.id, force: true });
    if (!actor.permissions.has('ManageThreads') && ![config.role_tripsitter, config.role_helper].some(id => id && actor.roles.cache.has(id))) {
      await interaction.editReply('Only the support team can use this control.'); return;
    }
    const { ticket } = await guestTicket(session);
    if (![config.channel_tripsitmeta, ticket.meta_thread_id].includes(interaction.channelId)) {
      await interaction.editReply('Use this control in the support coordination room.'); return;
    }
    if (action === 'webchatBlock') {
      await resolveGuest(session, true);
      await interaction.editReply('Guest access revoked.'); return;
    }
    if (action === 'tripsitmeTeamClose') {
      await teamResolveGuest(session);
      const meta = await guild.channels.fetch(ticket.meta_thread_id ?? coordinationId);
      if (meta?.isSendable()) {
        await meta.send({
          content: `${actor.displayName} has indicated that ${guestLabel(session.display_name ?? 'Visitor')} no longer needs help. The guest can still reply until they end the chat.`,
          allowedMentions: { parse: [] },
        });
      }
      await interaction.editReply('Conversation resolved. The guest can still reply until they end the chat.'); return;
    }
    await withGuestLock(session.id, async () => {
      const current = await guestTicket(session, true);
      const thread = await guestThread(session, true);
      const name = guestLabel(session.display_name ?? 'Visitor');
      if (action === 'tripsitmeOwned') {
        await db.user_tickets.update({ where: { id: ticket.id }, data: { status: 'OWNED' } });
        await setTicketChannelName(thread, retagTicketChannelName(thread.name, 'inProgress'));
        const meta = await guild.channels.fetch(current.ticket.meta_thread_id ?? coordinationId);
        if (meta?.isSendable()) await meta.send({ content: `${actor.displayName} is helping in <#${thread.id}>.`, allowedMentions: { parse: [] } });
      } else if (action === 'tripsitmeMeta') {
        if (current.ticket.meta_thread_id) return;
        const parent = await guild.channels.fetch(coordinationId);
        if (!(parent instanceof TextChannel)) throw new Error('No coordination channel');
        const meta = await parent.threads.create({
          name: `${session.display_name} (web) staff discussion`.slice(0, 100), type: ChannelType.PrivateThread, invitable: false, autoArchiveDuration: 1440,
        });
          // Persist before sending so a failed send never causes another thread on retry.
        await db.user_tickets.update({ where: { id: ticket.id }, data: { meta_thread_id: meta.id } });
        await meta.send({ content: `Staff coordination for ${name}. Replies here are not shown to the guest. Support thread: <#${thread.id}>`, components: [tripsitterButtons(`web:${session.id}`, { includeMeta: false })], allowedMentions: { parse: [] } });
      } else if (action === 'tripsitmeBackup') {
        const meta = await guild.channels.fetch(current.ticket.meta_thread_id ?? coordinationId);
        const roles = [config.role_tripsitter, config.role_helper].filter((id): id is string => Boolean(id));
        const team = roles.map(id => `<@&${id}>`).join(' ');
        if (meta?.isSendable()) await meta.send({ content: `${team} ${actor.displayName} needs backup in <#${thread.id}>. Please read the conversation first.`, allowedMentions: { parse: [], roles } });
      } else throw new Error('Unknown guest control');
    });
    await interaction.editReply('Done.');
  } catch {
    await interaction.editReply('This action could not be completed. Refresh the ticket state before trying again.');
  }
}
