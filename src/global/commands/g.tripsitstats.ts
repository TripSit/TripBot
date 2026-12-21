import { stripIndents } from 'common-tags';
import { FIRST_RESPONDER_RETENTION_DAYS } from './g.privacy';

const F = f(__filename);

// Must match WAIT_MS in src/discord/utils/tripsitResponseReminder.ts: response_due_at is the start of the
// current wait (ticket opened or reopened) plus this, so subtracting it recovers when the wait began.
const RESPONSE_WAIT_MS = 5 * 60 * 1000;
const RESPONSE_WINDOW_DAYS = 30;
const MAX_HELPER_LINES = 25;
// Team members' test requests from the website's /team/webchat page are real tickets but not real waits.
const NOT_A_TEAM_TEST = { NOT: { webchat_session: { is: { test_by: { not: null } } } } };

function formatWait(ms: number): string {
  const totalSeconds = Math.round(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours) return `${hours}h ${minutes}m`;
  if (minutes) return `${minutes}m ${seconds}s`;
  return `${seconds}s`;
}

function median(sorted: number[]): number {
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function percent(part: number, whole: number): string {
  return `${Math.round((part / whole) * 100)}%`;
}

async function getResponseStats(now: Date): Promise<string> {
  const since = new Date(now.getTime() - RESPONSE_WINDOW_DAYS * 24 * 60 * 60 * 1000);
  // Only timestamps are read: who asked, who answered and what was said are never part of these stats.
  const waits = await db.user_tickets.findMany({
    where: { type: 'TRIPSIT', response_due_at: { gte: since, lte: now }, ...NOT_A_TEAM_TEST },
    select: { response_due_at: true, responded_at: true, team_reminded_at: true },
  });
  const heading = `⏱️ Response times (TripSit sessions, last ${RESPONSE_WINDOW_DAYS} days):`;
  if (!waits.length) return `${heading}\n- No tracked sessions yet.`;

  const responseTimes = waits
    .flatMap(({ response_due_at: dueAt, responded_at: respondedAt }) => (dueAt && respondedAt
      ? [Math.max(0, respondedAt.getTime() - (dueAt.getTime() - RESPONSE_WAIT_MS))]
      : []))
    .sort((a, b) => a - b);
  const answered = responseTimes.length;
  const withinWait = responseTimes.filter(ms => ms <= RESPONSE_WAIT_MS).length;
  const teamPinged = waits.filter(wait => wait.team_reminded_at).length;
  const average = answered ? responseTimes.reduce((sum, ms) => sum + ms, 0) / answered : 0;

  return [
    heading,
    `- Sessions tracked: ${waits.length}`,
    answered
      ? `- Answered: ${answered} (median ${formatWait(median(responseTimes))}, average ${formatWait(average)})`
      : '- Answered: 0',
    `- Answered within 5 minutes: ${withinWait} (${percent(withinWait, waits.length)})`,
    `- Team pinged after 5 minutes: ${teamPinged} (${percent(teamPinged, waits.length)})`,
    `- No response recorded: ${waits.length - answered}`,
  ].join('\n');
}

async function getSessionStats(): Promise<string> {
  const now = new Date();

  // Calculate date ranges
  const startOfThisMonth = new Date(now.getFullYear(), now.getMonth(), 1);
  const startOfLastMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const startOfYear = new Date(now.getFullYear(), 0, 1);
  const startOfLastYear = new Date(now.getFullYear() - 1, 0, 1);

  const [thisMonth, lastMonth, thisYear, lastYear] = await Promise.all([
    db.user_tickets.count({ where: { created_at: { gte: startOfThisMonth } } }),
    db.user_tickets.count({ where: { created_at: { gte: startOfLastMonth, lt: startOfThisMonth } } }),
    db.user_tickets.count({ where: { created_at: { gte: startOfYear } } }),
    db.user_tickets.count({ where: { created_at: { gte: startOfLastYear, lt: startOfYear } } }),
  ]);

  // Calculate differences
  const monthDifference = thisMonth - lastMonth;
  const yearDifference = thisYear - lastYear;

  // Format the results
  return stripIndents`
    📊 Ticket Statistics:
    - Tickets this month: ${thisMonth}
    - Tickets last month: ${lastMonth} (${monthDifference >= 0 ? '+' : ''}${monthDifference})

    - Tickets this year: ${thisYear}
    - Tickets last year: ${lastYear} (${yearDifference >= 0 ? '+' : ''}${yearDifference})

    ${await getResponseStats(now)}
  `;
}

async function getCommandStats(command?: string | null, days?: number): Promise<string> {
  log.info(F, 'Getting command stats');
  const since = days ? new Date(Date.now() - days * 24 * 60 * 60 * 1000) : undefined;
  const stats = await db.command_usage.findMany({
    where: {
      ...(command ? { command: { contains: command, mode: 'insensitive' as const } } : {}),
      ...(since ? { last_used_at: { gte: since } } : {}),
    },
    orderBy: { usage_count: 'desc' },
  });

  if (!stats.length) {
    let message = 'No command usage found';
    if (command) {
      message += ` for \`${command}\``;
    }
    if (days) message += ` among commands last used in the past ${days} days`;
    message += '.';
    return message;
  }

  /* eslint-disable no-underscore-dangle */
  const topStats = command ? stats : stats.slice(0, 25);

  const formatted = topStats
    .map(s => `- \`${s.command}\`: ${s.usage_count} use(s), last used ${s.last_used_at.toISOString()}`)
    .join('\n');

  const titleParts = ['📊 **Command Stats'];

  if (command) titleParts.push(`for \`${command}\``);
  if (days) titleParts.push(`(Last used within ${days} days; totals are lifetime)`);

  const title = `${titleParts.join(' ')}**`;

  return `${title}\n${formatted}`;
}

type ResponderTimes = { responderId: string; times: number[] };

/**
 * First responders over the last `days` days: how many waits each team member answered first, and their median reply
 * time. Only the first reply is attributed, so helpers who join later or carry most of a session are not counted.
 */
async function getHelperStats(days = RESPONSE_WINDOW_DAYS): Promise<string> {
  const windowDays = Math.min(Math.max(Math.trunc(days), 1), FIRST_RESPONDER_RETENTION_DAYS);
  const since = new Date(Date.now() - windowDays * 24 * 60 * 60 * 1000);
  const responses = await db.user_tickets.findMany({
    where: {
      type: 'TRIPSIT', responded_by: { not: null }, responded_at: { gte: since }, ...NOT_A_TEAM_TEST,
    },
    select: { responded_by: true, responded_at: true, response_due_at: true },
  });
  const heading = `🙋 First responders (TripSit sessions, last ${windowDays} days):`;
  if (!responses.length) return `${heading}\n- Nobody has been recorded as first to reply yet.`;

  const byResponder = new Map<string, ResponderTimes>();
  responses.forEach(({ responded_by: responderId, responded_at: respondedAt, response_due_at: dueAt }) => {
    if (!responderId || !respondedAt || !dueAt) return;
    const entry = byResponder.get(responderId) ?? { responderId, times: [] };
    entry.times.push(Math.max(0, respondedAt.getTime() - (dueAt.getTime() - RESPONSE_WAIT_MS)));
    byResponder.set(responderId, entry);
  });

  const responders = [...byResponder.values()]
    .map(entry => ({ ...entry, times: entry.times.sort((a, b) => a - b) }))
    .sort((a, b) => b.times.length - a.times.length || median(a.times) - median(b.times));
  const users = await db.users.findMany({
    where: { id: { in: responders.map(entry => entry.responderId) } },
    select: { id: true, discord_id: true },
  });
  const discordIds = new Map(users.map(user => [user.id, user.discord_id]));

  const lines = responders.slice(0, MAX_HELPER_LINES).map(({ responderId, times }) => {
    const discordId = discordIds.get(responderId);
    const name = discordId ? `<@${discordId}>` : 'Unknown user';
    return `- ${name}: ${times.length} answered first (median ${formatWait(median(times))})`;
  });
  if (responders.length > MAX_HELPER_LINES) lines.push(`- …and ${responders.length - MAX_HELPER_LINES} more`);

  return [
    heading,
    ...lines,
    '',
    'Counts only who replied first, not who carried the session.',
  ].join('\n');
}

/**
 * Fetch statistics data for a given feature from the database.
 * @param feature - The feature for which statistics are requested.
 * @returns The data related to the specified feature.
 */
async function getTripSitStatistics(feature: string, command?: string | null, days?: number): Promise<string> {
  try {
    switch (feature) {
      case 'session':
        return await getSessionStats();

      case 'command':
        return await getCommandStats(command, days);

      case 'helpers':
        return await getHelperStats(days || undefined);

      default:
        throw new Error(`Feature not recognized: ${feature}`);
    }
  } catch (error) {
    log.error(F, `Error fetching statistics for feature: ${feature}.  \n\nError: ${error}`);
  }
  return 'No stats found.';
}

export default getTripSitStatistics;
