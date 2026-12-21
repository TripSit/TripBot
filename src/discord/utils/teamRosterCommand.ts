import { ChatInputCommandInteraction, PermissionFlagsBits, SlashCommandSubcommandGroupBuilder } from 'discord.js';
import {
  clearRosterRoles, fetchRosterSource, makeRosterTemplate, refreshRoster, rosterContent, rosterPayload,
  setRosterRoles, sourceMessageId, withRosterQueue,
} from './teamRoster';

const F = f(__filename);

const ephemeral = (command: import('discord.js').SlashCommandSubcommandBuilder) => command.addBooleanOption(
  option => option.setName('ephemeral').setDescription('Set to False to show the response to everyone'),
);

export function rosterCommands(group: SlashCommandSubcommandGroupBuilder): SlashCommandSubcommandGroupBuilder {
  return group.setName('roster').setDescription('Manage the automatically updated roster')
    .addSubcommand(command => ephemeral(command.setName('create')
      .setDescription('Publish a synchronized copy of a roster message')
      .addStringOption(option => option.setName('message')
        .setDescription('Link to the roster message in this server').setRequired(true))
      .addStringOption(option => option.setName('roles')
        .setDescription('Role mentions in roster line order, separated by spaces; use - to keep a line unchanged')
        .setRequired(true))))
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
      const source = sourceMessageId(interaction.options.getString('message', true), guild.id);
      if (!source) return 'Provide a message link from this server.';
      const roles = interaction.options.getString('roles', true).trim().split(/[\s,]+/).map(token => {
        if (token === '-') return token;
        const match = /^(?:<@&(\d{17,20})>|(\d{17,20}))$/.exec(token);
        if (!match) throw new Error('Use role mentions or IDs separated by spaces, and - for unchanged lines.');
        return match[1] ?? match[2];
      });
      const { channel, message } = await fetchRosterSource(guild, source.channelId, source.messageId);
      const access = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory];
      if (!channel.permissionsFor(interaction.user)?.has(access)) {
        return 'You need access to the source channel and its message history.';
      }
      if (!message.content) return 'The source must contain text with Current Team or Held By lines.';
      const template = makeRosterTemplate(message.content, roles);
      const full = await rosterContent(guild, template, true);
      const embedded = full.length > 2000;
      const posted = await channel.send(rosterPayload(full, embedded));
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
      'The source contains reserved roster markers.',
      'Provide one role or - for each Current Team or Held By line.',
      'Select at least one role to synchronize.',
      'A configured roster role no longer exists.',
      'The roster exceeds Discord’s message size limit.',
      'Use a server text channel.',
      'Use role mentions or IDs separated by spaces, and - for unchanged lines.',
    ].includes(error.message) ? error.message : null;
    const fallback = 'The roster action failed. Check the channel permissions and linked message.';
    await interaction.editReply(detail ?? fallback);
    return false;
  }
}
