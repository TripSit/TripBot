import { DiscordAPIError } from 'discord.js';
import handleError from '../../events/error';
import fileErrorIssue from '../../../global/utils/errorIssue';

vi.mock('../../../global/utils/errorIssue', () => ({ default: vi.fn().mockResolvedValue(undefined) }));

const originalEnv = env.NODE_ENV;
const originalClient = global.discordClient;
const unhealthy = () => new Error('Connect Timeout Error (attempted address: discord.com:443, timeout: 10000ms)');

beforeEach(() => {
  env.NODE_ENV = 'production';
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  env.NODE_ENV = originalEnv;
  global.discordClient = originalClient;
  vi.restoreAllMocks();
});

describe('handleError', () => {
  it('files a GitHub issue for the error in production', async () => {
    global.discordClient = { isReady: () => false } as never;
    const err = new Error('unique failure issue');
    await handleError(err, 'ping');
    expect(fileErrorIssue).toHaveBeenCalledWith(err, expect.stringContaining('unique failure issue'), 'ping');
  });

  it('still reports the error when filing the GitHub issue rejects', async () => {
    global.discordClient = { isReady: () => false } as never;
    vi.mocked(fileErrorIssue).mockRejectedValueOnce(new Error('github down'));
    await expect(handleError(new Error('unique failure rejected'), 'ping')).resolves.toBeUndefined();
    expect(fileErrorIssue).toHaveBeenCalled();
  });

  it('does not file an issue outside production', async () => {
    env.NODE_ENV = 'development';
    vi.mocked(fileErrorIssue).mockClear();
    await handleError(new Error('unique failure dev'));
    expect(fileErrorIssue).not.toHaveBeenCalled();
  });

  it('does not throw or fetch anything when Discord is not ready', async () => {
    const fetch = vi.fn();
    global.discordClient = { isReady: () => false, channels: { fetch } } as never;
    await expect(handleError(unhealthy())).resolves.toBeUndefined();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('swallows a failing report and still answers the interaction', async () => {
    global.discordClient = {
      isReady: () => true,
      channels: { fetch: vi.fn().mockRejectedValue(unhealthy()) },
    } as never;
    const interaction = { replied: false, deferred: true, editReply: vi.fn().mockResolvedValue(undefined) };
    await expect(handleError(new Error('unique failure one'), 'ping', interaction as never)).resolves.toBeUndefined();
    expect(interaction.editReply).toHaveBeenCalledTimes(1);
  });

  it('does not throw when answering the interaction fails too', async () => {
    global.discordClient = { isReady: () => false } as never;
    const interaction = { replied: true, deferred: false, editReply: vi.fn().mockRejectedValue(unhealthy()) };
    await expect(handleError(new Error('unique failure two'), 'ping', interaction as never)).resolves.toBeUndefined();
  });

  it('does not throw on an error it cannot serialise', async () => {
    global.discordClient = { isReady: () => false } as never;
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    await expect(handleError(circular)).resolves.toBeUndefined();
  });

  it('suppresses a repeated identical report', async () => {
    const send = vi.fn().mockResolvedValue(undefined);
    global.discordClient = {
      isReady: () => true,
      channels: { fetch: vi.fn().mockResolvedValue({ send }) },
      guilds: { fetch: vi.fn().mockResolvedValue({ roles: { fetch: vi.fn().mockResolvedValue('<@&1>') } }) },
    } as never;
    const err = new DiscordAPIError({ message: 'x', code: 10062 }, 10062, 404, 'get', '/x', {} as never);
    await handleError(err);
    await handleError(err);
    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe('handleError details and process listeners', () => {
  it('includes the cause chain in the reported stack', async () => {
    env.NODE_ENV = 'development';
    const interaction = { replied: false, deferred: true, editReply: vi.fn().mockResolvedValue(undefined) };
    const failure = new Error('outer failure', { cause: new Error('inner cause') });
    await handleError(failure, 'ping', interaction as never);
    const embed = (interaction.editReply.mock.calls[0][0] as { embeds: Array<{ data: { description: string } }> }).embeds[0].data;
    expect(embed.description).toContain('Cause: inner cause');
  });

  const truncationSuffix = '\n... (truncated, see the bot logs)';

  it('truncates oversized stacks in development replies so the embed stays under Discord’s limit', async () => {
    env.NODE_ENV = 'development';
    const interaction = { replied: false, deferred: true, editReply: vi.fn().mockResolvedValue(undefined) };
    const failure = new Error('oversized dev failure');
    const longStack = `Error: oversized dev failure\n${'x'.repeat(5000)}`;
    failure.stack = longStack;
    await handleError(failure, 'ping', interaction as never);
    expect(interaction.editReply).toHaveBeenCalledTimes(1);
    const embed = (interaction.editReply.mock.calls[0][0] as { embeds: Array<{ data: { description: string } }> }).embeds[0].data;
    expect(embed.description.length).toBeLessThanOrEqual(4096);
    expect(embed.description).toBe(`${longStack.slice(0, 3500)}${truncationSuffix}`);
  });

  it('preserves a trailing cause line when truncating an oversized development stack', async () => {
    env.NODE_ENV = 'development';
    const interaction = { replied: false, deferred: true, editReply: vi.fn().mockResolvedValue(undefined) };
    const failure = new Error('outer stack failure', { cause: new Error('root network error') });
    failure.stack = `Error: outer stack failure\n${'x'.repeat(5000)}`;
    await handleError(failure, 'ping', interaction as never);
    expect(interaction.editReply).toHaveBeenCalledTimes(1);
    const embed = (interaction.editReply.mock.calls[0][0] as { embeds: Array<{ data: { description: string } }> }).embeds[0].data;
    expect(embed.description.length).toBeLessThanOrEqual(4096);
    expect(embed.description).toContain(truncationSuffix.trim());
    expect(embed.description.endsWith('\nCause: root network error')).toBe(true);
  });

  it('falls back to head truncation when the trailing cause line itself exceeds the limit', async () => {
    env.NODE_ENV = 'development';
    const interaction = { replied: false, deferred: true, editReply: vi.fn().mockResolvedValue(undefined) };
    const causeText = 'z'.repeat(4000);
    const failure = new Error('outer cause failure', { cause: new Error(causeText) });
    failure.stack = 'Error: outer cause failure';
    const fullStack = `${failure.stack}\nCause: ${causeText}`;
    await handleError(failure, 'ping', interaction as never);
    expect(interaction.editReply).toHaveBeenCalledTimes(1);
    const embed = (interaction.editReply.mock.calls[0][0] as { embeds: Array<{ data: { description: string } }> }).embeds[0].data;
    expect(embed.description.length).toBeLessThanOrEqual(4096);
    expect(embed.description).toBe(`${fullStack.slice(0, 3500)}${truncationSuffix}`);
  });

  it('keeps stacks within the limit untruncated in development replies', async () => {
    env.NODE_ENV = 'development';
    const interaction = { replied: false, deferred: true, editReply: vi.fn().mockResolvedValue(undefined) };
    const failure = new Error('short dev failure');
    failure.stack = 'Error: short dev failure';
    await handleError(failure, 'ping', interaction as never);
    expect(interaction.editReply).toHaveBeenCalledTimes(1);
    const embed = (interaction.editReply.mock.calls[0][0] as { embeds: Array<{ data: { description: string } }> }).embeds[0].data;
    expect(embed.description).toBe('Error: short dev failure');
  });

  it('keeps the fixed message in production even for an oversized stack', async () => {
    global.discordClient = { isReady: () => false } as never;
    const interaction = { replied: false, deferred: true, editReply: vi.fn().mockResolvedValue(undefined) };
    const failure = new Error('oversized prod failure');
    failure.stack = `Error: oversized prod failure\n${'y'.repeat(5000)}`;
    await handleError(failure, 'ping', interaction as never);
    expect(interaction.editReply).toHaveBeenCalledTimes(1);
    const embed = (interaction.editReply.mock.calls[0][0] as { embeds: Array<{ data: { description: string } }> }).embeds[0].data;
    expect(embed.description).toContain('There was an error while executing this command!');
    expect(embed.description).not.toContain('yyyy');
  });

  it('reports non-Error values as JSON, including API errors', async () => {
    env.NODE_ENV = 'development';
    const interaction = { replied: false, deferred: true, editReply: vi.fn().mockResolvedValue(undefined) };
    await handleError({ code: 1 }, 'ping', interaction as never);
    const embed = (interaction.editReply.mock.calls[0][0] as { embeds: Array<{ data: { description: string } }> }).embeds[0].data;
    expect(embed.description).toContain('"code": 1');
    const api = new DiscordAPIError({ code: 50013, message: 'Missing Permissions' } as never, 50013, 403, 'GET', 'url', {} as never);
    await expect(handleError(api, 'ping', interaction as never)).resolves.toBeUndefined();
  });

  it('reports unhandled rejections without overriding Node’s fatal-exception handling', async () => {
    env.NODE_ENV = 'development';
    const before = {
      rejection: process.listeners('unhandledRejection'),
      exception: process.listeners('uncaughtException'),
    };
    vi.resetModules();
    const { error } = await import('../../events/error');
    const added = {
      rejection: process.listeners('unhandledRejection').filter(l => !before.rejection.includes(l)),
      exception: process.listeners('uncaughtException').filter(l => !before.exception.includes(l)),
    };
    try {
      expect(added.rejection).toHaveLength(1);
      expect(added.exception).toHaveLength(0);
      await (added.rejection[0] as (e: Error) => Promise<void>)(new Error('async failure'));
      await error.execute(new Error('client error') as never);
    } finally {
      added.rejection.forEach(l => process.removeListener('unhandledRejection', l as never));
      added.exception.forEach(l => process.removeListener('uncaughtException', l as never));
    }
  });
});
