import { PermissionFlagsBits, TextChannel } from 'discord.js';
import guestHelperButton, { guestAttentionButton, guestBanButton, guestPauseButton } from '../../utils/webchatControls';
import { dbMock } from '../../../vitest/utils/mockDb';

const mocks = vi.hoisted(() => ({
  ticket: vi.fn(),
  thread: vi.fn(),
  resolve: vi.fn(),
  teamResolve: vi.fn(),
  lock: vi.fn(),
  rename: vi.fn(),
  buttons: vi.fn(),
  note: vi.fn(),
  ban: vi.fn(),
  modButtons: vi.fn(),
  alert: vi.fn(),
  setMode: vi.fn(),
  control: vi.fn(),
  attention: vi.fn(),
  pageOpen: vi.fn(),
}));
vi.mock('../../../api/v2/webchat/webchat.service', () => ({
  guestTicket: mocks.ticket,
  guestThread: mocks.thread,
  resolveGuest: mocks.resolve,
  teamResolveGuest: mocks.teamResolve,
  withGuestLock: mocks.lock,
  guestLabel: (name: string) => name,
  noteToStaff: mocks.note,
  requestGuestAttention: mocks.attention,
  WebchatError: class extends Error { constructor(public status: number, message: string) { super(message); } },
}));
vi.mock('../../../api/v2/webchat/webchat.moderation', async importOriginal => ({
  // The pause lengths and their wording are the real ones.
  ...await importOriginal<typeof import('../../../api/v2/webchat/webchat.moderation')>(),
  banGuestSession: mocks.ban,
  alertModerators: mocks.alert,
  setWebchatMode: mocks.setMode,
  webchatControl: mocks.control,
}));
vi.mock('../../../api/v2/webchat/webchat.stream', () => ({ guestPageOpen: mocks.pageOpen }));
vi.mock('../../utils/tripsitme', async original => ({ ...await original<object>(), tripsitterButtons: mocks.buttons, guestModerationButtons: mocks.modButtons }));
vi.mock('../../utils/ticketIcons', async original => ({ ...await original<object>(), setTicketChannelName: mocks.rename }));
const id = '11111111-1111-4111-8111-111111111111';
const UNAVAILABLE = 'This guest session is unavailable.';
const session = { id, guild_id: 'guild', display_name: 'Guest' };
let row: { id: string; meta_thread_id: string | null };
const metaSend = vi.fn();
const createMeta = vi.fn();
const fetchChannel = vi.fn();
const fetchActor = vi.fn();
const memberHas = vi.fn();
const permission = vi.fn();
const SUPPORT = 'support';
const STAFF_THREAD = 'staff-thread';
const thread = { id: SUPPORT, name: 'Support' };
let channel: { isSendable: () => boolean; send: typeof metaSend; threads: { create: typeof createMeta } };
const setup = (action = 'tripsitmeOwned', changes: object = {}) => ({
  customId: `${action}~web:${id}`,
  guildId: 'guild',
  channelId: 'meta',
  user: { id: 'helper' },
  guild: { members: { fetch: fetchActor }, channels: { fetch: fetchChannel } },
  deferReply: vi.fn(),
  editReply: vi.fn(),
  ...changes,
});
beforeEach(() => {
  vi.stubGlobal('env', { ...env, DISCORD_GUILD_ID: 'guild' });
  row = { id: 'ticket', meta_thread_id: null };
  dbMock.webchat_sessions.findUnique.mockResolvedValue(session as never);
  dbMock.discord_guilds.upsert.mockResolvedValue({ channel_tripsitmeta: 'meta', role_tripsitter: 'team', role_helper: 'helper' } as never);
  mocks.ticket.mockResolvedValue({ ticket: row }); mocks.thread.mockResolvedValue(thread);
  mocks.lock.mockImplementation(async (_id: string, fn: () => Promise<void>) => fn());
  mocks.rename.mockReset(); mocks.buttons.mockReturnValue({ row: 'team' }); mocks.modButtons.mockReturnValue({ row: 'moderation' });
  permission.mockReturnValue(true); memberHas.mockReturnValue(false);
  fetchActor.mockResolvedValue({ displayName: 'Helper', permissions: { has: permission }, roles: { cache: { has: memberHas } } });
  metaSend.mockReset(); createMeta.mockReset();
  createMeta.mockResolvedValue({ id: STAFF_THREAD, send: metaSend });
  channel = { isSendable: () => true, send: metaSend, threads: { create: createMeta } };
  Object.setPrototypeOf(channel, TextChannel.prototype);
  fetchChannel.mockReset(); fetchChannel.mockResolvedValue(channel);
});
afterEach(() => vi.unstubAllGlobals());

it.each([{ guildId: 'other' }, { guild: null }, { customId: 'tripsitmeOwned~wrong' }])('denies invalid guild/session context: %o', async change => {
  const i = setup('tripsitmeOwned', change); await guestHelperButton(i as never);
  expect(i.editReply).toHaveBeenCalledWith(UNAVAILABLE);
});
it('denies missing sessions and sessions for another guild', async () => {
  dbMock.webchat_sessions.findUnique.mockResolvedValueOnce(null);
  const i = setup(); await guestHelperButton(i as never);
  expect(i.editReply).toHaveBeenCalledWith(UNAVAILABLE);
  dbMock.webchat_sessions.findUnique.mockResolvedValueOnce({ ...session, guild_id: 'other' } as never);
  await guestHelperButton(i as never); expect(mocks.lock).not.toHaveBeenCalled();
});
it('denies ordinary members and controls copied outside coordination', async () => {
  permission.mockReturnValue(false);
  const i = setup(); await guestHelperButton(i as never);
  expect(i.editReply).toHaveBeenCalledWith('Only the support team can use this control.');
  permission.mockReturnValue(true);
  const other = setup('tripsitmeOwned', { channelId: 'other' }); await guestHelperButton(other as never);
  expect(other.editReply).toHaveBeenCalledWith('Use this control in the support coordination room.');
});
it('uses fresh actor membership and supports helper-role authorization', async () => {
  permission.mockReturnValue(false); memberHas.mockReturnValue(true);
  const i = setup(); await guestHelperButton(i as never);
  expect(fetchActor).toHaveBeenCalledWith({ user: 'helper', force: true });
  expect(dbMock.user_tickets.update).toHaveBeenCalledWith({ where: { id: 'ticket' }, data: { status: 'OWNED' } });
  expect(metaSend).toHaveBeenCalledWith(expect.objectContaining({ content: expect.stringContaining('<#support>') }));
});
it('revokes a blocked guest\'s access through the shared service', async () => {
  const i = setup('webchatBlock'); await guestHelperButton(i as never);
  expect(mocks.resolve).toHaveBeenCalledWith(session, true);
  expect(i.editReply).toHaveBeenCalledWith('Guest access revoked.');
});
it('resolves without ending the guest\'s chat, and tells the team the guest can still reply', async () => {
  const i = setup('tripsitmeTeamClose'); await guestHelperButton(i as never);
  expect(mocks.teamResolve).toHaveBeenCalledWith(session);
  expect(mocks.resolve).not.toHaveBeenCalled();
  expect(metaSend).toHaveBeenCalledWith(expect.objectContaining({ content: expect.stringContaining('can still reply until they end the chat'), allowedMentions: { parse: [] } }));
  expect(i.editReply).toHaveBeenCalledWith('Conversation resolved. The guest can still reply until they end the chat.');
});
it('creates and records a private staff discussion, and reuses existing discussions', async () => {
  const i = setup('tripsitmeMeta'); await guestHelperButton(i as never);
  expect(createMeta).toHaveBeenCalledWith(expect.objectContaining({ type: 12, invitable: false }));
  expect(dbMock.user_tickets.update).toHaveBeenCalledWith({ where: { id: 'ticket' }, data: { meta_thread_id: STAFF_THREAD } });
  expect(metaSend).toHaveBeenCalledWith(expect.objectContaining({ content: expect.stringContaining('not shown to the guest') }));
  // The team's controls, then Ban from webchat and Pause webchat.
  expect(metaSend.mock.calls[0][0].components).toEqual([{ row: 'team' }, { row: 'moderation' }]);
  expect(mocks.modButtons).toHaveBeenCalledWith(`web:${id}`);
  row.meta_thread_id = 'existing'; await guestHelperButton(i as never); expect(createMeta).toHaveBeenCalledTimes(1);
});
it('fails safely for absent configuration, invalid discussion parents, and Discord errors', async () => {
  const i = setup('tripsitmeMeta');
  dbMock.discord_guilds.upsert.mockResolvedValueOnce({ channel_tripsitmeta: null } as never);
  await guestHelperButton(i as never);
  fetchChannel.mockResolvedValueOnce({}); await guestHelperButton(i as never);
  fetchActor.mockRejectedValueOnce(new Error('offline')); await guestHelperButton(i as never);
  expect(i.editReply).toHaveBeenCalledWith('This action could not be completed. Refresh the ticket state before trying again.');
});
it('sends scoped backup alerts and tolerates unavailable message destinations', async () => {
  row.meta_thread_id = 'existing'; const i = setup('tripsitmeBackup'); await guestHelperButton(i as never);
  expect(fetchChannel).toHaveBeenCalledWith('existing');
  expect(metaSend).toHaveBeenCalledWith(expect.objectContaining({ allowedMentions: { parse: [], roles: ['team', 'helper'] } }));
  channel.isSendable = () => false; await guestHelperButton(setup() as never);
  await guestHelperButton(i as never); expect(i.editReply).toHaveBeenCalledWith('Done.');
});
it('calls only Tripsitters for backup on a team member’s test', async () => {
  dbMock.webchat_sessions.findUnique.mockResolvedValue({ ...session, test_by: '123' } as never);
  await guestHelperButton(setup('tripsitmeBackup') as never);
  expect(metaSend).toHaveBeenCalledWith(expect.objectContaining({ content: expect.stringMatching(/^<@&team> /), allowedMentions: { parse: [], roles: ['team'] } }));
});
it('uses a safe fallback name and rejects unknown actions', async () => {
  dbMock.webchat_sessions.findUnique.mockResolvedValueOnce({ ...session, display_name: null } as never);
  const i = setup('unknown'); await guestHelperButton(i as never);
  expect(i.editReply).toHaveBeenCalledWith('This action could not be completed. Refresh the ticket state before trying again.');
});

describe('Get their attention', () => {
  beforeEach(() => {
    Object.assign(row, { thread_id: SUPPORT });
    mocks.attention.mockReset(); mocks.attention.mockResolvedValue(null);
    mocks.pageOpen.mockReset(); mocks.pageOpen.mockReturnValue(true);
    // A helper: the whole support team may use it, not only tripsitters.
    permission.mockReturnValue(false); memberHas.mockImplementation(roleId => roleId === 'helper');
  });
  const press = async (changes: object = {}) => {
    const i = setup('webchatAttention', { channelId: SUPPORT, ...changes });
    await guestAttentionButton(i as never);
    return i;
  };
  it('alerts the guest’s open page, in their name', async () => {
    const i = await press();
    expect(i.deferReply).toHaveBeenCalledWith({ flags: expect.anything() });
    expect(mocks.attention).toHaveBeenCalledWith(session, 'Helper');
    expect(i.editReply).toHaveBeenCalledWith(expect.stringContaining('their page is open'));
  });
  it('says so when the guest’s page isn’t connected', async () => {
    mocks.pageOpen.mockReturnValue(false);
    const i = await press();
    expect(i.editReply).toHaveBeenCalledWith(expect.stringContaining('isn’t connected right now'));
  });
  it('works from the staff discussion and coordination room too', async () => {
    row.meta_thread_id = STAFF_THREAD;
    await press({ channelId: STAFF_THREAD });
    await press({ channelId: 'meta' });
    expect(mocks.attention).toHaveBeenCalledTimes(2);
  });
  it('asks the team to wait when someone pressed it moments ago', async () => {
    mocks.attention.mockResolvedValue(12);
    const i = await press();
    expect(i.editReply).toHaveBeenCalledWith('Someone asked for their attention moments ago. Try again in 12 seconds.');
  });
  it('is only for the support team', async () => {
    memberHas.mockReturnValue(false);
    const i = await press();
    expect(i.editReply).toHaveBeenCalledWith('Only the support team can use this control.');
    expect(mocks.attention).not.toHaveBeenCalled();
  });
  it('works only in that guest’s threads', async () => {
    const i = await press({ channelId: 'another-guests-thread' });
    expect(i.editReply).toHaveBeenCalledWith('Use this control in the guest’s support thread.');
    expect(mocks.attention).not.toHaveBeenCalled();
  });
  it('refuses a session that is gone, or a conversation that has ended', async () => {
    dbMock.webchat_sessions.findUnique.mockResolvedValueOnce(null);
    expect((await press()).editReply).toHaveBeenCalledWith(UNAVAILABLE);
    const { WebchatError } = await import('../../../api/v2/webchat/webchat.service');
    mocks.attention.mockRejectedValue(new WebchatError(409, 'This conversation is closed.'));
    expect((await press()).editReply).toHaveBeenCalledWith('This conversation has ended, so their page can’t be alerted.');
    mocks.attention.mockRejectedValue(new Error('Discord unavailable'));
    expect((await press()).editReply).toHaveBeenCalledWith('Their attention could not be requested. Try again in a moment.');
  });
});

describe('Ban from webchat', () => {
  const submitReply = vi.fn();
  const banSetup = (changes: object = {}, reason = '  Spamming the form  ') => {
    submitReply.mockReset();
    const submit = {
      customId: 'webchatBanSubmit~click', deferReply: vi.fn(), editReply: submitReply, fields: { getTextInputValue: () => reason },
    };
    return {
      ...setup('webchatBan'),
      id: 'click',
      channelId: SUPPORT,
      showModal: vi.fn(),
      awaitModalSubmit: vi.fn(async ({ filter }: { filter: (value: typeof submit) => boolean }) => (filter(submit) ? submit : new Promise(() => {}))),
      ...changes,
    };
  };
  beforeEach(() => {
    Object.assign(row, { thread_id: SUPPORT });
    mocks.ban.mockReset(); mocks.ban.mockResolvedValue({ ban: { id: 'ban-1' } });
    mocks.resolve.mockReset(); mocks.note.mockReset(); mocks.alert.mockReset();
    // A tripsitter without Ban Members.
    permission.mockReturnValue(false); memberHas.mockImplementation(roleId => roleId === 'team');
  });
  it('asks why, then bans the guest’s network, ends their conversation and tells the team', async () => {
    const i = banSetup(); await guestBanButton(i as never);
    expect(i.showModal).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ custom_id: 'webchatBanSubmit~click', title: 'Ban from webchat' }) }));
    expect(mocks.ban).toHaveBeenCalledWith(session, 'helper', 'Spamming the form');
    expect(mocks.resolve).toHaveBeenCalledWith(session, true);
    expect(mocks.note).toHaveBeenCalledWith('guild', row, 'Helper banned Guest from webchat (ban ID: ban-1). Reason: Spamming the form');
    expect(mocks.alert).toHaveBeenCalledWith('guild', [
      '🚫 **Webchat ban:** Helper banned Guest from webchat (ban ID: ban-1).',
      '**Reason:** Spamming the form',
      '**Support thread:** <#support>',
      'A moderator can lift it with `/webchat unban id:ban-1`.',
    ].join('\n'));
    expect(submitReply).toHaveBeenCalledWith('Done: banned Guest from webchat (ban ID: ban-1). Moderators have been told.');
  });
  it('lets a moderator ban too', async () => {
    memberHas.mockReturnValue(false); permission.mockImplementation(flag => flag === PermissionFlagsBits.BanMembers);
    await guestBanButton(banSetup() as never);
    expect(mocks.ban).toHaveBeenCalled();
  });
  it('is not for helpers', async () => {
    memberHas.mockImplementation(roleId => roleId === 'helper');
    await guestBanButton(banSetup() as never);
    expect(submitReply).toHaveBeenCalledWith('Only tripsitters and moderators can use webchat moderation.');
    expect(mocks.ban).not.toHaveBeenCalled();
    expect(mocks.resolve).not.toHaveBeenCalled();
  });
  it('works only in that guest’s threads', async () => {
    await guestBanButton(banSetup({ channelId: 'another-guests-thread' }) as never);
    expect(submitReply).toHaveBeenCalledWith('Use this control in the guest’s support thread.');
    expect(mocks.ban).not.toHaveBeenCalled();
  });
  it('still blocks the browser when no network was recorded', async () => {
    const { WebchatError } = await import('../../../api/v2/webchat/webchat.service');
    mocks.ban.mockRejectedValue(new WebchatError(409, 'No network'));
    await guestBanButton(banSetup() as never);
    expect(mocks.resolve).toHaveBeenCalledWith(session, true);
    expect(submitReply).toHaveBeenCalledWith(expect.stringContaining('No network was recorded'));
    // Moderators still hear about it, without an unban hint for a ban that doesn't exist.
    expect(mocks.alert).toHaveBeenCalledWith('guild', expect.stringContaining('blocked Guest\'s browser from webchat'));
    expect(mocks.alert).toHaveBeenCalledWith('guild', expect.not.stringContaining('/webchat unban'));
  });
  it('reports the ban once it is in force, even if closing the conversation fails', async () => {
    mocks.resolve.mockRejectedValue(new Error('Discord unavailable'));
    await guestBanButton(banSetup() as never);
    expect(mocks.note).toHaveBeenCalled();
    expect(submitReply).toHaveBeenCalledWith(expect.stringContaining('Done: banned Guest from webchat'));
  });
  it('bans nobody when the ban itself fails', async () => {
    mocks.ban.mockRejectedValue(new Error('database down'));
    await guestBanButton(banSetup() as never);
    expect(mocks.resolve).not.toHaveBeenCalled();
    expect(submitReply).toHaveBeenCalledWith('The ban could not be completed. Check /webchat bans before trying again.');
  });
  it('refuses a control for a session that is gone', async () => {
    dbMock.webchat_sessions.findUnique.mockResolvedValueOnce(null);
    await guestBanButton(banSetup() as never);
    expect(submitReply).toHaveBeenCalledWith(UNAVAILABLE);
    expect(mocks.ban).not.toHaveBeenCalled();
  });
});

describe('Pause webchat', () => {
  const submitReply = vi.fn();
  const pauseSetup = (choices: { length?: string; mode?: string; reason?: string } = {}) => {
    submitReply.mockReset();
    const values: Record<string, string> = { webchatPauseLength: choices.length ?? '60', webchatPauseMode: choices.mode ?? 'NEW_REQUESTS_PAUSED' };
    const submit = {
      customId: 'webchatPauseSubmit~click',
      deferReply: vi.fn(),
      editReply: submitReply,
      fields: { getStringSelectValues: (field: string) => [values[field]], getTextInputValue: () => choices.reason ?? '  Ban evasion  ' },
    };
    return {
      ...setup('webchatPause'),
      id: 'click',
      channelId: 'meta',
      showModal: vi.fn(),
      awaitModalSubmit: vi.fn(async ({ filter }: { filter: (value: typeof submit) => boolean }) => (filter(submit) ? submit : new Promise(() => {}))),
    };
  };
  const now = new Date('2026-12-11T12:00:00Z');
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now });
    Object.assign(row, { thread_id: SUPPORT });
    mocks.setMode.mockReset(); mocks.alert.mockReset(); mocks.note.mockReset();
    mocks.control.mockResolvedValue({ mode: 'OPEN', until: null });
    permission.mockReturnValue(false); memberHas.mockImplementation(roleId => roleId === 'team');
  });
  afterEach(() => vi.useRealTimers());
  it('asks how long and what to stop, pauses until then, and alerts moderators', async () => {
    const i = pauseSetup(); await guestPauseButton(i as never);
    const modal = i.showModal.mock.calls[0][0].toJSON();
    expect(modal).toEqual(expect.objectContaining({ custom_id: 'webchatPauseSubmit~click', title: 'Pause webchat' }));
    const [length, mode, reason] = modal.components.map((label: { component: { custom_id: string } }) => label.component);
    expect(length).toEqual(expect.objectContaining({ custom_id: 'webchatPauseLength', required: true }));
    expect(length.options.map((option: { label: string }) => option.label)).toEqual(['15 minutes', '1 hour', '6 hours', '24 hours']);
    expect(mode.options.map((option: { value: string; default?: boolean }) => [option.value, option.default ?? false]))
      .toEqual([['NEW_REQUESTS_PAUSED', true], ['ALL_PAUSED', false]]);
    expect(reason).toEqual(expect.objectContaining({ custom_id: 'webchatPauseReason', required: false }));

    const until = new Date('2026-12-11T13:00:00Z');
    const at = until.getTime() / 1000;
    const pause = `paused new webchat requests (open conversations continue) for 1 hour, until <t:${at}:t> (<t:${at}:R>)`;
    expect(mocks.setMode).toHaveBeenCalledWith('NEW_REQUESTS_PAUSED', 'helper', until);
    expect(mocks.note).toHaveBeenCalledWith('guild', row, `Helper ${pause}.`);
    expect(mocks.alert).toHaveBeenCalledWith('guild', `⏸️ **Webchat paused:** Helper ${pause}.\n**Reason:** Ban evasion\nResume early with \`/webchat resume\`.`);
    expect(submitReply).toHaveBeenCalledWith(`Done: ${pause}. Moderators have been told.`);
  });
  it('can stop everything for a while, without a reason', async () => {
    await guestPauseButton(pauseSetup({ length: '15', mode: 'ALL_PAUSED', reason: '' }) as never);
    expect(mocks.setMode).toHaveBeenCalledWith('ALL_PAUSED', 'helper', new Date('2026-12-11T12:15:00Z'));
    expect(mocks.alert).toHaveBeenCalledWith('guild', expect.stringContaining('paused all of webchat, including open conversations for 15 minutes'));
    expect(mocks.alert).toHaveBeenCalledWith('guild', expect.stringContaining('**Reason:** None given'));
  });
  it.each([
    [{ mode: 'ALL_PAUSED', until: null }, 'Webchat is already paused until a moderator resumes it.'],
    [{ mode: 'NEW_REQUESTS_PAUSED', until: new Date('2026-12-11T12:30:00Z') }, `Webchat is already paused until <t:${new Date('2026-12-11T12:30:00Z').getTime() / 1000}:t>.`],
  ])('leaves a pause already in force alone: %o', async (control, reply) => {
    mocks.control.mockResolvedValue(control);
    await guestPauseButton(pauseSetup() as never);
    expect(submitReply).toHaveBeenCalledWith(expect.stringContaining(reply));
    expect(mocks.setMode).not.toHaveBeenCalled();
    expect(mocks.alert).not.toHaveBeenCalled();
  });
  it('is not for helpers', async () => {
    memberHas.mockImplementation(roleId => roleId === 'helper');
    await guestPauseButton(pauseSetup() as never);
    expect(submitReply).toHaveBeenCalledWith('Only tripsitters and moderators can use webchat moderation.');
    expect(mocks.setMode).not.toHaveBeenCalled();
  });
  it.each([{ length: '999' }, { mode: 'OPEN' }])('refuses a choice the form never offered: %o', async choices => {
    await guestPauseButton(pauseSetup(choices) as never);
    expect(submitReply).toHaveBeenCalledWith('Choose how long and what to pause.');
    expect(mocks.setMode).not.toHaveBeenCalled();
  });
  it('says so when the pause could not be saved', async () => {
    mocks.setMode.mockRejectedValue(new Error('database down'));
    await guestPauseButton(pauseSetup() as never);
    expect(submitReply).toHaveBeenCalledWith('Webchat could not be paused. Check /webchat status before trying again.');
    expect(mocks.alert).not.toHaveBeenCalled();
  });
});
