import { ChannelType, MessageFlags, PermissionFlagsBits } from 'discord.js';
import { dTeam } from '../../commands/guild/d.team';

const GUILD = '123456789012345678';
const CHANNEL = '223456789012345678';
const MESSAGE = '323456789012345678';
const ROLE = '423456789012345678';

function setup(action: string, permitted = true) {
  const posted = { id: MESSAGE, url: 'https://discord.com/example', delete: vi.fn().mockResolvedValue(undefined) };
  const channel = {
    id: CHANNEL,
    type: ChannelType.GuildText,
    permissionsFor: () => ({ has: () => true }),
    messages: { fetch: async () => ({ content: '# Team\nCurrent Team: old' }) },
    send: vi.fn(async () => posted),
  };
  const guild = {
    id: GUILD,
    channels: { fetch: async () => channel },
    roles: { fetch: async () => new Map([[ROLE, {}]]) },
    members: { fetch: async () => new Map([['111', { id: '111', roles: { cache: new Set([ROLE]) } }]]) },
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
    member: { roles: { cache: new Map([[env.ROLE_TEAMTRIPSIT, {}]]) } },
    user: { id: 'actor' },
    memberPermissions: { has: (permission: bigint) => permitted && permission === PermissionFlagsBits.ManageGuild },
    options: {
      getBoolean: () => null,
      getSubcommandGroup: () => 'roster',
      getSubcommand: () => action,
      getString: (name: string): string => (name === 'message'
        ? `https://discord.com/channels/${GUILD}/${CHANNEL}/${MESSAGE}` : `<@&${ROLE}>`),
    },
    deferReply: vi.fn(),
    editReply: vi.fn(),
  };
  return {
    interaction, channel, guild, storage, posted,
  };
}

afterEach(() => vi.unstubAllGlobals());

it('registers roster actions under /team', () => {
  const definition = dTeam.data.toJSON();
  expect(definition.name).toBe('team');
  expect(definition.options).toEqual(expect.arrayContaining([expect.objectContaining({
    name: 'roster',
    options: expect.arrayContaining(['create', 'refresh', 'unlink'].map(name => expect.objectContaining({ name }))),
  })]));
});

it('publishes and links a private-by-default roster for an authorized administrator', async () => {
  const { interaction, channel, storage } = setup('create');
  await expect(dTeam.execute(interaction as never)).resolves.toBe(true);
  expect(interaction.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
  expect(channel.send).toHaveBeenCalledWith(expect.objectContaining({
    content: '# Team\nCurrent Team: <@111>',
    allowedMentions: { parse: [] },
  }));
  expect(storage.create).toHaveBeenCalledWith({
    data: {
      guild_id: GUILD, channel_id: CHANNEL, message_id: MESSAGE, role_ids: [ROLE],
    },
  });
});

it('rejects unauthorized users before accessing the roster', async () => {
  const { interaction, storage } = setup('create', false);
  await expect(dTeam.execute(interaction as never)).resolves.toBe(false);
  expect(storage.findUnique).not.toHaveBeenCalled();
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
  const message = {
    author: { id: 'bot' },
    content: 'Current Team: None',
    embeds: [],
    edit: vi.fn(),
  };
  const channel = { isTextBased: () => true, messages: { fetch: async () => message } };
  const linkedGuild = {
    ...guild, client: { user: { id: 'bot' } }, channels: { fetch: async () => channel },
  };
  Object.assign(interaction, { guild: linkedGuild });
  storage.findUnique.mockResolvedValue({ channel_id: CHANNEL, message_id: MESSAGE, role_ids: [ROLE] });
  await expect(dTeam.execute(interaction as never)).resolves.toBe(true);
  expect(message.edit).toHaveBeenCalled();
  expect(interaction.editReply).toHaveBeenCalledWith(expect.objectContaining({ content: 'Roster refreshed.' }));
});

it('refuses duplicate links and invalid source links', async () => {
  const duplicate = setup('create');
  duplicate.storage.findUnique.mockResolvedValue({ message_id: MESSAGE });
  await dTeam.execute(duplicate.interaction as never);
  expect(duplicate.channel.send).not.toHaveBeenCalled();
  expect(duplicate.interaction.editReply).toHaveBeenCalledWith(expect.objectContaining({
    content: expect.stringContaining('already linked'),
  }));
  const invalid = setup('create');
  invalid.interaction.options.getString = () => 'https://example.com';
  await dTeam.execute(invalid.interaction as never);
  expect(invalid.interaction.editReply).toHaveBeenCalledWith(expect.objectContaining({
    content: 'Provide a message link from this server.',
  }));
});

it('checks source access and content before publishing', async () => {
  const denied = setup('create');
  denied.channel.permissionsFor = () => ({ has: () => false });
  await dTeam.execute(denied.interaction as never);
  expect(denied.channel.send).not.toHaveBeenCalled();
  expect(denied.interaction.editReply).toHaveBeenCalledWith(expect.objectContaining({
    content: expect.stringContaining('access to the source'),
  }));
  const empty = setup('create');
  empty.channel.messages.fetch = async () => ({ content: '' });
  await dTeam.execute(empty.interaction as never);
  expect(empty.channel.send).not.toHaveBeenCalled();
  expect(empty.interaction.editReply).toHaveBeenCalledWith(expect.objectContaining({
    content: expect.stringContaining('source must contain text'),
  }));
});

it('reports invalid role input and unexpected failures safely', async () => {
  const invalid = setup('create');
  invalid.interaction.options.getString = name => (name === 'message'
    ? `https://discord.com/channels/${GUILD}/${CHANNEL}/${MESSAGE}` : 'invalid');
  await expect(dTeam.execute(invalid.interaction as never)).resolves.toBe(false);
  expect(invalid.interaction.editReply).toHaveBeenCalledWith(expect.stringContaining('Use role mentions'));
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

it('publishes long rosters as an embed and accepts raw role IDs', async () => {
  const { interaction, channel } = setup('create');
  interaction.options.getString = name => (name === 'message'
    ? `https://discord.com/channels/${GUILD}/${CHANNEL}/${MESSAGE}` : ROLE);
  channel.messages.fetch = async () => ({ content: `Current Team: old\n${'x'.repeat(2000)}` });
  await expect(dTeam.execute(interaction as never)).resolves.toBe(true);
  expect(channel.send).toHaveBeenCalledWith(expect.objectContaining({
    content: '', embeds: [expect.any(Object)], allowedMentions: { parse: [] },
  }));
});

it('preserves lines explicitly skipped with a dash', async () => {
  const { interaction, channel, storage } = setup('create');
  interaction.options.getString = name => (name === 'message'
    ? `https://discord.com/channels/${GUILD}/${CHANNEL}/${MESSAGE}` : `<@&${ROLE}> -`);
  channel.messages.fetch = async () => ({ content: 'Current Team: old\nHeld By: unchanged' });
  await expect(dTeam.execute(interaction as never)).resolves.toBe(true);
  expect(channel.send).toHaveBeenCalledWith(expect.objectContaining({
    content: 'Current Team: <@111>\nHeld By: unchanged',
  }));
  expect(storage.create).toHaveBeenCalledWith(expect.objectContaining({
    data: expect.objectContaining({ role_ids: [ROLE, '-'] }),
  }));
});
