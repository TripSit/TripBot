import {
  ChannelType, ComponentType, MessageFlags, PermissionFlagsBits,
} from 'discord.js';
import { dTeam } from '../../commands/guild/d.team';
import { clearRosterRoles, LEGACY_ROSTER, rosterRoleIds } from '../../utils/teamRoster';

const GUILD = '123456789012345678';
const CHANNEL = '223456789012345678';
const MESSAGE = '323456789012345678';

function setup(action: string, permitted = true) {
  const posted = { id: MESSAGE, url: 'https://discord.com/example', delete: vi.fn().mockResolvedValue(undefined) };
  const channel = {
    id: CHANNEL,
    type: ChannelType.GuildText,
    send: vi.fn(async () => posted),
  };
  const guild = {
    id: GUILD,
    client: { user: { id: 'bot' } },
    channels: { fetch: vi.fn(async (): Promise<object> => channel) },
    roles: { fetch: async () => new Map(rosterRoleIds().map(id => [id, {}])) },
    members: {
      fetch: async () => new Map([
        ['111', { id: '111', displayName: 'Alice', roles: { cache: new Set([env.ROLE_TRIPSITTER]) } }],
      ]),
    },
  };
  const storage = {
    findUnique: vi.fn().mockResolvedValue(null),
    create: vi.fn().mockResolvedValue({}),
    delete: vi.fn().mockResolvedValue({}),
  };
  vi.stubGlobal('env', { ...env, DISCORD_GUILD_ID: GUILD });
  vi.stubGlobal('db', { team_rosters: storage });
  const interaction = {
    guild,
    guildId: GUILD,
    channelId: CHANNEL,
    member: { roles: { cache: new Map([[env.ROLE_TEAMTRIPSIT, {}]]) } },
    user: { id: 'actor' },
    memberPermissions: { has: (permission: bigint) => permitted && permission === PermissionFlagsBits.ManageGuild },
    options: {
      getBoolean: () => null,
      getSubcommandGroup: () => 'roster',
      getSubcommand: () => action,
    },
    deferReply: vi.fn(),
    editReply: vi.fn(),
  };
  return {
    interaction, channel, guild, storage, posted,
  };
}

function linkedMessage(flagged: boolean) {
  return {
    author: { id: 'bot' },
    flags: { has: (flag: number) => flagged && flag === MessageFlags.IsComponentsV2 },
    components: [{ type: ComponentType.TextDisplay, content: 'stale' }],
    edit: vi.fn(),
  };
}

afterEach(() => {
  clearRosterRoles(GUILD);
  vi.unstubAllGlobals();
});

it('registers roster actions under /team, with no inputs besides ephemeral', () => {
  const definition = dTeam.data.toJSON();
  expect(definition.name).toBe('team');
  const group = definition.options?.find(option => option.name === 'roster') as unknown as {
    options: { name: string; options?: { name: string }[] }[];
  };
  expect(group.options.map(sub => sub.name)).toEqual(['create', 'refresh', 'unlink']);
  group.options.forEach(sub => expect(sub.options?.map(option => option.name)).toEqual(['ephemeral']));
});

it('posts and links a generated roster in the current channel', async () => {
  const {
    interaction, channel, guild, storage,
  } = setup('create');
  await expect(dTeam.execute(interaction as never)).resolves.toBe(true);
  expect(interaction.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
  expect(guild.channels.fetch).toHaveBeenCalledWith(CHANNEL);
  expect(channel.send).toHaveBeenCalledWith(expect.objectContaining({
    flags: MessageFlags.IsComponentsV2,
    allowedMentions: { parse: [] },
  }));
  const [[payload]] = channel.send.mock.calls as unknown as [[{ components: { toJSON: () => { content: string } }[] }]];
  const { content } = payload.components[0].toJSON();
  expect(content).toMatch(/^## About Other Team Roles\n/);
  expect(content).toContain('- **Tripsitter**');
  expect(content).toContain('  - Current Team: <@111>');
  expect(storage.create).toHaveBeenCalledWith({
    data: {
      guild_id: GUILD, channel_id: CHANNEL, message_id: MESSAGE, role_ids: rosterRoleIds(),
    },
  });
  expect(interaction.editReply).toHaveBeenCalledWith(expect.objectContaining({
    content: 'Roster published and linked: https://discord.com/example',
  }));
});

it('rejects unauthorized users before accessing the roster', async () => {
  const { interaction, storage } = setup('create', false);
  await expect(dTeam.execute(interaction as never)).resolves.toBe(false);
  expect(storage.findUnique).not.toHaveBeenCalled();
});

it('refuses to post outside a server text channel', async () => {
  const {
    interaction, channel, guild, storage,
  } = setup('create');
  guild.channels.fetch.mockResolvedValueOnce({ ...channel, type: ChannelType.PublicThread });
  await expect(dTeam.execute(interaction as never)).resolves.toBe(true);
  expect(channel.send).not.toHaveBeenCalled();
  expect(storage.create).not.toHaveBeenCalled();
  expect(interaction.editReply).toHaveBeenCalledWith(expect.objectContaining({
    content: 'Run this in a server text channel.',
  }));
});

it('unlinks without deleting the Discord message', async () => {
  const { interaction, storage, posted } = setup('unlink');
  storage.findUnique.mockResolvedValue({ message_id: MESSAGE });
  await dTeam.execute(interaction as never);
  expect(storage.delete).toHaveBeenCalledWith({ where: { guild_id: GUILD } });
  expect(posted.delete).not.toHaveBeenCalled();
});

it.each(['refresh', 'unlink'])('reports an unlinked roster for %s', async action => {
  const { interaction } = setup(action);
  await expect(dTeam.execute(interaction as never)).resolves.toBe(true);
  expect(interaction.editReply).toHaveBeenCalledWith(expect.objectContaining({ content: 'No roster is linked.' }));
});

it('refreshes an existing roster', async () => {
  const { interaction, storage, guild } = setup('refresh');
  const message = linkedMessage(true);
  guild.channels.fetch.mockResolvedValue({ isTextBased: () => true, messages: { fetch: async () => message } });
  storage.findUnique.mockResolvedValue({ channel_id: CHANNEL, message_id: MESSAGE, role_ids: [] });
  await expect(dTeam.execute(interaction as never)).resolves.toBe(true);
  expect(message.edit).toHaveBeenCalledWith(expect.objectContaining({ flags: MessageFlags.IsComponentsV2 }));
  expect(interaction.editReply).toHaveBeenCalledWith(expect.objectContaining({ content: 'Roster refreshed.' }));
});

it('tells the user to recreate a roster posted in the old format', async () => {
  const { interaction, storage, guild } = setup('refresh');
  const message = linkedMessage(false);
  guild.channels.fetch.mockResolvedValue({ isTextBased: () => true, messages: { fetch: async () => message } });
  storage.findUnique.mockResolvedValue({ channel_id: CHANNEL, message_id: MESSAGE, role_ids: [] });
  await expect(dTeam.execute(interaction as never)).resolves.toBe(false);
  expect(message.edit).not.toHaveBeenCalled();
  expect(interaction.editReply).toHaveBeenCalledWith(LEGACY_ROSTER);
});

it('refuses duplicate links', async () => {
  const { interaction, channel, storage } = setup('create');
  storage.findUnique.mockResolvedValue({ message_id: MESSAGE });
  await dTeam.execute(interaction as never);
  expect(channel.send).not.toHaveBeenCalled();
  expect(interaction.editReply).toHaveBeenCalledWith(expect.objectContaining({
    content: expect.stringContaining('already linked'),
  }));
});

it('reports missing roles and unexpected failures safely', async () => {
  const missing = setup('create');
  missing.guild.roles.fetch = async () => new Map();
  await expect(dTeam.execute(missing.interaction as never)).resolves.toBe(false);
  expect(missing.channel.send).not.toHaveBeenCalled();
  expect(missing.interaction.editReply).toHaveBeenCalledWith('A configured roster role no longer exists.');
  const failed = setup('create');
  failed.storage.findUnique.mockRejectedValue(new Error('database unavailable'));
  await expect(dTeam.execute(failed.interaction as never)).resolves.toBe(false);
  expect(failed.interaction.editReply).toHaveBeenCalledWith(expect.stringContaining('roster action failed'));
});

it('removes the published message if saving the link fails', async () => {
  const { interaction, storage, posted } = setup('create');
  storage.create.mockRejectedValue(new Error('database unavailable'));
  posted.delete.mockRejectedValue(new Error('delete failed'));
  await expect(dTeam.execute(interaction as never)).resolves.toBe(false);
  expect(posted.delete).toHaveBeenCalledOnce();
  expect(interaction.editReply).toHaveBeenCalledWith(expect.stringContaining('roster action failed'));
});
