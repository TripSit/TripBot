import { ChannelType, MessageFlags, PermissionFlagsBits } from 'discord.js';
import { dTeam } from '../../commands/guild/d.team';

const GUILD = '123456789012345678';
const CHANNEL = '223456789012345678';
const MESSAGE = '323456789012345678';
const ROLE = '423456789012345678';

function setup(action: string, permitted = true) {
  const posted = { id: MESSAGE, url: 'https://discord.com/example', delete: vi.fn() };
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
      getString: (name: string) => (name === 'message'
        ? `https://discord.com/channels/${GUILD}/${CHANNEL}/${MESSAGE}` : `<@&${ROLE}>`),
    },
    deferReply: vi.fn(),
    editReply: vi.fn(),
  };
  return {
    interaction, channel, storage, posted,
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
