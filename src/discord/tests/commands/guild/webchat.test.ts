import { MessageFlags, PermissionFlagsBits } from 'discord.js';
import { dWebchat } from '../../../commands/guild/d.webchat';
import { dbMock } from '../../../../vitest/utils/mockDb';

const mocks = vi.hoisted(() => ({
  ban: vi.fn(), mode: vi.fn(), setMode: vi.fn(), resolve: vi.fn(), alert: vi.fn(),
}));
vi.mock('../../../../api/v2/webchat/webchat.moderation', async importOriginal => ({
  // The pause lengths and their wording are the real ones.
  ...await importOriginal<typeof import('../../../../api/v2/webchat/webchat.moderation')>(),
  banGuestNetwork: mocks.ban,
  webchatControl: mocks.mode,
  setWebchatMode: mocks.setMode,
  alertModerators: mocks.alert,
}));
vi.mock('../../../../api/v2/webchat/webchat.service', () => ({
  resolveGuest: mocks.resolve,
  guestLabel: (name: string) => `${name} (web guest)`,
  WebchatError: class extends Error {},
}));
const id = '11111111-1111-4111-8111-111111111111';
const guest = { id: 'guest', guild_id: 'guild', display_name: 'Ally' };
const ONE_PM = '2026-12-11T13:00:00Z';
const permission = vi.fn(); const fetchActor = vi.fn();
const setup = (action = 'status', options: Record<string, unknown> = {}, changes = {}) => ({
  guildId: 'guild',
  channelId: 'support',
  user: { id: 'mod' },
  guild: { members: { fetch: fetchActor } },
  options: {
    getSubcommand: () => action,
    getBoolean: (name: string) => options[name],
    getString: (name: string) => options[name],
    getInteger: (name: string) => options[name] ?? null,
    getChannel: () => options.thread,
  },
  deferReply: vi.fn(),
  editReply: vi.fn(),
  ...changes,
});
beforeEach(() => {
  vi.stubGlobal('env', { ...env, DISCORD_GUILD_ID: 'guild' });
  permission.mockReturnValue(true); fetchActor.mockResolvedValue({ displayName: 'Mod', permissions: { has: permission } });
  mocks.mode.mockResolvedValue({ mode: 'OPEN', until: null }); mocks.setMode.mockReset(); mocks.alert.mockReset();
  mocks.ban.mockResolvedValue({ ban: { id }, session: guest });
  mocks.resolve.mockResolvedValue(undefined); dbMock.webchat_bans.count.mockResolvedValue(2);
  dbMock.webchat_bans.findMany.mockResolvedValue([]);
});
afterEach(() => vi.unstubAllGlobals());
it('registers guild-only moderation commands with an ephemeral option for every response', () => {
  const definition = dWebchat.data.toJSON();
  expect(definition.default_member_permissions).toBe(PermissionFlagsBits.BanMembers.toString());
  expect(definition.contexts).toEqual([0]);
  expect(definition.options).toHaveLength(6);
  definition.options?.forEach(command => {
    expect('options' in command && command.options?.some(option => option.name === 'ephemeral')).toBe(true);
  });
  const pause = definition.options?.find(command => command.name === 'pause') as { options: { name: string; required?: boolean; choices?: unknown[] }[] };
  expect(pause.options.find(option => option.name === 'for')).toEqual(expect.objectContaining({
    required: false,
    choices: [{ name: '15 minutes', value: 15 }, { name: '1 hour', value: 60 }, { name: '6 hours', value: 360 }, { name: '24 hours', value: 1440 }],
  }));
});
it.each([{ guild: null }, { guildId: 'other' }])('denies wrong guild contexts: %o', async change => {
  const i = setup('status', {}, change); expect(await dWebchat.execute(i as never)).toBe(false);
  expect(mocks.mode).not.toHaveBeenCalled();
});
it('checks fresh membership and denies a removed moderator despite command visibility', async () => {
  permission.mockReturnValue(false); const i = setup();
  expect(await dWebchat.execute(i as never)).toBe(false);
  expect(fetchActor).toHaveBeenCalledWith({ user: 'mod', force: true });
  expect(permission).toHaveBeenCalledWith(PermissionFlagsBits.BanMembers);
  expect(mocks.mode).not.toHaveBeenCalled();
});
it.each([undefined, false, true])('defaults to private and honors explicit ephemeral=%s', async ephemeral => {
  const i = setup('status', { ephemeral }); expect(await dWebchat.execute(i as never)).toBe(true);
  expect(i.deferReply).toHaveBeenCalledWith({ flags: ephemeral === false ? undefined : MessageFlags.Ephemeral });
  expect(i.editReply).toHaveBeenCalledWith(expect.objectContaining({ content: expect.stringContaining('Active network bans: 2'), allowedMentions: { parse: [] } }));
});
it.each(['NEW_REQUESTS_PAUSED', 'ALL_PAUSED'])('pauses %s until resumed, and alerts moderators', async mode => {
  const i = setup('pause', { mode }); await dWebchat.execute(i as never);
  expect(mocks.setMode).toHaveBeenCalledWith(mode, 'mod', null);
  expect(mocks.alert).toHaveBeenCalledWith('guild', expect.stringContaining('⏸️ **Webchat paused:** Mod paused'));
  expect(mocks.alert).toHaveBeenCalledWith('guild', expect.stringContaining('until someone resumes it'));
});
it('pauses for a set time, which ends by itself', async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-11T12:00:00Z') });
  try {
    const i = setup('pause', { mode: 'NEW_REQUESTS_PAUSED', for: 60 }); await dWebchat.execute(i as never);
    const until = new Date(ONE_PM);
    expect(mocks.setMode).toHaveBeenCalledWith('NEW_REQUESTS_PAUSED', 'mod', until);
    const at = until.getTime() / 1000;
    expect(mocks.alert).toHaveBeenCalledWith('guild', expect.stringContaining(`new webchat requests (open conversations continue) for 1 hour, until <t:${at}:t>`));
    expect(i.editReply).toHaveBeenCalledWith(expect.objectContaining({ content: expect.stringContaining(`<t:${at}:R>`) }));
  } finally {
    vi.useRealTimers();
  }
});
it('resumes without alerting, and rejects forged pause modes', async () => {
  await dWebchat.execute(setup('resume') as never);
  expect(mocks.setMode).toHaveBeenCalledWith('OPEN', 'mod', null);
  expect(mocks.alert).not.toHaveBeenCalled();
  mocks.setMode.mockClear(); await dWebchat.execute(setup('pause', { mode: 'INVALID' }) as never);
  expect(mocks.setMode).not.toHaveBeenCalled();
});
it('shows when a timed pause ends', async () => {
  mocks.mode.mockResolvedValue({ mode: 'ALL_PAUSED', until: new Date(ONE_PM) });
  const i = setup(); await dWebchat.execute(i as never);
  expect(i.editReply).toHaveBeenCalledWith(expect.objectContaining({ content: expect.stringContaining(`Webchat mode: ALL_PAUSED until <t:${new Date(ONE_PM).getTime() / 1000}:f>.`) }));
});
it('requires explicit shared-network confirmation before a ban', async () => {
  const i = setup('ban'); await dWebchat.execute(i as never);
  expect(mocks.ban).not.toHaveBeenCalled();
  expect(i.editReply).toHaveBeenCalledWith(expect.objectContaining({ content: expect.stringContaining('Other people sharing') }));
});
it.each([undefined, { id: 'chosen-thread' }])('bans the selected/current thread network and closes its conversation', async thread => {
  const i = setup('ban', { confirm: true, thread }); await dWebchat.execute(i as never);
  expect(mocks.ban).toHaveBeenCalledWith(thread?.id ?? 'support', 'mod', undefined);
  expect(mocks.resolve).toHaveBeenCalledWith(guest);
  expect(mocks.alert).toHaveBeenCalledWith('guild', [
    `🚫 **Webchat ban:** Mod banned Ally (web guest) from webchat (ban ID: ${id}).`,
    '**Reason:** None given',
    `**Thread:** <#${thread?.id ?? 'support'}>`,
    `A moderator can lift it with \`/webchat unban id:${id}\`.`,
  ].join('\n'));
  expect(i.editReply).toHaveBeenCalledWith(expect.objectContaining({ content: expect.stringContaining(id) }));
});
it('records the reason a moderator gives for a ban', async () => {
  const i = setup('ban', { confirm: true, reason: 'Spamming the form' }); await dWebchat.execute(i as never);
  expect(mocks.ban).toHaveBeenCalledWith('support', 'mod', 'Spamming the form');
  expect(mocks.alert).toHaveBeenCalledWith('guild', expect.stringContaining('**Reason:** Spamming the form'));
});
it('reports a committed ban accurately even if Discord closure fails', async () => {
  mocks.resolve.mockRejectedValue(new Error('offline'));
  const i = setup('ban', { confirm: true }); expect(await dWebchat.execute(i as never)).toBe(true);
  expect(i.editReply).toHaveBeenCalledWith(expect.objectContaining({ content: expect.stringContaining('access block is already active') }));
});
it('lists only limited scoped ban IDs and dates, never network keys or intake', async () => {
  const i = setup('bans'); await dWebchat.execute(i as never);
  expect(i.editReply).toHaveBeenCalledWith(expect.objectContaining({ content: 'There are no active network bans.' }));
  dbMock.webchat_bans.findMany.mockResolvedValue([
    {
      id, created_at: new Date('2026-12-10T00:00:00Z'), network_key: 'secret', reason: 'Spam',
    },
    {
      id, created_at: new Date('2026-12-09T00:00:00Z'), network_key: 'secret', reason: null,
    },
  ] as never);
  await dWebchat.execute(i as never);
  expect(dbMock.webchat_bans.findMany).toHaveBeenCalledWith({ where: { guild_id: 'guild' }, orderBy: { created_at: 'desc' }, take: 10 });
  expect(i.editReply).toHaveBeenLastCalledWith({
    content: `Latest 10 network bans (ID · date UTC · reason):\n${id} · 2026-12-10T00:00:00.000Z · Spam\n${id} · 2026-12-09T00:00:00.000Z`,
    allowedMentions: { parse: [] },
  });
});
it.each([0, 1])('removes only a scoped ban and reports count=%s', async count => {
  dbMock.webchat_bans.deleteMany.mockResolvedValue({ count }); const i = setup('unban', { id });
  await dWebchat.execute(i as never);
  expect(dbMock.webchat_bans.deleteMany).toHaveBeenCalledWith({ where: { id, guild_id: 'guild' } });
  expect(i.editReply).toHaveBeenCalledWith(expect.objectContaining({ content: expect.stringContaining(count ? 'removed' : 'No matching') }));
});
it('rejects invalid ban IDs before querying', async () => {
  const i = setup('unban', { id: 'invalid' }); await dWebchat.execute(i as never);
  expect(dbMock.webchat_bans.deleteMany).not.toHaveBeenCalled();
  expect(i.editReply).toHaveBeenCalledWith(expect.objectContaining({ content: expect.stringContaining('valid ban ID') }));
});
it('reports service errors safely and checks disabled feature status', async () => {
  vi.stubEnv('WEBCHAT_ENABLED', 'true');
  const i = setup(); await dWebchat.execute(i as never);
  expect(i.editReply).toHaveBeenCalledWith(expect.objectContaining({ content: expect.stringContaining('WEBCHAT_ENABLED: true') }));
  fetchActor.mockRejectedValue(new Error('private database detail')); expect(await dWebchat.execute(i as never)).toBe(false);
  expect(i.editReply).toHaveBeenLastCalledWith(expect.stringContaining('could not be confirmed'));
  vi.unstubAllEnvs();
});
