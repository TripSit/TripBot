import {
  ButtonInteraction, ChannelType, GuildMember, LabelBuilder, MessageFlags, ModalBuilder, ModalSubmitInteraction, PermissionFlagsBits,
  StringSelectMenuBuilder, TextChannel, TextInputBuilder, TextInputStyle,
} from 'discord.js';
import type { discord_guilds, webchat_mode } from '@db/tripbot';
import { getOrCreateGuild } from '../../global/utils/dbRecords';
import {
  GuestSession, guestLabel, guestThread, guestTicket, noteToStaff, requestGuestAttention, resolveGuest, teamResolveGuest, withGuestLock, WebchatError,
} from '../../api/v2/webchat/webchat.service';
import { guestPageOpen } from '../../api/v2/webchat/webchat.stream';
import {
  alertModerators, banGuestSession, describePause, PAUSE_LENGTHS, setWebchatMode, webchatControl,
} from '../../api/v2/webchat/webchat.moderation';
import { guestModerationButtons, tripsitterButtons } from './tripsitme';
import { retagTicketChannelName, setTicketChannelName } from './ticketIcons';
import { awaitModal } from './awaitModal';

const F = f(__filename);
const UNAVAILABLE = 'This guest session is unavailable.';
const BAN_REASON = 'webchatBanReason';
const PAUSE_LENGTH = 'webchatPauseLength';
const PAUSE_MODE = 'webchatPauseMode';
const PAUSE_REASON = 'webchatPauseReason';

type GuestControl = { session: GuestSession; config: discord_guilds; actor: GuildMember };
type Allowed = (actor: GuildMember, config: discord_guilds) => boolean;

/**
 * The guest a webchat button is for, and the member who pressed it, when `allowed` lets them use it. Otherwise
 * answers through `reply` (the deferred button, or the form it opened) with `refusal` and returns null.
 */
async function guestControl(
  interaction: ButtonInteraction,
  reply: ButtonInteraction | ModalSubmitInteraction,
  allowed: Allowed,
  refusal: string,
): Promise<GuestControl | null> {
  const [, target] = interaction.customId.split('~');
  const sessionId = target?.slice(4);
  const session = target?.startsWith('web:') && /^[0-9a-f-]{36}$/i.test(sessionId)
    ? await db.webchat_sessions.findUnique({ where: { id: sessionId } })
    : null;
  if (!session || !interaction.guild || session.guild_id !== interaction.guildId || interaction.guildId !== env.DISCORD_GUILD_ID) {
    await reply.editReply(UNAVAILABLE); return null;
  }
  const config = await getOrCreateGuild(interaction.guild.id);
  const actor = await interaction.guild.members.fetch({ user: interaction.user.id, force: true });
  if (!allowed(actor, config)) {
    await reply.editReply(refusal); return null;
  }
  return { session, config, actor };
}

const hasRole = (actor: GuildMember, id: string | null) => Boolean(id && actor.roles.cache.has(id));
// Banning and pausing: tripsitters and members with Ban Members.
const moderates: Allowed = (actor, config) => actor.permissions.has(PermissionFlagsBits.BanMembers) || hasRole(actor, config.role_tripsitter);
// Getting a guest's attention: anyone on the support team, as for the team's other buttons.
const supports: Allowed = (actor, config) => actor.permissions.has(PermissionFlagsBits.ManageThreads)
  || hasRole(actor, config.role_tripsitter) || hasRole(actor, config.role_helper);

const guestModerator = (interaction: ButtonInteraction, submit: ModalSubmitInteraction) => guestControl(
  interaction,
  submit,
  moderates,
  'Only tripsitters and moderators can use webchat moderation.',
);

/**
 * "Get their attention", beside Ban from webchat: for a guest who has gone quiet, perhaps in another tab. Their page
 * plays a sound and flashes its tab until they come back, and a note in the thread asks if they're still there.
 */
export async function guestAttentionButton(interaction: ButtonInteraction): Promise<void> {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  try {
    const allowed = await guestControl(interaction, interaction, supports, 'Only the support team can use this control.');
    if (!allowed) return;
    const { session, config } = allowed;
    const { ticket } = await guestTicket(session);
    if (![ticket.thread_id, ticket.meta_thread_id, config.channel_tripsitmeta].includes(interaction.channelId)) {
      await interaction.editReply('Use this control in the guest’s support thread.'); return;
    }
    const wait = await requestGuestAttention(session, allowed.actor.displayName);
    if (wait !== null) {
      await interaction.editReply(`Someone asked for their attention moments ago. Try again in ${wait} seconds.`); return;
    }
    await interaction.editReply(guestPageOpen(session.id)
      ? 'Done: their page is open, so it’s playing a sound and flashing its tab until they look. A note in the thread asks if they’re still there.'
      : 'Done, but their page isn’t connected right now, so they may have closed it. If they come back within two minutes it will still alert them, and the note in the thread asks if they’re still there.');
  } catch (error) {
    await interaction.editReply(error instanceof WebchatError
      ? 'This conversation has ended, so their page can’t be alerted.'
      : 'Their attention could not be requested. Try again in a moment.');
  }
}

/**
 * "Ban from webchat", on the guest's request in their support thread and the team's announcement. Asks why, then
 * bans the network the guest uses until a moderator removes it, ends their conversation, and alerts moderators.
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
    const allowed = await guestModerator(interaction, submit);
    if (!allowed) return;
    const { session, config, actor } = allowed;
    const { ticket } = await guestTicket(session);
    if (![ticket.thread_id, ticket.meta_thread_id, config.channel_tripsitmeta].includes(interaction.channelId)) {
      await submit.editReply('Use this control in the guest’s support thread.'); return;
    }
    const reason = submit.fields.getTextInputValue(BAN_REASON).trim();
    const name = guestLabel(session.display_name ?? 'Visitor');
    let outcome: string;
    let unban = '';
    try {
      const { ban } = await banGuestSession(session, interaction.user.id, reason);
      outcome = `banned ${name} from webchat (ban ID: ${ban.id})`;
      unban = `\nA moderator can lift it with \`/webchat unban id:${ban.id}\`.`;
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
    const thread = ticket.thread_id ? `\n**Support thread:** <#${ticket.thread_id}>` : '';
    await alertModerators(session.guild_id, `🚫 **Webchat ban:** ${actor.displayName} ${outcome}.\n**Reason:** ${reason}${thread}${unban}`);
    await submit.editReply(`Done: ${outcome}. Moderators have been told.`);
  } catch {
    await submit.editReply('The ban could not be completed. Check /webchat bans before trying again.');
  }
}

/**
 * "Pause webchat", beside Ban from webchat. Stops new requests (or all of webchat) for a set time, for when someone
 * banned comes straight back from another network. It ends by itself; moderators are alerted and can resume early.
 */
export async function guestPauseButton(interaction: ButtonInteraction): Promise<void> {
  const modalId = `webchatPauseSubmit~${interaction.id}`;
  await interaction.showModal(new ModalBuilder()
    .setCustomId(modalId)
    .setTitle('Pause webchat')
    .addLabelComponents(
      new LabelBuilder()
        .setLabel('For how long?')
        .setDescription('Webchat opens again by itself afterwards.')
        .setStringSelectMenuComponent(new StringSelectMenuBuilder()
          .setCustomId(PAUSE_LENGTH)
          .setRequired(true)
          .addOptions(PAUSE_LENGTHS.map(length => ({ label: length.name, value: String(length.minutes), default: length.minutes === 60 })))),
      new LabelBuilder()
        .setLabel('What should stop?')
        .setStringSelectMenuComponent(new StringSelectMenuBuilder()
          .setCustomId(PAUSE_MODE)
          .setRequired(true)
          .addOptions(
            {
              label: 'New requests', description: 'People already talking to the team can carry on.', value: 'NEW_REQUESTS_PAUSED', default: true,
            },
            { label: 'Everything', description: 'Open conversations are paused too.', value: 'ALL_PAUSED' },
          )),
      new LabelBuilder()
        .setLabel('Why? (optional)')
        .setDescription('Moderators see this.')
        .setTextInputComponent(new TextInputBuilder()
          .setCustomId(PAUSE_REASON)
          .setStyle(TextInputStyle.Paragraph)
          .setMaxLength(500)
          .setRequired(false)),
    ));
  const submit = await awaitModal(interaction, modal => modal.customId === modalId);
  await submit.deferReply({ flags: MessageFlags.Ephemeral });
  try {
    const allowed = await guestModerator(interaction, submit);
    if (!allowed) return;
    const { session, actor } = allowed;
    const current = await webchatControl();
    if (current.mode !== 'OPEN') {
      const ends = current.until ? `until <t:${Math.floor(current.until.getTime() / 1000)}:t>` : 'until a moderator resumes it';
      await submit.editReply(`Webchat is already paused ${ends}. A moderator can change that with /webchat pause or /webchat resume.`);
      return;
    }
    const length = PAUSE_LENGTHS.find(option => String(option.minutes) === submit.fields.getStringSelectValues(PAUSE_LENGTH)[0]);
    const mode = submit.fields.getStringSelectValues(PAUSE_MODE)[0] as webchat_mode;
    if (!length || !['NEW_REQUESTS_PAUSED', 'ALL_PAUSED'].includes(mode)) { await submit.editReply('Choose how long and what to pause.'); return; }
    const until = new Date(Date.now() + length.minutes * 60 * 1000);
    await setWebchatMode(mode, interaction.user.id, until);
    const pause = describePause(mode, until, length.name);
    const reason = submit.fields.getTextInputValue(PAUSE_REASON).trim() || 'None given';
    const { ticket } = await guestTicket(session);
    await noteToStaff(session.guild_id, ticket, `${actor.displayName} ${pause}.`);
    await alertModerators(
      session.guild_id,
      `⏸️ **Webchat paused:** ${actor.displayName} ${pause}.\n**Reason:** ${reason}\nResume early with \`/webchat resume\`.`,
    );
    await submit.editReply(`Done: ${pause}. Moderators have been told.`);
  } catch {
    await submit.editReply('Webchat could not be paused. Check /webchat status before trying again.');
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
        await meta.send({ content: `Staff coordination for ${name}. Replies here are not shown to the guest. Support thread: <#${thread.id}>`, components: [tripsitterButtons(`web:${session.id}`, { includeMeta: false }), guestModerationButtons(`web:${session.id}`)], allowedMentions: { parse: [] } });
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
