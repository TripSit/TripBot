/* eslint-disable @stylistic/max-len, sonarjs/no-duplicate-string */
import { ChannelType, MessageFlags, PermissionFlagsBits } from 'discord.js';
import type { werewolf_phase, werewolf_players } from '@db/tripbot';
import {
  werewolf, werewolfButton, werewolfSelect,
} from '../../commands/guild/d.werewolf';
import { Prisma, werewolfRequiredPlayers } from '../../../global/commands/g.werewolf';
import {
  buttonRows, endEmbed, morningEmbed, renderLobby, renderNightPhase, werewolfAdvancePhase, WerewolfButton, werewolfMaxPlayers,
} from '../../utils/werewolf';
import { WerewolfGameWithPlayers } from '../../../global/utils/werewolf/types';
import { dbMock } from '../../../vitest/utils/mockDb';
import { lastReply, resolvingModal, slashStub } from '../../../vitest/utils/commandStubs';

vi.mock('../../utils/context', () => ({ default: vi.fn(async () => 'ctx') }));

const GAME = 'a0000000-0000-4000-8000-000000000001';
const TOWN = 'town-channel';
const DEN = 'den-thread';

type Row = { toJSON: () => { components: Array<{ custom_id: string }> } };
type Payload = { content?: string; components?: Row[]; embeds?: Array<{ data: { title?: string; description?: string } }> };

function player(discordId: string, overrides: Partial<werewolf_players> = {}): werewolf_players {
  return {
    id: `id-${discordId}`,
    game_id: GAME,
    discord_id: discordId,
    role: 'VILLAGER',
    team: 'TOWN',
    is_alive: true,
    killed_on_day: null,
    hung_on_day: null,
    joined_at: new Date('2026-12-01'),
    ...overrides,
  };
}

const wolf = (discordId: string, overrides: Partial<werewolf_players> = {}) => player(discordId, {
  role: 'WOLF', team: 'WOLVES', ...overrides,
});

function game(phase: werewolf_phase, players: werewolf_players[], day = 1): WerewolfGameWithPlayers {
  return {
    id: GAME,
    guild_id: 'g1',
    channel_id: TOWN,
    wolfden_thread_id: DEN,
    phase,
    phase_end_time: new Date('2026-12-21T12:00:00Z'),
    day,
    message_id: 'game-message',
    wolf_message_id: null,
    test_role: null,
    created_at: new Date('2026-12-21'),
    updated_at: new Date('2026-12-21'),
    werewolf_players: players,
  };
}

const villagers = (count: number) => Array.from({ length: count }, (_, i) => player(`v${i}`));

/** Every lookup of the game (by guild or by id) returns this state. */
function useGame(state: WerewolfGameWithPlayers | null) {
  dbMock.werewolf_games.findUnique.mockResolvedValue(state as never);
  if (state) dbMock.werewolf_games.findUniqueOrThrow.mockResolvedValue(state as never);
}

function channel(id: string) {
  return {
    id,
    type: ChannelType.GuildText,
    gameMessage: { edit: vi.fn() },
    messages: { fetch: vi.fn() },
    send: vi.fn(async () => ({ id: `${id}-sent` })),
    permissionOverwrites: { edit: vi.fn(), delete: vi.fn(async () => null) },
    // The bot and the tester have every permission the game needs.
    permissionsFor: vi.fn<(who: { id: string }) => { has: (flag: bigint) => boolean }>(() => ({ has: () => true })),
    isThread: () => id === DEN,
    archived: false,
    setArchived: vi.fn(),
    delete: vi.fn(async () => null),
    members: { add: vi.fn(async () => null), remove: vi.fn(async () => null) },
    threads: { create: vi.fn(async (): Promise<unknown> => null) },
  };
}

let town: ReturnType<typeof channel>;
let den: ReturnType<typeof channel>;
let guild: Record<string, unknown>;

function button(customId: string, userId = 'u1') {
  return {
    id: 'int1',
    customId,
    user: { id: userId },
    guild,
    reply: vi.fn(),
    update: vi.fn(),
    deferUpdate: vi.fn(),
    editReply: vi.fn(),
    followUp: vi.fn(async () => null),
    showModal: vi.fn(),
    awaitModalSubmit: vi.fn(() => new Promise(() => { /* never submitted */ })),
  };
}

const replyOf = (mock: { mock: { calls: unknown[][] } }) => mock.mock.calls.at(-1)?.[0] as Payload;
const rowIds = (payload: Payload) => (payload.components ?? []).map(row => row.toJSON().components.map(c => c.custom_id));

beforeEach(() => {
  town = channel(TOWN);
  den = channel(DEN);
  town.threads.create.mockResolvedValue(den);
  town.messages.fetch.mockResolvedValue(town.gameMessage);
  den.messages.fetch.mockResolvedValue(den.gameMessage);
  guild = {
    id: 'g1',
    roles: { everyone: { id: 'g1' } },
    members: { cache: new Map(), me: { id: 'bot' } },
    channels: { fetch: vi.fn(async (id: string) => ({ [TOWN]: town, [DEN]: den })[id] ?? null) },
  };
  dbMock.werewolf_games.update.mockResolvedValue({} as never);
  dbMock.werewolf_games.delete.mockResolvedValue({} as never);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('/werewolf definition', () => {
  it('is guild-only', () => {
    expect(werewolf.data.toJSON().contexts).toEqual([0]);
  });

  it('offers the test_role option outside production', () => {
    const option = werewolf.data.toJSON().options?.find(o => o.name === 'test_role') as { choices?: Array<{ value: string }> };
    expect(option.choices?.map(choice => choice.value)).toEqual(['SEER', 'DOCTOR', 'HUNTER']);
  });
  it('never offers test_role in production', async () => {
    vi.resetModules();
    vi.stubGlobal('env', { ...env, NODE_ENV: 'production' });
    const prod = await import('../../commands/guild/d.werewolf');
    expect(prod.werewolf.data.toJSON().options ?? []).toEqual([]);
  });
});

describe('/werewolf', () => {
  const run = (channelId: string, options: Record<string, unknown> = {}) => {
    const stub = slashStub({
      guild, channel: { id: channelId }, options, extra: { channelId, fetchReply: vi.fn(async () => ({ id: 'lobby' })) },
    });
    return { stub, result: werewolf.execute(stub as never) };
  };
  /** No game for the command's own lookup and gameCreate's re-check, then the new lobby. */
  const newLobby = (state = game('LOBBY', [])) => {
    dbMock.werewolf_games.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValue(state as never);
    dbMock.werewolf_games.create.mockResolvedValueOnce(state as never);
  };
  const refusal = (stub: { reply: unknown }) => lastReply({ editReply: stub.reply as never });

  it('passes the chosen test role to a new lobby and shows it there', async () => {
    newLobby({ ...game('LOBBY', []), test_role: 'DOCTOR' });
    const { stub, result } = run(TOWN, { test_role: 'DOCTOR' });

    expect(await result).toBe(true);
    expect(dbMock.werewolf_games.create).toHaveBeenCalledWith({ data: expect.objectContaining({ test_role: 'DOCTOR' }) });
    expect(replyOf(stub.editReply).embeds?.[0].data.description).toContain('one townsperson will be the Doctor');
  });

  it('opens a public lobby in the game channel and remembers its message', async () => {
    newLobby();
    const { stub, result } = run(TOWN);

    expect(await result).toBe(true);
    expect(stub.deferReply).toHaveBeenCalledWith();
    expect(replyOf(stub.editReply).embeds?.[0].data.title).toBe('Werewolf Lobby');
    expect(dbMock.werewolf_games.update).toHaveBeenCalledWith({ where: { id: GAME }, data: { message_id: 'lobby' } });
  });

  it('opens the lobby in whatever channel it was used in, with no channels configured', async () => {
    newLobby();
    const { result } = run(TOWN);

    expect(await result).toBe(true);
    expect(dbMock.werewolf_games.create).toHaveBeenCalledWith({
      data: { guild_id: 'g1', channel_id: TOWN, test_role: null },
    });
  });

  it('refuses anything but a regular text channel', async () => {
    dbMock.werewolf_games.findUnique.mockResolvedValue(null);
    const { stub, result } = run('a-thread');

    expect(await result).toBe(false);
    expect(refusal(stub)).toMatchObject({
      content: 'Werewolf has to be played in a regular text channel.', flags: MessageFlags.Ephemeral,
    });
  });

  it('refuses someone who could not mute the channel themselves', async () => {
    dbMock.werewolf_games.findUnique.mockResolvedValue(null);
    town.permissionsFor.mockImplementation((who: { id: string }) => ({ has: () => who.id === 'bot' }));
    const { stub, result } = run(TOWN);

    expect(await result).toBe(false);
    expect(refusal(stub)).toMatchObject({ content: expect.stringContaining('You need Manage Channels here') });
    expect(dbMock.werewolf_games.create).not.toHaveBeenCalled();
  });

  it('names the permissions the bot is missing in the channel', async () => {
    dbMock.werewolf_games.findUnique.mockResolvedValue(null);
    town.permissionsFor.mockImplementation((who: { id: string }) => ({
      has: (flag: bigint) => who.id !== 'bot' || flag !== PermissionFlagsBits.ManageThreads,
    }));
    const { stub, result } = run(TOWN);

    expect(await result).toBe(false);
    expect(refusal(stub)).toMatchObject({ content: 'I need these permissions in this channel to run Werewolf: Manage Threads.' });
  });

  it('points to an open lobby in another channel instead of opening a second one', async () => {
    useGame(game('LOBBY', []));
    const { stub, result } = run('general');

    expect(await result).toBe(false);
    expect(refusal(stub)).toMatchObject({ content: `A Werewolf lobby is already open in <#${TOWN}>.` });
  });

  it('changes the test role of an open lobby', async () => {
    useGame(game('LOBBY', []));
    const { result } = run(TOWN, { test_role: 'SEER' });

    expect(await result).toBe(true);
    expect(dbMock.werewolf_games.updateMany).toHaveBeenCalledWith({
      where: { id: GAME, phase: 'LOBBY' }, data: { test_role: 'SEER' },
    });
  });

  it('refuses while a game is running', async () => {
    useGame(game('NIGHT', villagers(4)));
    const { stub, result } = run(TOWN);

    expect(await result).toBe(false);
    expect(refusal(stub)).toMatchObject({ content: 'A game is already in progress!' });
  });
});

describe('/werewolf in production', () => {
  it('opens a lobby in the channel it was used in and ignores test roles', async () => {
    vi.resetModules();
    vi.stubGlobal('env', { ...env, NODE_ENV: 'production' });
    const prod = await import('../../commands/guild/d.werewolf');
    dbMock.werewolf_games.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValue(game('LOBBY', []) as never);
    dbMock.werewolf_games.create.mockResolvedValueOnce(game('LOBBY', []) as never);
    const stub = slashStub({
      guild, channel: { id: TOWN }, options: { test_role: 'SEER' }, extra: { channelId: TOWN, fetchReply: vi.fn(async () => ({ id: 'lobby' })) },
    });

    expect(await prod.werewolf.execute(stub as never)).toBe(true);
    expect(dbMock.werewolf_games.create).toHaveBeenCalledWith({
      data: { guild_id: 'g1', channel_id: TOWN, test_role: null },
    });
  });
});

describe('lobby buttons', () => {
  it('turns away a new player once the lobby is full, without touching the lobby message', async () => {
    useGame(game('LOBBY', villagers(werewolfMaxPlayers)));
    const click = button('werewolfJoin');

    await werewolfButton(click as never);

    expect(click.reply).toHaveBeenCalledWith(expect.objectContaining({ flags: MessageFlags.Ephemeral }));
    expect(click.editReply).not.toHaveBeenCalled();
    expect(dbMock.werewolf_players.upsert).not.toHaveBeenCalled();
  });

  it('answers privately when there is no open lobby, instead of overwriting the game message', async () => {
    useGame(game('NIGHT', villagers(3)));
    const click = button('werewolfJoin');

    await werewolfButton(click as never);

    expect(click.reply).toHaveBeenCalledWith({
      content: 'There is no open lobby to join right now.', flags: MessageFlags.Ephemeral,
    });
    expect(click.editReply).not.toHaveBeenCalled();
  });

  it('adds the player and re-renders the lobby', async () => {
    useGame(game('LOBBY', villagers(1)));
    const click = button('werewolfJoin');

    await werewolfButton(click as never);

    expect(dbMock.werewolf_players.upsert).toHaveBeenCalled();
    expect(replyOf(click.editReply).embeds?.[0].data.title).toBe('Werewolf Lobby');
  });

  it('does not open the night when a second Start click loses the race', async () => {
    useGame(game('LOBBY', villagers(4)));
    dbMock.werewolf_games.updateMany.mockResolvedValueOnce({ count: 0 });
    const click = button('werewolfStart');

    await werewolfButton(click as never);

    expect(dbMock.werewolf_players.update).not.toHaveBeenCalled();
    expect(den.send).not.toHaveBeenCalled();
  });
});

describe('My Role button', () => {
  it('tells a wolf their role and who the rest of the pack is', async () => {
    useGame(game('NIGHT', [wolf('u1'), wolf('w2'), player('v1')]));
    const click = button('werewolfRole');

    await werewolfButton(click as never);

    const { embeds } = replyOf(click.reply);
    expect(embeds?.[0].data.title).toBe('You are the Wolf');
    expect(embeds?.[0].data.description).toContain('Your fellow wolves:\n* w2');
    expect(click.reply).toHaveBeenCalledWith(expect.objectContaining({ flags: MessageFlags.Ephemeral }));
  });

  it('tells the Seer they are the Seer', async () => {
    useGame(game('MORNING', [wolf('w1'), player('u1', { role: 'SEER' })]));
    const click = button('werewolfRole');

    await werewolfButton(click as never);

    expect(replyOf(click.reply).embeds?.[0].data.title).toBe('You are the Seer');
  });

  it('tells someone outside the game that they are not playing', async () => {
    useGame(game('NIGHT', [wolf('w1'), player('v1')]));
    const click = button('werewolfRole', 'outsider');

    await werewolfButton(click as never);

    expect(replyOf(click.reply).embeds?.[0].data.description).toBe("You aren't playing in this game.");
  });
});

describe('votes', () => {
  it('records a wolf vote for a living townsperson', async () => {
    useGame(game('NIGHT', [wolf('u1'), player('v1')]));
    const click = button('werewolfKill~v1');

    await werewolfButton(click as never);

    expect(dbMock.werewolf_votes.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ voter_id: 'u1', target_id: 'v1', phase: 'NIGHT' }),
    }));
  });

  it('rejects a kill vote for a player who is already dead', async () => {
    useGame(game('NIGHT', [wolf('u1'), player('v1', { is_alive: false })]));
    const click = button('werewolfKill~v1');

    await werewolfButton(click as never);

    expect(click.reply).toHaveBeenCalledWith({
      content: 'That player is no longer a valid target.', flags: MessageFlags.Ephemeral,
    });
    expect(dbMock.werewolf_votes.upsert).not.toHaveBeenCalled();
  });

  it('rejects a hang vote from a dead player', async () => {
    useGame(game('AFTERNOON', [wolf('w1'), player('u1', { is_alive: false }), player('v2')]));
    const click = button('werewolfHang~w1');

    await werewolfButton(click as never);

    expect(click.reply).toHaveBeenCalledWith({ content: 'Only living players can vote.', flags: MessageFlags.Ephemeral });
    expect(dbMock.werewolf_votes.upsert).not.toHaveBeenCalled();
  });
});

describe('Seer peek', () => {
  it('repeats tonight\'s answer instead of offering a second peek', async () => {
    useGame(game('NIGHT', [wolf('w1'), player('u1', { role: 'SEER' }), player('v1')]));
    dbMock.werewolf_night_actions.findUnique.mockResolvedValueOnce({ target_id: 'w1' } as never);
    const click = button('werewolfPeek');

    await werewolfButton(click as never);

    expect(click.reply).toHaveBeenCalledWith({
      content: "You've already peeked tonight: w1 is on the **Wolves** team.", flags: MessageFlags.Ephemeral,
    });
  });

  it('offers a menu of the other living players on the first peek of the night', async () => {
    useGame(game('NIGHT', [wolf('w1'), player('u1', { role: 'SEER' }), player('v1', { is_alive: false })]));
    dbMock.werewolf_night_actions.findUnique.mockResolvedValueOnce(null);
    const click = button('werewolfPeek');

    await werewolfButton(click as never);

    const menu = (replyOf(click.reply).components?.[0].toJSON().components[0] ?? {}) as { options?: Array<{ value: string }> };
    expect(menu.options?.map(option => option.value)).toEqual(['w1']);
  });
});

describe('werewolfSelect', () => {
  it('ignores a select menu used by someone other than the player it was made for', async () => {
    const select = { ...button('werewolfPeekSelect~u1', 'someone-else'), values: ['w1'] };

    await werewolfSelect(select as never);

    expect(dbMock.werewolf_games.findUnique).not.toHaveBeenCalled();
    expect(select.update).not.toHaveBeenCalled();
  });

  it('tells the Seer when the peek has already been used', async () => {
    useGame(game('NIGHT', [wolf('w1'), player('u1', { role: 'SEER' })]));
    dbMock.werewolf_players.findUnique.mockResolvedValueOnce(wolf('w1'));
    dbMock.werewolf_night_actions.create.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('dup', { code: 'P2002', clientVersion: '7' }),
    );
    const select = { ...button('werewolfPeekSelect~u1'), values: ['w1'] };

    await werewolfSelect(select as never);

    expect(select.update).toHaveBeenCalledWith({ content: "You've already used your peek tonight.", components: [] });
  });
});

describe('diary', () => {
  it('only lets living players write', async () => {
    useGame(game('NIGHT', [wolf('w1'), player('u1', { is_alive: false })]));
    const click = button('werewolfDiary');

    await werewolfButton(click as never);

    expect(click.showModal).not.toHaveBeenCalled();
    expect(click.reply).toHaveBeenCalledWith({
      content: 'Only living players can write in a diary.', flags: MessageFlags.Ephemeral,
    });
  });
});

describe('buttonRows', () => {
  it('splits buttons into rows of at most five', () => {
    const buttons = Array.from({ length: 12 }, (_, i) => WerewolfButton.hang(`p${i}`, `P${i}`));
    expect(buttonRows(buttons).map(row => row.components.length)).toEqual([5, 5, 2]);
  });

  it('caps the lobby so the hang vote plus the Role row fits in one message', () => {
    expect(Math.ceil(werewolfMaxPlayers / 5) + 1).toBeLessThanOrEqual(5);
  });
});

describe('phases', () => {
  it('opens a private wolf den thread on the first night and lets only the living wolves in', async () => {
    useGame({ ...game('NIGHT', [wolf('w1'), wolf('w2', { is_alive: false }), ...villagers(3)]), wolfden_thread_id: null });

    await renderNightPhase(GAME, guild as never);

    expect(town.threads.create).toHaveBeenCalledWith(expect.objectContaining({
      type: ChannelType.PrivateThread, invitable: false,
    }));
    expect(dbMock.werewolf_games.update).toHaveBeenCalledWith({ where: { id: GAME }, data: { wolfden_thread_id: DEN } });
    expect(den.members.add).toHaveBeenCalledWith('w1');
    expect(den.members.remove).toHaveBeenCalledWith('w2');
    expect(den.members.add).not.toHaveBeenCalledWith('v0');
    expect(town.permissionOverwrites.edit).toHaveBeenCalledWith({ id: 'g1' }, { SendMessages: false });
  });

  it('reuses the den on later nights', async () => {
    useGame(game('NIGHT', [wolf('w1'), ...villagers(3)], 2));

    await renderNightPhase(GAME, guild as never);

    expect(town.threads.create).not.toHaveBeenCalled();
    expect(den.send).toHaveBeenCalled();
  });

  it('deletes the den and clears the channel overwrites when the game ends', async () => {
    const state = game('EVENING', [wolf('w1'), ...villagers(3)], 3);
    dbMock.werewolf_players.count.mockResolvedValueOnce(1).mockResolvedValueOnce(3);

    await werewolfAdvancePhase(state, guild as never);

    expect(den.delete).toHaveBeenCalled();
    expect(town.permissionOverwrites.edit).toHaveBeenCalledWith({ id: 'g1' }, { SendMessages: null });
  });

  it('spreads more than five kill buttons over several rows', async () => {
    useGame(game('NIGHT', [wolf('w1'), ...villagers(8)]));

    await renderNightPhase(GAME, guild as never);

    const sent = replyOf(den.send);
    expect(rowIds(sent).map(row => row.length)).toEqual([5, 3]);
    expect(rowIds(replyOf(town.gameMessage.edit))[0]).toEqual(['werewolfRole', 'werewolfDiary']);
  });

  it('ends the game at dawn when the night kill decides it', async () => {
    const state = game('NIGHT', [wolf('w1'), player('v1'), player('v2'), player('v3', { is_alive: false })]);
    useGame(state);
    vi.mocked(dbMock.werewolf_votes.groupBy).mockResolvedValueOnce([{ target_id: 'v1', _count: { target_id: 1 } }] as never);
    dbMock.werewolf_night_actions.findFirst.mockResolvedValueOnce(null);
    dbMock.werewolf_players.updateMany.mockResolvedValueOnce({ count: 1 });
    dbMock.werewolf_diary_entries.findMany.mockResolvedValueOnce([]);
    dbMock.werewolf_players.count.mockResolvedValueOnce(1).mockResolvedValueOnce(1).mockResolvedValueOnce(4);

    await werewolfAdvancePhase(state, guild as never);

    expect(replyOf(town.gameMessage.edit).embeds?.[0].data.title).toBe('Werewolf - Game Over');
    expect(dbMock.werewolf_games.delete).toHaveBeenCalledWith({ where: { id: GAME } });
  });

  it('keeps the game going for a Hunter killed in the night, so they can still shoot', async () => {
    const state = game('NIGHT', [wolf('w1'), player('h1', { role: 'HUNTER', is_alive: false }), player('v2')]);
    useGame(state);
    vi.mocked(dbMock.werewolf_votes.groupBy).mockResolvedValueOnce([{ target_id: 'h1', _count: { target_id: 1 } }] as never);
    dbMock.werewolf_night_actions.findFirst.mockResolvedValueOnce(null);
    dbMock.werewolf_players.updateMany.mockResolvedValueOnce({ count: 1 });
    dbMock.werewolf_diary_entries.findMany.mockResolvedValueOnce([]);
    dbMock.werewolf_players.count.mockResolvedValueOnce(1).mockResolvedValueOnce(1).mockResolvedValueOnce(4);

    await werewolfAdvancePhase(state, guild as never);

    expect(dbMock.werewolf_games.delete).not.toHaveBeenCalled();
    expect(rowIds(replyOf(town.send)).flat()).toEqual(['werewolfRevenge~h1~w1', 'werewolfRevenge~h1~v2']);
  });

  it('lets a 2-player test game go on past a parity it starts at, and ends it when the town is wiped out', async () => {
    const survives = game('NIGHT', [wolf('w1'), player('v1')]);
    useGame(survives);
    vi.mocked(dbMock.werewolf_votes.groupBy).mockResolvedValueOnce([] as never);
    dbMock.werewolf_players.count.mockResolvedValueOnce(1).mockResolvedValueOnce(1).mockResolvedValueOnce(2);

    await werewolfAdvancePhase(survives, guild as never);

    expect(dbMock.werewolf_games.delete).not.toHaveBeenCalled();
    expect(replyOf(town.gameMessage.edit).embeds?.[0].data.title).toBe('Morning');

    const killed = game('NIGHT', [wolf('w1'), player('v1', { is_alive: false })]);
    useGame(killed);
    vi.mocked(dbMock.werewolf_votes.groupBy).mockResolvedValueOnce([{ target_id: 'v1', _count: { target_id: 1 } }] as never);
    dbMock.werewolf_night_actions.findFirst.mockResolvedValueOnce(null);
    dbMock.werewolf_players.updateMany.mockResolvedValueOnce({ count: 1 });
    dbMock.werewolf_diary_entries.findMany.mockResolvedValueOnce([]);
    dbMock.werewolf_players.count.mockResolvedValueOnce(1).mockResolvedValueOnce(0).mockResolvedValueOnce(2);

    await werewolfAdvancePhase(killed, guild as never);

    expect(replyOf(town.gameMessage.edit).embeds?.[0].data.description).toContain('The wolves win!');
  });

  it('puts every hang button and the Role button in a full afternoon', async () => {
    const state = game('MORNING', [wolf('w1'), ...villagers(werewolfMaxPlayers - 1)]);
    useGame(state);

    await werewolfAdvancePhase(state, guild as never);

    const rows = rowIds(replyOf(town.gameMessage.edit));
    expect(rows).toHaveLength(5);
    expect(rows.flat().filter(id => id.startsWith('werewolfHang'))).toHaveLength(werewolfMaxPlayers);
    expect(rows.at(-1)).toEqual(['werewolfRole']);
  });

  it('calls off a game nobody has died in for too long', async () => {
    const state = game('EVENING', [wolf('w1'), ...villagers(3)], 3);
    dbMock.werewolf_players.count.mockResolvedValueOnce(1).mockResolvedValueOnce(3);

    await werewolfAdvancePhase(state, guild as never);

    expect(replyOf(town.gameMessage.edit).embeds?.[0].data.description).toContain('called off');
    expect(dbMock.werewolf_games.delete).toHaveBeenCalled();
  });

  it('re-checks the winner at the end of the evening rather than trusting an earlier result', async () => {
    const state = game('EVENING', [wolf('w1'), player('v1', { hung_on_day: 1, is_alive: false }), ...villagers(3)], 1);
    useGame(state);
    dbMock.werewolf_players.count.mockResolvedValueOnce(1).mockResolvedValueOnce(3);

    await werewolfAdvancePhase(state, guild as never);

    expect(dbMock.werewolf_games.delete).not.toHaveBeenCalled();
    expect(dbMock.werewolf_games.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ phase: 'NIGHT', day: { increment: 1 } }),
    }));
  });
});

describe('handlers outside a server', () => {
  it.each([
    'werewolfJoin', 'werewolfLeave', 'werewolfRole', 'werewolfStart', 'werewolfKill~v1', 'werewolfHang~v1',
    'werewolfPeek', 'werewolfProtect', 'werewolfRevenge~u1~v1', 'werewolfDiary',
  ])('%s does nothing', async customId => {
    const click = { ...button(customId), guild: null };

    await werewolfButton(click as never);

    expect(click.reply).not.toHaveBeenCalled();
    expect(dbMock.werewolf_games.findUnique).not.toHaveBeenCalled();
  });

  it.each(['werewolfPeekSelect~u1', 'werewolfProtectSelect~u1'])('%s does nothing', async customId => {
    const select = { ...button(customId), guild: null, values: ['v1'] };

    await werewolfSelect(select as never);

    expect(select.update).not.toHaveBeenCalled();
  });

  it('ignores buttons and menus it does not know', async () => {
    const click = button('werewolfSomethingElse');
    const select = { ...button('werewolfSomethingElse~u1'), values: [] };

    await werewolfButton(click as never);
    await werewolfSelect(select as never);

    expect(click.reply).not.toHaveBeenCalled();
    expect(dbMock.werewolf_games.findUnique).not.toHaveBeenCalled();
  });
});

describe('lobby, role and how buttons', () => {
  it('tells someone leaving when there is no lobby', async () => {
    useGame(null);
    const click = button('werewolfLeave');

    await werewolfButton(click as never);

    expect(click.reply).toHaveBeenCalledWith({
      content: 'There is no open lobby to leave right now.', flags: MessageFlags.Ephemeral,
    });
  });

  it('removes a leaving player and re-renders the lobby', async () => {
    useGame(game('LOBBY', [player('u1'), player('v1')]));
    const click = button('werewolfLeave');

    await werewolfButton(click as never);

    expect(dbMock.werewolf_players.deleteMany).toHaveBeenCalledWith({ where: { game_id: GAME, discord_id: 'u1' } });
    expect(replyOf(click.editReply).embeds?.[0].data.title).toBe('Werewolf Lobby');
  });

  it('explains the game and every role, privately', async () => {
    const click = button('werewolfHow');

    await werewolfButton(click as never);

    const { description } = replyOf(click.reply).embeds?.[0].data ?? {};
    expect(description).toContain('* **Seer** (6+ players): ');
    expect(description).toContain('* **Villager**: ');
    expect(click.reply).toHaveBeenCalledWith(expect.objectContaining({ flags: MessageFlags.Ephemeral }));
  });

  it.each([['an open lobby', game('LOBBY', [player('u1')])], ['no game', null]])('has no role to show with %s', async (_, state) => {
    useGame(state);
    const click = button('werewolfRole');

    await werewolfButton(click as never);

    expect(click.reply).toHaveBeenCalledWith({ content: 'Roles are dealt when the game starts.', flags: MessageFlags.Ephemeral });
  });

  it('tells a dead player they can only watch', async () => {
    useGame(game('MORNING', [wolf('w1'), player('u1', { is_alive: false })]));
    const click = button('werewolfRole');

    await werewolfButton(click as never);

    expect(replyOf(click.reply).embeds?.[0].data.description).toContain("You're dead");
  });

  it('will not start without enough players', async () => {
    useGame(game('LOBBY', [player('u1')]));
    const click = button('werewolfStart');

    await werewolfButton(click as never);

    expect(click.reply).toHaveBeenCalledWith({
      content: `You need at least ${werewolfRequiredPlayers} players to start the game.`, flags: MessageFlags.Ephemeral,
    });
    expect(dbMock.werewolf_games.updateMany).not.toHaveBeenCalled();
  });

  it('starts the game and opens the first night', async () => {
    useGame(game('LOBBY', [wolf('w1'), ...villagers(3)]));
    dbMock.werewolf_games.updateMany.mockResolvedValueOnce({ count: 1 });
    dbMock.werewolf_players.findMany.mockResolvedValueOnce([wolf('w1'), ...villagers(3)]);
    const click = button('werewolfStart');

    await werewolfButton(click as never);

    expect(town.permissionOverwrites.edit).toHaveBeenCalledWith({ id: 'g1' }, { SendMessages: false });
    expect(den.send).toHaveBeenCalled();
    expect(click.followUp).not.toHaveBeenCalled();
  });

  it('tells the starter privately when the night cannot be set up', async () => {
    useGame(game('LOBBY', [wolf('w1'), ...villagers(3)]));
    dbMock.werewolf_games.updateMany.mockResolvedValueOnce({ count: 1 });
    dbMock.werewolf_players.findMany.mockResolvedValueOnce([wolf('w1'), ...villagers(3)]);
    town.permissionOverwrites.edit.mockRejectedValueOnce(new Error('Missing Permissions'));
    const click = button('werewolfStart');

    await werewolfButton(click as never);

    expect(click.followUp).toHaveBeenCalledWith(expect.objectContaining({
      content: expect.stringContaining('Something went wrong starting the game'), flags: MessageFlags.Ephemeral,
    }));
  });
});

describe('kill and hang votes', () => {
  const rejects = async (state: WerewolfGameWithPlayers, customId: string, content: string) => {
    useGame(state);
    const click = button(customId);
    await werewolfButton(click as never);
    expect(click.reply).toHaveBeenCalledWith({ content, flags: MessageFlags.Ephemeral });
    expect(dbMock.werewolf_votes.upsert).not.toHaveBeenCalled();
  };

  it('only takes kill votes at night', () => rejects(
    game('AFTERNOON', [wolf('u1'), player('v1')]),
    'werewolfKill~v1',
    'Voting is not currently open.',
  ));

  it('only takes kill votes from living wolves', () => rejects(
    game('NIGHT', [wolf('w1'), player('u1'), player('v1')]),
    'werewolfKill~v1',
    'Only living wolves can vote to kill.',
  ));

  it('will not let the wolves kill one of their own', () => rejects(
    game('NIGHT', [wolf('u1'), wolf('w2'), player('v1')]),
    'werewolfKill~w2',
    'That player is no longer a valid target.',
  ));

  it('only takes hang votes in the afternoon', () => rejects(
    game('NIGHT', [wolf('w1'), player('u1')]),
    'werewolfHang~w1',
    'Voting is not currently open.',
  ));

  it('will not hang someone already dead', () => rejects(
    game('AFTERNOON', [wolf('w1', { is_alive: false }), player('u1'), player('v1')]),
    'werewolfHang~w1',
    'That player is no longer a valid target.',
  ));

  it('records a hang vote from a living player', async () => {
    useGame(game('AFTERNOON', [wolf('w1'), player('u1')]));
    const click = button('werewolfHang~w1');

    await werewolfButton(click as never);

    expect(dbMock.werewolf_votes.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ voter_id: 'u1', target_id: 'w1', phase: 'AFTERNOON' }),
    }));
    expect(click.reply).toHaveBeenCalledWith({ content: 'Your vote has been recorded.', flags: MessageFlags.Ephemeral });
  });
});

describe('Seer and Doctor', () => {
  const seer = (overrides: Partial<werewolf_players> = {}) => player('u1', { role: 'SEER', ...overrides });
  const doctor = (overrides: Partial<werewolf_players> = {}) => player('u1', { role: 'DOCTOR', ...overrides });

  it.each([
    ['peek in the day', 'werewolfPeek', game('MORNING', [wolf('w1'), seer()]), 'Peeking is only available at night.'],
    ['peek when not the Seer', 'werewolfPeek', game('NIGHT', [wolf('w1'), player('u1')]), 'Only the living Seer can do that.'],
    ['protect in the day', 'werewolfProtect', game('MORNING', [wolf('w1'), doctor()]), 'Protecting is only available at night.'],
    ['protect when not the Doctor', 'werewolfProtect', game('NIGHT', [wolf('w1'), player('u1')]), 'Only the living Doctor can do that.'],
  ])('refuses to %s', async (_, customId, state, content) => {
    useGame(state);
    const click = button(customId);

    await werewolfButton(click as never);

    expect(click.reply).toHaveBeenCalledWith({ content, flags: MessageFlags.Ephemeral });
  });

  it('tells the Seer when there is no one left to peek at', async () => {
    useGame(game('NIGHT', [seer(), wolf('w1', { is_alive: false })]));
    dbMock.werewolf_night_actions.findUnique.mockResolvedValueOnce(null);
    const click = button('werewolfPeek');

    await werewolfButton(click as never);

    expect(click.reply).toHaveBeenCalledWith({ content: 'There is no one left to peek at.', flags: MessageFlags.Ephemeral });
  });

  it('calls a peeked player who has since left the game Town', async () => {
    useGame(game('NIGHT', [wolf('w1'), seer()]));
    dbMock.werewolf_night_actions.findUnique.mockResolvedValueOnce({ target_id: 'gone' } as never);
    const click = button('werewolfPeek');

    await werewolfButton(click as never);

    expect(replyOf(click.reply).content).toBe("You've already peeked tonight: gone is on the **Town** team.");
  });

  it('closes the peek menu once it is no longer night', async () => {
    useGame(game('MORNING', [wolf('w1'), seer()]));
    const select = { ...button('werewolfPeekSelect~u1'), values: ['w1'] };

    await werewolfSelect(select as never);

    expect(select.update).toHaveBeenCalledWith({ content: 'Peeking is no longer available.', components: [] });
  });

  it("shows the Seer the peeked player's team", async () => {
    useGame(game('NIGHT', [wolf('w1'), seer()]));
    dbMock.werewolf_players.findUnique.mockResolvedValueOnce(wolf('w1'));
    const select = { ...button('werewolfPeekSelect~u1'), values: ['w1'] };

    await werewolfSelect(select as never);

    expect(select.update).toHaveBeenCalledWith({ content: '🔮 w1 is on the **Wolves** team.', components: [] });
  });

  it('offers the Doctor every living player, themselves included', async () => {
    useGame(game('NIGHT', [doctor(), wolf('w1'), player('v1', { is_alive: false })]));
    const click = button('werewolfProtect');

    await werewolfButton(click as never);

    const menu = (replyOf(click.reply).components?.[0].toJSON().components[0] ?? {}) as { custom_id?: string; options?: Array<{ value: string }> };
    expect(menu.custom_id).toBe('werewolfProtectSelect~u1');
    expect(menu.options?.map(option => option.value)).toEqual(['u1', 'w1']);
  });

  it.each([
    ['once it is no longer night', game('MORNING', [wolf('w1'), doctor()]), 'w1', 'Protecting is no longer available.'],
    ['for a dead player', game('NIGHT', [wolf('w1'), doctor(), player('v1', { is_alive: false })]), 'v1', 'That player is no longer a valid target.'],
  ])('will not protect %s', async (_, state, target, content) => {
    useGame(state);
    const select = { ...button('werewolfProtectSelect~u1'), values: [target] };

    await werewolfSelect(select as never);

    expect(select.update).toHaveBeenCalledWith({ content, components: [] });
    expect(dbMock.werewolf_night_actions.upsert).not.toHaveBeenCalled();
  });

  it("records the Doctor's protection", async () => {
    useGame(game('NIGHT', [wolf('w1'), doctor(), player('v1')]));
    const select = { ...button('werewolfProtectSelect~u1'), values: ['v1'] };

    await werewolfSelect(select as never);

    expect(dbMock.werewolf_night_actions.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ action: 'PROTECT', actor_id: 'u1', target_id: 'v1' }),
    }));
    expect(select.update).toHaveBeenCalledWith({ content: '💉 You will protect v1 tonight.', components: [] });
  });
});

describe('Hunter revenge', () => {
  const hunterDead = () => game('MORNING', [wolf('w1'), player('h1', { role: 'HUNTER', is_alive: false, killed_on_day: 1 }), player('v1'), player('v2')]);

  it('only lets the dead Hunter use their shot', async () => {
    const click = button('werewolfRevenge~h1~w1', 'u1');

    await werewolfButton(click as never);

    expect(click.reply).toHaveBeenCalledWith({ content: 'Only the Hunter who died can use this.', flags: MessageFlags.Ephemeral });
  });

  it('says so when the game is already over', async () => {
    useGame(null);
    const click = button('werewolfRevenge~h1~w1', 'h1');

    await werewolfButton(click as never);

    expect(click.reply).toHaveBeenCalledWith({ content: 'This game has already ended.', flags: MessageFlags.Ephemeral });
  });

  it('explains privately when the shot cannot be taken', async () => {
    useGame(hunterDead());
    dbMock.werewolf_players.findUnique.mockResolvedValueOnce(player('h1', { role: 'HUNTER', is_alive: false })).mockResolvedValueOnce(wolf('w1', { is_alive: false }));
    const click = button('werewolfRevenge~h1~w1', 'h1');

    await werewolfButton(click as never);

    expect(click.followUp).toHaveBeenCalledWith(expect.objectContaining({ content: expect.stringContaining("couldn't be resolved") }));
    expect(click.editReply).not.toHaveBeenCalled();
  });

  it('takes the target down and carries on when nobody has won yet', async () => {
    useGame(hunterDead());
    dbMock.werewolf_players.findUnique.mockResolvedValueOnce(player('h1', { role: 'HUNTER', is_alive: false, killed_on_day: 1 })).mockResolvedValueOnce(player('v1'));
    dbMock.werewolf_players.updateMany.mockResolvedValueOnce({ count: 1 });
    dbMock.werewolf_players.count.mockResolvedValueOnce(1).mockResolvedValueOnce(2).mockResolvedValueOnce(4);
    const click = button('werewolfRevenge~h1~v1', 'h1');

    await werewolfButton(click as never);

    expect(click.editReply).toHaveBeenCalledWith(expect.objectContaining({
      content: '🏹 With their dying breath, the Hunter took v1 down with them!',
    }));
    expect(dbMock.werewolf_games.delete).not.toHaveBeenCalled();
  });

  it('ends the game when the shot decides it', async () => {
    useGame(hunterDead());
    dbMock.werewolf_players.findUnique.mockResolvedValueOnce(player('h1', { role: 'HUNTER', is_alive: false, killed_on_day: 1 })).mockResolvedValueOnce(wolf('w1'));
    dbMock.werewolf_players.updateMany.mockResolvedValueOnce({ count: 1 });
    dbMock.werewolf_players.count.mockResolvedValueOnce(0).mockResolvedValueOnce(2).mockResolvedValueOnce(4);
    const click = button('werewolfRevenge~h1~w1', 'h1');

    await werewolfButton(click as never);

    expect(replyOf(town.gameMessage.edit).embeds?.[0].data.description).toContain('The town wins!');
    expect(dbMock.werewolf_games.delete).toHaveBeenCalledWith({ where: { id: GAME } });
  });
});

describe('diary entries', () => {
  const diaryClick = (submit: { reply: ReturnType<typeof vi.fn> }) => {
    useGame(game('NIGHT', [wolf('w1'), player('u1')], 2));
    const click = button('werewolfDiary');
    click.awaitModalSubmit = vi.fn(resolvingModal({
      customId: 'werewolfDiary~int1', fields: { getTextInputValue: () => 'dear diary' }, ...submit,
    })) as never;
    return click;
  };

  it('is only open at night', async () => {
    useGame(game('MORNING', [wolf('w1'), player('u1')]));
    const click = button('werewolfDiary');

    await werewolfButton(click as never);

    expect(click.reply).toHaveBeenCalledWith({ content: 'The diary is only available at night.', flags: MessageFlags.Ephemeral });
  });

  it("saves a living player's entry and confirms it privately", async () => {
    const submit = { reply: vi.fn() };
    const click = diaryClick(submit);

    await werewolfButton(click as never);
    await vi.waitFor(() => expect(submit.reply).toHaveBeenCalled());

    const modal = (click.showModal.mock.calls[0] as unknown as [{ toJSON: () => { custom_id: string; components: unknown[] } }])[0].toJSON();
    expect(modal.custom_id).toBe('werewolfDiary~int1');
    expect(modal.components[0]).toMatchObject({ label: 'Dear Diary,', component: { custom_id: 'werewolfDiaryEntry', required: true } });
    expect(dbMock.werewolf_diary_entries.create).toHaveBeenCalledWith({
      data: {
        game_id: GAME, discord_id: 'u1', day: 2, entry: 'dear diary',
      },
    });
    expect(submit.reply).toHaveBeenCalledWith(expect.objectContaining({ content: expect.stringContaining('You have written in your diary') }));
  });

  it('asks the player to try again when the entry cannot be saved', async () => {
    const submit = { reply: vi.fn().mockRejectedValueOnce(new Error('expired')).mockResolvedValue(undefined) };
    dbMock.werewolf_diary_entries.create.mockRejectedValueOnce(new Error('connection lost'));
    const click = diaryClick(submit);

    await werewolfButton(click as never);
    await vi.waitFor(() => expect(submit.reply).toHaveBeenCalled());

    expect(submit.reply).toHaveBeenCalledWith(expect.objectContaining({ content: expect.stringContaining('Something went wrong') }));
  });

  it('quietly gives up when the reply to a failed save fails too', async () => {
    const submit = { reply: vi.fn().mockRejectedValue(new Error('expired')) };
    dbMock.werewolf_diary_entries.create.mockRejectedValueOnce(new Error('connection lost'));
    const click = diaryClick(submit);

    await werewolfButton(click as never);
    await vi.waitFor(() => expect(submit.reply).toHaveBeenCalled());
  });

  it('does nothing when the modal is never submitted', async () => {
    useGame(game('NIGHT', [wolf('w1'), player('u1')]));
    const click = button('werewolfDiary');
    click.awaitModalSubmit = vi.fn(async () => { throw new Error('time'); }) as never;

    await werewolfButton(click as never);
    await Promise.resolve();

    expect(dbMock.werewolf_diary_entries.create).not.toHaveBeenCalled();
  });
});

describe('/werewolf edge cases', () => {
  const run = (overrides: { guild?: unknown } = {}) => {
    const stub = slashStub({
      guild: 'guild' in overrides ? overrides.guild : guild, channel: { id: TOWN }, extra: { channelId: TOWN, fetchReply: vi.fn(async () => ({ id: 'lobby' })) },
    });
    return { stub, result: werewolf.execute(stub as never) };
  };

  it('must be used in a server', async () => {
    const { stub, result } = run({ guild: null });

    expect(await result).toBe(false);
    expect(stub.reply).toHaveBeenCalledWith({ content: 'This command must be used in a server text channel.', flags: MessageFlags.Ephemeral });
  });

  it("fetches the bot's member when it is not cached", async () => {
    const fetchMe = vi.fn(async () => ({ id: 'bot' }));
    guild.members = { cache: new Map(), me: null, fetchMe };
    dbMock.werewolf_games.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce(null).mockResolvedValue(game('LOBBY', []) as never);
    dbMock.werewolf_games.create.mockResolvedValueOnce(game('LOBBY', []) as never);

    expect(await run().result).toBe(true);
    expect(fetchMe).toHaveBeenCalled();
  });

  it('lists every permission when it cannot see its own member', async () => {
    guild.members = { cache: new Map(), me: null, fetchMe: vi.fn(async () => { throw new Error('gone'); }) };
    dbMock.werewolf_games.findUnique.mockResolvedValue(null);
    const { stub, result } = run();

    expect(await result).toBe(false);
    expect(lastReply({ editReply: stub.reply })).toMatchObject({ content: expect.stringContaining('View Channel, Send Messages') });
  });

  it('refuses when another game was created at the same moment', async () => {
    dbMock.werewolf_games.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: 'other' } as never);
    const { stub, result } = run();

    expect(await result).toBe(false);
    expect(lastReply({ editReply: stub.reply })).toMatchObject({ content: 'A game is already in progress in this server!' });
  });

  it('refuses when the new lobby has already started by the time it is read back', async () => {
    dbMock.werewolf_games.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce(null).mockResolvedValue(game('NIGHT', villagers(4)) as never);
    dbMock.werewolf_games.create.mockResolvedValueOnce(game('LOBBY', []) as never);
    const { stub, result } = run();

    expect(await result).toBe(false);
    expect(lastReply({ editReply: stub.reply })).toMatchObject({ content: 'A game is already in progress!' });
  });
});

describe('phase engine edges', () => {
  const fetchFails = () => (guild.channels as { fetch: ReturnType<typeof vi.fn> }).fetch.mockRejectedValue(new Error('Unknown Channel'));

  it('offers Start once the lobby has enough players', () => {
    const lobby = renderLobby(game('LOBBY', villagers(werewolfRequiredPlayers)), guild as never) as Payload;
    expect(rowIds(lobby)[0]).toContain('werewolfStart');
  });

  it('gives a living Seer and Doctor their night buttons', async () => {
    useGame(game('NIGHT', [wolf('w1'), player('s1', { role: 'SEER' }), player('d1', { role: 'DOCTOR' }), player('v1')], 2));

    await renderNightPhase(GAME, guild as never);

    expect(rowIds(replyOf(town.gameMessage.edit))[0]).toEqual(['werewolfRole', 'werewolfDiary', 'werewolfPeek', 'werewolfProtect']);
  });

  it('lets a re-opened den in, waking an archived thread and shrugging off failed invites', async () => {
    Object.assign(den, { archived: true });
    den.members.add.mockRejectedValueOnce(new Error('Unknown Member'));
    useGame(game('NIGHT', [wolf('w1'), player('v1')], 2));

    await renderNightPhase(GAME, guild as never);

    expect(den.setArchived).toHaveBeenCalledWith(false);
    expect(den.send).toHaveBeenCalled();
  });

  it('opens a new den when the stored one is not a thread any more', async () => {
    (guild.channels as { fetch: ReturnType<typeof vi.fn> }).fetch.mockImplementation(async (id: string) => (id === TOWN ? town : { isThread: () => false }));
    useGame(game('NIGHT', [wolf('w1'), player('v1')], 2));

    await renderNightPhase(GAME, guild as never);

    expect(town.threads.create).toHaveBeenCalled();
  });

  it('skips everything it cannot reach when the channels are gone', async () => {
    fetchFails();
    useGame({ ...game('NIGHT', [wolf('w1'), player('v1')]), wolfden_thread_id: null });

    await renderNightPhase(GAME, guild as never);

    expect(town.threads.create).not.toHaveBeenCalled();
    expect(den.send).not.toHaveBeenCalled();
  });

  it('skips the permission changes for a game with no channel recorded', async () => {
    useGame({ ...game('NIGHT', [wolf('w1'), player('v1')]), channel_id: '', wolfden_thread_id: null });

    await renderNightPhase(GAME, guild as never);

    expect(town.permissionOverwrites.edit).not.toHaveBeenCalled();
  });

  it('does not edit a game message that is missing', async () => {
    town.messages.fetch.mockResolvedValue(null);
    const state = game('MORNING', [wolf('w1'), player('v1')]);
    useGame(state);

    await werewolfAdvancePhase(state, guild as never);

    expect(town.gameMessage.edit).not.toHaveBeenCalled();
  });

  it('does not look for a game message it never posted', async () => {
    const state = { ...game('MORNING', [wolf('w1'), player('v1')]), message_id: null };
    useGame(state);

    await werewolfAdvancePhase(state, guild as never);

    expect(town.messages.fetch).not.toHaveBeenCalled();
  });

  it('leaves a game that is still in its lobby alone', async () => {
    await werewolfAdvancePhase(game('LOBBY', []), guild as never);

    expect(dbMock.werewolf_games.update).not.toHaveBeenCalled();
  });

  it('ends the game at dawn when no one died but the wolves are already gone', async () => {
    const state = game('NIGHT', [wolf('w1', { is_alive: false }), player('v1'), player('v2')]);
    useGame(state);
    vi.mocked(dbMock.werewolf_votes.groupBy).mockResolvedValueOnce([] as never);
    dbMock.werewolf_players.count.mockResolvedValueOnce(0).mockResolvedValueOnce(2).mockResolvedValueOnce(3);

    await werewolfAdvancePhase(state, guild as never);

    expect(replyOf(town.gameMessage.edit).embeds?.[0].data.description).not.toContain('was killed in the night');
    expect(dbMock.werewolf_games.delete).toHaveBeenCalled();
  });

  it('clears the kill buttons from the den, and posts no revenge for a dead villager', async () => {
    const state = { ...game('NIGHT', [wolf('w1'), player('v1', { is_alive: false }), ...villagers(3)]), wolf_message_id: 'wolf-message' };
    useGame(state);
    vi.mocked(dbMock.werewolf_votes.groupBy).mockResolvedValueOnce([{ target_id: 'v1', _count: { target_id: 1 } }] as never);
    dbMock.werewolf_night_actions.findFirst.mockResolvedValueOnce(null);
    dbMock.werewolf_players.updateMany.mockResolvedValueOnce({ count: 1 });
    dbMock.werewolf_diary_entries.findMany.mockResolvedValueOnce([{ entry: 'I saw a wolf' }] as never);
    dbMock.werewolf_players.count.mockResolvedValueOnce(1).mockResolvedValueOnce(3).mockResolvedValueOnce(5);

    await werewolfAdvancePhase(state, guild as never);

    expect(den.gameMessage.edit).toHaveBeenCalledWith({ content: '', components: [] });
    expect(replyOf(town.gameMessage.edit).embeds?.[0].data.description).toContain('* I saw a wolf');
    expect(town.send).not.toHaveBeenCalled();
  });

  it('posts no revenge prompt when the Hunter has no one left to shoot', async () => {
    const state = game('NIGHT', [wolf('w1', { is_alive: false }), player('h1', { role: 'HUNTER', is_alive: false })]);
    useGame(state);
    vi.mocked(dbMock.werewolf_votes.groupBy).mockResolvedValueOnce([{ target_id: 'h1', _count: { target_id: 1 } }] as never);
    dbMock.werewolf_night_actions.findFirst.mockResolvedValueOnce(null);
    dbMock.werewolf_players.updateMany.mockResolvedValueOnce({ count: 1 });
    dbMock.werewolf_diary_entries.findMany.mockResolvedValueOnce([]);
    dbMock.werewolf_players.count.mockResolvedValueOnce(1).mockResolvedValueOnce(1).mockResolvedValueOnce(2);

    await werewolfAdvancePhase(state, guild as never);

    expect(town.send).not.toHaveBeenCalled();
  });

  it('posts no revenge prompt when the game channel is gone', async () => {
    const state = game('NIGHT', [wolf('w1'), player('h1', { role: 'HUNTER', is_alive: false }), player('v1'), player('v2')]);
    useGame(state);
    vi.mocked(dbMock.werewolf_votes.groupBy).mockResolvedValueOnce([{ target_id: 'h1', _count: { target_id: 1 } }] as never);
    dbMock.werewolf_night_actions.findFirst.mockResolvedValueOnce(null);
    dbMock.werewolf_players.updateMany.mockResolvedValueOnce({ count: 1 });
    dbMock.werewolf_diary_entries.findMany.mockResolvedValueOnce([]);
    dbMock.werewolf_players.count.mockResolvedValueOnce(1).mockResolvedValueOnce(2).mockResolvedValueOnce(4);
    fetchFails();

    await werewolfAdvancePhase(state, guild as never);

    expect(town.send).not.toHaveBeenCalled();
  });

  it('reveals a hanged wolf and their diary in the evening', async () => {
    const state = game('AFTERNOON', [wolf('w1', { is_alive: false, hung_on_day: 1 }), ...villagers(3)]);
    useGame(state);
    vi.mocked(dbMock.werewolf_votes.groupBy).mockResolvedValueOnce([{ target_id: 'w1', _count: { target_id: 3 } }] as never);
    dbMock.werewolf_players.updateMany.mockResolvedValueOnce({ count: 1 });
    dbMock.werewolf_diary_entries.findMany.mockResolvedValueOnce([{ entry: 'they suspect me' }] as never);

    await werewolfAdvancePhase(state, guild as never);

    const { title, description } = replyOf(town.gameMessage.edit).embeds?.[0].data ?? {};
    expect(title).toBe('Evening');
    expect(description).toContain('They were a wolf!');
    expect(description).toContain('* they suspect me');
  });

  it('offers a hanged Hunter their revenge', async () => {
    const state = game('AFTERNOON', [wolf('w1'), player('h1', { role: 'HUNTER', is_alive: false, hung_on_day: 1 }), ...villagers(2)]);
    useGame(state);
    vi.mocked(dbMock.werewolf_votes.groupBy).mockResolvedValueOnce([{ target_id: 'h1', _count: { target_id: 3 } }] as never);
    dbMock.werewolf_players.updateMany.mockResolvedValueOnce({ count: 1 });
    dbMock.werewolf_diary_entries.findMany.mockResolvedValueOnce([]);

    await werewolfAdvancePhase(state, guild as never);

    expect(replyOf(town.gameMessage.edit).embeds?.[0].data.description).toContain('They were not a wolf.');
    expect(rowIds(replyOf(town.send)).flat()).toContain('werewolfRevenge~h1~w1');
  });

  it('hangs no one in the evening when the town could not agree', async () => {
    const state = game('AFTERNOON', [wolf('w1'), ...villagers(3)]);
    useGame(state);
    vi.mocked(dbMock.werewolf_votes.groupBy).mockResolvedValueOnce([] as never);

    await werewolfAdvancePhase(state, guild as never);

    expect(replyOf(town.gameMessage.edit).embeds?.[0].data.description).toContain('no one is hung today');
    expect(town.send).not.toHaveBeenCalled();
  });

  it('still describes the evening when the hanged player has left the game', async () => {
    const state = game('AFTERNOON', [wolf('w1'), ...villagers(3)]);
    useGame(state);
    vi.mocked(dbMock.werewolf_votes.groupBy).mockResolvedValueOnce([{ target_id: 'gone', _count: { target_id: 3 } }] as never);
    dbMock.werewolf_players.updateMany.mockResolvedValueOnce({ count: 1 });
    dbMock.werewolf_diary_entries.findMany.mockResolvedValueOnce([]);

    await werewolfAdvancePhase(state, guild as never);

    expect(replyOf(town.gameMessage.edit).embeds?.[0].data.description).toContain('They were not a wolf.');
  });

  it('cleans up as far as it can when the channels are gone at the end', async () => {
    fetchFails();
    const state = game('EVENING', [wolf('w1'), ...villagers(3)], 3);
    dbMock.werewolf_players.count.mockResolvedValueOnce(1).mockResolvedValueOnce(3);

    await werewolfAdvancePhase(state, guild as never);

    expect(dbMock.werewolf_games.delete).toHaveBeenCalled();
  });

  it('cleans up even when Discord refuses to remove an overwrite or the den', async () => {
    town.permissionOverwrites.delete.mockRejectedValue(new Error('Unknown Overwrite'));
    den.delete.mockRejectedValue(new Error('Unknown Channel'));
    const state = game('EVENING', [wolf('w1'), ...villagers(3)], 3);
    dbMock.werewolf_players.count.mockResolvedValueOnce(1).mockResolvedValueOnce(3);

    await werewolfAdvancePhase(state, guild as never);

    expect(dbMock.werewolf_games.delete).toHaveBeenCalled();
  });

  it('skips unmuting a channel that is gone at dawn', async () => {
    const state = game('NIGHT', [wolf('w1'), ...villagers(3)]);
    useGame(state);
    vi.mocked(dbMock.werewolf_votes.groupBy).mockResolvedValueOnce([] as never);
    dbMock.werewolf_players.count.mockResolvedValueOnce(1).mockResolvedValueOnce(3).mockResolvedValueOnce(4);
    fetchFails();

    await werewolfAdvancePhase(state, guild as never);

    expect(town.permissionOverwrites.edit).not.toHaveBeenCalled();
  });
});

describe('last-resort fallbacks', () => {
  it('tells someone pressing Start when there is no lobby', async () => {
    useGame(null);
    const click = button('werewolfStart');

    await werewolfButton(click as never);

    expect(click.reply).toHaveBeenCalledWith({ content: 'There is no open lobby to start right now.', flags: MessageFlags.Ephemeral });
  });

  it('does not throw when even the failed-start notice cannot be sent', async () => {
    useGame(game('LOBBY', [wolf('w1'), ...villagers(3)]));
    dbMock.werewolf_games.updateMany.mockResolvedValueOnce({ count: 1 });
    dbMock.werewolf_players.findMany.mockResolvedValueOnce([wolf('w1'), ...villagers(3)]);
    town.permissionOverwrites.edit.mockRejectedValueOnce(new Error('Missing Permissions'));
    const click = button('werewolfStart');
    click.followUp.mockRejectedValueOnce(new Error('Unknown interaction'));

    await expect(werewolfButton(click as never)).resolves.toBeUndefined();
  });

  it('does not throw when the failed-revenge notice cannot be sent', async () => {
    useGame(game('MORNING', [wolf('w1'), player('h1', { role: 'HUNTER', is_alive: false })]));
    dbMock.werewolf_players.findUnique.mockResolvedValueOnce(player('h1', { role: 'VILLAGER', is_alive: false }));
    const click = button('werewolfRevenge~h1~w1', 'h1');
    click.followUp.mockRejectedValueOnce(new Error('Unknown interaction'));

    await expect(werewolfButton(click as never)).resolves.toBeUndefined();
  });

  it('treats a channel it cannot fetch as unusable for /werewolf', async () => {
    dbMock.werewolf_games.findUnique.mockResolvedValue(null);
    (guild.channels as { fetch: ReturnType<typeof vi.fn> }).fetch.mockRejectedValue(new Error('Missing Access'));
    const stub = slashStub({ guild, channel: { id: TOWN }, extra: { channelId: TOWN } });

    expect(await werewolf.execute(stub as never)).toBe(false);
    expect(lastReply({ editReply: stub.reply })).toMatchObject({ content: 'Werewolf has to be played in a regular text channel.' });
  });

  it('carries on into the day when the game and wolf messages cannot be fetched', async () => {
    town.messages.fetch.mockRejectedValue(new Error('Unknown Message'));
    den.messages.fetch.mockRejectedValue(new Error('Unknown Message'));
    const state = { ...game('NIGHT', [wolf('w1'), ...villagers(3)]), wolf_message_id: 'wolf-message' };
    useGame(state);
    vi.mocked(dbMock.werewolf_votes.groupBy).mockResolvedValueOnce([] as never);
    dbMock.werewolf_players.count.mockResolvedValueOnce(1).mockResolvedValueOnce(3).mockResolvedValueOnce(4);

    await werewolfAdvancePhase(state, guild as never);

    expect(dbMock.werewolf_games.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ phase: 'MORNING' }) }));
    expect(den.gameMessage.edit).not.toHaveBeenCalled();
  });

  it('says someone survived when the Doctor saved the target', () => {
    const embed = morningEmbed(game('MORNING', villagers(4)), guild as never, null, [], true);
    expect(embed.data.description).toContain('someone was attacked in the night, but survived!');
  });

  it("reads out the final victim's diary when the game ends at dawn", () => {
    const embed = endEmbed(guild as never, 'WOLVES', [wolf('w1'), player('v1', { is_alive: false })], { discordId: 'v1', diary: ['it was w1'] });
    expect(embed.data.description).toContain('v1 was killed in the night.\n\nTheir diary contained:\n* it was w1');
  });
});
