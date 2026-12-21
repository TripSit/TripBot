import { ApplicationCommandType, Collection } from 'discord.js';
import { clearCommandMentionCache, commandMentions } from '../../utils/commandMentions';

const commands = (entries: Array<[string, ApplicationCommandType]>) => new Collection(
  entries.map(([name, type]) => [name, { name, type, id: `${name}-id` }]),
);

const client = (fetch = vi.fn(async () => commands([['hr', ApplicationCommandType.ChatInput]]))) => ({
  application: { commands: { fetch } },
});

const guild = (fetch = vi.fn(async () => commands([['profile', ApplicationCommandType.ChatInput]]))) => ({
  id: 'g1', commands: { fetch },
});

beforeEach(() => {
  clearCommandMentionCache();
  vi.spyOn(global.log, 'error').mockReturnValue(undefined as never);
});
afterEach(() => vi.useRealTimers());

describe('commandMentions', () => {
  it('mentions global and guild commands, with or without a subcommand', async () => {
    const mention = await commandMentions(client() as never, guild() as never);
    expect(mention('hr crisis')).toBe('</hr crisis:hr-id>');
    expect(mention('profile')).toBe('</profile:profile-id>');
  });

  it('writes plain text for commands it cannot find', async () => {
    const mention = await commandMentions(client() as never, guild() as never);
    expect(mention('nope sub')).toBe('`/nope sub`');
  });

  it('ignores right-click menu commands that share a name', async () => {
    const fetch = vi.fn(async () => commands([['Save Quote', ApplicationCommandType.Message]]));
    const mention = await commandMentions(client(fetch) as never, null);
    expect(mention('Save Quote')).toBe('`/Save Quote`');
  });

  it('works without an application or a guild', async () => {
    const mention = await commandMentions({ application: null } as never, null);
    expect(mention('hr')).toBe('`/hr`');
  });

  it('fetches once an hour', async () => {
    vi.useFakeTimers();
    const fetch = vi.fn(async () => commands([['hr', ApplicationCommandType.ChatInput]]));
    await commandMentions(client(fetch) as never, null);
    await commandMentions(client(fetch) as never, null);
    expect(fetch).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(60 * 60 * 1000);
    await commandMentions(client(fetch) as never, null);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('logs a failed fetch and falls back to plain text, trying again next time', async () => {
    const fetch = vi.fn()
      .mockRejectedValueOnce(new Error('Missing Access'))
      .mockResolvedValueOnce(commands([['hr', ApplicationCommandType.ChatInput]]));
    const failed = await commandMentions(client(fetch) as never, null);
    expect(failed('hr')).toBe('`/hr`');
    expect(global.log.error).toHaveBeenCalledWith(expect.any(String), expect.stringContaining('Missing Access'));
    const retried = await commandMentions(client(fetch) as never, null);
    expect(retried('hr')).toBe('</hr:hr-id>');
  });
});
