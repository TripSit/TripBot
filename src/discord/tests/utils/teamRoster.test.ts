import { ComponentType, MessageFlags } from 'discord.js';
import {
  clearRosterRoles, hasRosterRole, LEGACY_ROSTER, refreshRoster, renderRoster, rosterContent, rosterPayload,
  rosterRoleIds, rosterSections, scheduleRoster, setRosterRoles, withRosterQueue,
} from '../../utils/teamRoster';

const GUILD = '323456789012345678';
const CHANNEL = '423456789012345678';
const MESSAGE = '523456789012345678';

function member(id: string, displayName: string, roles: string[]) {
  return { id, displayName, roles: { cache: new Set(roles) } };
}

function rosterGuild(members: Map<string, ReturnType<typeof member>>, message?: object) {
  return {
    id: GUILD,
    client: { user: { id: 'bot' } },
    channels: {
      fetch: vi.fn().mockResolvedValue({ isTextBased: () => true, messages: { fetch: async () => message } }),
    },
    roles: { fetch: async () => new Map(rosterRoleIds().map(id => [id, {}])) },
    members: { fetch: async () => members },
  };
}

function rosterMessage(flagged = true) {
  const message = {
    author: { id: 'bot' },
    flags: { has: (flag: number) => flagged && flag === MessageFlags.IsComponentsV2 },
    components: [] as { type: ComponentType; content: string }[],
    edit: vi.fn(async (payload: ReturnType<typeof rosterPayload>) => {
      message.components = [{ type: ComponentType.TextDisplay, content: payload.components[0].toJSON().content }];
    }),
  };
  return message;
}

function stubLink() {
  vi.stubGlobal('db', {
    team_rosters: {
      findUnique: vi.fn().mockResolvedValue({
        guild_id: GUILD, channel_id: CHANNEL, message_id: MESSAGE, role_ids: [],
      }),
    },
  });
}

afterEach(() => {
  clearRosterRoles(GUILD);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('renders the team roles page with descriptions, holders and empty placeholders', () => {
  const content = renderRoster(new Map([
    [env.ROLE_TRIPSITTER, ['111', '222']],
    [env.ROLE_DIRECTOR, ['333']],
  ]));
  const lines = content.split('\n');
  expect(lines.slice(0, 5)).toEqual([
    '## About Other Team Roles',
    '**These roles are for those that officially represent Team TripSit.**',
    expect.stringContaining('"TS" embossing on the role icon.**'),
    '',
    '**Main Roles**',
  ]);
  expect(content).toContain([
    '- **Tripsitter**',
    '  - A vetted, trusted version of Helper.',
    `  - Has access to light moderation tools for the ability to moderate <#${env.CHANNEL_TRIPSIT}> sessions and `
      + 'other channels if deemed necessary.',
    '  - Has essentially the same duties as a normal Helper, but generally held to a higher standard.',
    '  - Current Team: <@111>, <@222>',
    '',
    '- **Developer**',
  ].join('\n'));
  expect(content).toContain('  - Current Team: None');
  expect(content).toContain('\n\n**Leadership Roles**\n- **Director**\n');
  expect(content).toContain('  - Held By: <@333>');
  expect(content).toContain('- **Discord Guy**');
  expect(content).toContain('  - Held By: Unassigned');
});

it('leaves roles without a configured ID off the roster', () => {
  vi.stubGlobal('env', { ...env, ROLE_CONTENTCOORDINATOR: '' });
  expect(renderRoster(new Map())).not.toContain('Content Coordinator');
  expect(rosterRoleIds()).not.toContain('');
  vi.stubGlobal('env', { ...env, ROLE_CONTENTCOORDINATOR: '623456789012345678' });
  expect(renderRoster(new Map())).toContain('- **Content Coordinator**');
  expect(rosterRoleIds()).toContain('623456789012345678');
});

it('omits a section when none of its roles are configured', () => {
  vi.stubGlobal('env', {
    ...env,
    ROLE_DIRECTOR: '',
    ROLE_DISCORDADMIN: '',
    ROLE_TEAMCOORDINATOR: '',
    ROLE_HRCOORDINATOR: '',
    ROLE_CONTENTCOORDINATOR: '',
  });
  expect(rosterSections()[1].title).toBe('Leadership Roles');
  expect(renderRoster(new Map())).not.toContain('Leadership Roles');
  expect(renderRoster(new Map())).toContain('**Main Roles**');
});

it('lists current role holders by display name and suppresses mentions', async () => {
  const guild = rosterGuild(new Map([
    ['222', member('222', 'zed', [env.ROLE_TRIPSITTER])],
    ['111', member('111', 'Alice', [env.ROLE_TRIPSITTER, env.ROLE_MODERATOR])],
    ['444', member('444', 'bob', [env.ROLE_TRIPSITTER])],
    ['555', member('555', 'outsider', [])],
  ]));
  const content = await rosterContent(guild as never);
  expect(content).toContain('Current Team: <@111>, <@444>, <@222>');
  expect(content).toContain('  - Current Team: <@111>\n\n**Leadership Roles**');
  expect(content).not.toContain('<@555>');
  const payload = rosterPayload(content);
  expect(payload.flags).toBe(MessageFlags.IsComponentsV2);
  expect(payload.allowedMentions).toEqual({ parse: [] });
  expect(payload.components[0].toJSON().content).toBe(content);
});

it('rejects missing roles and oversized rosters', async () => {
  const guild = rosterGuild(new Map());
  guild.roles.fetch = async () => new Map();
  await expect(rosterContent(guild as never)).rejects.toThrow('no longer exists');
  const crowd = new Map(Array.from({ length: 200 }, (_, index) => {
    const id = String(100000000000000000n + BigInt(index));
    return [id, member(id, `member ${index}`, [env.ROLE_TRIPSITTER])];
  }));
  await expect(rosterContent(rosterGuild(crowd) as never)).rejects.toThrow('size limit');
});

it('handles absent, unavailable, foreign and legacy linked messages', async () => {
  const message = rosterMessage(false);
  const guild = rosterGuild(new Map(), message);
  vi.stubGlobal('db', { team_rosters: { findUnique: vi.fn().mockResolvedValue(null) } });
  await refreshRoster(guild as never);
  expect(guild.channels.fetch).not.toHaveBeenCalled();
  stubLink();
  guild.channels.fetch.mockResolvedValueOnce(null);
  await expect(refreshRoster(guild as never)).rejects.toThrow('channel is unavailable');
  message.author.id = 'other';
  await expect(refreshRoster(guild as never)).rejects.toThrow('not owned');
  message.author.id = 'bot';
  await expect(refreshRoster(guild as never)).rejects.toThrow(LEGACY_ROSTER);
  expect(message.edit).not.toHaveBeenCalled();
});

it('edits the linked roster only when its content changes and coalesces events', async () => {
  vi.useFakeTimers();
  stubLink();
  const members = new Map([['111', member('111', 'Alice', [env.ROLE_TRIPSITTER])]]);
  const message = rosterMessage();
  const guild = rosterGuild(members, message);
  await refreshRoster(guild as never);
  expect(message.components[0].content).toContain('Current Team: <@111>');
  expect(hasRosterRole(GUILD, [env.ROLE_TRIPSITTER])).toBe(true);
  members.clear();
  scheduleRoster(guild as never);
  scheduleRoster(guild as never);
  await vi.advanceTimersByTimeAsync(2000);
  expect(message.components[0].content).not.toContain('<@111>');
  expect(message.edit).toHaveBeenCalledTimes(2);
  await refreshRoster(guild as never);
  expect(message.edit).toHaveBeenCalledTimes(2);
});

it('ignores untracked events and logs failed scheduled refreshes', async () => {
  vi.useFakeTimers();
  const error = vi.fn();
  vi.stubGlobal('log', { error });
  vi.stubGlobal('db', { team_rosters: { findUnique: async () => { throw new Error('offline'); } } });
  const guild = { id: GUILD };
  scheduleRoster(guild as never);
  await vi.advanceTimersByTimeAsync(2000);
  expect(error).not.toHaveBeenCalled();
  setRosterRoles(GUILD, [env.ROLE_TRIPSITTER]);
  scheduleRoster(guild as never);
  await vi.advanceTimersByTimeAsync(2000);
  expect(error).toHaveBeenCalledOnce();
  scheduleRoster(guild as never);
  clearRosterRoles(GUILD);
  await vi.advanceTimersByTimeAsync(2000);
  expect(error).toHaveBeenCalledOnce();
});

it('tracks only configured roles and serializes actions even after a failure', async () => {
  setRosterRoles(GUILD, [env.ROLE_TRIPSITTER]);
  expect(hasRosterRole(GUILD, ['other'])).toBe(false);
  expect(hasRosterRole(GUILD, [env.ROLE_TRIPSITTER])).toBe(true);
  const order: number[] = [];
  const first = withRosterQueue(GUILD, async () => { order.push(1); throw new Error('failed'); });
  const second = withRosterQueue(GUILD, async () => { order.push(2); });
  await expect(first).rejects.toThrow('failed');
  await second;
  expect(order).toEqual([1, 2]);
  clearRosterRoles(GUILD);
  expect(hasRosterRole(GUILD, [env.ROLE_TRIPSITTER])).toBe(false);
});
