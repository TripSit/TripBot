import { DateTime } from 'luxon';
import {
  Prisma, werewolf_games, werewolf_night_action, werewolf_phase, werewolf_players, werewolf_role, werewolf_team,
} from '@db/tripbot';
import { werewolfRoleDef, werewolfRoleRegistry } from '../utils/werewolf/roles';
import { WerewolfGameWithPlayers } from '../utils/werewolf/types';

const F = f(__filename);

// Re-exported so tests can construct e.g. Prisma.PrismaClientKnownRequestError without importing
// '@db/tripbot' directly - Vitest's entry-file resolution doesn't reliably apply the tsconfig path
// alias to a *.test.ts file's own top-level runtime imports, only to modules it imports transitively.
export { Prisma };

export const werewolfRequiredPlayers = werewolfRoleDef('WOLF').minPlayers;
// Outside production a phase is long enough for one tester to switch between two accounts.
export const werewolfPhaseLengthSeconds = env.NODE_ENV === 'production' ? 5 * 60 : 60;

// The fewest players production allows. Below this (test games only), wolves must wipe out the town
// to win, since a 1-wolf, 1-villager game is already at parity before anyone acts.
export const werewolfParityMinPlayers = 4;

// Special roles a test game (outside production) can force onto one townsperson.
export const werewolfTestRoles = ['SEER', 'DOCTOR', 'HUNTER'] as const satisfies readonly werewolf_role[];
export type WerewolfTestRole = (typeof werewolfTestRoles)[number];

export async function gameGet(guildId: string): Promise<WerewolfGameWithPlayers | null> {
  return db.werewolf_games.findUnique({
    where: { guild_id: guildId },
    include: { werewolf_players: true },
  });
}

export async function gameGetById(gameId: string): Promise<WerewolfGameWithPlayers> {
  return db.werewolf_games.findUniqueOrThrow({
    where: { id: gameId },
    include: { werewolf_players: true },
  });
}

// Returns null if a game is already in progress for this guild - one active game per guild.
// The guild_id unique constraint is the real enforcement (two concurrent calls can both pass the
// existence check below); the constraint violation is caught here and treated the same as finding
// an existing game, so callers never see a raw DB error for this case.
export async function gameCreate(
  guildId: string,
  channelId: string,
  wolfdenChannelId: string | null,
  testRole: WerewolfTestRole | null = null,
): Promise<werewolf_games | null> {
  const existing = await gameGet(guildId);
  if (existing) return null;

  try {
    return await db.werewolf_games.create({
      data: {
        guild_id: guildId,
        channel_id: channelId,
        wolfden_channel_id: wolfdenChannelId,
        test_role: testRole,
      },
    });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') return null;
    throw err;
  }
}

export async function playerJoin(gameId: string, discordId: string): Promise<werewolf_players[]> {
  await db.werewolf_players.upsert({
    where: { game_id_discord_id: { game_id: gameId, discord_id: discordId } },
    create: { game_id: gameId, discord_id: discordId },
    update: {},
  });
  return db.werewolf_players.findMany({ where: { game_id: gameId } });
}

export async function playerLeave(gameId: string, discordId: string): Promise<werewolf_players[]> {
  await db.werewolf_players.deleteMany({ where: { game_id: gameId, discord_id: discordId } });
  return db.werewolf_players.findMany({ where: { game_id: gameId } });
}

/**
 * Assigns roles for a game. Extensible by design: adding a future role is a single entry in
 * werewolfRoleRegistry (src/global/utils/werewolf/roles.ts) - this function never needs to change.
 */
export function assignRoles(
  playerIds: string[],
  testRole: werewolf_role | null = null,
): { discord_id: string; role: werewolf_role; team: werewolf_team }[] {
  const shuffled = [...playerIds];
  for (let i = shuffled.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }

  const assignments: { discord_id: string; role: werewolf_role; team: werewolf_team }[] = [];
  let remaining = shuffled;

  werewolfRoleRegistry
    .filter(def => def.role !== 'VILLAGER')
    .forEach(def => {
      if (playerIds.length < def.minPlayers) return;
      const count = def.count(playerIds.length);
      const claimed = remaining.slice(0, count);
      remaining = remaining.slice(count);
      claimed.forEach(discordId => assignments.push({ discord_id: discordId, role: def.role, team: def.team }));
    });

  const villagerDef = werewolfRoleDef('VILLAGER');
  remaining.forEach(discordId => assignments.push({
    discord_id: discordId, role: villagerDef.role, team: villagerDef.team,
  }));

  // A test game forces one Villager into the requested role, if the player count didn't deal it already.
  const forced = testRole && !assignments.some(a => a.role === testRole)
    ? assignments.find(a => a.role === 'VILLAGER')
    : undefined;
  if (forced && testRole) Object.assign(forced, { role: testRole, team: werewolfRoleDef(testRole).team });

  return assignments;
}

// Returns null when the game had already left the lobby. The phase change is claimed first, as a
// conditional update, so a double-clicked Start can't assign roles or open the night twice.
export async function gameStart(gameId: string): Promise<werewolf_players[] | null> {
  const claimed = await db.werewolf_games.updateMany({
    where: { id: gameId, phase: 'LOBBY' },
    data: {
      phase: 'NIGHT',
      day: 1,
      phase_end_time: DateTime.now().plus({ seconds: werewolfPhaseLengthSeconds }).toJSDate(),
    },
  });
  if (claimed.count === 0) return null;

  const game = await gameGetById(gameId);
  const assignments = assignRoles(game.werewolf_players.map(p => p.discord_id), game.test_role);

  await Promise.all(assignments.map(a => db.werewolf_players.update({
    where: { game_id_discord_id: { game_id: gameId, discord_id: a.discord_id } },
    data: { role: a.role, team: a.team },
  })));

  return db.werewolf_players.findMany({ where: { game_id: gameId } });
}

export async function castVote(
  gameId: string,
  day: number,
  phase: werewolf_phase,
  voterId: string,
  targetId: string,
): Promise<void> {
  await db.werewolf_votes.upsert({
    where: {
      game_id_day_phase_voter_id: {
        game_id: gameId, day, phase, voter_id: voterId,
      },
    },
    create: {
      game_id: gameId, day, phase, voter_id: voterId, target_id: targetId,
    },
    update: { target_id: targetId },
  });
}

// Returns the top-voted target, or null on a tie / no votes (no one dies).
export async function tallyVotes(gameId: string, day: number, phase: werewolf_phase): Promise<string | null> {
  const grouped = await db.werewolf_votes.groupBy({
    by: ['target_id'],
    where: { game_id: gameId, day, phase },
    _count: { target_id: true },
  });

  const votes = grouped
    .map(({ target_id: targetId, _count: count }) => ({ targetId, count: count.target_id }))
    .sort((a, b) => b.count - a.count);

  if (votes.length === 0) return null;
  if (votes.length > 1 && votes[0].count === votes[1].count) return null;

  return votes[0].targetId;
}

// The Doctor's protect upserts here: one action per actor per night, and re-choosing changes the
// target. The Seer's peek and the Hunter's revenge insert instead, since they can't be taken back.
export async function castNightAction(
  gameId: string,
  day: number,
  action: werewolf_night_action,
  actorId: string,
  targetId: string,
): Promise<void> {
  await db.werewolf_night_actions.upsert({
    where: {
      game_id_day_action_actor_id: {
        game_id: gameId, day, action, actor_id: actorId,
      },
    },
    create: {
      game_id: gameId, day, action, actor_id: actorId, target_id: targetId,
    },
    update: { target_id: targetId },
  });
}

export async function getNightActionTarget(
  gameId: string,
  day: number,
  action: werewolf_night_action,
  actorId: string,
): Promise<string | null> {
  const row = await db.werewolf_night_actions.findUnique({
    where: {
      game_id_day_action_actor_id: {
        game_id: gameId, day, action, actor_id: actorId,
      },
    },
  });
  return row?.target_id ?? null;
}

// Records the peek and returns the target's team immediately - unlike votes, this doesn't need to
// wait for the night to end since it's a single actor's private information, not a group tally.
// One peek per night: the answer is revealed at once, so letting the Seer re-pick (as the Doctor
// can) would let them check every player. Returns null if they already peeked tonight or the
// target isn't in this game.
export async function seerPeek(
  gameId: string,
  day: number,
  seerDiscordId: string,
  targetDiscordId: string,
): Promise<werewolf_team | null> {
  const target = await db.werewolf_players.findUnique({
    where: { game_id_discord_id: { game_id: gameId, discord_id: targetDiscordId } },
  });
  if (!target) return null;

  try {
    await db.werewolf_night_actions.create({
      data: {
        game_id: gameId, day, action: 'PEEK', actor_id: seerDiscordId, target_id: targetDiscordId,
      },
    });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') return null;
    throw err;
  }
  return target.team;
}

export async function protectTarget(
  gameId: string,
  day: number,
  doctorDiscordId: string,
  targetDiscordId: string,
): Promise<void> {
  await castNightAction(gameId, day, 'PROTECT', doctorDiscordId, targetDiscordId);
}

// updateMany (not update) on purpose: a stale Kill button from a previous, already-ended game can
// still be clicked and cast a vote for a target that isn't a living player in the current game. A
// plain .update() would throw "record not found" on every timer retry and permanently wedge the
// game; updateMany just matches zero rows and we treat that the same as no valid winner.
export async function resolveNightKill(
  gameId: string,
  day: number,
): Promise<{ victimId: string | null; wasProtected: boolean }> {
  const votedTargetId = await tallyVotes(gameId, day, 'NIGHT');
  if (!votedTargetId) return { victimId: null, wasProtected: false };

  const protectedRow = await db.werewolf_night_actions.findFirst({
    where: {
      game_id: gameId, day, action: 'PROTECT', target_id: votedTargetId,
    },
  });
  if (protectedRow) return { victimId: null, wasProtected: true };

  const result = await db.werewolf_players.updateMany({
    where: {
      game_id: gameId, discord_id: votedTargetId, is_alive: true,
    },
    data: { is_alive: false, killed_on_day: day },
  });
  if (result.count === 0) return { victimId: null, wasProtected: false };

  return { victimId: votedTargetId, wasProtected: false };
}

export async function resolveDayHang(gameId: string, day: number): Promise<string | null> {
  const suspectId = await tallyVotes(gameId, day, 'AFTERNOON');
  if (!suspectId) return null;

  const result = await db.werewolf_players.updateMany({
    where: {
      game_id: gameId, discord_id: suspectId, is_alive: true,
    },
    data: { is_alive: false, hung_on_day: day },
  });
  if (result.count === 0) return null;

  return suspectId;
}

// A dead Hunter can take one other living player down with them, whenever they get around to
// clicking - no time limit. Guarded so a double-click, or a button clicked on a later day, can't
// fire twice: the REVENGE row is keyed on the day the Hunter died (not the current day), so the
// unique (game, day, action, actor) constraint allows exactly one, and a second attempt just fails
// the P2002 catch below and returns false instead of throwing. `day` is the current game day, which
// is recorded as the day the target died.
export async function resolveHunterRevenge(
  gameId: string,
  day: number,
  hunterDiscordId: string,
  targetDiscordId: string,
): Promise<boolean> {
  if (targetDiscordId === hunterDiscordId) return false;
  const hunter = await db.werewolf_players.findUnique({
    where: { game_id_discord_id: { game_id: gameId, discord_id: hunterDiscordId } },
  });
  if (hunter?.role !== 'HUNTER' || hunter.is_alive) return false;

  // Checked before the REVENGE row is written, so a target who has died since the prompt was
  // posted doesn't use up the Hunter's only shot.
  const target = await db.werewolf_players.findUnique({
    where: { game_id_discord_id: { game_id: gameId, discord_id: targetDiscordId } },
  });
  if (!target?.is_alive) return false;

  const deathDay = hunter.killed_on_day ?? hunter.hung_on_day ?? day;

  try {
    await db.werewolf_night_actions.create({
      data: {
        game_id: gameId, day: deathDay, action: 'REVENGE', actor_id: hunterDiscordId, target_id: targetDiscordId,
      },
    });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') return false;
    throw err;
  }

  const result = await db.werewolf_players.updateMany({
    where: {
      game_id: gameId, discord_id: targetDiscordId, is_alive: true,
    },
    data: { is_alive: false, killed_on_day: day },
  });

  return result.count > 0;
}

// Only ever looks at team, so it generalizes automatically to any future role. Wolves win once they
// reach parity with the town (not just when town hits zero) - from that point town can never win a
// fair vote even with perfect play, so standard Mafia/Werewolf rules treat it as already decided.
export async function checkWinCondition(gameId: string): Promise<werewolf_team | null> {
  const [wolvesAlive, townAlive, players] = await Promise.all([
    db.werewolf_players.count({ where: { game_id: gameId, team: 'WOLVES', is_alive: true } }),
    db.werewolf_players.count({ where: { game_id: gameId, team: 'TOWN', is_alive: true } }),
    db.werewolf_players.count({ where: { game_id: gameId } }),
  ]);

  if (wolvesAlive === 0) return 'TOWN';
  if (townAlive === 0) return 'WOLVES';
  if (players >= werewolfParityMinPlayers && wolvesAlive >= townAlive) return 'WOLVES';
  return null;
}

// Rounds without a single death before a game is called off. Without a cap, a game nobody votes in
// (or one whose players all wandered off) cycles through its phases forever and blocks the guild's
// next game, since there's only one game per guild.
export const werewolfIdleRoundLimit = 3;

export function isGameIdle(game: WerewolfGameWithPlayers): boolean {
  const lastDeathDay = Math.max(
    0,
    ...game.werewolf_players.map(p => Math.max(p.killed_on_day ?? 0, p.hung_on_day ?? 0)),
  );
  return game.day - lastDeathDay >= werewolfIdleRoundLimit;
}

export async function diaryAdd(gameId: string, discordId: string, day: number, entry: string): Promise<void> {
  await db.werewolf_diary_entries.create({
    data: {
      game_id: gameId, discord_id: discordId, day, entry,
    },
  });
}

export async function diaryGet(gameId: string, discordId: string, day: number): Promise<string[]> {
  const entries = await db.werewolf_diary_entries.findMany({
    where: { game_id: gameId, discord_id: discordId, day },
    orderBy: { created_at: 'asc' },
  });
  return entries.map(entry => entry.entry);
}

export async function gameAdvancePhase(
  gameId: string,
  nextPhase: werewolf_phase,
  options: { incrementDay?: boolean; phaseLengthSeconds?: number } = {},
): Promise<werewolf_games> {
  const { incrementDay = false, phaseLengthSeconds = werewolfPhaseLengthSeconds } = options;

  log.debug(F, `Advancing werewolf game ${gameId} to ${nextPhase}`);

  return db.werewolf_games.update({
    where: { id: gameId },
    data: {
      phase: nextPhase,
      phase_end_time: DateTime.now().plus({ seconds: phaseLengthSeconds }).toJSDate(),
      ...(incrementDay ? { day: { increment: 1 } } : {}),
    },
  });
}

// Re-running /werewolf on an open lobby can change (or clear) its test role, and move its wolf den,
// before the game starts. A den left undefined keeps the current one.
export async function gameUpdateLobby(
  gameId: string,
  settings: { testRole: WerewolfTestRole | null; wolfdenChannelId?: string },
): Promise<void> {
  await db.werewolf_games.updateMany({
    where: { id: gameId, phase: 'LOBBY' },
    data: { test_role: settings.testRole, wolfden_channel_id: settings.wolfdenChannelId },
  });
}

export async function gameSetMessageId(gameId: string, messageId: string): Promise<void> {
  await db.werewolf_games.update({ where: { id: gameId }, data: { message_id: messageId } });
}

export async function gameSetWolfMessageId(gameId: string, messageId: string): Promise<void> {
  await db.werewolf_games.update({ where: { id: gameId }, data: { wolf_message_id: messageId } });
}

// Deletes the game row - per design, no history is retained once a game ends.
export async function gameEnd(gameId: string): Promise<void> {
  await db.werewolf_games.delete({ where: { id: gameId } });
}
