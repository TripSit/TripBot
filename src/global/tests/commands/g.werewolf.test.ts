import { werewolf_players } from '@db/tripbot';
import {
  assignRoles,
  castNightAction,
  castVote,
  checkWinCondition,
  diaryAdd,
  diaryGet,
  gameCreate,
  gameSetTestRole,
  gameStart,
  getNightActionTarget,
  isGameIdle,
  playerJoin,
  playerLeave,
  Prisma,
  protectTarget,
  resolveDayHang,
  resolveHunterRevenge,
  resolveNightKill,
  seerPeek,
  tallyVotes,
  werewolfIdleRoundLimit,
  werewolfParityMinPlayers,
  werewolfRequiredPlayers,
} from '../../commands/g.werewolf';
import { werewolfRoleDef } from '../../utils/werewolf/roles';
import { WerewolfGameWithPlayers } from '../../utils/werewolf/types';
import { dbMock } from '../../../vitest/utils/mockDb';

const gameId = 'a0000000-0000-4000-8000-000000000001';
const guildId = '960606557622657026';
const channelId = '123456789';
const dbDown = 'connection lost';

type VoteCount = { target_id: string; _count: { target_id: number } };

function player(overrides: Partial<werewolf_players>): werewolf_players {
  return {
    id: 'p0000000-0000-4000-8000-000000000001',
    game_id: gameId,
    discord_id: 'player-1',
    role: 'VILLAGER',
    team: 'TOWN',
    is_alive: true,
    killed_on_day: null,
    hung_on_day: null,
    joined_at: new Date('2024-01-01'),
    ...overrides,
  } as werewolf_players;
}

describe('assignRoles', () => {
  it('assigns every player exactly once and matches team to role', () => {
    const players = Array.from({ length: 8 }, (_, i) => `player-${i}`);
    const assignments = assignRoles(players);

    expect(assignments).toHaveLength(players.length);
    expect(assignments.map(a => a.discord_id).sort()).toEqual([...players].sort());
    assignments.forEach(a => {
      expect(a.team).toBe(a.role === 'WOLF' ? 'WOLVES' : 'TOWN');
    });
  });

  it('assigns no special roles below the minimum player threshold', () => {
    // Below werewolfRequiredPlayers, nobody should be able to kill.
    const players = Array.from({ length: werewolfRequiredPlayers - 1 }, (_, i) => `player-${i}`);
    const assignments = assignRoles(players);
    expect(assignments.every(a => a.role === 'VILLAGER')).toBe(true);
  });

  it('scales wolf count and gates Seer/Hunter by player count', () => {
    const countRoles = (n: number) => {
      const players = Array.from({ length: n }, (_, i) => `player-${i}`);
      const assignments = assignRoles(players);
      return {
        wolves: assignments.filter(a => a.role === 'WOLF').length,
        seers: assignments.filter(a => a.role === 'SEER').length,
        hunters: assignments.filter(a => a.role === 'HUNTER').length,
      };
    };

    expect(countRoles(4)).toEqual({ wolves: 1, seers: 0, hunters: 0 });
    expect(countRoles(6)).toEqual({ wolves: 1, seers: 1, hunters: 0 });
    expect(countRoles(7)).toEqual({ wolves: 2, seers: 1, hunters: 0 });
    expect(countRoles(8)).toEqual({ wolves: 2, seers: 1, hunters: 1 });
  });

  it('requires at least werewolfRequiredPlayers for a wolf to be assigned', () => {
    const players = Array.from({ length: werewolfRequiredPlayers }, (_, i) => `player-${i}`);
    const assignments = assignRoles(players);
    expect(assignments.some(a => a.role === 'WOLF')).toBe(true);
  });
});

describe('assignRoles with a test role', () => {
  it('turns the only townsperson of a 2-player game into the requested role', () => {
    const assignments = assignRoles(['a', 'b'], 'SEER');
    expect(assignments.map(a => a.role).sort()).toEqual(['SEER', 'WOLF']);
    expect(assignments.find(a => a.role === 'SEER')?.team).toBe('TOWN');
  });

  it('does not add a second copy when the player count already dealt that role', () => {
    const assignments = assignRoles(Array.from({ length: 8 }, (_, i) => `p${i}`), 'HUNTER');
    expect(assignments.filter(a => a.role === 'HUNTER')).toHaveLength(1);
  });
});

describe('tallyVotes', () => {
  function mockGroupBy(votes: VoteCount[]) {
    vi.mocked(dbMock.werewolf_votes.groupBy).mockResolvedValueOnce(votes as never);
  }

  it('returns null when there are no votes', async () => {
    mockGroupBy([]);
    const result = await tallyVotes(gameId, 1, 'NIGHT');
    expect(result).toBeNull();
  });

  it('returns null on a tie', async () => {
    mockGroupBy([
      { target_id: 'player-a', _count: { target_id: 2 } },
      { target_id: 'player-b', _count: { target_id: 2 } },
    ]);
    const result = await tallyVotes(gameId, 1, 'NIGHT');
    expect(result).toBeNull();
  });

  it('returns the target with the most votes', async () => {
    mockGroupBy([
      { target_id: 'player-a', _count: { target_id: 1 } },
      { target_id: 'player-b', _count: { target_id: 3 } },
    ]);
    const result = await tallyVotes(gameId, 1, 'AFTERNOON');
    expect(result).toBe('player-b');
  });
});

describe('castVote', () => {
  it('upserts the vote keyed on game/day/phase/voter, so revoting changes the target', async () => {
    await castVote(gameId, 2, 'NIGHT', 'voter-1', 'target-1');

    expect(dbMock.werewolf_votes.upsert).toHaveBeenCalledWith({
      where: {
        game_id_day_phase_voter_id: {
          game_id: gameId, day: 2, phase: 'NIGHT', voter_id: 'voter-1',
        },
      },
      create: {
        game_id: gameId, day: 2, phase: 'NIGHT', voter_id: 'voter-1', target_id: 'target-1',
      },
      update: { target_id: 'target-1' },
    });
  });
});

describe('castNightAction / getNightActionTarget', () => {
  it('upserts keyed on game/day/action/actor, so re-selecting changes the target', async () => {
    await castNightAction(gameId, 2, 'PROTECT', 'doctor-1', 'target-1');

    expect(dbMock.werewolf_night_actions.upsert).toHaveBeenCalledWith({
      where: {
        game_id_day_action_actor_id: {
          game_id: gameId, day: 2, action: 'PROTECT', actor_id: 'doctor-1',
        },
      },
      create: {
        game_id: gameId, day: 2, action: 'PROTECT', actor_id: 'doctor-1', target_id: 'target-1',
      },
      update: { target_id: 'target-1' },
    });
  });

  it('returns null when the actor has not acted yet', async () => {
    dbMock.werewolf_night_actions.findUnique.mockResolvedValueOnce(null);
    expect(await getNightActionTarget(gameId, 1, 'PEEK', 'seer-1')).toBeNull();
  });
});

describe('seerPeek', () => {
  const p2002 = () => new Prisma.PrismaClientKnownRequestError('Duplicate peek', {
    code: 'P2002', clientVersion: '7.9.1',
  });

  it('records the peek and returns the target team', async () => {
    dbMock.werewolf_players.findUnique.mockResolvedValueOnce(player({ discord_id: 'target-1', team: 'WOLVES' }));

    const team = await seerPeek(gameId, 1, 'seer-1', 'target-1');

    expect(team).toBe('WOLVES');
    expect(dbMock.werewolf_night_actions.create).toHaveBeenCalledWith({
      data: {
        game_id: gameId, day: 1, action: 'PEEK', actor_id: 'seer-1', target_id: 'target-1',
      },
    });
    // Insert, not upsert: a second peek must not be able to overwrite the first.
    expect(dbMock.werewolf_night_actions.upsert).not.toHaveBeenCalled();
  });

  it('refuses a second peek on the same night instead of revealing another team', async () => {
    dbMock.werewolf_players.findUnique.mockResolvedValueOnce(player({ discord_id: 'target-2', team: 'WOLVES' }));
    dbMock.werewolf_night_actions.create.mockRejectedValueOnce(p2002());

    expect(await seerPeek(gameId, 1, 'seer-1', 'target-2')).toBeNull();
  });

  it('returns null without using the peek when the target is not in this game', async () => {
    dbMock.werewolf_players.findUnique.mockResolvedValueOnce(null);

    expect(await seerPeek(gameId, 1, 'seer-1', 'stranger')).toBeNull();
    expect(dbMock.werewolf_night_actions.create).not.toHaveBeenCalled();
  });

  it('rethrows unexpected database errors', async () => {
    dbMock.werewolf_players.findUnique.mockResolvedValueOnce(player({ discord_id: 'target-1' }));
    dbMock.werewolf_night_actions.create.mockRejectedValueOnce(new Error(dbDown));

    await expect(seerPeek(gameId, 1, 'seer-1', 'target-1')).rejects.toThrow(dbDown);
  });
});

describe('protectTarget', () => {
  it('records the protect action', async () => {
    await protectTarget(gameId, 1, 'doctor-1', 'target-1');

    expect(dbMock.werewolf_night_actions.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ action: 'PROTECT', actor_id: 'doctor-1', target_id: 'target-1' }),
    }));
  });
});

describe('resolveHunterRevenge', () => {
  it('kills the target when the actor is a dead Hunter and the target is alive', async () => {
    dbMock.werewolf_players.findUnique
      .mockResolvedValueOnce(player({
        discord_id: 'hunter-1', role: 'HUNTER', is_alive: false, killed_on_day: 2,
      }))
      .mockResolvedValueOnce(player({ discord_id: 'target-1' }));
    dbMock.werewolf_players.updateMany.mockResolvedValueOnce({ count: 1 });

    const resolved = await resolveHunterRevenge(gameId, 2, 'hunter-1', 'target-1');

    expect(resolved).toBe(true);
    expect(dbMock.werewolf_night_actions.create).toHaveBeenCalledWith({
      data: {
        game_id: gameId, day: 2, action: 'REVENGE', actor_id: 'hunter-1', target_id: 'target-1',
      },
    });
    expect(dbMock.werewolf_players.updateMany).toHaveBeenCalledWith({
      where: { game_id: gameId, discord_id: 'target-1', is_alive: true },
      data: { is_alive: false, killed_on_day: 2 },
    });
  });

  it('does nothing when the actor is not actually a dead Hunter', async () => {
    dbMock.werewolf_players.findUnique.mockResolvedValueOnce(
      player({ discord_id: 'villager-1', role: 'VILLAGER', is_alive: false }) as never,
    );

    const resolved = await resolveHunterRevenge(gameId, 2, 'villager-1', 'target-1');

    expect(resolved).toBe(false);
    expect(dbMock.werewolf_night_actions.create).not.toHaveBeenCalled();
  });

  it('keys the one-shot on the day the Hunter died, so a click on a later day cannot fire again', async () => {
    dbMock.werewolf_players.findUnique
      .mockResolvedValueOnce(player({
        discord_id: 'hunter-1', role: 'HUNTER', is_alive: false, hung_on_day: 1,
      }))
      .mockResolvedValueOnce(player({ discord_id: 'target-1' }));
    dbMock.werewolf_players.updateMany.mockResolvedValueOnce({ count: 1 });

    await resolveHunterRevenge(gameId, 3, 'hunter-1', 'target-1');

    expect(dbMock.werewolf_night_actions.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ day: 1, action: 'REVENGE' }),
    });
    // The target still dies on the current day.
    expect(dbMock.werewolf_players.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: { is_alive: false, killed_on_day: 3 },
    }));
  });

  it('does not use up the shot when the target has already died', async () => {
    dbMock.werewolf_players.findUnique
      .mockResolvedValueOnce(player({
        discord_id: 'hunter-1', role: 'HUNTER', is_alive: false, killed_on_day: 2,
      }))
      .mockResolvedValueOnce(player({ discord_id: 'target-1', is_alive: false }));

    expect(await resolveHunterRevenge(gameId, 2, 'hunter-1', 'target-1')).toBe(false);
    expect(dbMock.werewolf_night_actions.create).not.toHaveBeenCalled();
  });

  it('refuses to let the Hunter target themselves', async () => {
    expect(await resolveHunterRevenge(gameId, 2, 'hunter-1', 'hunter-1')).toBe(false);
    expect(dbMock.werewolf_players.findUnique).not.toHaveBeenCalled();
  });

  it('does nothing when the same hunter tries to use revenge twice (unique constraint)', async () => {
    dbMock.werewolf_players.findUnique
      .mockResolvedValueOnce(player({
        discord_id: 'hunter-1', role: 'HUNTER', is_alive: false, killed_on_day: 2,
      }))
      .mockResolvedValueOnce(player({ discord_id: 'target-1' }));
    dbMock.werewolf_night_actions.create.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('Unique constraint failed', { code: 'P2002', clientVersion: '7.9.1' }),
    );

    const resolved = await resolveHunterRevenge(gameId, 2, 'hunter-1', 'target-1');

    expect(resolved).toBe(false);
    expect(dbMock.werewolf_players.updateMany).not.toHaveBeenCalled();
  });

  it('falls back to the current day for a Hunter with no recorded death day', async () => {
    dbMock.werewolf_players.findUnique
      .mockResolvedValueOnce(player({ discord_id: 'hunter-1', role: 'HUNTER', is_alive: false }))
      .mockResolvedValueOnce(player({ discord_id: 'target-1' }));
    dbMock.werewolf_players.updateMany.mockResolvedValueOnce({ count: 1 });

    await resolveHunterRevenge(gameId, 4, 'hunter-1', 'target-1');

    expect(dbMock.werewolf_night_actions.create).toHaveBeenCalledWith({ data: expect.objectContaining({ day: 4 }) });
  });

  it('rethrows database errors other than the one-shot constraint', async () => {
    dbMock.werewolf_players.findUnique
      .mockResolvedValueOnce(player({ discord_id: 'hunter-1', role: 'HUNTER', is_alive: false }))
      .mockResolvedValueOnce(player({ discord_id: 'target-1' }));
    dbMock.werewolf_night_actions.create.mockRejectedValueOnce(new Error(dbDown));

    await expect(resolveHunterRevenge(gameId, 2, 'hunter-1', 'target-1')).rejects.toThrow(dbDown);
  });
});

describe('resolveNightKill', () => {
  it('does not kill anyone when the vote is a tie or empty', async () => {
    vi.mocked(dbMock.werewolf_votes.groupBy).mockResolvedValueOnce([] as never);

    const result = await resolveNightKill(gameId, 1);

    expect(result).toEqual({ victimId: null, wasProtected: false });
    expect(dbMock.werewolf_players.updateMany).not.toHaveBeenCalled();
  });

  it('marks the top-voted player dead with the current day, not a hardcoded id', async () => {
    vi.mocked(dbMock.werewolf_votes.groupBy).mockResolvedValueOnce([
      { target_id: 'victim-1', _count: { target_id: 2 } },
    ] as never);
    dbMock.werewolf_night_actions.findFirst.mockResolvedValueOnce(null);
    dbMock.werewolf_players.updateMany.mockResolvedValueOnce({ count: 1 });

    const result = await resolveNightKill(gameId, 3);

    expect(result).toEqual({ victimId: 'victim-1', wasProtected: false });
    expect(dbMock.werewolf_players.updateMany).toHaveBeenCalledWith({
      where: { game_id: gameId, discord_id: 'victim-1', is_alive: true },
      data: { is_alive: false, killed_on_day: 3 },
    });
  });

  it('returns null instead of throwing when the top-voted target is not a living player in this game', async () => {
    // e.g. a stale Kill button click from a previous, already-ended game.
    vi.mocked(dbMock.werewolf_votes.groupBy).mockResolvedValueOnce([
      { target_id: 'not-a-real-player', _count: { target_id: 1 } },
    ] as never);
    dbMock.werewolf_night_actions.findFirst.mockResolvedValueOnce(null);
    dbMock.werewolf_players.updateMany.mockResolvedValueOnce({ count: 0 });

    const result = await resolveNightKill(gameId, 1);

    expect(result).toEqual({ victimId: null, wasProtected: false });
  });

  it('spares the target and skips the kill entirely when the Doctor protected them', async () => {
    vi.mocked(dbMock.werewolf_votes.groupBy).mockResolvedValueOnce([
      { target_id: 'victim-1', _count: { target_id: 1 } },
    ] as never);
    dbMock.werewolf_night_actions.findFirst.mockResolvedValueOnce({ target_id: 'victim-1' } as never);

    const result = await resolveNightKill(gameId, 2);

    expect(result).toEqual({ victimId: null, wasProtected: true });
    expect(dbMock.werewolf_players.updateMany).not.toHaveBeenCalled();
  });
});

describe('resolveDayHang', () => {
  it('marks the top-voted player hung with the current day', async () => {
    vi.mocked(dbMock.werewolf_votes.groupBy).mockResolvedValueOnce([
      { target_id: 'suspect-1', _count: { target_id: 4 } },
    ] as never);
    dbMock.werewolf_players.updateMany.mockResolvedValueOnce({ count: 1 });

    const suspect = await resolveDayHang(gameId, 5);

    expect(suspect).toBe('suspect-1');
    expect(dbMock.werewolf_players.updateMany).toHaveBeenCalledWith({
      where: { game_id: gameId, discord_id: 'suspect-1', is_alive: true },
      data: { is_alive: false, hung_on_day: 5 },
    });
  });

  it('hangs no one when there is no clear vote', async () => {
    vi.mocked(dbMock.werewolf_votes.groupBy).mockResolvedValueOnce([] as never);

    expect(await resolveDayHang(gameId, 5)).toBeNull();
    expect(dbMock.werewolf_players.updateMany).not.toHaveBeenCalled();
  });

  it('hangs no one when the suspect already died', async () => {
    vi.mocked(dbMock.werewolf_votes.groupBy).mockResolvedValueOnce([
      { target_id: 'suspect-1', _count: { target_id: 2 } },
    ] as never);
    dbMock.werewolf_players.updateMany.mockResolvedValueOnce({ count: 0 });

    expect(await resolveDayHang(gameId, 5)).toBeNull();
  });
});

describe('diaryAdd / diaryGet', () => {
  it('stores an entry against the player and day', async () => {
    await diaryAdd(gameId, 'player-1', 2, 'I trust no one');

    expect(dbMock.werewolf_diary_entries.create).toHaveBeenCalledWith({
      data: {
        game_id: gameId, discord_id: 'player-1', day: 2, entry: 'I trust no one',
      },
    });
  });

  it("returns a player's entries for the day, oldest first", async () => {
    dbMock.werewolf_diary_entries.findMany.mockResolvedValueOnce([{ entry: 'first' }, { entry: 'second' }] as never);

    expect(await diaryGet(gameId, 'player-1', 2)).toEqual(['first', 'second']);
    expect(dbMock.werewolf_diary_entries.findMany).toHaveBeenCalledWith({
      where: { game_id: gameId, discord_id: 'player-1', day: 2 },
      orderBy: { created_at: 'asc' },
    });
  });
});

describe('checkWinCondition', () => {
  it('returns TOWN when no wolves are left alive', async () => {
    dbMock.werewolf_players.count.mockResolvedValueOnce(0); // wolves alive
    dbMock.werewolf_players.count.mockResolvedValueOnce(3); // town alive
    expect(await checkWinCondition(gameId)).toBe('TOWN');
  });

  it('returns WOLVES when no townsfolk are left alive', async () => {
    dbMock.werewolf_players.count.mockResolvedValueOnce(1); // wolves alive
    dbMock.werewolf_players.count.mockResolvedValueOnce(0); // town alive
    expect(await checkWinCondition(gameId)).toBe('WOLVES');
  });

  it('returns null while town still outnumbers the wolves', async () => {
    dbMock.werewolf_players.count.mockResolvedValueOnce(1);
    dbMock.werewolf_players.count.mockResolvedValueOnce(2);
    expect(await checkWinCondition(gameId)).toBeNull();
  });

  it('returns WOLVES once wolves reach parity with town, even if town is not zero', async () => {
    // Standard Mafia/Werewolf rule: town can never win a fair vote once wolves have parity.
    dbMock.werewolf_players.count.mockResolvedValueOnce(2); // wolves alive
    dbMock.werewolf_players.count.mockResolvedValueOnce(2); // town alive
    dbMock.werewolf_players.count.mockResolvedValueOnce(werewolfParityMinPlayers); // all players
    expect(await checkWinCondition(gameId)).toBe('WOLVES');
  });

  it('skips the parity win in a test game too small for production, so 1 wolf vs 1 villager can play', async () => {
    dbMock.werewolf_players.count.mockResolvedValueOnce(1); // wolves alive
    dbMock.werewolf_players.count.mockResolvedValueOnce(1); // town alive
    dbMock.werewolf_players.count.mockResolvedValueOnce(2); // all players
    expect(await checkWinCondition(gameId)).toBeNull();
  });
});

describe('gameCreate', () => {
  it('creates a game when the guild has none in progress', async () => {
    dbMock.werewolf_games.findUnique.mockResolvedValueOnce(null);
    dbMock.werewolf_games.create.mockResolvedValueOnce({ id: gameId } as never);

    const game = await gameCreate(guildId, channelId);

    expect(game).toEqual({ id: gameId });
    expect(dbMock.werewolf_games.create).toHaveBeenCalledWith({
      data: {
        guild_id: guildId,
        channel_id: channelId,
        test_role: null,
      },
    });
  });

  it('stores a test role on the new game', async () => {
    dbMock.werewolf_games.findUnique.mockResolvedValueOnce(null);
    dbMock.werewolf_games.create.mockResolvedValueOnce({ id: gameId } as never);

    await gameCreate(guildId, channelId, 'HUNTER');

    expect(dbMock.werewolf_games.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ test_role: 'HUNTER' }),
    });
  });

  it('refuses to create a second game for a guild that already has one', async () => {
    dbMock.werewolf_games.findUnique.mockResolvedValueOnce({ id: 'existing-game' } as never);

    const game = await gameCreate(guildId, channelId);

    expect(game).toBeNull();
    expect(dbMock.werewolf_games.create).not.toHaveBeenCalled();
  });

  it('returns null instead of throwing when two concurrent creates race past the existence check', async () => {
    // Both callers see no existing game (TOCTOU), but the guild_id unique constraint catches the
    // second insert - this should look the same to the caller as "a game already exists".
    dbMock.werewolf_games.findUnique.mockResolvedValueOnce(null);
    dbMock.werewolf_games.create.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('Unique constraint failed', { code: 'P2002', clientVersion: '7.9.1' }),
    );

    const game = await gameCreate(guildId, channelId);

    expect(game).toBeNull();
  });

  it('rethrows database errors other than the one-game-per-guild constraint', async () => {
    dbMock.werewolf_games.findUnique.mockResolvedValueOnce(null);
    dbMock.werewolf_games.create.mockRejectedValueOnce(new Error(dbDown));

    await expect(gameCreate(guildId, channelId)).rejects.toThrow(dbDown);
  });
});

describe('werewolfRoleDef', () => {
  it('throws for a role the registry does not know', () => {
    expect(() => werewolfRoleDef('JESTER' as never)).toThrow('Unknown werewolf role: JESTER');
  });

  it('never deals extra Villagers by count, since they fill whatever seats are left', () => {
    expect(werewolfRoleDef('VILLAGER').count(20)).toBe(0);
  });

  it.each(['SEER', 'DOCTOR', 'HUNTER'] as const)('deals the %s only once the game is big enough', role => {
    const def = werewolfRoleDef(role);
    expect(def.count(def.minPlayers - 1)).toBe(0);
    expect(def.count(def.minPlayers)).toBe(1);
  });
});

describe('gameSetTestRole', () => {
  it('only changes a game that is still a lobby', async () => {
    await gameSetTestRole(gameId, 'SEER');

    expect(dbMock.werewolf_games.updateMany).toHaveBeenCalledWith({
      where: { id: gameId, phase: 'LOBBY' }, data: { test_role: 'SEER' },
    });
  });
});

describe('playerJoin / playerLeave', () => {
  it('upserts the player row on join so a re-join is a no-op, not a duplicate', async () => {
    dbMock.werewolf_players.findMany.mockResolvedValueOnce([player({ discord_id: 'player-1' })]);

    await playerJoin(gameId, 'player-1');

    expect(dbMock.werewolf_players.upsert).toHaveBeenCalledWith({
      where: { game_id_discord_id: { game_id: gameId, discord_id: 'player-1' } },
      create: { game_id: gameId, discord_id: 'player-1' },
      update: {},
    });
  });

  it('removes the player row on leave', async () => {
    dbMock.werewolf_players.findMany.mockResolvedValueOnce([]);

    await playerLeave(gameId, 'player-1');

    expect(dbMock.werewolf_players.deleteMany).toHaveBeenCalledWith({
      where: { game_id: gameId, discord_id: 'player-1' },
    });
  });
});

describe('gameStart', () => {
  it('claims the lobby with a conditional update before dealing roles', async () => {
    dbMock.werewolf_games.updateMany.mockResolvedValueOnce({ count: 1 });
    dbMock.werewolf_games.findUniqueOrThrow.mockResolvedValueOnce({
      id: gameId, werewolf_players: [player({ discord_id: 'a' }), player({ discord_id: 'b' })],
    } as never);
    dbMock.werewolf_players.findMany.mockResolvedValueOnce([]);

    expect(await gameStart(gameId)).toEqual([]);
    expect(dbMock.werewolf_games.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: gameId, phase: 'LOBBY' },
      data: expect.objectContaining({ phase: 'NIGHT', day: 1 }),
    }));
    expect(dbMock.werewolf_players.update).toHaveBeenCalledTimes(2);
  });

  it('returns null and deals no roles when a second Start click loses the race', async () => {
    dbMock.werewolf_games.updateMany.mockResolvedValueOnce({ count: 0 });

    expect(await gameStart(gameId)).toBeNull();
    expect(dbMock.werewolf_players.update).not.toHaveBeenCalled();
  });
});

describe('isGameIdle', () => {
  const game = (day: number, players: werewolf_players[]) => (
    { day, werewolf_players: players }) as WerewolfGameWithPlayers;

  it(`calls a game idle after ${werewolfIdleRoundLimit} rounds with no deaths`, () => {
    expect(isGameIdle(game(werewolfIdleRoundLimit - 1, [player({})]))).toBe(false);
    expect(isGameIdle(game(werewolfIdleRoundLimit, [player({})]))).toBe(true);
  });

  it('counts from the most recent kill or hanging', () => {
    const players = [player({ killed_on_day: 2 }), player({ discord_id: 'p2', hung_on_day: 4 })];
    expect(isGameIdle(game(4 + werewolfIdleRoundLimit - 1, players))).toBe(false);
    expect(isGameIdle(game(4 + werewolfIdleRoundLimit, players))).toBe(true);
  });
});
