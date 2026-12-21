import {
  ComponentType, Guild, GuildMember, MessageFlags, TextDisplayBuilder,
} from 'discord.js';

type RosterLabel = 'Current Team' | 'Held By';

interface RosterRole {
  name: string;
  roleId: string;
  details: string[];
}

interface RosterSection {
  title: string;
  label: RosterLabel;
  roles: RosterRole[];
}

// A components-v2 message holds at most 4,000 characters of text.
const ROSTER_LIMIT = 4000;
const EMPTY: Record<RosterLabel, string> = { 'Current Team': 'None', 'Held By': 'Unassigned' };
export const LEGACY_ROSTER = 'The roster message uses the old format. '
  + 'Run /team roster unlink, then /team roster create.';

const tracked = new Map<string, Set<string>>();
const pending = new Map<string, ReturnType<typeof setTimeout>>();
const queues = new Map<string, Promise<unknown>>();

// Read on each call so environment changes (and test stubs) apply. A role with an empty ID is not configured in this
// environment and is left off the roster.
export function rosterSections(): RosterSection[] {
  return [
    {
      title: 'Main Roles',
      label: 'Current Team',
      roles: [
        {
          name: 'Tripsitter',
          roleId: env.ROLE_TRIPSITTER,
          details: [
            'A vetted, trusted version of Helper.',
            `Has access to light moderation tools for the ability to moderate <#${env.CHANNEL_TRIPSIT}> sessions and `
              + 'other channels if deemed necessary.',
            'Has essentially the same duties as a normal Helper, but generally held to a higher standard.',
          ],
        },
        {
          name: 'Developer',
          roleId: env.ROLE_DEVELOPER,
          details: [
            'Management of github issues and projects. Not necessarily a coder, but working in the “back-end”.',
            'May have access to various parts of infrastructure or special tools, depending on their expertise.',
          ],
        },
        {
          name: 'Moderator',
          roleId: env.ROLE_MODERATOR,
          details: [
            'Management of users and enforcement of rules across the network.',
            'Has access to all moderation tools.',
            'Most mods are normal chatters that also volunteer their time promoting the culture we want to foster.',
          ],
        },
      ],
    },
    {
      title: 'Leadership Roles',
      label: 'Held By',
      roles: [
        {
          name: 'Director',
          roleId: env.ROLE_DIRECTOR,
          details: [
            'Central leader of TripSit as a whole',
            'Founder, main administrator, and visionary responsible for setting the overall direction of TripSit',
          ],
        },
        {
          name: 'Discord Guy',
          roleId: env.ROLE_DISCORDADMIN,
          details: [
            'Manages the technical configuration and setup of the server.',
            'Has admin permissions but focuses on technical admin rather than internal administrative work.',
          ],
        },
        {
          name: 'Team Coordinator',
          roleId: env.ROLE_TEAMCOORDINATOR,
          details: [
            'Facilitates communication across all teams.',
            'Serves as an extension of the Director, helping to lead decision-making and coordination of the team '
              + 'and projects.',
          ],
        },
        {
          name: 'Harm Reduction Coordinator',
          roleId: env.ROLE_HRCOORDINATOR,
          details: ['Primary resource for all HR related policy and practices.'],
        },
        {
          name: 'Content Coordinator',
          roleId: env.ROLE_CONTENTCOORDINATOR,
          details: ['Provides main guidance for TripSit content such as factsheets, combos and other resources.'],
        },
      ],
    },
  ];
}

export function rosterRoleIds(): string[] {
  return [...new Set(rosterSections().flatMap(section => section.roles.map(role => role.roleId)).filter(Boolean))];
}

function renderRole(role: RosterRole, label: RosterLabel, members: Map<string, string[]>): string[] {
  const ids = members.get(role.roleId) ?? [];
  const holders = ids.length ? ids.map(id => `<@${id}>`).join(', ') : EMPTY[label];
  return [`- **${role.name}**`, ...role.details.map(detail => `  - ${detail}`), `  - ${label}: ${holders}`];
}

export function renderRoster(members: Map<string, string[]>): string {
  const lines = [
    '## About Other Team Roles',
    '**These roles are for those that officially represent Team TripSit.**',
    '**All team roles are manually assigned to hand-picked users, and can be differentiated from non-team roles by '
      + 'the "TS" embossing on the role icon.**',
  ];
  rosterSections().forEach(section => {
    const roles = section.roles.filter(role => role.roleId);
    if (!roles.length) return;
    lines.push('', `**${section.title}**`);
    roles.forEach((role, index) => {
      if (index) lines.push('');
      lines.push(...renderRole(role, section.label, members));
    });
  });
  return lines.join('\n');
}

export function setRosterRoles(guildId: string, roles: string[]): void {
  tracked.set(guildId, new Set(roles));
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

function byDisplayName(a: GuildMember, b: GuildMember): number {
  return a.displayName.localeCompare(b.displayName, undefined, { sensitivity: 'base' }) || a.id.localeCompare(b.id);
}

export async function rosterContent(guild: Guild): Promise<string> {
  const roles = rosterRoleIds();
  const available = await guild.roles.fetch();
  if (roles.some(id => !available.has(id))) throw new Error('A configured roster role no longer exists.');
  const members = await guild.members.fetch();
  const holders = new Map(roles.map(id => [id, [] as GuildMember[]]));
  members.forEach(member => {
    roles.forEach(role => {
      if (member.roles.cache.has(role)) holders.get(role)?.push(member);
    });
  });
  holders.forEach(list => {
    list.sort(byDisplayName);
  });
  const content = renderRoster(new Map([...holders].map(([role, list]) => [role, list.map(member => member.id)])));
  if (content.length > ROSTER_LIMIT) throw new Error('The roster exceeds Discord’s message size limit.');
  return content;
}

export function rosterPayload(content: string) {
  return {
    components: [new TextDisplayBuilder().setContent(content)],
    flags: MessageFlags.IsComponentsV2 as const,
    allowedMentions: { parse: [] },
  };
}

export async function refreshRoster(guild: Guild): Promise<void> {
  const row = await db.team_rosters.findUnique({ where: { guild_id: guild.id } });
  if (!row) return;
  setRosterRoles(guild.id, rosterRoleIds());
  const channel = await guild.channels.fetch(row.channel_id);
  if (!channel || !channel.isTextBased() || !('messages' in channel)) throw new Error('Roster channel is unavailable.');
  const message = await channel.messages.fetch(row.message_id);
  if (message.author.id !== guild.client.user.id) throw new Error('The roster message is not owned by the bot.');
  // Rosters posted before the generated layout are recreated rather than converted in place.
  if (!message.flags.has(MessageFlags.IsComponentsV2)) throw new Error(LEGACY_ROSTER);
  const content = await rosterContent(guild);
  const [current] = message.components;
  if (current?.type === ComponentType.TextDisplay && current.content === content) return;
  await message.edit(rosterPayload(content));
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
