import {
  SlashCommandBuilder, SlashCommandSubcommandBuilder, PermissionFlagsBits, MessageFlags, ChannelType, ChatInputCommandInteraction,
} from 'discord.js';
import type { webchat_mode } from '@db/tripbot';
import { SlashCommand } from '../../@types/commandDef';
import { banGuestNetwork, setWebchatMode, webchatMode } from '../../../api/v2/webchat/webchat.moderation';
import { resolveGuest, WebchatError } from '../../../api/v2/webchat/webchat.service';

const ephemeral = (command: SlashCommandSubcommandBuilder) => command.addBooleanOption(option => option
  .setName('ephemeral').setDescription('Set to False to show the response to everyone'));

async function ban(interaction: ChatInputCommandInteraction): Promise<string> {
  if (interaction.options.getBoolean('confirm') !== true) return 'Set confirm:True to block this network. Other people sharing it may also lose access.';
  const threadId = interaction.options.getChannel('thread')?.id ?? interaction.channelId;
  const result = await banGuestNetwork(threadId, interaction.user.id, interaction.options.getString('reason') ?? undefined);
  // The durable block must succeed independently of Discord cleanup; keep cookie-owned privacy access available.
  try {
    await resolveGuest(result.session);
  } catch {
    return `Network blocked (ban ID: ${result.ban.id}). The conversation could not be closed; the access block is already active.`;
  }
  return `Network blocked (ban ID: ${result.ban.id}). This survives cookie clearing and remains until unbanned. Shared networks may affect other visitors.`;
}

async function run(interaction: ChatInputCommandInteraction): Promise<string> {
  const action = interaction.options.getSubcommand();
  if (action === 'ban') return ban(interaction);
  if (action === 'unban') {
    const id = interaction.options.getString('id', true);
    if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id)) return 'Enter a valid ban ID from /webchat bans.';
    const result = await db.webchat_bans.deleteMany({ where: { id, guild_id: interaction.guildId as string } });
    return result.count ? 'Network ban removed. Closed conversations remain closed.' : 'No matching network ban was found.';
  }
  if (action === 'bans') {
    const bans = await db.webchat_bans.findMany({ where: { guild_id: interaction.guildId as string }, orderBy: { created_at: 'desc' }, take: 10 });
    const lines = bans.map(row => [row.id, row.created_at.toISOString(), row.reason].filter(Boolean).join(' · ')).join('\n');
    return bans.length ? `Latest 10 network bans (ID · date UTC · reason):\n${lines}` : 'There are no active network bans.';
  }
  if (action === 'pause' || action === 'resume') {
    const mode: webchat_mode = action === 'resume' ? 'OPEN' : interaction.options.getString('mode', true) as webchat_mode;
    if (!['OPEN', 'NEW_REQUESTS_PAUSED', 'ALL_PAUSED'].includes(mode)) return 'Choose a valid pause mode.';
    await setWebchatMode(mode, interaction.user.id);
    return `Webchat mode: ${mode}. Privacy access and deletion remain available.`;
  }
  const mode = await webchatMode();
  const count = await db.webchat_bans.count({ where: { guild_id: interaction.guildId as string } });
  return `Webchat mode: ${mode}. Active network bans: ${count}. WEBCHAT_ENABLED: ${process.env.WEBCHAT_ENABLED === 'true'}.`;
}

export const dWebchat: SlashCommand = {
  data: new SlashCommandBuilder().setName('webchat').setDescription('Protect the webchat support team')
    .setIntegrationTypes([0])
    .setContexts([0])
    .setDefaultMemberPermissions(PermissionFlagsBits.BanMembers)
    .addSubcommand(command => ephemeral(command.setName('status').setDescription('Show pause mode and active ban count')))
    .addSubcommand(command => ephemeral(command.setName('pause').setDescription('Pause new requests or all guest messaging')
      .addStringOption(option => option.setName('mode').setDescription('What should be paused?').setRequired(true)
        .addChoices({ name: 'New requests only', value: 'NEW_REQUESTS_PAUSED' }, { name: 'All guest messaging', value: 'ALL_PAUSED' }))))
    .addSubcommand(command => ephemeral(command.setName('resume').setDescription('Resume webchat')))
    .addSubcommand(command => ephemeral(command.setName('ban').setDescription('Block a guest network until unbanned; shared networks affect others')
      .addBooleanOption(option => option.setName('confirm').setDescription('Confirm that other people sharing this network may lose access').setRequired(true))
      .addChannelOption(option => option.setName('thread').setDescription('Guest support/staff thread; defaults to this thread').addChannelTypes(ChannelType.PrivateThread))
      .addStringOption(option => option.setName('reason').setDescription('Why? Shown to staff in /webchat bans').setMaxLength(500))))
    .addSubcommand(command => ephemeral(command.setName('bans').setDescription('List the latest 10 active network ban IDs')))
    .addSubcommand(command => ephemeral(command.setName('unban').setDescription('Remove a network ban by its ID')
      .addStringOption(option => option.setName('id').setDescription('Ban ID from /webchat bans').setRequired(true)))),
  async execute(interaction) {
    const privateReply = interaction.options.getBoolean('ephemeral') ?? true;
    await interaction.deferReply({ flags: privateReply ? MessageFlags.Ephemeral : undefined });
    try {
      if (!interaction.guild || interaction.guildId !== env.DISCORD_GUILD_ID) {
        await interaction.editReply('Webchat controls are only available in the configured support server.'); return false;
      }
      const actor = await interaction.guild.members.fetch({ user: interaction.user.id, force: true });
      if (!actor.permissions.has(PermissionFlagsBits.BanMembers)) {
        await interaction.editReply('You need the Ban Members permission to manage webchat.'); return false;
      }
      await interaction.editReply({ content: await run(interaction), allowedMentions: { parse: [] } });
      return true;
    } catch (error) {
      await interaction.editReply(error instanceof WebchatError ? error.message : 'The webchat action could not be confirmed. Check /webchat status or /webchat bans before retrying.');
      return false;
    }
  },
};
export default dWebchat;
