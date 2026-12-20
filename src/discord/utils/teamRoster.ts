import {
  ChannelType, EmbedBuilder, Guild, Message, TextChannel,
} from 'discord.js';

const SLOT = /\{\{team-role:(\d{17,20})\}\}/g;
const ROSTER_LABEL = /\b(?:Current Team|Held By):(?:\*\*|__)?/i;
const tracked = new Map<string, Set<string>>();
const pending = new Map<string, ReturnType<typeof setTimeout>>();
const queues = new Map<string, Promise<unknown>>();

export function makeRosterTemplate(content: string, roles: string[]): string {
  if (content.includes('{{team-role:')) throw new Error('The source contains reserved roster markers.');
  let index = 0;
  const template = content.split('\n').map(line => {
    const match = ROSTER_LABEL.exec(line);
    if (!match) return line;
    const role = roles[index];
    index += 1;
    if (!role || role === '-') return line;
    const prefix = line.slice(0, match.index + match[0].length);
    return `${prefix} {{team-role:${role}}}${line.endsWith('\r') ? '\r' : ''}`;
  }).join('\n');
  if (!index || index !== roles.length) throw new Error('Provide one role or - for each Current Team or Held By line.');
  if (!template.includes('{{team-role:')) throw new Error('Select at least one role to synchronize.');
  return template;
}

export function rosterRoleIds(template: string): string[] {
  return [...new Set([...template.matchAll(SLOT)].map(match => match[1]))];
}

export function renderRoster(template: string, members: Map<string, string[]>): string {
  return template.split('\n').map(line => line.replace(SLOT, (_, id: string) => {
    const ids = members.get(id) ?? [];
    if (ids.length) return ids.map(member => `<@${member}>`).join(', ');
    return line.includes('Held By:') ? 'Unassigned' : 'None';
  })).join('\n');
}

export function setRosterRoles(guildId: string, roles: string[]): void {
  tracked.set(guildId, new Set(roles.filter(role => role !== '-')));
}

export function clearRosterRoles(guildId: string): void {
  tracked.delete(guildId);
  const timer = pending.get(guildId);
  if (timer) clearTimeout(timer);
  pending.delete(guildId);
}

export function hasRosterRole(guildId: string, roles: string[]): boolean {
  return roles.some(role => tracked.get(guildId)?.has(role));
}

export function withRosterQueue<T>(guildId: string, action: () => Promise<T>): Promise<T> {
  const previous = queues.get(guildId) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(action);
  queues.set(guildId, next);
  next.finally(() => {
    if (queues.get(guildId) === next) queues.delete(guildId);
  }).catch(() => undefined);
  return next;
}

export async function rosterContent(guild: Guild, template: string, embedded: boolean): Promise<string> {
  const roles = rosterRoleIds(template);
  const available = await guild.roles.fetch();
  if (roles.some(id => !available.has(id))) throw new Error('A configured roster role no longer exists.');
  const members = await guild.members.fetch();
  const entries = new Map(roles.map(id => [id, [] as string[]]));
  members.forEach(member => {
    roles.forEach(role => {
      if (member.roles.cache.has(role)) entries.get(role)?.push(member.id);
    });
  });
  entries.forEach((ids, role) => entries.set(role, ids.sort((a, b) => a.localeCompare(b))));
  const content = renderRoster(template, entries);
  if (content.length > (embedded ? 4096 : 2000)) throw new Error('The roster exceeds Discord’s message size limit.');
  return content;
}

export function rosterPayload(content: string, embedded: boolean) {
  return {
    content: embedded ? '' : content,
    embeds: embedded ? [new EmbedBuilder().setDescription(content)] : [],
    allowedMentions: { parse: [] },
  };
}

export async function refreshRoster(guild: Guild): Promise<void> {
  const row = await db.team_rosters.findUnique({ where: { guild_id: guild.id } });
  if (!row) return;
  setRosterRoles(guild.id, row.role_ids);
  const channel = await guild.channels.fetch(row.channel_id);
  if (!channel || !channel.isTextBased() || !('messages' in channel)) throw new Error('Roster channel is unavailable.');
  const message = await channel.messages.fetch(row.message_id);
  if (message.author.id !== guild.client.user.id) throw new Error('The roster message is not owned by the bot.');
  const embedded = !message.content && Boolean(message.embeds[0]?.description);
  const current = embedded ? message.embeds[0]?.description : message.content;
  if (!current) throw new Error('The roster message has no content.');
  const template = makeRosterTemplate(current, row.role_ids);
  const content = await rosterContent(guild, template, true);
  if (current !== content) await message.edit(rosterPayload(content, embedded || content.length > 2000));
}

export function scheduleRoster(guild: Guild): void {
  if (!tracked.has(guild.id)) return;
  const old = pending.get(guild.id);
  if (old) clearTimeout(old);
  pending.set(guild.id, setTimeout(() => {
    pending.delete(guild.id);
    withRosterQueue(guild.id, () => refreshRoster(guild))
      .catch(() => log.error(f(__filename), 'Team roster refresh failed. Run /team roster refresh to retry.'));
  }, 2000));
}

export function sourceMessageId(url: string, guildId: string): { channelId: string; messageId: string } | null {
  const pattern = /^https:\/\/(?:www\.)?discord(?:app)?\.com\/channels\/(\d{17,20})\/(\d{17,20})\/(\d{17,20})\/?$/;
  const match = pattern.exec(url);
  return match && match[1] === guildId ? { channelId: match[2], messageId: match[3] } : null;
}

export async function fetchRosterSource(guild: Guild, channelId: string, messageId: string): Promise<{
  channel: TextChannel;
  message: Message;
}> {
  const channel = await guild.channels.fetch(channelId);
  if (!channel || channel.type !== ChannelType.GuildText) throw new Error('Use a server text channel.');
  const message = await channel.messages.fetch(messageId);
  return { channel, message };
}
