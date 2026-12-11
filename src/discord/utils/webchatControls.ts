import {
  ButtonInteraction, ChannelType, LabelBuilder, MessageFlags, ModalBuilder, PermissionFlagsBits, TextChannel, TextInputBuilder, TextInputStyle,
} from 'discord.js';
import { getOrCreateGuild } from '../../global/utils/dbRecords';
import {
  guestLabel, guestThread, guestTicket, noteToStaff, resolveGuest, teamResolveGuest, withGuestLock, WebchatError,
} from '../../api/v2/webchat/webchat.service';
import { banGuestSession } from '../../api/v2/webchat/webchat.moderation';
import { tripsitterButtons } from './tripsitme';
import { retagTicketChannelName, setTicketChannelName } from './ticketIcons';
import { awaitModal } from './awaitModal';

const F = f(__filename);
const UNAVAILABLE = 'This guest session is unavailable.';
const BAN_REASON = 'webchatBanReason';

/**
 * "Ban from webchat", on the request at the top of a guest's support thread. Asks why, then bans the network the
 * guest uses until a moderator removes it, and ends their conversation. For tripsitters and moderators.
 */
export async function guestBanButton(interaction: ButtonInteraction): Promise<void> {
  const modalId = `webchatBanSubmit~${interaction.id}`;
  await interaction.showModal(new ModalBuilder()
    .setCustomId(modalId)
    .setTitle('Ban from webchat')
    .addLabelComponents(new LabelBuilder()
      .setLabel('Why are you banning them?')
      .setDescription('Only staff see this. Anyone else on the same network loses webchat access too.')
      .setTextInputComponent(new TextInputBuilder()
        .setCustomId(BAN_REASON)
        .setStyle(TextInputStyle.Paragraph)
        .setMinLength(3)
        .setMaxLength(500)
        .setRequired(true))));
  const submit = await awaitModal(interaction, modal => modal.customId === modalId);
  await submit.deferReply({ flags: MessageFlags.Ephemeral });
  try {
    const [, target] = interaction.customId.split('~');
    const sessionId = target?.slice(4);
    const session = target?.startsWith('web:') && /^[0-9a-f-]{36}$/i.test(sessionId)
      ? await db.webchat_sessions.findUnique({ where: { id: sessionId } })
      : null;
    if (!session || !interaction.guild || session.guild_id !== interaction.guildId || interaction.guildId !== env.DISCORD_GUILD_ID) {
      await submit.editReply(UNAVAILABLE); return;
    }
    const config = await getOrCreateGuild(interaction.guild.id);
    const actor = await interaction.guild.members.fetch({ user: interaction.user.id, force: true });
    if (!actor.permissions.has(PermissionFlagsBits.BanMembers) && !(config.role_tripsitter && actor.roles.cache.has(config.role_tripsitter))) {
      await submit.editReply('Only tripsitters and moderators can ban someone from webchat.'); return;
    }
    const { ticket } = await guestTicket(session);
    if (![ticket.thread_id, ticket.meta_thread_id, config.channel_tripsitmeta].includes(interaction.channelId)) {
      await submit.editReply('Use this control in the guest’s support thread.'); return;
    }
    const reason = submit.fields.getTextInputValue(BAN_REASON).trim();
    const name = guestLabel(session.display_name ?? 'Visitor');
    let outcome: string;
    try {
      const { ban } = await banGuestSession(session, interaction.user.id, reason);
      outcome = `banned ${name} from webchat (ban ID: ${ban.id})`;
    } catch (error) {
      if (!(error instanceof WebchatError)) throw error;
      // Older sessions may have no network on record: this browser is still blocked below.
      outcome = `blocked ${name}'s browser from webchat. No network was recorded, so others on it aren't affected`;
    }
    try {
      await resolveGuest(session, true);
    } catch {
      // The ban is already in force; the thread can be closed by hand.
      log.error(F, 'A webchat ban could not close the conversation.');
    }
    await noteToStaff(session.guild_id, ticket, `${actor.displayName} ${outcome}. Reason: ${reason}`);
    await submit.editReply(`Done: ${outcome}. A moderator can lift a network ban with /webchat unban.`);
  } catch {
    await submit.editReply('The ban could not be completed. Check /webchat bans before trying again.');
  }
}

/** Routes only guest variants of the existing helper controls. No guest is a GuildMember. */
export default async function guestHelperButton(interaction: ButtonInteraction): Promise<void> {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  try {
    const [action, target] = interaction.customId.split('~');
    const sessionId = target?.slice(4);
    if (!target?.startsWith('web:') || !/^[0-9a-f-]{36}$/i.test(sessionId) || interaction.guildId !== env.DISCORD_GUILD_ID || !interaction.guild) {
      await interaction.editReply(UNAVAILABLE); return;
    }
    const session = await db.webchat_sessions.findUnique({ where: { id: sessionId } });
    if (!session || session.guild_id !== interaction.guildId) { await interaction.editReply(UNAVAILABLE); return; }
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
