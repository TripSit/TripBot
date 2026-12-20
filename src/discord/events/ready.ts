import { stripIndents } from 'common-tags';
import {
  Client,
  Collection,
  Guild,
  Invite,
  PermissionResolvable,
  TextChannel,
} from 'discord.js';
import ms from 'ms';
import { setTimeout } from 'timers/promises';
import { botStats } from '../../global/commands/g.botstats';
import { fact } from '../../global/commands/g.fact';
import runTimer from '../../global/utils/timer'; // eslint-disable-line
import { ReadyEvent } from '../@types/eventDef';
import { checkGuildPermissions, ensurePermissions, permissionName } from '../utils/checkPermissions';
import { emojiCache } from '../utils/emoji';
import { populateBans } from '../utils/populateBotBans'; // eslint-disable-line
import { refreshRoster, withRosterQueue } from '../utils/teamRoster';
// import { runLpm } from '../utils/lpm';

const F = f(__filename);

// Initialize the invite cache
global.guildInvites = new Collection();

/**
 * This gets invites from the guild and stores them in the global.guildInvites object.
 * This must be done onReady because otherwise the Guild isn't ready
 * @param {Client} discordClient
 */
async function getInvites(discordClient: Client) {
  // Loop over all the guilds
  discordClient.guilds.fetch();
  discordClient.guilds.cache.forEach(async (guild:Guild) => {
    if (guild.id !== env.DISCORD_GUILD_ID) return;
    if (await ensurePermissions(guild, ['ManageGuild' as PermissionResolvable], F, { reason: 'fetch invites' })) {
      // Fetch all Guild Invites
      const firstInvites = await guild.invites.fetch();
      // Set the key as Guild ID, and create a map which has the invite code, and the number of uses
      global.guildInvites
        .set(guild.id, new Collection(firstInvites
          .map((invite:Invite) => [invite.code, invite.uses])));
    }
  });
}

export const ready: ReadyEvent = {
  name: 'clientReady',
  once: true,
  async execute(client) {
    await setTimeout(1000);
    const hostGuild = await discordClient.guilds.fetch(env.DISCORD_GUILD_ID);
    await withRosterQueue(hostGuild.id, () => refreshRoster(hostGuild))
      .catch(() => log.error(F, 'Team roster startup refresh failed. Run /team roster refresh to retry.'));
    await checkGuildPermissions(hostGuild, [
      // 'Administrator' as PermissionResolvable,
    ]).then(async result => {
      if (!result.hasPermission) {
        log.error(F, `I do not have the '${permissionName(result.permission ?? [])}' permission in ${hostGuild.name}!`);
        process.exit(1);
      }
      Promise.all([
        getInvites(client),
        emojiCache(client),
        populateBans(),
        // refreshCache(),

        // Timers
        runTimer(),
      ]).then(async () => {
        const bootDuration = (new Date().getTime() - global.bootTime.getTime()) / 1000;
        log.info(F, `Discord finished booting in ${bootDuration}s!`);
        if (env.NODE_ENV !== 'development') {
          const channelBoot = await discordClient.channels.fetch(env.CHANNEL_BOTERRORS) as TextChannel;
          const botOwner = await discordClient.users.fetch(env.DISCORD_OWNER_ID);
          const newFact = await fact();
          const statData = await botStats();
          const drivePercentPadded = `${statData.driveUsage.toString()}%`.padEnd(3, ' ');
          const memPercentPadded = `${statData.memUsage.toString()}%`.padEnd(3, ' ');
          const cpuPercentPadded = `${statData.cpuUsage.toString()}%`.padEnd(3, ' ');
          const guildStr = `Guilds:   ${statData.guildCount.toString()}`;
          const channelStr = `Channels: ${statData.channelCount.toString()}`;
          const userStr = `Users:    ${statData.userCount.toString()}`;
          const commandStr = `Commands: ${statData.commandCount.toString()}`;
          const pingStr = `Ping:     ${statData.ping.toString()}ms`;
          const botUptimeStr = `Bot Up:   ${ms(statData.uptime)}`;

          const networkStr = `Network:  ${statData.netDown} down, ${statData.netUp} up`;
          const cpuStr = `CPU:      ${cpuPercentPadded} of ${statData.cpuCount.toString()} cores`;
          const memStr = `Memory:   ${memPercentPadded} of ${statData.memTotal.toString()} MB`;
          const driveStr = `Drive:    ${drivePercentPadded} of ${statData.driveTotal.toString()} GB`;
          const dbStr = `Drug DB:  ${statData.tsDbSize.toString()} TS, ${statData.tsPwDbSize.toString()} TS+PW`;
          const hostUptimeStr = `Host Up:  ${ms(statData.hostUptime)}`;

          const columns = [
            [guildStr, dbStr],
            [channelStr, memStr],
            [userStr, driveStr],
            [commandStr, cpuStr],
            [botUptimeStr, networkStr],
            [pingStr, hostUptimeStr],
          ];

          const longest = columns.reduce((long, str) => Math.max(long, str[0].length), 0);
          const message = columns.map(col => `${col[0].padEnd(longest)}  ${col[1]}`).join('\n');

          await channelBoot.send(stripIndents`
        Hey ${botOwner} I just rebooted in ${bootDuration} seconds!
        \`\`\`${message}\`\`\`*${newFact}*
        `);
        }
      });
    });
  },
};

export default ready;
