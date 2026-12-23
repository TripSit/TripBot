/* eslint-disable @typescript-eslint/no-explicit-any */
import {
  ChannelType, PermissionFlagsBits, PermissionsBitField, RESTJSONErrorCodes,
} from 'discord.js';
import { vi } from 'vitest';
import { createFakeMediationDb } from './fakeMediationDb';
import { mediationCommand, mediationInteraction } from '../../discord/utils/mediation';

/*
 * A small in-memory Discord for the team mediation tests: a guild whose channels keep their permission overwrites and
 * messages, members who are or are not on the team, and interactions that record every reply. Combined with the fake
 * mediation tables, tests drive the real handlers through whole cases by custom id, as Discord would.
 */

export const GUILD_ID = '900000000000000001';
export const USERS = {
  reporter: '100000000000000001',
  blake: '100000000000000002',
  casey: '100000000000000003',
  primary: '100000000000000011',
  second: '100000000000000012',
  third: '100000000000000013',
  outsider: '100000000000000021',
  stranger: '100000000000000031',
  bot: '100000000000000099',
} as const;

let counter = 0;
const nextId = (): string => {
  counter += 1;
  return String(800000000000000000n + BigInt(counter));
};

export const discordError = (code: number, name = 'DiscordAPIError'): Error => Object.assign(new Error(name), {
  name,
  code,
});

const toCache = (list: any[] = []) => new Map(list.map(entry => [entry.id, {
  allow: { bitfield: PermissionsBitField.resolve(entry.allow ?? []) },
  deny: { bitfield: PermissionsBitField.resolve(entry.deny ?? []) },
}]));

export type FakeMessage = Record<string, any>;
export type FakeChannel = Record<string, any> & { sent: FakeMessage[] };
export type FakeGuild = Record<string, any>;

function fakeMessage(guild: FakeGuild, channelId: string, options: any): FakeMessage {
  const message: FakeMessage = {
    ...options, id: nextId(), channelId, pinned: false, flags: { has: () => false },
  };
  message.pin = vi.fn(async () => {
    if (guild.failPin) throw guild.failPin;
    message.pinned = true;
    return message;
  });
  message.edit = vi.fn(async (next: any) => Object.assign(message, next));
  return message;
}

export function fakeChannel(guild: FakeGuild, id: string, name: string, overwrites: any[] = []): FakeChannel {
  const channel: FakeChannel = {
    id, name, type: ChannelType.GuildText, sent: [] as FakeMessage[], failSend: null as Error | null,
  };
  channel.permissionOverwrites = {
    cache: toCache(overwrites),
    set: vi.fn(async (list: any[]) => {
      channel.permissionOverwrites.cache = toCache(list);
      return channel;
    }),
  };
  channel.send = vi.fn(async (options: any) => {
    if (channel.failSend) throw channel.failSend;
    const message = fakeMessage(guild, id, options);
    channel.sent.push(message);
    return message;
  });
  const find = (messageId: string) => {
    const message = channel.sent.find((entry: FakeMessage) => entry.id === messageId);
    if (!message) throw discordError(RESTJSONErrorCodes.UnknownMessage);
    return message;
  };
  channel.messages = {
    edit: vi.fn(async (messageId: string, options: any) => Object.assign(find(messageId), options)),
    delete: vi.fn(async (messageId: string) => {
      channel.sent.splice(channel.sent.indexOf(find(messageId)), 1);
    }),
  };
  channel.delete = vi.fn(async () => {
    guild.channelMap.delete(id);
    return channel;
  });
  channel.isSendable = () => true;
  return channel;
}

export function fakeGuild(id = GUILD_ID): FakeGuild {
  const guild: FakeGuild = {
    id,
    channelMap: new Map<string, FakeChannel>(),
    memberMap: new Map<string, any>(),
    failChannelFetch: null as Error | null,
    failCreate: null as Error | null,
    failMemberFetch: null as Error | null,
    failPin: null as Error | null,
    roles: { everyone: { id } },
    client: { user: { id: USERS.bot } },
  };
  guild.members = {
    fetch: vi.fn(async (userId: string) => {
      if (guild.failMemberFetch) throw guild.failMemberFetch;
      const member = guild.memberMap.get(userId);
      if (!member) throw discordError(RESTJSONErrorCodes.UnknownMember);
      return member;
    }),
  };
  guild.channels = {
    fetch: vi.fn(async (channelId: string) => {
      if (guild.failChannelFetch) throw guild.failChannelFetch;
      const channel = guild.channelMap.get(channelId);
      if (!channel) throw discordError(RESTJSONErrorCodes.UnknownChannel);
      return channel;
    }),
    create: vi.fn(async (options: any) => {
      if (guild.failCreate) throw guild.failCreate;
      const channel = fakeChannel(guild, nextId(), options.name, options.permissionOverwrites);
      Object.assign(channel, { parentId: options.parent, topic: options.topic });
      guild.channelMap.set(channel.id, channel);
      return channel;
    }),
  };
  guild.addMember = (userId: string, team = true, bot = false) => {
    const member = {
      id: userId,
      user: { id: userId, bot },
      displayName: `Member ${userId.slice(-2)}`,
      roles: { cache: new Map(team ? [[env.ROLE_TEAMTRIPSIT, {}]] : []) },
    };
    guild.memberMap.set(userId, member);
    return member;
  };
  guild.addChannel = (name: string) => {
    const channel = fakeChannel(guild, nextId(), name);
    guild.channelMap.set(channel.id, channel);
    return channel;
  };
  return guild;
}

/** What a channel grants a member: from their own overwrite, which is the only way mediation grants access. */
export function access(channel: FakeChannel | undefined, userId: string): 'write' | 'read' | 'none' {
  const entry = channel?.permissionOverwrites.cache.get(userId);
  const allow = new PermissionsBitField(entry?.allow.bitfield ?? 0n);
  if (!allow.has(PermissionFlagsBits.ViewChannel)) return 'none';
  return allow.has(PermissionFlagsBits.SendMessages) ? 'write' : 'read';
}

/** The visible text of a message, view or reply: content, embed titles, descriptions, fields and footers. */
export function textOf(payload: any): string {
  if (!payload) return '';
  if (typeof payload === 'string') return payload;
  const parts: string[] = [payload.content ?? ''];
  (payload.embeds ?? []).forEach((embed: any) => {
    const data = embed.data ?? embed;
    parts.push(
      data.title ?? '',
      data.description ?? '',
      ...(data.fields ?? []).map((field: any) => `${field.name}: ${field.value}`),
      data.footer?.text ?? '',
    );
  });
  return parts.filter(Boolean).join('\n');
}

/** The custom ids of every component on a message or view. */
export function idsOf(payload: any): string[] {
  return (payload?.components ?? [])
    .flatMap((row: any) => (row.components ?? []).map((component: any) => component.data?.custom_id))
    .filter(Boolean);
}

/** The custom id and prefilled values of a form, by field custom id. */
export function modalOf(interaction: any): { id: string; values: Record<string, string>; fields: string[] } {
  const json = interaction.showModal.mock.calls[0]?.[0]?.toJSON();
  if (!json) return { id: '', values: {}, fields: [] };
  const values: Record<string, string> = {};
  const fields: string[] = [];
  const walk = (node: any) => {
    if (!node || typeof node !== 'object') return;
    if (typeof node.custom_id === 'string' && node !== json) {
      fields.push(node.custom_id);
      if (typeof node.value === 'string') values[node.custom_id] = node.value;
    }
    Object.values(node).forEach(walk);
  };
  walk(json);
  return { id: json.custom_id, values, fields };
}

type InteractionOptions = { guild?: FakeGuild | null; member?: any; message?: FakeMessage };

function baseInteraction(h: { guild: FakeGuild }, userId: string, customId: string, options: InteractionOptions) {
  const guild = options.guild === undefined ? h.guild : options.guild;
  const interaction: any = {
    customId,
    guild,
    user: { id: userId },
    member: options.member === undefined ? guild?.memberMap.get(userId) ?? null : options.member,
    message: options.message ?? null,
    deferred: false,
    replied: false,
    isModalSubmit: () => false,
    isMessageComponent: () => true,
    isUserSelectMenu: () => false,
    isStringSelectMenu: () => false,
    isAnySelectMenu: () => false,
  };
  interaction.deferReply = vi.fn(async () => {
    interaction.deferred = true;
  });
  interaction.deferUpdate = vi.fn(async () => {
    interaction.deferred = true;
  });
  interaction.editReply = vi.fn(async () => undefined);
  interaction.followUp = vi.fn(async () => undefined);
  interaction.reply = vi.fn(async () => {
    interaction.replied = true;
  });
  interaction.showModal = vi.fn(async () => undefined);
  return interaction;
}

/** Every reply an interaction sent, in order: the deferred answer, follow-ups and direct replies. */
export function repliesOf(interaction: any): any[] {
  return [
    ...interaction.editReply.mock.calls,
    ...interaction.followUp.mock.calls,
    ...interaction.reply.mock.calls,
  ].map(([payload]) => payload);
}

export const answerOf = (interaction: any): string => repliesOf(interaction).map(textOf).join('\n');

export type UploadedFile = { name: string; url: string; contentType: string | null; size: number };

export function createHarness() {
  const store = createFakeMediationDb();
  const guild = fakeGuild();
  const h = { guild };
  const team = [USERS.reporter, USERS.blake, USERS.casey, USERS.primary, USERS.second, USERS.third, USERS.outsider];
  team.forEach(id => guild.addMember(id));
  guild.addMember(USERS.stranger, false);
  const alerts = guild.addChannel('mediators');
  const leadership = guild.addChannel('leadership');

  const saved = {
    DISCORD_GUILD_ID: env.DISCORD_GUILD_ID,
    MEDIATION_PRIMARY_MEDIATOR_ID: env.MEDIATION_PRIMARY_MEDIATOR_ID,
    MEDIATION_MEDIATOR_IDS: env.MEDIATION_MEDIATOR_IDS,
    CATEGORY_MEDIATION: env.CATEGORY_MEDIATION,
    CHANNEL_MEDIATION: env.CHANNEL_MEDIATION,
    CHANNEL_MEDIATION_LEADERSHIP: env.CHANNEL_MEDIATION_LEADERSHIP,
    MEDIATION_RETENTION_DAYS: env.MEDIATION_RETENTION_DAYS,
  };
  Object.assign(env, {
    DISCORD_GUILD_ID: GUILD_ID,
    MEDIATION_PRIMARY_MEDIATOR_ID: USERS.primary,
    MEDIATION_MEDIATOR_IDS: [USERS.second, USERS.third],
    CATEGORY_MEDIATION: 'category',
    CHANNEL_MEDIATION: alerts.id,
    CHANNEL_MEDIATION_LEADERSHIP: leadership.id,
    MEDIATION_RETENTION_DAYS: 365,
  });
  const client = {
    guilds: {
      fetch: vi.fn(async (id: string) => {
        if (id !== guild.id) throw discordError(RESTJSONErrorCodes.UnknownGuild);
        return guild;
      }),
    },
  };
  (global as any).discordClient = client;

  const run = async (interaction: any) => {
    await mediationInteraction(interaction);
    return interaction;
  };

  const caseRow = (index = 0) => store.tables.mediation_cases[index];
  const caseId = (index = 0): string => caseRow(index)?.id;
  const participant = (userId: string, index = 0) => store.tables.mediation_participants
    .find(row => row.discord_id === userId && row.case_id === caseId(index));

  return {
    store,
    guild,
    alerts,
    leadership,
    client,
    caseRow,
    caseId,
    participant,
    /** A participant's private channel. */
    channelOf: (userId: string, index = 0): FakeChannel | undefined => guild.channelMap
      .get(participant(userId, index)?.channel_id),
    /** The case's shared channel. */
    shared: (index = 0): FakeChannel | undefined => guild.channelMap.get(caseRow(index)?.channel_id),
    restore: () => Object.assign(env, saved),
    button: (userId: string, customId: string, options: InteractionOptions = {}) => run(
      baseInteraction(h, userId, customId, options),
    ),
    select: (userId: string, customId: string, values: string[], options: InteractionOptions = {}) => {
      const interaction = baseInteraction(h, userId, customId, options);
      Object.assign(interaction, {
        values, isStringSelectMenu: () => true, isAnySelectMenu: () => true,
      });
      return run(interaction);
    },
    pickUsers: (userId: string, customId: string, values: string[], options: InteractionOptions = {}) => {
      const interaction = baseInteraction(h, userId, customId, options);
      Object.assign(interaction, {
        values, isUserSelectMenu: () => true, isAnySelectMenu: () => true,
      });
      return run(interaction);
    },
    modal: (
      userId: string,
      customId: string,
      text: Record<string, string> = {},
      selects: Record<string, string[]> = {},
      files: UploadedFile[] | null = null,
      options: InteractionOptions = {},
    ) => {
      const interaction = baseInteraction(h, userId, customId, options);
      const read = <T>(table: Record<string, T>, id: string): T => {
        if (!Object.hasOwn(table, id)) throw new Error(`No field ${id}`);
        return table[id];
      };
      Object.assign(interaction, {
        isModalSubmit: () => true,
        isMessageComponent: () => false,
        fields: {
          getTextInputValue: (id: string) => read(text, id),
          getStringSelectValues: (id: string) => read(selects, id),
          getUploadedFiles: () => (files ? new Map(files.map(file => [file.name, file])) : null),
        },
      });
      return run(interaction);
    },
    command: async (userId: string, subcommand: string, values: Record<string, unknown> = {}, extra: any = {}) => {
      const interaction = baseInteraction(h, userId, '', {
        guild: extra.guild === undefined ? guild : extra.guild,
        member: extra.member,
      });
      const option = (name: string) => (values[name] === undefined ? null : values[name]);
      Object.assign(interaction, {
        channel: extra.channel ?? null,
        options: {
          getSubcommand: () => subcommand,
          getInteger: option,
          getString: option,
          getUser: option,
        },
      });
      const result = await mediationCommand(interaction);
      return Object.assign(interaction, { result });
    },
  };
}

export type Harness = ReturnType<typeof createHarness>;

export const cdnFile = (name = 'shot.png', contentType: string | null = 'image/png', size = 1024): UploadedFile => ({
  name, contentType, size, url: `https://cdn.discordapp.com/attachments/1/2/${name}`,
});

/** A date this many days from now, as YYYY-MM-DD. */
export const daysFromNow = (days: number): string => new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);
