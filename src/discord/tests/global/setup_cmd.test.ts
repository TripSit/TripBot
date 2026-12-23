/* eslint-disable no-param-reassign */
/* eslint-disable no-promise-executor-return, sonarjs/no-unused-collection, @stylistic/max-len, sonarjs/no-duplicate-string, no-restricted-syntax, no-await-in-loop */
import { ChannelType, TextChannel } from 'discord.js';
import { helperButton, setup } from '../../commands/global/d.setup';
import { tripsitIssueTypes } from '../../utils/techHelp';
import { slashStub, resolvingModal, pendingModal } from '../../../vitest/utils/commandStubs';
import { flushPromises, stubInstance } from '../../../vitest/utils/discordStubs';

const mocks = vi.hoisted(() => ({
  missing: vi.fn(), appSetup: vi.fn(), paginate: vi.fn(), profile: vi.fn(), linkByDiscordId: vi.fn(), guild: vi.fn(), user: vi.fn(),
}));

vi.mock('../../utils/context', () => ({ default: vi.fn(async () => 'ctx') }));
vi.mock('../../utils/checkPermissions', () => ({ missingPermission: mocks.missing }));
vi.mock('../../utils/application', () => ({ applicationSetup: mocks.appSetup }));
vi.mock('../../utils/pagination', () => ({ paginationEmbed: mocks.paginate }));
vi.mock('../../../global/commands/g.learn', () => ({ profile: mocks.profile, linkByDiscordId: mocks.linkByDiscordId }));
vi.mock('../../../global/utils/dbRecords', () => ({ getOrCreateGuild: mocks.guild, getOrCreateUser: mocks.user }));

const e = env as unknown as Record<string, string>;
const content = (s: { reply: { mock: { calls: unknown[][] } } }) => (s.reply.mock.calls[0][0] as { content: string }).content;
const textChannel = (over: Record<string, unknown> = {}) => stubInstance<TextChannel>(TextChannel, {
  id: 'c1', type: ChannelType.GuildText, name: 'chan', send: vi.fn(), toString: (): string => '<#c1>', ...over,
});

beforeAll(() => { (global as unknown as Record<string, unknown>).emojiGet = vi.fn(() => ({ id: '1' })); });

describe('setup command', () => {
  beforeEach(() => {
    mocks.missing.mockReset();
    mocks.missing.mockResolvedValue(null);
  });

  it('needs a channel and guild', async () => {
    const noChan = slashStub({ channel: null, subcommand: 'help' });
    expect(await setup.execute(noChan as never)).toBe(false);
    const noGuild = slashStub({ guild: null, subcommand: 'help' });
    expect(await setup.execute(noGuild as never)).toBe(false);
  });

  it('routes simple subcommands', async () => {
    await setup.execute(slashStub({ subcommand: 'applications' }) as never);
    expect(mocks.appSetup).toHaveBeenCalled();
    await setup.execute(slashStub({ subcommand: 'help' }) as never);
    expect(mocks.paginate).toHaveBeenCalled();
    expect((mocks.paginate.mock.calls[0][1] as unknown[]).length).toBe(5);
    expect(await setup.execute(slashStub({ subcommand: 'zzz' }) as never)).toBe(true);
  });

  it('rules posts the rule messages', async () => {
    const channel = { send: vi.fn() };
    const stub = slashStub({ subcommand: 'rules', channel });
    await setup.execute(stub as never);
    expect(channel.send.mock.calls.length).toBeGreaterThanOrEqual(3);
    expect(channel.send).toHaveBeenNthCalledWith(1, expect.objectContaining({
      content: expect.stringContaining('https://tripsit.me/terms'),
    }));
  });

  it('ticketbooth posts the welcome button', async () => {
    const channel = { send: vi.fn() };
    const client = { channels: { fetch: vi.fn(async () => ({ toString: (): string => '<#x>' })) } };
    const stub = slashStub({ subcommand: 'ticketbooth', channel, client });
    await setup.execute(stub as never);
    expect(channel.send).toHaveBeenCalledWith(expect.objectContaining({ content: expect.stringContaining('Welcome to TripSit') }));
  });

  describe('helper', () => {
    const run = async (data: Record<string, unknown>) => {
      mocks.guild.mockResolvedValue(data);
      const channel = { send: vi.fn() };
      const client = { channels: { fetch: vi.fn(async () => ({ toString: (): string => '<#t>' })) } };
      const stub = slashStub({
        subcommand: 'helper', channel, client, guild: { id: 'g1', name: 'Guild' },
      });
      await setup.execute(stub as never);
      return { stub, channel };
    };

    it('requires the tripsit room and helper role to be set up', async () => {
      expect((await run({})).stub.editReply).toHaveBeenCalledWith({ content: expect.stringContaining('setup the tripsit room') });
      expect((await run({ channel_tripsit: 'a', channel_tripsitmeta: 'b' })).stub.editReply).toHaveBeenCalledWith({ content: expect.stringContaining('helper role') });
    });

    it('posts the helper sign-up message', async () => {
      const { stub, channel } = await run({ channel_tripsit: 'a', channel_tripsitmeta: 'b', role_helper: 'h' });
      expect(channel.send).toHaveBeenCalledTimes(1);
      const [embed] = (channel.send.mock.calls[0][0] as { embeds: { data: { description: string } }[] }).embeds;
      expect(embed.data.description).toContain('has your Discord connected');
      expect(embed.data.description).not.toContain('/learn link');
      expect(stub.editReply).toHaveBeenCalledWith({ content: 'Done!' });
    });
  });

  describe('techhelp', () => {
    const run = async (over: Record<string, unknown> = {}) => {
      db.discord_guilds.update = vi.fn().mockResolvedValue({ channel_tripsit: 'ts' }) as never;
      const guild = { id: 'g1', name: 'Guild', channels: { fetch: vi.fn(async () => ({ toString: (): string => '<#ts>' })) } };
      const stub = slashStub({
        subcommand: 'techhelp', guild, channel: textChannel(), options: { roletechreviewer: { id: 'rev' } }, extra: { awaitModalSubmit: vi.fn(pendingModal()) }, ...over,
      });
      await setup.execute(stub as never);
      return stub;
    };

    it('ignores non-text channels and reports missing permissions', async () => {
      const voice = await run({ channel: { type: ChannelType.GuildVoice } });
      expect(voice.showModal).not.toHaveBeenCalled();
      mocks.missing.mockResolvedValueOnce('ManageThreads');
      const missing = await run();
      expect(content(missing)).toContain('Missing ManageThreads');
    });

    it('saves the reviewer role and posts the help desk prompt', async () => {
      const channel = textChannel();
      const submit = {
        customId: 'helpdeskModal~int1', guild: {}, channel, deferReply: vi.fn(), editReply: vi.fn(), fields: { getTextInputValue: vi.fn(() => 'v') },
      };
      const stub = await run({ channel });
      expect(stub.showModal).toHaveBeenCalled();
      const withSubmit = slashStub({
        subcommand: 'techhelp', channel, guild: { id: 'g1', name: 'Guild', channels: { fetch: vi.fn() } }, options: { roletechreviewer: { id: 'rev' } },
      });
      db.discord_guilds.update = vi.fn().mockResolvedValue({ channel_tripsit: null }) as never;
      withSubmit.awaitModalSubmit.mockImplementationOnce(resolvingModal(submit));
      await setup.execute(withSubmit as never);
      await flushPromises();
      expect(db.discord_guilds.update).toHaveBeenCalledWith(expect.objectContaining({ data: { role_techhelp: 'rev' } }));
      expect(channel.send).toHaveBeenCalledTimes(1);
      const foreign = { ...submit, customId: 'helpdeskModal~zzz', deferReply: vi.fn() };
      const other = slashStub({
        subcommand: 'techhelp', channel, guild: { id: 'g1', name: 'Guild' }, options: { roletechreviewer: { id: 'rev' } },
      });
      other.awaitModalSubmit.mockImplementationOnce(resolvingModal(foreign));
      await setup.execute(other as never);
      await flushPromises();
      expect(foreign.deferReply).not.toHaveBeenCalled();
    });

    it('adds the TripSit issue buttons only in the TripSit guild', async () => {
      const postPanel = async (guildId: string) => {
        const channel = textChannel();
        const submit = {
          customId: 'helpdeskModal~int1', guild: {}, channel, deferReply: vi.fn(), editReply: vi.fn(), fields: { getTextInputValue: vi.fn(() => 'v') },
        };
        db.discord_guilds.update = vi.fn().mockResolvedValue({ channel_tripsit: null }) as never;
        const stub = slashStub({
          subcommand: 'techhelp', channel, guild: { id: guildId, name: 'Guild' }, options: { roletechreviewer: { id: 'rev' } },
        });
        stub.awaitModalSubmit.mockImplementationOnce(resolvingModal(submit));
        await setup.execute(stub as never);
        await flushPromises();
        return { intro: JSON.stringify(stub.showModal.mock.calls[0][0]), panel: JSON.stringify(vi.mocked(channel.send).mock.calls[0][0]) };
      };
      const previous = e.DISCORD_GUILD_ID;
      e.DISCORD_GUILD_ID = 'tripsit';
      try {
        const tripsit = await postPanel('tripsit');
        Object.entries(tripsitIssueTypes).forEach(([issue, { name }]) => {
          expect(tripsit.panel).toContain(`techHelpClick~${issue}`);
          expect(tripsit.intro).toContain(`• **${name}**: `);
        });
        expect(tripsit.panel.indexOf('techHelpClick~security')).toBeLessThan(tripsit.panel.indexOf('techHelpClick~other'));
        expect(tripsit.intro).toContain('go straight to the team that handles them');
        const other = await postPanel('elsewhere');
        expect(other.panel).toContain('techHelpClick~discord');
        expect(other.panel).toContain('techHelpClick~other');
        expect(other.panel).not.toContain('techHelpClick~tripbot');
        expect(other.intro).toContain('**I have something else!** button');
        expect(other.intro).not.toContain('go straight to the team that handles them');
      } finally {
        e.DISCORD_GUILD_ID = previous;
      }
    });
  });

  describe('tripsit', () => {
    const options = {
      metatripsit: { id: 'meta' }, needshelp: { id: 'nh' }, tripsitter: { id: 'ts' }, helper: { id: 'h' }, sanctuary: { id: 's' }, general: { id: 'g' },
    };
    const run = async (over: Record<string, unknown> = {}, opts: Record<string, unknown> = options) => {
      const stub = slashStub({
        subcommand: 'tripsit', guild: { id: 'g1', name: 'Guild' }, channel: textChannel(), options: opts, ...over,
      });
      await setup.execute(stub as never);
      return stub;
    };

    it('checks the guild, channel and meta channel permissions in order', async () => {
      const voice = await run({ channel: { type: ChannelType.GuildVoice } });
      expect(voice.showModal).not.toHaveBeenCalled();
      mocks.missing.mockResolvedValueOnce('ManageRoles');
      expect(content(await run())).toContain('Missing ManageRoles');
      mocks.missing.mockResolvedValueOnce(null).mockResolvedValueOnce('SendMessages');
      expect(content(await run())).toContain('Missing SendMessages');
      mocks.missing.mockResolvedValueOnce(null).mockResolvedValueOnce(null).mockResolvedValueOnce('ManageThreads');
      expect(content(await run())).toContain('Missing ManageThreads');
    });

    it('stores configuration and posts the tripsit button', async () => {
      db.discord_guilds.update = vi.fn() as never;
      const channel = textChannel();
      const submit = {
        customId: 'tripsitmeModal~int1', guild: {}, channel, deferReply: vi.fn(), editReply: vi.fn(), fields: { getTextInputValue: vi.fn(() => 'v') },
      };
      const stub = slashStub({
        subcommand: 'tripsit', guild: { id: 'g1', name: 'Guild' }, channel, options,
      });
      stub.awaitModalSubmit.mockImplementationOnce(resolvingModal(submit));
      await setup.execute(stub as never);
      await flushPromises();
      expect(db.discord_guilds.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ channel_tripsit: 'c1', role_helper: 'h' }) }));
      expect(channel.send).toHaveBeenCalledTimes(1);

      const bare = slashStub({
        subcommand: 'tripsit', guild: { id: 'g1', name: 'Guild' }, channel, options: { metatripsit: null },
      });
      bare.awaitModalSubmit.mockImplementationOnce(resolvingModal({ ...submit }));
      await setup.execute(bare as never);
      await flushPromises();
      expect(db.discord_guilds.update).toHaveBeenLastCalledWith(expect.objectContaining({ data: expect.objectContaining({ channel_tripsitmeta: null, role_needshelp: null }) }));
      const foreign = { ...submit, customId: 'tripsitmeModal~zzz', deferReply: vi.fn() };
      const other = slashStub({
        subcommand: 'tripsit', guild: { id: 'g1', name: 'Guild' }, channel, options,
      });
      other.awaitModalSubmit.mockImplementationOnce(resolvingModal(foreign));
      await setup.execute(other as never);
      await flushPromises();
      expect(foreign.deferReply).not.toHaveBeenCalled();
    });
  });
});

describe('helperButton', () => {
  const metaSent: string[] = [];
  const rolesOf = (held: string[]) => ({
    cache: { has: (r: string) => held.includes(r) },
    add: vi.fn(),
    remove: vi.fn(),
  });
  const press = (over: Record<string, unknown> = {}, held: string[] = [], guildId = 'g1') => ({
    guild: {
      id: guildId,
      roles: { fetch: vi.fn(async (id: string) => ({ id, name: 'Helper', toString: (): string => '<@&h>' })) },
      channels: { fetch: vi.fn(async () => ({ id: 'meta', send: vi.fn((m: string) => { metaSent.push(m); }), toString: (): string => '<#meta>' })) },
    },
    member: {
      id: 'u1', displayName: 'Mem', user: { id: 'u1' }, roles: rolesOf(held), toString: (): string => '<@u1>',
    },
    user: { id: 'u1' },
    id: 'i1',
    reply: vi.fn(),
    editReply: vi.fn(),
    showModal: vi.fn(),
    awaitModalSubmit: vi.fn(pendingModal()),
    ...over,
  });
  const guildRow = (over: Record<string, unknown> = {}) => ({
    role_helper: 'h', channel_tripsitmeta: 'meta', channel_tripsit: 'ts', role_tripsitter: 'tr', ...over,
  });

  beforeEach(() => {
    metaSent.length = 0;
    mocks.guild.mockResolvedValue(guildRow());
    mocks.user.mockResolvedValue({ id: 'db1' });
    mocks.profile.mockResolvedValue({ fullName: 'Name', completedCourses: ['Intro to Tripsitting'] });
    mocks.linkByDiscordId.mockReset().mockResolvedValue('not_found');
    db.users.findUnique = vi.fn().mockResolvedValue({ last_was_helper: null }) as never;
    db.users.upsert = vi.fn() as never;
  });

  it('ignores DMs', async () => {
    await helperButton(press({ guild: null }) as never);
    await helperButton(press({ member: null }) as never);
  });

  it('requires configuration, a linked account and the intro course', async () => {
    mocks.guild.mockResolvedValueOnce(guildRow({ role_helper: null }));
    const a = press();
    await helperButton(a as never);
    expect(content(a)).toContain('helper role');
    mocks.guild.mockResolvedValueOnce(guildRow({ channel_tripsitmeta: null }));
    const b = press();
    await helperButton(b as never);
    expect(content(b)).toContain('meta room');
    mocks.profile.mockResolvedValueOnce({ fullName: null });
    const c = press();
    await helperButton(c as never);
    expect(content(c)).toContain('find a TripSit Learn account');
    mocks.profile.mockResolvedValueOnce({ fullName: 'N', completedCourses: [] });
    const d = press();
    await helperButton(d as never);
    expect(content(d)).toContain('Intro to Tripsitting');
  });

  it('finds the Learn account by Discord ID when nothing is linked or the linked account lacks the course', async () => {
    for (const before of [{}, { fullName: 'N', completedCourses: [] }]) {
      mocks.profile.mockResolvedValueOnce(before);
      mocks.linkByDiscordId.mockResolvedValueOnce('linked');
      const b = press();
      // eslint-disable-next-line no-await-in-loop
      await helperButton(b as never);
      expect(mocks.linkByDiscordId).toHaveBeenLastCalledWith('u1');
      expect(b.showModal).toHaveBeenCalled();
    }
  });

  it('skips the lookup for members whose linked account has the course', async () => {
    const b = press();
    await helperButton(b as never);
    expect(b.showModal).toHaveBeenCalled();
    expect(mocks.linkByDiscordId).not.toHaveBeenCalled();
  });

  it('says so when the lookup fails or is too slow for the form', async () => {
    mocks.profile.mockResolvedValue({});
    mocks.linkByDiscordId.mockResolvedValueOnce('failed');
    const failed = press();
    await helperButton(failed as never);
    expect(content(failed)).toContain('try again in a few minutes');

    vi.useFakeTimers();
    try {
      mocks.linkByDiscordId.mockReturnValueOnce(new Promise(() => { /* never settles */ }));
      const slow = press();
      const done = helperButton(slow as never);
      await vi.advanceTimersByTimeAsync(1500);
      await done;
      expect(content(slow)).toContain('click the button again');
      expect(slow.showModal).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('handles deleted roles', async () => {
    const noRole = press({ guild: { id: 'g1', roles: { fetch: vi.fn(async () => null) } } });
    await helperButton(noRole as never);
    expect(content(noRole)).toContain('was deleted');
  });

  it('honours role bans, removes the role on a second click, and welcomes returning helpers', async () => {
    mocks.user.mockResolvedValueOnce({ id: 'db1', helper_role_ban: true });
    const banned = press();
    await helperButton(banned as never);
    expect(banned.reply).toHaveBeenCalledWith(expect.objectContaining({ content: expect.stringContaining('Unable to add') }));
    expect(banned.editReply).not.toHaveBeenCalled();
    const holder = press({}, ['h']);
    await helperButton(holder as never);
    expect(holder.member.roles.remove).toHaveBeenCalled();
    mocks.user.mockResolvedValue({ id: 'db1', last_was_helper: new Date() });
    const returning = press({}, [], e.DISCORD_GUILD_ID);
    await helperButton(returning as never);
    expect(returning.member.roles.add).toHaveBeenCalled();
    expect(content(returning)).toContain('Welcome back');
    const elsewhere = press();
    await helperButton(elsewhere as never);
    expect(content(elsewhere)).toContain('Welcome back');
  });

  it('removes the role without the Moodle lookup, even for users who never linked an account or are role-banned', async () => {
    mocks.profile.mockClear();
    mocks.user.mockResolvedValueOnce({ id: 'db1', helper_role_ban: true });
    const holder = press({}, ['h']);
    await helperButton(holder as never);
    expect(holder.member.roles.remove).toHaveBeenCalled();
    expect(content(holder)).toContain('has been removed');
    expect(mocks.profile).not.toHaveBeenCalled();
  });

  it('stops quietly when the guild or member vanish between the click and the submission', async () => {
    const meta = { id: 'meta', send: vi.fn() };
    const guild = {
      id: 'g1',
      roles: { fetch: vi.fn(async (id: string) => ({ id, name: 'Helper' })) },
      channels: { fetch: vi.fn(async () => meta) },
    };
    const baseSubmit = () => ({
      customId: '"ID":"RR","II":"i1"', guild, member: {}, deferReply: vi.fn(), editReply: vi.fn(), fields: { getTextInputValue: vi.fn(() => 'answer') },
    });
    const attempt = async (submitOver: Record<string, unknown>, mutate?: (row: Record<string, unknown>) => void) => {
      const row = guildRow();
      mocks.guild.mockResolvedValue(row);
      const submit = { ...baseSubmit(), ...submitOver };
      const b = press({ guild });
      b.awaitModalSubmit = vi.fn(async () => { mutate?.(row); return submit; });
      await helperButton(b as never);
      await flushPromises();
      return { b, submit };
    };
    expect((await attempt({ guild: null })).submit.editReply).not.toHaveBeenCalled();
    expect((await attempt({ member: null })).submit.editReply).not.toHaveBeenCalled();
    expect((await attempt({}, row => { row.channel_tripsitmeta = null; })).submit.editReply).not.toHaveBeenCalled();
    expect((await attempt({}, row => { row.channel_tripsit = null; })).submit.editReply).not.toHaveBeenCalled();
    expect(db.users.upsert).not.toHaveBeenCalled();
    expect(guild.roles.fetch).toHaveBeenCalled();
  });

  it('does not add the role for a modal submitted from another click', async () => {
    const guild = {
      id: 'g1',
      roles: { fetch: vi.fn(async (id: string) => ({ id, name: 'Helper' })) },
      channels: { fetch: vi.fn(async () => ({ id: 'meta', send: vi.fn() })) },
    };
    const submit = {
      customId: '"ID":"RR","II":"other"', guild, member: {}, deferReply: vi.fn(), editReply: vi.fn(), fields: { getTextInputValue: vi.fn(() => 'answer') },
    };
    const b = press({ guild });
    b.awaitModalSubmit = vi.fn(resolvingModal(submit));
    await helperButton(b as never);
    await flushPromises();
    expect(b.member.roles.add).not.toHaveBeenCalled();
  });

  it('leaves a submit to the click that opened its form when other forms are still open', async () => {
    type Submit = { customId: string; deferReply: () => Promise<void> };
    const waiting: { filter: (i: Submit) => boolean; resolve: (i: Submit) => void }[] = [];
    // Like the real collector: every waiting form sees every modal submit, and only its filter tells them apart
    const awaitModalSubmit = vi.fn(({ filter }: { filter: (i: Submit) => boolean }) => new Promise<Submit>(resolve => {
      waiting.push({ filter, resolve });
    }));
    const dismissed = press({ id: 'i1', awaitModalSubmit });
    const retry = press({ id: 'i2', awaitModalSubmit });
    await helperButton(dismissed as never);
    await helperButton(retry as never);

    const submit = {
      customId: '"ID":"RR","II":"i2"',
      guild: retry.guild,
      member: {},
      deferReply: vi.fn(async () => {
        if (submit.deferReply.mock.calls.length > 1) throw new Error('Interaction has already been acknowledged');
      }),
      editReply: vi.fn(),
      fields: { getTextInputValue: vi.fn(() => 'answer') },
    };
    waiting.filter(({ filter }) => filter(submit)).forEach(({ resolve }) => resolve(submit));
    await flushPromises();

    expect(submit.deferReply).toHaveBeenCalledTimes(1);
    expect(dismissed.member.roles.add).not.toHaveBeenCalled();
    expect(retry.member.roles.add).toHaveBeenCalledTimes(1);
    expect(submit.editReply).toHaveBeenCalledWith({ content: expect.stringContaining('Added role Helper') });
    expect(metaSent).toHaveLength(2);
  });

  it('collects an application for new helpers and announces them', async () => {
    const sent: unknown[] = [];
    const meta = { id: 'meta', send: vi.fn((m: unknown) => { sent.push(m); }) };
    const tripsitters = { send: vi.fn() };
    const guild = {
      id: e.DISCORD_GUILD_ID,
      roles: { fetch: vi.fn(async (id: string) => ({ id, name: 'Helper' })) },
      channels: { fetch: vi.fn(async (id: string) => (id === 'meta' ? meta : tripsitters)) },
    };
    const submit = {
      customId: '"ID":"RR","II":"i1"', guild, member: {}, deferReply: vi.fn(), editReply: vi.fn(), fields: { getTextInputValue: vi.fn(() => 'answer') },
    };
    const b = press({ guild });
    b.awaitModalSubmit = vi.fn(resolvingModal(submit));
    await helperButton(b as never);
    await flushPromises();
    expect(b.showModal).toHaveBeenCalled();
    expect(db.users.upsert).toHaveBeenCalled();
    expect(sent).toHaveLength(2);
    const welcome = sent[1] as { content: string; flags: string[] };
    expect(welcome.flags).toEqual(['SuppressEmbeds']);
    expect(welcome.content).toContain('[TripSit Learning Portal](https://learn.tripsit.me)');
    expect(welcome.content).toContain('`/hr crisis`');
    expect(welcome.content.length).toBeLessThanOrEqual(2000);
    expect(tripsitters.send).toHaveBeenCalled();

    // a modal for a different interaction, and one for a guild without tripsit config
    const foreign = press({ guild });
    foreign.awaitModalSubmit = vi.fn(resolvingModal({ ...submit, customId: '"ID":"RR","II":"zzz"' }));
    await helperButton(foreign as never);
    await flushPromises();
    mocks.guild.mockResolvedValue(guildRow({ role_tripsitter: null }));
    const partial = press({ guild });
    partial.awaitModalSubmit = vi.fn(resolvingModal(submit));
    await helperButton(partial as never);
    await flushPromises();
  });
});

describe('setup modals submitted without a guild', () => {
  it('tripsit and techhelp ignore them', async () => {
    mocks.missing.mockResolvedValue(null);
    db.discord_guilds.update = vi.fn().mockResolvedValue({ channel_tripsit: null }) as never;
    const cases: Array<[string, string, Record<string, unknown>]> = [
      ['tripsit', 'tripsitmeModal~int1', { metatripsit: { id: 'meta' } }],
      ['techhelp', 'helpdeskModal~int1', { roletechreviewer: { id: 'rev' } }],
    ];
    for (const [subcommand, customId, options] of cases) {
      const channel = textChannel();
      const submit = {
        customId, guild: null, channel, deferReply: vi.fn(), editReply: vi.fn(), fields: { getTextInputValue: vi.fn(() => 'v') },
      };
      const stub = slashStub({
        subcommand, guild: { id: 'g1', name: 'Guild', channels: { fetch: vi.fn() } }, channel, options,
      });
      stub.awaitModalSubmit.mockImplementationOnce(resolvingModal(submit));
      // eslint-disable-next-line no-await-in-loop
      await setup.execute(stub as never);
      // eslint-disable-next-line no-await-in-loop
      await flushPromises();
      expect(submit.deferReply).not.toHaveBeenCalled();
    }
  });
});
