import {
  ChannelType, ChatInputCommandInteraction, PermissionFlagsBits, SlashCommandSubcommandGroupBuilder,
} from 'discord.js';
import {
  clearRosterRoles, LEGACY_ROSTER, refreshRoster, rosterContent, rosterPayload, rosterRoleIds, setRosterRoles,
  withRosterQueue,
} from './teamRoster';

const F = f(__filename);

const ephemeral = (command: import('discord.js').SlashCommandSubcommandBuilder) => command.addBooleanOption(
  option => option.setName('ephemeral').setDescription('Set to False to show the response to everyone'),
);

export function rosterCommands(group: SlashCommandSubcommandGroupBuilder): SlashCommandSubcommandGroupBuilder {
  return group.setName('roster').setDescription('Manage the automatically updated roster')
    .addSubcommand(command => ephemeral(command.setName('create')
      .setDescription('Post the team roster in this channel and keep it updated')))
    .addSubcommand(command => ephemeral(command.setName('refresh').setDescription('Refresh the linked roster now')))
    .addSubcommand(command => ephemeral(command.setName('unlink')
      .setDescription('Stop updating the roster and leave its message in place')));
}

export async function executeTeamRoster(interaction: ChatInputCommandInteraction): Promise<boolean> {
  if (!interaction.guild || interaction.guildId !== env.DISCORD_GUILD_ID
      || !interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
    await interaction.editReply('This command requires Manage Server in the configured team server.');
    return false;
  }
  log.info(F, 'Team roster command invoked.');
  const { guild } = interaction;
  try {
    const result = await withRosterQueue(guild.id, async () => {
      const existing = await db.team_rosters.findUnique({ where: { guild_id: guild.id } });
      const action = interaction.options.getSubcommand();
      if (action === 'refresh') {
        if (!existing) return 'No roster is linked.';
        await refreshRoster(guild);
        return 'Roster refreshed.';
      }
      if (action === 'unlink') {
        if (!existing) return 'No roster is linked.';
        await db.team_rosters.delete({ where: { guild_id: guild.id } });
        clearRosterRoles(guild.id);
        return 'Roster unlinked. Its message was left in place.';
      }
      if (existing) return 'A roster is already linked. Use /team roster unlink before creating another.';
      const channel = await guild.channels.fetch(interaction.channelId);
      if (channel?.type !== ChannelType.GuildText) return 'Run this in a server text channel.';
      const roles = rosterRoleIds();
      const posted = await channel.send(rosterPayload(await rosterContent(guild)));
      try {
        await db.team_rosters.create({
          data: {
            guild_id: guild.id, channel_id: channel.id, message_id: posted.id, role_ids: roles,
          },
        });
      } catch (error) {
        await posted.delete().catch(() => undefined);
        throw error;
      }
      setRosterRoles(guild.id, roles);
      return `Roster published and linked: ${posted.url}`;
    });
    await interaction.editReply({ content: result, allowedMentions: { parse: [] } });
    return true;
  } catch (error) {
    const detail = error instanceof Error && [
      'A configured roster role no longer exists.',
      'The roster exceeds Discord’s message size limit.',
      LEGACY_ROSTER,
    ].includes(error.message) ? error.message : null;
    const fallback = 'The roster action failed. Check the channel permissions and linked message.';
    await interaction.editReply(detail ?? fallback);
    return false;
  }
}
