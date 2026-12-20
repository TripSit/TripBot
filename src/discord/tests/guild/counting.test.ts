/* eslint-disable no-restricted-syntax, @stylistic/max-len, sonarjs/no-duplicate-string */
import { TextChannel } from 'discord.js';
import {
  counting, countingReset, countingScores, countingSetup, countMessage, resetCountingMemory,
} from '../../commands/guild/d.counting';
import { slashStub } from '../../../vitest/utils/commandStubs';
import { collectionOf, stubInstance } from '../../../vitest/utils/discordStubs';

const mocks = vi.hoisted(() => ({ missing: vi.fn(), sleep: vi.fn(), user: vi.fn() }));

vi.mock('../../utils/context', () => ({ default: vi.fn(async () => 'ctx') }));
vi.mock('../../utils/checkPermissions', () => ({ missingPermission: mocks.missing }));
vi.mock('../../utils/sleep', () => ({ sleep: mocks.sleep }));
vi.mock('../../../global/utils/dbRecords', () => ({ getOrCreateUser: mocks.user }));

const e = env as unknown as Record<string, string>;

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const row = (over: Row = {}): Row => ({
  current_number: 5,
  current_number_message_id: 'cm',
  current_number_message_date: new Date(),
  current_number_message_author: 'other',
  current_stakeholders: '',
  type: 'NORMAL',
  record_number: 0,
  last_number: null,
  ...over,
});

const channel = () => {
  const reply = {
    react: vi.fn(), delete: vi.fn(), author: { id: 'bot' }, id: 'msg',
  };
  return stubInstance<TextChannel>(TextChannel, {
    id: 'ch1', guild: { id: 'g1' }, send: vi.fn(async () => reply), messages: { fetch: vi.fn(async () => collectionOf({})) },
  });
};

describe('countingSetup', () => {
  beforeEach(() => {
    db.counting.findFirst = vi.fn().mockResolvedValue(null) as never;
    db.counting.upsert = vi.fn() as never;
  });

  it.each(['NORMAL', 'HARDCORE', 'TOKEN'] as const)('creates a %s game', async type => {
    const c = channel();
    expect(await countingSetup(c, type, 0, false, true)).toEqual({ content: 'Counting channel set up!' });
    expect(c.send).toHaveBeenCalledTimes(2);
    expect(db.counting.upsert).toHaveBeenCalledWith(expect.objectContaining({ create: expect.objectContaining({ type }) }));
  });

  it('lists the no-repeat-breaking rule', async () => {
    const c = channel();
    await countingSetup(c, 'NORMAL', 0, false, true);
    const intro = (c.send as ReturnType<typeof vi.fn>).mock.calls[0][0].embeds[0].data.description;
    expect(intro).toContain("You can't count twice in a row, and you can't break the combo twice in a row.");
  });

  it('refuses to overwrite without override, and keeps history with it', async () => {
    db.counting.findFirst = vi.fn().mockResolvedValue(row({
      last_number: 3, last_number_message_id: 'l', last_number_broken_date: new Date(), last_number_message_author: 'a', last_number_broken_by: 'b', current_stakeholders: 'a,b',
    })) as never;
    const c = channel();
    const refused = await countingSetup(c, 'NORMAL', 0, false, true);
    expect(refused.embeds).toHaveLength(1);
    expect(c.send).not.toHaveBeenCalled();
    await countingSetup(c, 'NORMAL', 0, true, false);
    expect(db.counting.upsert).toHaveBeenCalledWith(expect.objectContaining({ create: expect.objectContaining({ current_stakeholders: 'a,b', last_number: 3 }) }));
  });
});

describe('countingScores / countingReset', () => {
  const stubFor = (member: unknown) => slashStub({
    options: { number: 7, type: 'TOKEN', purge: true },
    channel: channel(),
    guild: { members: { fetch: vi.fn(async () => member) } },
    extra: { guildId: 'g1', channelId: 'ch1' },
  });

  it('scores handle missing, minimal and full data', async () => {
    db.counting.findFirst = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce(row()).mockResolvedValueOnce(row({
      last_number: 3,
      last_number_message_id: 'l',
      last_number_message_date: new Date(),
      last_number_message_author: 'a',
      last_number_broken_by: 'b',
      last_number_broken_date: new Date(),
      record_number: 9,
      record_number_message_id: 'r',
      record_number_message_date: new Date(),
      record_number_message_author: 'a',
      record_number_broken_by: 'b',
      record_number_broken_date: new Date(),
    })) as never;
    expect(await countingScores(stubFor('MEMBER') as never)).toEqual({ content: 'This channel is not set up for counting!' });
    const basic = await countingScores(stubFor('MEMBER') as never);
    expect((basic.embeds as Array<{ data: { description: string } }>)[0].data.description).toContain('Current Combo');
    const full = await countingScores(stubFor(null) as never);
    const { description } = (full.embeds as Array<{ data: { description: string } }>)[0].data;
    expect(description).toContain('Last Combo');
    expect(description).toContain('Record Combo');
    expect(description).toContain('unknown');
  });

  it('reset reruns setup', async () => {
    db.counting.findFirst = vi.fn().mockResolvedValueOnce(null).mockResolvedValue(row()) as never;
    db.counting.upsert = vi.fn() as never;
    expect(await countingReset(stubFor('MEMBER') as never)).toEqual({ content: 'This channel is not set up for counting!' });
    const done = await countingReset(stubFor('MEMBER') as never);
    expect((done.embeds as Array<{ data: { title: string } }>)[0].data.title).toBe('Counting channel reset to 7!');
  });
});

describe('counting slash command', () => {
  beforeEach(() => {
    db.counting.findFirst = vi.fn().mockResolvedValue(null) as never;
    db.counting.upsert = vi.fn() as never;
  });

  it('setup and reset need ManageChannels', async () => {
    mocks.missing.mockResolvedValue('ManageChannels');
    for (const subcommand of ['setup', 'reset']) {
      const stub = slashStub({ subcommand, channel: channel() });
      // eslint-disable-next-line no-await-in-loop
      await counting.execute(stub as never);
      expect((stub.editReply.mock.calls[0][0] as { embeds: unknown[] }).embeds).toHaveLength(1);
    }
  });

  it('routes setup, scores, reset and unknown subcommands', async () => {
    mocks.missing.mockResolvedValue(null);
    const setup = slashStub({ subcommand: 'setup', channel: channel(), options: { type: 'TOKEN' } });
    await counting.execute(setup as never);
    expect(setup.editReply).toHaveBeenCalledWith({ content: 'Counting channel set up!' });
    const scores = slashStub({ subcommand: 'scores', channel: channel(), options: { ephemeral: true } });
    await counting.execute(scores as never);
    expect(scores.editReply).toHaveBeenCalledWith({ content: 'This channel is not set up for counting!' });
    const reset = slashStub({ subcommand: 'reset', channel: channel() });
    await counting.execute(reset as never);
    expect(reset.editReply).toHaveBeenCalled();
    const end = slashStub({ subcommand: 'end', channel: channel() });
    await counting.execute(end as never);
    expect(end.editReply).toHaveBeenCalledWith({ content: 'This command has not been setup yet!' });
  });
});

describe('countMessage', () => {
  const message = (content: string, over: Record<string, unknown> = {}) => {
    const chan = channel();
    return {
      guild: { id: e.DISCORD_GUILD_ID.toString(), members: { fetch: vi.fn(async () => ({ timeout: vi.fn() })) } },
      channel: chan,
      cleanContent: content,
      id: 'new',
      author: { id: 'me' },
      member: { displayName: 'Me' },
      reply: vi.fn(),
      react: vi.fn(),
      ...over,
    };
  };
  const data = (over: Row = {}) => { db.counting.findFirst = vi.fn().mockResolvedValue(row(over)) as never; };
  const saved = (): Row => (db.counting.upsert as unknown as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[0].update;

  beforeEach(() => {
    resetCountingMemory();
    db.counting.upsert = vi.fn() as never;
    db.counting.updateMany = vi.fn().mockResolvedValue({ count: 1 }) as never;
    db.personas.upsert = vi.fn() as never;
    mocks.user.mockResolvedValue({ id: 'dbu' });
    mocks.sleep.mockResolvedValue(undefined);
  });

  it('ignores DMs, other guilds, non-counting channels, non-numbers and non-text channels', async () => {
    await countMessage({ ...message('1'), guild: null } as never);
    await countMessage({ ...message('1'), guild: { id: 'other' } } as never);
    db.counting.findFirst = vi.fn().mockResolvedValue(null) as never;
    await countMessage(message('6') as never);
    data();
    await countMessage(message('hello') as never);
    await countMessage(message('6', { channel: { id: 'x' } }) as never);
    expect(db.counting.upsert).not.toHaveBeenCalled();
  });

  it.each(['5 lol', '3pm works', '2 minutes ago', '-4', '6.5', '1e3', '0x10'])('treats "%s" as chat, not a counting attempt', async text => {
    data();
    const chat = message(text);
    await countMessage(chat as never);
    expect(chat.reply).not.toHaveBeenCalled();
    expect(chat.react).not.toHaveBeenCalled();
    expect(db.counting.upsert).not.toHaveBeenCalled();
  });

  it('counts a number with surrounding whitespace', async () => {
    data();
    const padded = message(' 6\n');
    await countMessage(padded as never);
    expect(padded.react).toHaveBeenCalled();
  });

  it('limits the token game to one count per hour even when the earlier number is out of the fetched history', async () => {
    data({ type: 'TOKEN', current_number: 5 });
    const mine = message('6');
    await countMessage(mine as never);
    expect(mine.react).toHaveBeenCalledWith('👍');
    // Someone else moved the game on; the channel history no longer shows my number
    data({ type: 'TOKEN', current_number: 7, current_number_message_author: 'other' });
    const again = message('8');
    await countMessage(again as never);
    expect(again.reply).toHaveBeenCalledWith(expect.stringContaining('once every hour'));
    expect(again.react).not.toHaveBeenCalled();
  });

  it('lets the owner and other games ignore the in-memory hourly limit', async () => {
    data({ type: 'NORMAL', current_number: 5 });
    await countMessage(message('6') as never);
    data({ type: 'NORMAL', current_number: 7, current_number_message_author: 'other' });
    const again = message('8');
    await countMessage(again as never);
    expect(again.react).toHaveBeenCalledWith('👍');
  });

  it('forgets the oldest remembered counts and welcomes beyond the memory limit', async () => {
    for (let i = 0; i < 1002; i += 1) {
      data({ type: 'TOKEN', current_number: 5, current_stakeholders: '' });
      // eslint-disable-next-line no-await-in-loop
      await countMessage(message('6', { author: { id: `user${i}` } }) as never);
    }
    // user0's record was pushed out, so it may count again; the newest is still limited
    data({ type: 'TOKEN', current_number: 5, current_number_message_author: 'other' });
    const old = message('6', { author: { id: 'user0' } });
    await countMessage(old as never);
    expect(old.react).toHaveBeenCalledWith('👍');
    const recent = message('6', { author: { id: 'user1001' } });
    await countMessage(recent as never);
    expect(recent.reply).toHaveBeenCalledWith(expect.stringContaining('once every hour'));
  });

  it('welcomes a newcomer once per channel, remembering only a bounded number of them', async () => {
    for (let i = 0; i < 1002; i += 1) {
      data({ type: 'NORMAL', current_number: 5, current_stakeholders: 'xyz' });
      // eslint-disable-next-line no-await-in-loop
      await countMessage(message('99', { author: { id: `newcomer${i}` } }) as never);
    }
    // The newest newcomer is remembered (no second welcome, so the combo breaks instead)...
    data({ type: 'NORMAL', current_number: 5, current_stakeholders: 'xyz' });
    const recent = message('99', { author: { id: 'newcomer1001' } });
    await countMessage(recent as never);
    const welcomes = (recent.channel.send as ReturnType<typeof vi.fn>).mock.calls.filter(c => String(c[0]?.content).includes("you're breaking the combo"));
    expect(welcomes).toHaveLength(0);
    // ...while the oldest was forgotten and is welcomed again
    data({ type: 'NORMAL', current_number: 5, current_stakeholders: 'xyz' });
    const old = message('99', { author: { id: 'newcomer0' } });
    await countMessage(old as never);
    expect((old.channel.send as ReturnType<typeof vi.fn>).mock.calls.some(c => String(c[0]?.content).includes("you're breaking the combo"))).toBe(true);
  });

  it('waits for a new game and stops self-counting', async () => {
    data({ current_number: -1 });
    const waiting = message('6');
    await countMessage(waiting as never);
    expect(waiting.reply).toHaveBeenCalledWith(expect.stringContaining('wait'));
    data({ current_number_message_author: 'me' });
    const self = message('6');
    await countMessage(self as never);
    expect(self.reply).toHaveBeenCalledWith(expect.stringContaining('yourself'));
  });

  it('limits the token game to one count per hour', async () => {
    data({ type: 'TOKEN' });
    const m = message('6');
    (m.channel.messages.fetch as ReturnType<typeof vi.fn>).mockResolvedValue(collectionOf({ p: { author: { id: 'me' }, cleanContent: '4', createdTimestamp: Date.now() - 1000 } }));
    await countMessage(m as never);
    expect(m.reply).toHaveBeenCalledWith(expect.stringContaining('once every hour'));
  });

  it('looks at a user\'s most recent numeric message when several are in the last hour', async () => {
    data({ type: 'TOKEN' });
    const m = message('6');
    const mine = (ts: number) => ({ author: { id: 'me' }, cleanContent: '4', createdTimestamp: ts });
    (m.channel.messages.fetch as ReturnType<typeof vi.fn>).mockResolvedValue(collectionOf({ old: mine(Date.now() - 20000), newer: mine(Date.now() - 1000), other: { author: { id: 'x' }, cleanContent: '1', createdTimestamp: Date.now() } }));
    await countMessage(m as never);
    expect(m.reply).toHaveBeenCalledWith(expect.stringContaining('once every hour'));
  });

  it('accepts the next number and welcomes new stakeholders', async () => {
    data();
    const first = message('6');
    await countMessage(first as never);
    expect(saved().current_number).toBe(6);
    expect(saved().current_stakeholders).toBe('me');
    expect(first.react).toHaveBeenCalledWith('👍');
    for (const type of ['NORMAL', 'TOKEN', 'HARDCORE']) {
      // Each game type is its own channel in practice, so the in-memory hourly record starts empty
      resetCountingMemory();
      data({ type, current_stakeholders: 'xyz' });
      const m = message('6');
      // eslint-disable-next-line no-await-in-loop
      await countMessage(m as never);
      expect(m.channel.send).toHaveBeenCalledWith(expect.objectContaining({ content: expect.stringContaining('Welcome to the counting game') }));
    }
    data({ current_stakeholders: 'me' });
    const returning = message('6');
    await countMessage(returning as never);
    expect(returning.channel.send).not.toHaveBeenCalled();
  });

  it('pays out the pot at multiples of ten in the token game', async () => {
    data({ type: 'TOKEN', current_number: 9, current_stakeholders: 'a,b' });
    const m = message('10');
    await countMessage(m as never);
    expect(db.personas.upsert).toHaveBeenCalledTimes(3);
    expect((m.channel.send as ReturnType<typeof vi.fn>).mock.calls.some(c => c[0].embeds?.[0]?.data?.title === 'Payday!')).toBe(true);
  });

  // Regression test for TripSit/TripBot#1325: the pot is number * 10 and each share must be a whole number
  it.each([
    [10, 'a,me', 50],
    [10, 'a,b,me', 33],
    [30, 'a,b,c,d,e,me', 50],
    [30, 'a,b,c,d,e,f,me', 42],
    [20, 'me', 200],
  ])('pays whole-token shares of number * 10 at %i for stakeholders %s', async (number, stakeholders, share) => {
    data({ type: 'TOKEN', current_number: number - 1, current_stakeholders: stakeholders });
    const m = message(String(number));
    await countMessage(m as never);
    const calls = vi.mocked(db.personas.upsert).mock.calls.map(c => c[0]);
    const payouts = calls.map(c => (c.update.tokens as { increment: number }).increment);
    expect(payouts).toHaveLength(stakeholders.split(',').length);
    payouts.forEach(p => {
      expect(Number.isInteger(p)).toBe(true);
      expect(p).toBe(share);
    });
    expect(m.react).toHaveBeenCalledWith('👍');
  });

  it('claims the next number with a guarded update on the previous number', async () => {
    data({ current_number: 5 });
    await countMessage(message('6') as never);
    expect(db.counting.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ current_number: 5 }),
      data: expect.objectContaining({ current_number: 6, current_number_message_author: 'me' }),
    }));
  });

  it('treats a number someone else just counted as a wrong number instead of counting it twice', async () => {
    data({ current_number: 5, record_number: 0 });
    db.counting.updateMany = vi.fn().mockResolvedValue({ count: 0 }) as never;
    // The row has already moved on to 6 by the time this duplicate 6 is processed
    db.counting.findFirst = vi.fn()
      .mockResolvedValueOnce(row({ current_number: 5 }))
      .mockResolvedValueOnce(row({ current_number: 6, current_number_message_author: 'other' })) as never;
    const duplicate = message('6');
    await countMessage(duplicate as never);
    expect(duplicate.react).not.toHaveBeenCalled();
    const broken = (duplicate.channel.send as ReturnType<typeof vi.fn>).mock.calls.filter(c => c[0]?.embeds?.[0]?.data?.title === 'Combo Broken!');
    expect(broken).toHaveLength(1);
  });

  it('does nothing when the counting row disappeared while claiming', async () => {
    data({ current_number: 5 });
    db.counting.updateMany = vi.fn().mockResolvedValue({ count: 0 }) as never;
    db.counting.findFirst = vi.fn().mockResolvedValueOnce(row({ current_number: 5 })).mockResolvedValueOnce(null) as never;
    const gone = message('6');
    await countMessage(gone as never);
    expect(gone.react).not.toHaveBeenCalled();
    expect(gone.channel.send).not.toHaveBeenCalled();
  });

  describe('wrong numbers', () => {
    it('still breaks the combo when the current-number message was deleted', async () => {
      data({ current_number: 20, record_number: 5 });
      const wrong = message('99');
      // Looking the old message up by id fails once it was deleted; counting must not depend on it
      (wrong.channel.messages.fetch as ReturnType<typeof vi.fn>).mockImplementation(async (arg: unknown) => {
        if (typeof arg === 'string') throw new Error('Unknown Message');
        return collectionOf({});
      });
      await countMessage(wrong as never);
      const broken = (wrong.channel.send as ReturnType<typeof vi.fn>).mock.calls.filter(c => c[0]?.embeds?.[0]?.data?.title === 'Combo Broken!');
      expect(broken).toHaveLength(1);
    });

    it('first warns an unknown newcomer instead of breaking the combo', async () => {
      for (const type of ['NORMAL', 'TOKEN', 'HARDCORE']) {
        data({ type, current_stakeholders: 'a,b' });
        const m = message('99', { author: { id: `newcomer-${type}` } });
        // eslint-disable-next-line no-await-in-loop
        await countMessage(m as never);
        expect(m.channel.send).toHaveBeenCalledWith(expect.objectContaining({ content: expect.stringContaining("you're breaking the combo") }));
        expect(m.channel.send).toHaveBeenCalledTimes(1);
      }
    });

    it.each([
      ['NORMAL', 'point and laugh'], ['HARDCORE', 'timed out for 24 hours'], ['TOKEN', 'stole'],
    ])('breaks a %s combo, records and restarts', async (type, ending) => {
      data({
        type, current_number: 20, record_number: 5, current_stakeholders: '',
      });
      const m = message('99');
      await countMessage(m as never);
      const embedCalls = (m.channel.send as ReturnType<typeof vi.fn>).mock.calls.filter(c => c[0]?.embeds?.[0]?.data?.title === 'Combo Broken!');
      expect(embedCalls[0][0].embeds[0].data.description).toContain(ending);
      expect(embedCalls[0][0].embeds[0].data.description).toContain('new record of 20');
      expect(mocks.sleep).toHaveBeenCalledWith(10000);
      expect(db.counting.upsert).toHaveBeenCalled();
      if (type === 'TOKEN') expect(db.personas.upsert).toHaveBeenCalled();
    });

    it('refuses to let whoever broke the last combo break this one too', async () => {
      for (const type of ['NORMAL', 'TOKEN', 'HARDCORE']) {
        data({
          type, current_number: 20, record_number: 5, last_number_broken_by: 'me',
        });
        const m = message('99');
        // eslint-disable-next-line no-await-in-loop
        await countMessage(m as never);
        expect(m.reply).toHaveBeenCalledWith({
          content: "You broke the last combo, so you can't break this one too. Let someone else have a turn! The current number is 20.",
          allowedMentions: { parse: [] },
        });
        expect(m.channel.send).not.toHaveBeenCalled();
        expect(m.guild.members.fetch).not.toHaveBeenCalled();
      }
      expect(db.counting.upsert).not.toHaveBeenCalled();
      expect(db.personas.upsert).not.toHaveBeenCalled();
    });

    it('lets the owner break the combo again (for testing)', async () => {
      data({ current_number: 20, last_number_broken_by: e.DISCORD_OWNER_ID.toString() });
      const m = message('99', { author: { id: e.DISCORD_OWNER_ID.toString() } });
      await countMessage(m as never);
      const broken = (m.channel.send as ReturnType<typeof vi.fn>).mock.calls.filter(c => c[0]?.embeds?.[0]?.data?.title === 'Combo Broken!');
      expect(broken).toHaveLength(1);
      expect(saved().last_number_broken_by).toBe(e.DISCORD_OWNER_ID.toString());
    });

    it('does not announce a record when the old one stands', async () => {
      data({ current_number: 3, record_number: 10 });
      const m = message('99');
      await countMessage(m as never);
      const embed = (m.channel.send as ReturnType<typeof vi.fn>).mock.calls.find(c => c[0]?.embeds?.[0]?.data?.title === 'Combo Broken!');
      expect(embed?.[0].embeds[0].data.description).not.toContain('new record');
    });
  });
});
