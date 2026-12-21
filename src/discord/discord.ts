import {
  GatewayIntentBits,
} from 'discord-api-types/v10';
import {
  Client,
  Partials,
} from 'discord.js';
import { registerCommands } from './commands';
import { registerEvents } from './events';
import { registerTentStatusSync } from './utils/tents';
import { registerBridgeSync } from './utils/bridgeSync';
import { registerGuestChatEvents } from '../api/v2/webchat/webchat.service';
import { registerDiscordBridge } from './utils/chatBridge';
import { isQueuedTicketRename } from './utils/ticketIcons';
import { REST_TIMEOUT_MS, createDiscordAgent, installRestRetry } from './utils/restNetwork';

const F = f(__filename);

export default async function discordConnect(): Promise<void> {
  const discordClient = new Client({
    intents: [
      GatewayIntentBits.MessageContent,
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMembers,
      GatewayIntentBits.GuildModeration,
      GatewayIntentBits.GuildExpressions,
      // GatewayIntentBits.GuildIntegrations,
      // GatewayIntentBits.GuildWebhooks,
      GatewayIntentBits.GuildInvites,
      GatewayIntentBits.GuildVoiceStates,
      // GatewayIntentBits.GuildPresences,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.GuildMessageReactions,
      // GatewayIntentBits.GuildMessageTyping,
      GatewayIntentBits.DirectMessages,
      // GatewayIntentBits.DirectMessageReactions,
      // GatewayIntentBits.DirectMessageTyping,
      // GatewayIntentBits.GuildScheduledEvents,
    ],
    partials: [
      Partials.User,
      Partials.Channel,
      Partials.GuildMember,
      Partials.Message,
      Partials.Reaction,
      // Partials.GuildScheduledEvent,
    ],
    allowedMentions: {
      parse: ['users', 'roles'],
      repliedUser: true,
    },
    rest: {
      agent: createDiscordAgent(),
      timeout: REST_TIMEOUT_MS,
      rejectOnRateLimit: rateLimitData => {
        if (rateLimitData.sublimitTimeout <= 0) {
          return false;
        }

        const { method, route, majorParameter } = rateLimitData;
        const seconds = Math.ceil(rateLimitData.sublimitTimeout / 1000);
        const reject = isQueuedTicketRename(majorParameter);
        const outcome = reject ? 'retrying' : 'held';
        log.info(F, `${method.toUpperCase()} ${route} (${majorParameter}) hit a sublimit, ${outcome} in ${seconds}s`);
        return reject;
      },
    },
  });

  installRestRetry(discordClient.rest);

  global.discordClient = discordClient;

  registerTentStatusSync(discordClient);
  registerDiscordBridge();
  registerGuestChatEvents(discordClient);
  registerBridgeSync(discordClient);

  Promise.all([registerCommands(discordClient), registerEvents(discordClient)])
    .then(() => discordClient.login(env.DISCORD_CLIENT_TOKEN))
    .then(() => log.info(F, `${discordClient.user?.username} logged in!`));
}
