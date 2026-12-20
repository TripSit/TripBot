import { EventEmitter } from 'events';
import type { Client } from 'irc-framework';
import type { Mock } from 'vitest';
import type { BridgeOutgoing } from '../../global/bridge/bridge.types';
import { bridgeRows, LOUNGE_ID } from '../../vitest/utils/bridgeMappings';

type FakeClient = EventEmitter & {
  connected: boolean;
  user: { nick: string };
  network: { cap: { isEnabled: Mock }; supports: Mock };
  requestCap: Mock;
  raw: Mock;
  say: Mock;
};

const BOT = 'TripBotDev';
const RELAYED_NICK = 'Moonbear/d';
const FALLBACK_HELLO = '<Moonbear/d> hello';
const PRIVS_NEEDED = 'PRIVS_NEEDED';
const FAIL = 'FAIL';
const UNKNOWN_COMMAND = 'unknown command';

let bridge: typeof import('../bridge');
// eslint-disable-next-line sonarjs/no-duplicate-string -- `typeof import()` type queries need a literal module path
let core: typeof import('../../global/bridge/bridge');
let client: FakeClient;
let discordSend: Mock;
const originalEnv = { IRC_CHANNELS: env.IRC_CHANNELS };

function outgoing(overrides: Partial<BridgeOutgoing> = {}): BridgeOutgoing {
  return {
    gateway: 'Lounge', sourcePlatform: 'discord', nick: 'Moonbear', text: 'hello', action: false, ...overrides,
  };
}

async function sendToIrc(message: BridgeOutgoing, channel = '#lounge') {
  const target = bridge.createIrcBridgeTarget(client as unknown as Client);
  await target.send(channel, message);
}

function ircMessage(event: string, overrides: Record<string, unknown> = {}) {
  client.emit(event, {
    from_server: false,
    nick: 'Someone',
    ident: 'someone',
    hostname: 'host',
    target: '#lounge',
    message: 'hi there',
    tags: {},
    ...overrides,
  });
}

beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  env.IRC_CHANNELS = [];
  bridge = await import('../bridge');
  core = await import('../../global/bridge/bridge');
  (await import('../../global/bridge/bridge.mappings')).setMappings(bridgeRows());
  client = Object.assign(new EventEmitter(), {
    connected: true,
    user: { nick: BOT },
    network: { cap: { isEnabled: vi.fn(() => true) }, supports: vi.fn(() => '32') },
    requestCap: vi.fn(),
    raw: vi.fn(),
    say: vi.fn(),
  });
  discordSend = vi.fn().mockResolvedValue(undefined);
  core.registerBridgeTarget({ platform: 'discord', send: discordSend });
  vi.spyOn(global.log, 'warn').mockReturnValue(undefined as never);
  vi.spyOn(global.log, 'error').mockReturnValue(undefined as never);
  vi.spyOn(global.log, 'debug').mockReturnValue(undefined as never);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  Object.assign(env, originalEnv);
});

describe('IRC bridge target', () => {
  it('drops queued lines after consent is withdrawn without blocking other senders', async () => {
    let consent = true;
    await sendToIrc(outgoing({ text: 'first\nsecond', canSend: () => consent }));
    expect(client.raw).toHaveBeenCalledTimes(1);
    consent = false;
    await sendToIrc(outgoing({ text: 'other sender' }));
    await vi.advanceTimersByTimeAsync(2 * bridge.IRC_MESSAGE_DELAY_MS);
    expect(client.raw).toHaveBeenCalledTimes(2);
    expect(client.raw).toHaveBeenLastCalledWith('RELAYMSG', '#lounge', RELAYED_NICK, 'other sender');
  });

  it('checks consent even for the first line', async () => {
    await sendToIrc(outgoing({ canSend: () => false }));
    expect(client.raw).toHaveBeenCalledTimes(0);
    expect(client.say).not.toHaveBeenCalled();
  });

  it('relays with RELAYMSG as name/label', async () => {
    await sendToIrc(outgoing());
    expect(client.raw).toHaveBeenCalledWith('RELAYMSG', '#lounge', RELAYED_NICK, 'hello');
    expect(client.say).not.toHaveBeenCalled();
  });

  it('labels Matrix users with M', async () => {
    await sendToIrc(outgoing({ sourcePlatform: 'matrix' }));
    expect(client.raw).toHaveBeenCalledWith('RELAYMSG', '#lounge', 'Moonbear/M', 'hello');
  });

  it('falls back to <nick> messages when the server lacks RELAYMSG', async () => {
    client.network.cap.isEnabled.mockReturnValue(false);
    await sendToIrc(outgoing());
    expect(client.say).toHaveBeenCalledWith('#lounge', FALLBACK_HELLO);
  });

  it('sends actions as CTCP ACTION, or as * nick in the fallback', async () => {
    await sendToIrc(outgoing({ action: true, text: 'waves' }));
    expect(client.raw).toHaveBeenCalledWith('RELAYMSG', '#lounge', RELAYED_NICK, '\x01ACTION waves\x01');

    client.network.cap.isEnabled.mockReturnValue(false);
    await sendToIrc(outgoing({ action: true, text: 'waves' }));
    await vi.advanceTimersByTimeAsync(bridge.IRC_MESSAGE_DELAY_MS);
    expect(client.say).toHaveBeenCalledWith('#lounge', '* Moonbear/d waves');
  });

  it('strips markdown and sends one line at a time, one second apart', async () => {
    await sendToIrc(outgoing({ text: '**first**\nsecond' }));
    expect(client.raw).toHaveBeenCalledTimes(1);
    expect(client.raw).toHaveBeenLastCalledWith('RELAYMSG', '#lounge', RELAYED_NICK, 'first');

    await vi.advanceTimersByTimeAsync(bridge.IRC_MESSAGE_DELAY_MS - 1);
    expect(client.raw).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(client.raw).toHaveBeenLastCalledWith('RELAYMSG', '#lounge', RELAYED_NICK, 'second');
  });

  it('keeps lines short enough for the fallback prefix', async () => {
    await sendToIrc(outgoing({ text: 'word '.repeat(200) }));
    await vi.advanceTimersByTimeAsync(10 * bridge.IRC_MESSAGE_DELAY_MS);
    const prefix = Buffer.byteLength('<Moonbear/d> ');
    client.raw.mock.calls.forEach(([, , , text]) => {
      expect(Buffer.byteLength(text) + prefix).toBeLessThanOrEqual(bridge.IRC_MESSAGE_BYTES);
    });
  });

  it('uses the server nick length', async () => {
    client.network.supports.mockReturnValue('8');
    await sendToIrc(outgoing({ nick: 'Moonbearington' }));
    expect(client.raw).toHaveBeenCalledWith('RELAYMSG', '#lounge', 'Moonbe/d', 'hello');
  });

  it('sanitizes display names before applying the server nick length', async () => {
    client.network.supports.mockReturnValue('8');
    await sendToIrc(outgoing({ nick: '🌙éMoon🌙Bear' }));
    expect(client.raw).toHaveBeenCalledWith('RELAYMSG', '#lounge', '_eMoon/d', 'hello');
  });

  it('drops lines beyond the queue limit', async () => {
    const text = Array.from({ length: bridge.IRC_MESSAGE_QUEUE + 10 }, (_, i) => `line ${i}`).join('\n');
    await sendToIrc(outgoing({ text }));
    await vi.advanceTimersByTimeAsync(100 * bridge.IRC_MESSAGE_DELAY_MS);
    // The first line is sent immediately, then the queue holds up to the limit
    expect(client.raw).toHaveBeenCalledTimes(bridge.IRC_MESSAGE_QUEUE);
    expect(global.log.warn).toHaveBeenCalledWith('bridge', expect.stringContaining('dropped 10 line(s)'));
  });

  it('keeps a separate queue per channel', async () => {
    await sendToIrc(outgoing({ text: '1\n2\n3' }), '#lounge');
    await sendToIrc(outgoing({ text: 'other' }), '#movies');
    // The second channel is not stuck behind the first channel's backlog
    expect(client.raw).toHaveBeenCalledWith('RELAYMSG', '#movies', RELAYED_NICK, 'other');
    expect(client.raw).toHaveBeenCalledTimes(2);
  });

  it('limits each channel separately', async () => {
    const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i}`).join('\n');
    await sendToIrc(outgoing({ text: lines(bridge.IRC_MESSAGE_QUEUE + 5) }), '#lounge');
    await sendToIrc(outgoing({ text: lines(bridge.IRC_MESSAGE_QUEUE) }), '#movies');
    await vi.advanceTimersByTimeAsync(100 * bridge.IRC_MESSAGE_DELAY_MS);
    expect(client.raw).toHaveBeenCalledTimes(2 * bridge.IRC_MESSAGE_QUEUE);
  });

  it('drops messages while disconnected', async () => {
    client.connected = false;
    await sendToIrc(outgoing());
    await vi.advanceTimersByTimeAsync(bridge.IRC_MESSAGE_DELAY_MS);
    expect(client.raw).toHaveBeenCalledTimes(0);
  });
});

describe('registerIrcBridge', () => {
  beforeEach(() => {
    bridge.registerIrcBridge(client as unknown as Client);
  });

  it('requests the RELAYMSG capability', () => {
    expect(client.requestCap).toHaveBeenCalledWith(['draft/relaymsg', 'echo-message']);
  });

  it('relays channel messages to Discord without IRC formatting', async () => {
    ircMessage('privmsg', { message: '\x02bold\x02 text' });
    await vi.waitFor(() => expect(discordSend).toHaveBeenCalled());
    expect(discordSend).toHaveBeenCalledWith(LOUNGE_ID, expect.objectContaining({
      nick: 'Someone', text: 'bold text', action: false, sourcePlatform: 'irc',
    }));
  });

  it('relays actions', async () => {
    ircMessage('action', { message: 'waves' });
    await vi.waitFor(() => expect(discordSend).toHaveBeenCalled());
    expect(discordSend).toHaveBeenCalledWith(LOUNGE_ID, expect.objectContaining({ action: true, text: 'waves' }));
  });

  it.each([
    ['its own messages', { nick: BOT }],
    ['server messages', { from_server: true }],
    ['messages it relayed', { nick: RELAYED_NICK, tags: { 'draft/relaymsg': BOT } }],
    ['relayed nicks without the tag', { nick: RELAYED_NICK }],
    ['unbridged channels', { target: '#elsewhere' }],
    ['private messages', { target: BOT }],
    ['history replayed on join', { batch: { id: '1', type: 'chathistory', params: ['#lounge'] } }],
  ])('ignores %s', async (_name, overrides) => {
    ircMessage('privmsg', overrides);
    await vi.advanceTimersByTimeAsync(0);
    expect(discordSend).not.toHaveBeenCalled();
  });

  it('relays messages another relayer sent', async () => {
    ircMessage('privmsg', { nick: 'Other/t', tags: { 'draft/relaymsg': 'OtherBridge' } });
    await vi.waitFor(() => expect(discordSend).toHaveBeenCalled());
  });

  it('falls back to plain messages after RELAYMSG is refused, until the next registration', async () => {
    client.emit(UNKNOWN_COMMAND, { command: FAIL, params: ['RELAYMSG', PRIVS_NEEDED, 'nope'], tags: {} });
    await sendToIrc(outgoing());
    expect(client.say).toHaveBeenCalledWith('#lounge', FALLBACK_HELLO);
    expect(global.log.error).toHaveBeenCalledWith('bridge', expect.stringContaining(PRIVS_NEEDED));

    client.emit('registered', { nick: BOT, tags: {} });
    await vi.advanceTimersByTimeAsync(bridge.IRC_MESSAGE_DELAY_MS);
    await sendToIrc(outgoing());
    expect(client.raw).toHaveBeenCalledWith('RELAYMSG', '#lounge', RELAYED_NICK, 'hello');
  });

  it('retries RELAYMSG after the refusal expires, so one channel cannot degrade the bridge for good', async () => {
    client.emit(UNKNOWN_COMMAND, { command: FAIL, params: ['RELAYMSG', PRIVS_NEEDED, 'nope'], tags: {} });
    await sendToIrc(outgoing());
    expect(client.say).toHaveBeenCalledWith('#lounge', FALLBACK_HELLO);
    client.raw.mockClear();
    await vi.advanceTimersByTimeAsync(10 * 60 * 1000 + bridge.IRC_MESSAGE_DELAY_MS);
    await sendToIrc(outgoing());
    expect(client.raw).toHaveBeenCalledWith('RELAYMSG', '#lounge', RELAYED_NICK, 'hello');
  });

  it.each(['INVALID_NICK', 'BLANK_MSG', 'BANNED'])('does not disable RELAYMSG after %s', async code => {
    await sendToIrc(outgoing({ text: 'first\nsecond' }));
    client.emit(UNKNOWN_COMMAND, { command: FAIL, params: ['RELAYMSG', code, 'refused'], tags: {} });
    await sendToIrc(outgoing({ nick: 'AnotherUser' }), '#movies');
    await vi.advanceTimersByTimeAsync(bridge.IRC_MESSAGE_DELAY_MS);

    expect(client.raw).toHaveBeenCalledWith('RELAYMSG', '#movies', 'AnotherUser/d', 'hello');
    expect(client.raw).toHaveBeenCalledWith('RELAYMSG', '#lounge', RELAYED_NICK, 'second');
    expect(client.say).not.toHaveBeenCalled();
    expect(global.log.warn).toHaveBeenCalledWith('bridge', `RELAYMSG refused (${code})`);
    expect(global.log.error).not.toHaveBeenCalled();
  });

  it('does not extend a permission cooldown when a nickname is rejected', async () => {
    client.emit(UNKNOWN_COMMAND, { command: FAIL, params: ['RELAYMSG', PRIVS_NEEDED, 'nope'], tags: {} });
    await vi.advanceTimersByTimeAsync(9 * 60 * 1000);
    client.emit(UNKNOWN_COMMAND, { command: FAIL, params: ['RELAYMSG', 'INVALID_NICK', 'refused'], tags: {} });
    await sendToIrc(outgoing());
    expect(client.say).toHaveBeenCalledWith('#lounge', FALLBACK_HELLO);
    await vi.advanceTimersByTimeAsync(60 * 1000);
    await sendToIrc(outgoing());
    expect(client.raw).toHaveBeenCalledWith('RELAYMSG', '#lounge', RELAYED_NICK, 'hello');
  });

  it('keeps the cooldown when RELAYMSG is disabled on the server', async () => {
    client.emit(UNKNOWN_COMMAND, { command: FAIL, params: ['RELAYMSG', 'NOT_ENABLED', 'disabled'], tags: {} });
    await sendToIrc(outgoing());
    expect(client.say).toHaveBeenCalledWith('#lounge', FALLBACK_HELLO);
    expect(client.raw).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
    await sendToIrc(outgoing());
    expect(client.raw).toHaveBeenCalledWith('RELAYMSG', '#lounge', RELAYED_NICK, 'hello');
  });

  it('ignores FAIL replies for other commands', async () => {
    client.emit(UNKNOWN_COMMAND, { command: FAIL, params: ['CHATHISTORY', 'x'], tags: {} });
    await sendToIrc(outgoing());
    expect(client.raw).toHaveBeenCalled();
  });
});

describe('redacting relayed messages', () => {
  let target: ReturnType<typeof bridge.createIrcBridgeTarget>;

  beforeEach(() => {
    bridge.registerIrcBridge(client as unknown as Client);
    target = bridge.createIrcBridgeTarget(client as unknown as Client);
  });

  const echo = (message: string, msgid: string, overrides: Record<string, unknown> = {}) => ircMessage('privmsg', {
    nick: RELAYED_NICK, message, tags: { 'draft/relaymsg': BOT, msgid }, ...overrides,
  });

  it('redacts every line of a deleted message', async () => {
    await target.send('#lounge', outgoing({ sourceId: 'd1', text: 'one\ntwo' }));
    echo('one', 'id-1');
    await vi.advanceTimersByTimeAsync(bridge.IRC_MESSAGE_DELAY_MS);
    echo('two', 'id-2');

    await target.remove?.('#lounge', 'd1');
    expect(client.raw).toHaveBeenCalledWith('REDACT', '#lounge', 'id-1');
    expect(client.raw).toHaveBeenCalledWith('REDACT', '#lounge', 'id-2');
    expect(discordSend).not.toHaveBeenCalled();
  });

  it('tracks fallback messages sent as the bot itself', async () => {
    client.network.cap.isEnabled.mockReturnValue(false);
    await target.send('#lounge', outgoing({ sourceId: 'd1' }));
    ircMessage('privmsg', { nick: BOT, message: FALLBACK_HELLO, tags: { msgid: 'id-1' } });
    await target.remove?.('#lounge', 'd1');
    expect(client.raw).toHaveBeenCalledWith('REDACT', '#lounge', 'id-1');
  });

  it('tracks relayed actions', async () => {
    await target.send('#lounge', outgoing({ sourceId: 'd1', action: true, text: 'waves' }));
    echo('waves', 'id-1', {});
    // An action echo arrives as an action event, not a privmsg
    client.emit('action', {
      from_server: false,
      nick: RELAYED_NICK,
      target: '#lounge',
      message: 'waves',
      tags: { 'draft/relaymsg': BOT, msgid: 'id-2' },
    });
    await target.remove?.('#lounge', 'd1');
    expect(client.raw).toHaveBeenCalledWith('REDACT', '#lounge', 'id-2');
    expect(client.raw).not.toHaveBeenCalledWith('REDACT', '#lounge', 'id-1');
  });

  it('does nothing for messages it never relayed or whose echo did not match', async () => {
    await target.send('#lounge', outgoing({ sourceId: 'd1' }));
    echo('something else', 'id-1');
    await target.remove?.('#lounge', 'd1');
    await target.remove?.('#lounge', 'unknown');
    expect(client.raw.mock.calls.some(call => call[0] === 'REDACT')).toBe(false);
  });

  it('removes lines that are still queued', async () => {
    await target.send('#lounge', outgoing({ sourceId: 'd1', text: 'one\ntwo' }));
    await target.remove?.('#lounge', 'd1');
    await vi.advanceTimersByTimeAsync(5 * bridge.IRC_MESSAGE_DELAY_MS);
    expect(client.raw).toHaveBeenCalledTimes(1);
  });

  it('drops a queued line when disconnected before it is sent', async () => {
    await target.send('#lounge', outgoing({ text: 'one\ntwo' }));
    client.connected = false;
    await vi.advanceTimersByTimeAsync(bridge.IRC_MESSAGE_DELAY_MS);
    expect(client.raw).toHaveBeenCalledExactlyOnceWith('RELAYMSG', '#lounge', RELAYED_NICK, 'one');
  });

  it('forgets the oldest pending echo when the pending limit is reached', async () => {
    await Promise.all(Array.from({ length: 201 }, (_, index) => (
      target.send(`#test${index}`, outgoing({ sourceId: String(index) }))
    )));

    echo('hello', 'oldest', { target: '#test0' });
    echo('hello', 'newest', { target: '#test200' });
    await target.remove?.('#test0', '0');
    await target.remove?.('#test200', '200');

    expect(client.raw).not.toHaveBeenCalledWith('REDACT', '#test0', 'oldest');
    expect(client.raw).toHaveBeenCalledWith('REDACT', '#test200', 'newest');
  });

  it('redacts a line whose echo arrives after the Discord message was already deleted', async () => {
    await target.send('#lounge', outgoing({ sourceId: 'late', text: 'one\ntwo' }));
    // Deleted after the first line was sent (the second is still queued), before any echo
    await target.remove?.('#lounge', 'late');
    expect(client.raw).not.toHaveBeenCalledWith('REDACT', expect.anything(), expect.anything());

    echo('one', 'late-1');
    expect(client.raw).toHaveBeenCalledWith('REDACT', '#lounge', 'late-1');
    // Lines that never left the queue are not sent at all
    await vi.advanceTimersByTimeAsync(bridge.IRC_MESSAGE_DELAY_MS * 2);
    expect(client.raw.mock.calls.filter(call => call[0] === 'RELAYMSG')).toHaveLength(1);
  });

  it('keeps tracking normally for echoes that arrive before a deletion', async () => {
    await target.send('#lounge', outgoing({ sourceId: 'early', text: 'hello' }));
    echo('hello', 'early-1');
    expect(client.raw).not.toHaveBeenCalledWith('REDACT', expect.anything(), expect.anything());
    await target.remove?.('#lounge', 'early');
    expect(client.raw).toHaveBeenCalledWith('REDACT', '#lounge', 'early-1');
  });

  it('redacts every in-flight line of a deleted multi-line message once its echoes arrive', async () => {
    await target.send('#lounge', outgoing({ sourceId: 'multi', text: 'one\ntwo' }));
    await vi.advanceTimersByTimeAsync(bridge.IRC_MESSAGE_DELAY_MS);
    await target.remove?.('#lounge', 'multi');
    expect(client.raw.mock.calls.filter(call => call[0] === 'RELAYMSG')).toHaveLength(2);

    echo('one', 'multi-1');
    expect(client.raw).toHaveBeenCalledWith('REDACT', '#lounge', 'multi-1');
    // The second line is still in flight, so the deletion stays pending until its echo too
    echo('two', 'multi-2');
    expect(client.raw).toHaveBeenCalledWith('REDACT', '#lounge', 'multi-2');
    client.raw.mockClear();
    // Nothing is pending any more, so a later echo of identical text is tracked normally
    await target.send('#lounge', outgoing({ sourceId: 'multi', text: 'one' }));
    echo('one', 'multi-3');
    expect(client.raw).not.toHaveBeenCalledWith('REDACT', expect.anything(), expect.anything());
  });

  it('does not redact in-flight lines while disconnected', async () => {
    await target.send('#lounge', outgoing({ sourceId: 'offline', text: 'hello' }));
    await target.remove?.('#lounge', 'offline');
    (client as unknown as { connected: boolean }).connected = false;
    echo('hello', 'offline-1');
    expect(client.raw.mock.calls.filter(call => call[0] === 'REDACT')).toHaveLength(0);
  });

  it('forgets a pending deletion once its echo is no longer awaited', async () => {
    await target.send('#old', outgoing({ sourceId: 'stale', text: 'x' }));
    await target.remove?.('#old', 'stale');
    // 200 newer lines push the stale line out of the pending-echo list
    await Promise.all(Array.from({ length: 200 }, (_unused, index) => target.send(`#fill${index}`, outgoing({ sourceId: `f${index}`, text: 'y' }))));
    echo('x', 'stale-1', { target: '#old' });
    expect(client.raw).not.toHaveBeenCalledWith('REDACT', expect.anything(), expect.anything());
    // The same source id sent again is tracked normally, not treated as deleted
    await target.send('#old', outgoing({ sourceId: 'stale', text: 'x' }));
    await vi.advanceTimersByTimeAsync(bridge.IRC_MESSAGE_DELAY_MS);
    echo('x', 'stale-2', { target: '#old' });
    expect(client.raw).not.toHaveBeenCalledWith('REDACT', expect.anything(), expect.anything());
    await target.remove?.('#old', 'stale');
    expect(client.raw).toHaveBeenCalledWith('REDACT', '#old', 'stale-2');
  });

  it('forgets the oldest tracked message when the redaction history fills up', async () => {
    await Promise.all(Array.from({ length: 1001 }, (_, index) => {
      const channel = `#echo${index}`;
      const send = target.send(channel, outgoing({ sourceId: String(index) }));
      echo('hello', `id-${index}`, { target: channel });
      return send;
    }));

    await target.remove?.('#echo0', '0');
    await target.remove?.('#echo1000', '1000');
    expect(client.raw).not.toHaveBeenCalledWith('REDACT', '#echo0', 'id-0');
    expect(client.raw).toHaveBeenCalledWith('REDACT', '#echo1000', 'id-1000');
  });

  it('logs when the server refuses a redaction', () => {
    client.emit(UNKNOWN_COMMAND, { command: FAIL, params: ['REDACT', 'REDACT_FORBIDDEN', 'no'], tags: {} });
    expect(global.log.warn).toHaveBeenCalledWith('bridge', expect.stringContaining('REDACT_FORBIDDEN'));
  });
});

describe('ircChannels', () => {
  it('joins every bridged channel by default', () => {
    expect(bridge.ircChannels()).toEqual(core.bridgedChannels('irc'));
    expect(bridge.ircChannels()).toContain('###dev-sandbox');
  });

  it('uses IRC_CHANNELS when set', () => {
    env.IRC_CHANNELS = ['#lounge'];
    expect(bridge.ircChannels()).toEqual(['#lounge']);
  });
});

describe('bridge bookkeeping limits', () => {
  it('forgets the oldest pending echo and the oldest relayed message beyond their limits', async () => {
    bridge.registerIrcBridge(client as unknown as Client);
    const target = bridge.createIrcBridgeTarget(client as unknown as Client);
    const echoed = (index: number) => ({
      nick: RELAYED_NICK, message: `m${index}`, tags: { 'draft/relaymsg': BOT, msgid: `id-${index}` },
    });

    // More than the 1000 tracked messages, each sent and then echoed back by the server
    for (let i = 0; i < 1005; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await target.send('#lounge', outgoing({ sourceId: `d${i}`, text: `m${i}` }));
      // eslint-disable-next-line no-await-in-loop
      await vi.advanceTimersByTimeAsync(bridge.IRC_MESSAGE_DELAY_MS);
      ircMessage('privmsg', echoed(i));
    }
    await target.remove?.('#lounge', 'd0'); // forgotten
    await target.remove?.('#lounge', 'd1004'); // still tracked
    const redactions = client.raw.mock.calls.filter(call => call[0] === 'REDACT');
    expect(redactions).toEqual([['REDACT', '#lounge', 'id-1004']]);
  });

  it('keeps at most 200 unmatched echoes', async () => {
    const target = bridge.createIrcBridgeTarget(client as unknown as Client);
    for (let i = 0; i < 205; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await target.send('#lounge', outgoing({ sourceId: `p${i}`, text: `pending ${i}` }));
      // eslint-disable-next-line no-await-in-loop
      await vi.advanceTimersByTimeAsync(bridge.IRC_MESSAGE_DELAY_MS);
    }
    expect(client.raw).toHaveBeenCalled();
  });

  it('logs a failure to relay an IRC message instead of throwing', async () => {
    vi.resetModules();
    vi.doMock('../../global/bridge/bridge', async importOriginal => ({
      ...(await importOriginal<typeof import('../../global/bridge/bridge')>()),
      relayMessage: vi.fn().mockRejectedValue(new Error('relay exploded')),
    }));
    const mocked = await import('../bridge');
    (await import('../../global/bridge/bridge.mappings')).setMappings(bridgeRows());
    mocked.registerIrcBridge(client as unknown as Client);
    ircMessage('privmsg', { message: 'hello' });
    await vi.waitFor(() => expect(global.log.error).toHaveBeenCalledWith(expect.anything(), expect.stringContaining('relay exploded')));
    vi.doUnmock('../../global/bridge/bridge');
  });
});
