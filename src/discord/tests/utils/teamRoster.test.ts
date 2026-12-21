import {
  clearRosterRoles, fetchRosterSource, hasRosterRole, makeRosterTemplate, refreshRoster, renderRoster,
  rosterContent, rosterPayload, rosterRoleIds, scheduleRoster, setRosterRoles, sourceMessageId, withRosterQueue,
} from '../../utils/teamRoster';

const ROLE_A = '123456789012345678';
const ROLE_B = '223456789012345678';
const GUILD = '323456789012345678';
const SOURCE = '# Team\n- **Current Team:** <@111111111111111111>\n  - Held By: ???\nKeep this description.';

it('replaces only selected roster lines and preserves descriptions and formatting', () => {
  const template = makeRosterTemplate(SOURCE, [ROLE_A, ROLE_B]);
  expect(rosterRoleIds(template)).toEqual([ROLE_A, ROLE_B]);
  expect(renderRoster(template, new Map([[ROLE_A, ['111', '222']], [ROLE_B, []]])))
    .toBe('# Team\n- **Current Team:** <@111>, <@222>\n  - Held By: Unassigned\nKeep this description.');
  expect(renderRoster(template, new Map([[ROLE_A, []], [ROLE_B, ['333']]])))
    .toContain('Current Team:** None\n  - Held By: <@333>');
  expect(makeRosterTemplate(SOURCE, [ROLE_A, '-'])).toContain('Held By: ???');
});

it('handles absent or invalid linked messages and embedded rosters', async () => {
  const description = 'Current Team: None';
  const message = {
    author: { id: 'bot' },
    content: '',
    embeds: [{ description }],
    edit: vi.fn(),
  };
  const channel = { isTextBased: () => true, messages: { fetch: async () => message } };
  const guild = {
    id: GUILD,
    client: { user: { id: 'bot' } },
    channels: { fetch: vi.fn().mockResolvedValue(channel) },
    roles: { fetch: async () => new Map([[ROLE_A, {}]]) },
    members: { fetch: async () => new Map([['111', { id: '111', roles: { cache: new Set([ROLE_A]) } }]]) },
  };
  const findUnique = vi.fn().mockResolvedValue(null);
  vi.stubGlobal('db', { team_rosters: { findUnique } });
  try {
    await refreshRoster(guild as never);
    findUnique.mockResolvedValue({ channel_id: ROLE_A, message_id: ROLE_B, role_ids: [ROLE_A] });
    guild.channels.fetch.mockResolvedValueOnce(null);
    await expect(refreshRoster(guild as never)).rejects.toThrow('channel is unavailable');
    message.author.id = 'other';
    await expect(refreshRoster(guild as never)).rejects.toThrow('not owned');
    message.author.id = 'bot';
    message.embeds = [];
    await expect(refreshRoster(guild as never)).rejects.toThrow('no content');
    message.embeds = [{ description }];
    await refreshRoster(guild as never);
    expect(message.edit).toHaveBeenCalledWith(expect.objectContaining({
      content: '', embeds: [expect.any(Object)], allowedMentions: { parse: [] },
    }));
  } finally {
    clearRosterRoles(GUILD);
    vi.unstubAllGlobals();
  }
});

it('rejects non-text source channels and fetches a valid source', async () => {
  const message = { content: SOURCE };
  const fetch = vi.fn().mockResolvedValueOnce(null)
    .mockResolvedValueOnce({ type: 1 })
    .mockResolvedValueOnce({ type: 0, messages: { fetch: async () => message } });
  const guild = { channels: { fetch } };
  await expect(fetchRosterSource(guild as never, ROLE_A, ROLE_B)).rejects.toThrow('server text channel');
  await expect(fetchRosterSource(guild as never, ROLE_A, ROLE_B)).rejects.toThrow('server text channel');
  await expect(fetchRosterSource(guild as never, ROLE_A, ROLE_B)).resolves.toEqual({
    channel: expect.any(Object), message,
  });
});

it('ignores untracked events and logs failed scheduled refreshes', async () => {
  vi.useFakeTimers();
  const error = vi.fn();
  vi.stubGlobal('log', { error });
  vi.stubGlobal('db', { team_rosters: { findUnique: async () => { throw new Error('offline'); } } });
  const guild = { id: GUILD };
  try {
    clearRosterRoles(GUILD);
    scheduleRoster(guild as never);
    await vi.advanceTimersByTimeAsync(2000);
    expect(error).not.toHaveBeenCalled();
    setRosterRoles(GUILD, [ROLE_A]);
    scheduleRoster(guild as never);
    await vi.advanceTimersByTimeAsync(2000);
    expect(error).toHaveBeenCalledOnce();
    scheduleRoster(guild as never);
    clearRosterRoles(GUILD);
    await vi.advanceTimersByTimeAsync(2000);
    expect(error).toHaveBeenCalledOnce();
  } finally {
    clearRosterRoles(GUILD);
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

it('rejects missing, extra and reserved slots', () => {
  expect(() => makeRosterTemplate(SOURCE, [ROLE_A])).toThrow();
  expect(() => makeRosterTemplate(SOURCE, [ROLE_A, ROLE_B, ROLE_A])).toThrow();
  expect(() => makeRosterTemplate(SOURCE, ['-', '-'])).toThrow();
  expect(() => makeRosterTemplate('{{team-role:123}}', [ROLE_A])).toThrow();
});

it('preserves CRLF and label formatting when replacing roster lines', () => {
  const source = '# Team\r\n- **current team:** old\r\nOther text';
  const template = makeRosterTemplate(source, [ROLE_A]);
  expect(template).toBe(`# Team\r\n- **current team:** {{team-role:${ROLE_A}}}\r\nOther text`);
});

it('accepts only message links in the configured guild', () => {
  expect(sourceMessageId(`https://discord.com/channels/${GUILD}/${ROLE_A}/${ROLE_B}`, GUILD))
    .toEqual({ channelId: ROLE_A, messageId: ROLE_B });
  expect(sourceMessageId(`https://discord.com/channels/${GUILD}/${ROLE_A}/${ROLE_B}`, ROLE_A)).toBeNull();
  expect(sourceMessageId('https://example.com', GUILD)).toBeNull();
});

it('uses current role membership, suppresses mentions and rejects missing roles or oversized output', async () => {
  const guild = {
    roles: { fetch: async () => new Map([[ROLE_A, {}], [ROLE_B, {}]]) },
    members: {
      fetch: async () => new Map([
        ['222', { id: '222', roles: { cache: new Set([ROLE_A]) } }],
        ['111', { id: '111', roles: { cache: new Set([ROLE_A, ROLE_B]) } }],
      ]),
    },
  };
  const template = makeRosterTemplate(SOURCE, [ROLE_A, ROLE_B]);
  const content = await rosterContent(guild as never, template, false);
  expect(content).toContain('Current Team:** <@111>, <@222>');
  expect(content).toContain('Held By: <@111>');
  expect(rosterPayload(content, false).allowedMentions).toEqual({ parse: [] });
  await expect(rosterContent(guild as never, template + 'x'.repeat(2001), false)).rejects.toThrow('size limit');
  await expect(rosterContent(guild as never, makeRosterTemplate(SOURCE, ['423456789012345678', ROLE_B]), true))
    .rejects.toThrow('no longer exists');
});

it('tracks only configured roles and serializes actions even after a failure', async () => {
  setRosterRoles(GUILD, [ROLE_A, '-']);
  expect(hasRosterRole(GUILD, [ROLE_B])).toBe(false);
  expect(hasRosterRole(GUILD, [ROLE_A])).toBe(true);
  const order: number[] = [];
  const first = withRosterQueue(GUILD, async () => { order.push(1); throw new Error('failed'); });
  const second = withRosterQueue(GUILD, async () => { order.push(2); });
  await expect(first).rejects.toThrow('failed');
  await second;
  expect(order).toEqual([1, 2]);
  clearRosterRoles(GUILD);
  expect(hasRosterRole(GUILD, [ROLE_A])).toBe(false);
});

it('refreshes the bot-owned message after membership changes and coalesces events', async () => {
  vi.useFakeTimers();
  const members = new Map([['111', { id: '111', roles: { cache: new Set([ROLE_A]) } }]]);
  const message = {
    author: { id: 'bot' },
    content: '# Team\nCurrent Team: None',
    embeds: [],
    edit: vi.fn(async (payload: { content: string }) => { message.content = payload.content; }),
  };
  const guild = {
    id: GUILD,
    client: { user: { id: 'bot' } },
    channels: { fetch: async () => ({ isTextBased: () => true, messages: { fetch: async () => message } }) },
    roles: { fetch: async () => new Map([[ROLE_A, {}]]) },
    members: { fetch: async () => members },
  };
  vi.stubGlobal('db', {
    team_rosters: {
      findUnique: async () => ({
        guild_id: GUILD, channel_id: ROLE_A, message_id: ROLE_B, role_ids: [ROLE_A],
      }),
    },
  });
  try {
    await refreshRoster(guild as never);
    expect(message.content).toContain('<@111>');
    members.clear();
    scheduleRoster(guild as never);
    scheduleRoster(guild as never);
    await vi.advanceTimersByTimeAsync(2000);
    expect(message.content).toContain('Current Team: None');
    expect(message.edit).toHaveBeenCalledTimes(2);
    await refreshRoster(guild as never);
    expect(message.edit).toHaveBeenCalledTimes(2);
  } finally {
    clearRosterRoles(GUILD);
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});
