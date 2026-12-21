/* eslint-disable @stylistic/max-len, sonarjs/no-duplicate-string */
import { ChannelType, MessageFlags } from 'discord.js';
import type { werewolf_phase, werewolf_players } from '@db/tripbot';
import {
  werewolf, werewolfButton, werewolfSelect,
} from '../../commands/guild/d.werewolf';
import { Prisma } from '../../../global/commands/g.werewolf';
import {
  buttonRows, renderNightPhase, werewolfAdvancePhase, WerewolfButton, werewolfMaxPlayers,
} from '../../utils/werewolf';
import { WerewolfGameWithPlayers } from '../../../global/utils/werewolf/types';
import { dbMock } from '../../../vitest/utils/mockDb';
import { lastReply, slashStub } from '../../../vitest/utils/commandStubs';

vi.mock('../../utils/context', () => ({ default: vi.fn(async () => 'ctx') }));

const GAME = 'a0000000-0000-4000-8000-000000000001';
const TOWN = 'town-channel';
const DEN = 'den-channel';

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
    wolfden_channel_id: DEN,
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
    // Nobody else can see the den; the bot and the tester can manage both channels.
    permissionsFor: vi.fn((who: { id: string }) => ({ has: () => who.id !== 'g1' })),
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
  vi.stubGlobal('env', { ...env, CHANNEL_WOLFGAME: TOWN, CHANNEL_WOLFDEN: DEN });
  town = channel(TOWN);
  den = channel(DEN);
  town.messages.fetch.mockResolvedValue(town.gameMessage);
  den.messages.fetch.mockResolvedValue(den.gameMessage);
  guild = {
    id: 'g1',
    roles: { everyone: { id: 'g1' } },
    members: { cache: new Map(), me: { id: 'bot' } },
    channels: { fetch: vi.fn(async (id: string) => (id === TOWN ? town : den)) },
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

  it('offers the den option, text channels only, outside production', () => {
    const option = werewolf.data.toJSON().options?.find(o => o.name === 'den') as { channel_types?: number[] };
    expect(option.channel_types).toEqual([ChannelType.GuildText]);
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

  it('runs in whatever channel it was used in, with the den from the option, needing no config', async () => {
    vi.stubGlobal('env', { ...env, CHANNEL_WOLFGAME: '', CHANNEL_WOLFDEN: '' });
    newLobby();
    const { result } = run(TOWN, { den: { id: DEN } });

    expect(await result).toBe(true);
    expect(dbMock.werewolf_games.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ channel_id: TOWN, wolfden_channel_id: DEN }),
    });
  });

  it('asks for a den when none is chosen or configured', async () => {
    vi.stubGlobal('env', { ...env, CHANNEL_WOLFGAME: '', CHANNEL_WOLFDEN: '' });
    dbMock.werewolf_games.findUnique.mockResolvedValue(null);
    const { stub, result } = run(TOWN);

    expect(await result).toBe(false);
    expect(refusal(stub)).toMatchObject({ content: expect.stringContaining('`den` option'), flags: MessageFlags.Ephemeral });
    expect(dbMock.werewolf_games.create).not.toHaveBeenCalled();
  });

  it('refuses to use the game channel as the den', async () => {
    dbMock.werewolf_games.findUnique.mockResolvedValue(null);
    const { stub, result } = run(TOWN, { den: { id: TOWN } });

    expect(await result).toBe(false);
    expect(refusal(stub)).toMatchObject({ content: 'The wolf den has to be a different channel from the game.' });
  });

  it('refuses a den that is not a text channel in this server', async () => {
    dbMock.werewolf_games.findUnique.mockResolvedValue(null);
    (guild.channels as { fetch: ReturnType<typeof vi.fn> }).fetch.mockImplementation(async (id: string) => (id === TOWN ? town : null));
    const { stub, result } = run(TOWN, { den: { id: 'elsewhere' } });

    expect(await result).toBe(false);
    expect(refusal(stub)).toMatchObject({ content: 'The wolf den has to be a text channel in this server.' });
  });

  it('refuses a tester who could not change the channel permissions themselves', async () => {
    dbMock.werewolf_games.findUnique.mockResolvedValue(null);
    den.permissionsFor.mockImplementation((who: { id: string }) => ({ has: () => who.id === 'bot' }));
    const { stub, result } = run(TOWN);

    expect(await result).toBe(false);
    expect(refusal(stub)).toMatchObject({ content: expect.stringContaining(`You need Manage Channels in <#${DEN}>`) });
    expect(dbMock.werewolf_games.create).not.toHaveBeenCalled();
  });

  it('refuses when the bot cannot manage the channel permissions', async () => {
    dbMock.werewolf_games.findUnique.mockResolvedValue(null);
    town.permissionsFor.mockImplementation((who: { id: string }) => ({ has: () => who.id !== 'bot' }));
    const { stub, result } = run(TOWN);

    expect(await result).toBe(false);
    expect(refusal(stub)).toMatchObject({ content: `I need Manage Permissions in <#${TOWN}> to run the game there.` });
  });

  it('points to an open lobby in another channel instead of opening a second one', async () => {
    useGame(game('LOBBY', []));
    const { stub, result } = run('general');

    expect(await result).toBe(false);
    expect(refusal(stub)).toMatchObject({ content: `A Werewolf lobby is already open in <#${TOWN}>.` });
  });

  it('moves an open lobby to a newly chosen den', async () => {
    useGame(game('LOBBY', []));
    const { result } = run(TOWN, { den: { id: 'den-2' } });

    expect(await result).toBe(true);
    expect(dbMock.werewolf_games.updateMany).toHaveBeenCalledWith({
      where: { id: GAME, phase: 'LOBBY' },
      data: { test_role: null, wolfden_channel_id: 'den-2' },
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
  let prod: typeof import('../../commands/guild/d.werewolf');
  beforeEach(async () => {
    vi.resetModules();
    vi.stubGlobal('env', {
      ...env, NODE_ENV: 'production', CHANNEL_WOLFGAME: TOWN, CHANNEL_WOLFDEN: DEN,
    });
    prod = await import('../../commands/guild/d.werewolf');
    dbMock.werewolf_games.findUnique.mockResolvedValue(null);
  });
  const run = (channelId: string, options: Record<string, unknown> = {}) => {
    const stub = slashStub({
      guild, channel: { id: channelId }, options, extra: { channelId },
    });
    return { stub, result: prod.werewolf.execute(stub as never) };
  };

  it('refuses to run anywhere but the configured game channel', async () => {
    const { stub, result } = run('general', { den: { id: 'general-2' } });

    expect(await result).toBe(false);
    expect(stub.reply).toHaveBeenCalledWith({
      content: `Werewolf can only be played in <#${TOWN}>.`, flags: MessageFlags.Ephemeral,
    });
    expect(dbMock.werewolf_games.create).not.toHaveBeenCalled();
  });

  it('refuses when the game or wolf den channel is not configured', async () => {
    vi.stubGlobal('env', {
      ...env, NODE_ENV: 'production', CHANNEL_WOLFGAME: TOWN, CHANNEL_WOLFDEN: '',
    });
    const { stub, result } = run(TOWN);

    expect(await result).toBe(false);
    expect(lastReply({ editReply: stub.reply })).toMatchObject({ content: "Werewolf isn't set up on this server yet." });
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
