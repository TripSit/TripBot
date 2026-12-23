/* eslint-disable @stylistic/max-len, sonarjs/no-duplicate-string */
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { MessageFlags } from 'discord.js';
import type { team_document_type } from '@db/tripbot';
import {
  dTeam, PAGE_LENGTH, splitDocument, TEAM_ACCEPT_PREFIX, teamAcceptButton,
} from '../../commands/guild/d.team';
import { TEAM_DOCUMENTS } from '../../../global/utils/teamDocuments';
import { dbMock } from '../../../vitest/utils/mockDb';
import { slashStub } from '../../../vitest/utils/commandStubs';

vi.mock('../../utils/context', () => ({ default: vi.fn(async () => 'ctx') }));
const mediationCommand = vi.hoisted(() => vi.fn(async () => true));
vi.mock('../../utils/mediation', () => ({ mediationCommand }));

const GUILD = 'guild';
const DEC_13 = new Date('2026-12-13T15:00:00Z');
const DEC_20 = new Date('2026-12-20T15:00:00Z');
const unix = (date: Date) => Math.floor(date.getTime() / 1000);
const teamMember = () => ({ roles: { cache: new Map([[env.ROLE_TEAMTRIPSIT, {}]]) } });
const original = structuredClone(TEAM_DOCUMENTS);

// An in-memory team_document_acceptances table with the real unique key, so idempotency and history are exercised.
type Row = {
  id: string; discord_id: string; document_type: team_document_type; document_version: string; accepted_at: Date;
};
type Key = Pick<Row, 'discord_id' | 'document_type' | 'document_version'>;
let rows: Row[] = [];
const find = (key: Key) => rows.find(row => row.discord_id === key.discord_id
  && row.document_type === key.document_type
  && row.document_version === key.document_version) ?? null;
type Where = { where: { discord_id_document_type_document_version: Key } };

function useTable() {
  const table = dbMock.team_document_acceptances;
  table.createMany.mockImplementation((async ({ data, skipDuplicates }: { data: Key[]; skipDuplicates?: boolean }) => {
    let count = 0;
    data.forEach(key => {
      if (find(key)) {
        if (!skipDuplicates) throw new Error('Unique constraint failed');
        return;
      }
      rows.push({ id: `row${rows.length + 1}`, accepted_at: new Date(), ...key });
      count += 1;
    });
    return { count };
  }) as never);
  table.findUnique.mockImplementation((async ({ where }: Where) => find(where.discord_id_document_type_document_version)) as never);
  table.findUniqueOrThrow.mockImplementation((async ({ where }: Where) => {
    const row = find(where.discord_id_document_type_document_version);
    if (!row) throw new Error('No record found');
    return row;
  }) as never);
}

function command(subcommand: string, options: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) {
  return slashStub({
    subcommand, options, member: teamMember(), user: { id: 'u1' }, extra: { guildId: GUILD, ...extra },
  });
}

function button(customId: string, extra: Record<string, unknown> = {}) {
  return {
    customId,
    guildId: GUILD,
    user: { id: 'u1' },
    member: teamMember(),
    reply: vi.fn(),
    deferUpdate: vi.fn(),
    editReply: vi.fn(),
    followUp: vi.fn(),
    ...extra,
  };
}

type Component = { toJSON: () => { components: Array<{ custom_id: string; label: string }> } };
type Reply = { content?: string; embeds?: Array<{ data: { title?: string; description?: string; footer?: { text: string } } }>; components?: Component[] };
const replyOf = (mock: { mock: { calls: unknown[][] } }, call = -1) => {
  const arg = mock.mock.calls.at(call)?.[0];
  return (typeof arg === 'string' ? { content: arg } : arg) as Reply;
};
const buttonOf = (reply: Reply) => reply.components?.[0]?.toJSON().components[0];

/** Runs the subcommand and returns the Accept button id it showed. */
async function openDocument(subcommand: string, user = 'u1'): Promise<string> {
  const stub = command(subcommand, {}, {});
  stub.user.id = user;
  await dTeam.execute(stub as never);
  return buttonOf(replyOf(stub.editReply))?.custom_id as string;
}

async function click(customId: string, extra: Record<string, unknown> = {}) {
  const stub = button(customId, extra);
  await teamAcceptButton(stub as never);
  return stub;
}

beforeEach(() => {
  vi.stubGlobal('env', { ...env, DISCORD_GUILD_ID: GUILD });
  vi.stubEnv('DISCORD_GUILD_ID', GUILD);
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(DEC_13);
  rows = [];
  useTable();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  Object.assign(TEAM_DOCUMENTS.AGREEMENT, original.AGREEMENT);
  Object.assign(TEAM_DOCUMENTS.TERMS, original.TERMS);
});

describe('/team definition', () => {
  it('is a guild command, deployed only to the configured guild', () => {
    // commandDeploy registers the guild folder at the guild route and the global folder at the global route.
    const commands = path.resolve(__dirname, '../../commands');
    expect(existsSync(path.join(commands, 'guild', 'd.team.ts'))).toBe(true);
    expect(readdirSync(path.join(commands, 'global'))).not.toContain('d.team.ts');
    const json = dTeam.data.toJSON();
    expect(json.name).toBe('team');
    expect(json.contexts).toEqual([0]);
    expect(json.integration_types).toEqual([0]);
  });

  it('has agreement and terms subcommands, each with an ephemeral option', () => {
    type Option = { name: string; type: number; required?: boolean; options?: Option[] };
    const options = dTeam.data.toJSON().options as Option[];
    const subcommands = options.filter(option => option.type === 1 && option.name !== 'combo_feedback');
    expect(subcommands.map(sub => sub.name)).toEqual(['agreement', 'terms']);
    subcommands.forEach(sub => expect(sub.options).toEqual([expect.objectContaining({ name: 'ephemeral', required: false })]));
  });

  it('has a mediation group whose answers are always private, so it has no ephemeral option', () => {
    type Option = { name: string; type: number; options?: Option[] };
    const group = (dTeam.data.toJSON().options as Option[]).find(option => option.name === 'mediation');
    expect(group?.type).toBe(2);
    expect(group?.options?.map(sub => sub.name)).toEqual(['start', 'status', 'manage', 'panel']);
    const names = group?.options?.flatMap(sub => (sub.options ?? []).map(option => option.name));
    expect(names).toEqual(['case', 'status', 'mediator', 'participant', 'outcome', 'since']);
    expect(names).not.toContain('ephemeral');
  });

  it('defines both documents with a title, content and a version that fits in a button id', () => {
    expect(TEAM_DOCUMENTS.AGREEMENT.title).toBe('TripSit Team Agreement');
    expect(TEAM_DOCUMENTS.TERMS.title).toBe('TripSit Team Terms of Service');
    Object.values(TEAM_DOCUMENTS).forEach(document => {
      expect(document.version).toMatch(/^[\w.-]+$/);
      expect(document.content.trim().length).toBeGreaterThan(0);
    });
  });
});

describe('/team agreement and /team terms', () => {
  it('shows a member who has not accepted the agreement, its version and an Accept button, privately', async () => {
    const stub = command('agreement');
    expect(await dTeam.execute(stub as never)).toBe(true);
    expect(stub.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
    const reply = replyOf(stub.editReply);
    expect(reply.embeds?.[0].data.title).toBe('TripSit Team Agreement');
    expect(reply.embeds?.[0].data.description).toBe(TEAM_DOCUMENTS.AGREEMENT.content);
    expect(reply.embeds?.[0].data.footer?.text).toBe('Version 1.0');
    expect(buttonOf(reply)).toEqual(expect.objectContaining({ label: 'Accept Agreement', custom_id: 'teamAccept~AGREEMENT~1.0~u1' }));
    expect(stub.followUp).not.toHaveBeenCalled();
  });

  it('shows the terms with their own Accept Terms button', async () => {
    const stub = command('terms');
    await dTeam.execute(stub as never);
    const reply = replyOf(stub.editReply);
    expect(reply.embeds?.[0].data.title).toBe('TripSit Team Terms of Service');
    expect(buttonOf(reply)).toEqual(expect.objectContaining({ label: 'Accept Terms', custom_id: 'teamAccept~TERMS~1.0~u1' }));
  });

  it('replies publicly only when ephemeral is set to False', async () => {
    const stub = command('terms', { ephemeral: false });
    await dTeam.execute(stub as never);
    expect(stub.deferReply).toHaveBeenCalledWith({ flags: undefined });
  });

  it('shows the saved acceptance date instead of the document once accepted', async () => {
    await click(await openDocument('agreement'));
    vi.setSystemTime(DEC_20);
    const stub = command('agreement');
    expect(await dTeam.execute(stub as never)).toBe(true);
    expect(replyOf(stub.editReply)).toEqual({
      content: `✅ You accepted the TripSit Team Agreement (v1.0) on <t:${unix(DEC_13)}:D>.`,
    });
  });

  it('splits a document longer than one embed into ordered parts, with the button after the last part', async () => {
    const paragraph = (letter: string) => `${letter.repeat(2500)}.`;
    TEAM_DOCUMENTS.TERMS.content = ['a', 'b', 'c'].map(paragraph).join('\n\n');
    const stub = command('terms', { ephemeral: false });
    await dTeam.execute(stub as never);

    const first = replyOf(stub.editReply);
    const rest = stub.followUp.mock.calls.map(call => call[0] as Reply & { flags?: number });
    const parts = [first, ...rest];
    expect(parts).toHaveLength(3);
    expect(parts.map(part => part.embeds?.[0].data.description).join('\n\n')).toBe(TEAM_DOCUMENTS.TERMS.content);
    expect(parts.map(part => part.embeds?.[0].data.footer?.text)).toEqual([
      'Version 1.0 · Part 1 of 3', 'Version 1.0 · Part 2 of 3', 'Version 1.0 · Part 3 of 3',
    ]);
    expect(parts[1].embeds?.[0].data.title).toBe('TripSit Team Terms of Service (continued)');
    expect(first.components).toEqual([]);
    expect(rest[0].components).toEqual([]);
    expect(buttonOf(rest[1])?.custom_id).toBe('teamAccept~TERMS~1.0~u1');
    expect(rest.every(part => part.flags === undefined)).toBe(true);
  });

  it('sends the follow-up parts privately when the reply is private', async () => {
    TEAM_DOCUMENTS.AGREEMENT.content = `${'a'.repeat(3000)}\n\n${'b'.repeat(3000)}`;
    const stub = command('agreement');
    await dTeam.execute(stub as never);
    expect(stub.followUp).toHaveBeenCalledWith(expect.objectContaining({ flags: MessageFlags.Ephemeral }));
  });

  it.each([
    ['outside the configured guild', { guildId: 'elsewhere' }],
    ['without a team role', { member: { roles: { cache: new Map() } } }],
    ['without member data', { member: null }],
  ])('refuses someone %s', async (_label, changes) => {
    const stub = command('agreement');
    Object.assign(stub, changes);
    expect(await dTeam.execute(stub as never)).toBe(false);
    expect(replyOf(stub.editReply).content).toBe('Only TripSit team members can use this, in the TripSit server.');
    expect(dbMock.team_document_acceptances.findUnique).not.toHaveBeenCalled();
  });

  it('accepts team roles sent as a plain list of role ids', async () => {
    const stub = command('agreement');
    stub.member = { roles: [env.ROLE_MODERATOR] } as never;
    expect(await dTeam.execute(stub as never)).toBe(true);
  });

  it('hands every /team mediation subcommand to the mediation module', async () => {
    const stub = slashStub({
      group: 'mediation', subcommand: 'status', member: teamMember(), user: { id: 'u1' }, extra: { guildId: GUILD },
    });
    expect(await dTeam.execute(stub as never)).toBe(true);
    expect(mediationCommand).toHaveBeenCalledWith(stub);
    expect(stub.deferReply).not.toHaveBeenCalled();
  });

  it('rejects an unknown subcommand', async () => {
    const stub = command('other');
    expect(await dTeam.execute(stub as never)).toBe(false);
    expect(replyOf(stub.editReply).content).toBe('Unknown /team subcommand.');
  });

  it('says so, without showing a confirmation, when the acceptance cannot be read', async () => {
    dbMock.team_document_acceptances.findUnique.mockRejectedValueOnce(new Error('database down'));
    const stub = command('agreement');
    expect(await dTeam.execute(stub as never)).toBe(false);
    expect(replyOf(stub.editReply).content).toBe('I could not check whether you have accepted this yet. Please try again soon.');
  });
});

describe('/team combo_feedback', () => {
  it.each([['off', false], ['on', true]])('saves %s and confirms it', async (state, enabled) => {
    const stub = command('combo_feedback', { state });
    expect(await dTeam.execute(stub as never)).toBe(true);
    expect(dbMock.discord_guilds.upsert).toHaveBeenCalledWith(expect.objectContaining({
      update: { combo_feedback_enabled: enabled },
    }));
    expect(replyOf(stub.editReply).content).toContain(`now **${state}**`);
  });

  it('only reports the state when none is given', async () => {
    dbMock.discord_guilds.findUnique.mockResolvedValueOnce({ combo_feedback_enabled: false } as never);
    const stub = command('combo_feedback');
    expect(await dTeam.execute(stub as never)).toBe(true);
    expect(replyOf(stub.editReply).content).toContain('is **off**');
    expect(dbMock.discord_guilds.upsert).not.toHaveBeenCalled();
  });

  it('refuses people without a team role', async () => {
    const stub = command('combo_feedback', { state: 'off' });
    stub.member = { roles: { cache: new Map() } } as never;
    expect(await dTeam.execute(stub as never)).toBe(false);
    expect(dbMock.discord_guilds.upsert).not.toHaveBeenCalled();
  });

  it('does not claim success when the change cannot be saved', async () => {
    dbMock.discord_guilds.upsert.mockRejectedValueOnce(new Error('database down'));
    const stub = command('combo_feedback', { state: 'off' });
    expect(await dTeam.execute(stub as never)).toBe(false);
    expect(replyOf(stub.editReply).content).toContain('could not be confirmed');
  });
});

describe('Accept button', () => {
  it('records the acceptance and confirms it in place of the button', async () => {
    const stub = await click(await openDocument('agreement'));
    expect(stub.deferUpdate).toHaveBeenCalled();
    expect(dbMock.team_document_acceptances.createMany).toHaveBeenCalledWith({
      data: [{ discord_id: 'u1', document_type: 'AGREEMENT', document_version: '1.0' }],
      skipDuplicates: true,
    });
    expect(rows).toEqual([expect.objectContaining({
      discord_id: 'u1', document_type: 'AGREEMENT', document_version: '1.0', accepted_at: DEC_13,
    })]);
    expect(stub.editReply).toHaveBeenCalledWith({
      content: `✅ You accepted the TripSit Team Agreement (v1.0) on <t:${unix(DEC_13)}:D>.`,
      components: [],
    });
  });

  it('keeps the agreement and the terms independent', async () => {
    await click(await openDocument('agreement'));
    expect(rows.map(row => row.document_type)).toEqual(['AGREEMENT']);
    const terms = command('terms');
    await dTeam.execute(terms as never);
    expect(buttonOf(replyOf(terms.editReply))?.label).toBe('Accept Terms');

    await click(await openDocument('terms'));
    expect(rows.map(row => row.document_type)).toEqual(['AGREEMENT', 'TERMS']);
  });

  it('stores one record for repeated or concurrent clicks and keeps the first acceptance time', async () => {
    const id = await openDocument('agreement');
    const [first, second] = await Promise.all([click(id), click(id)]);
    vi.setSystemTime(DEC_20);
    const later = await click(id);
    expect(rows).toHaveLength(1);
    expect(rows[0].accepted_at).toEqual(DEC_13);
    [first, second, later].forEach(stub => expect(replyOf(stub.editReply).content).toBe(
      `✅ You accepted the TripSit Team Agreement (v1.0) on <t:${unix(DEC_13)}:D>.`,
    ));
  });

  it('asks for the new version after a version bump and keeps the earlier acceptance', async () => {
    await click(await openDocument('agreement'));
    TEAM_DOCUMENTS.AGREEMENT.version = '1.1';
    vi.setSystemTime(DEC_20);

    const id = await openDocument('agreement');
    expect(id).toBe('teamAccept~AGREEMENT~1.1~u1');
    await click(id);
    expect(rows.map(row => [row.document_version, row.accepted_at])).toEqual([['1.0', DEC_13], ['1.1', DEC_20]]);

    const stub = command('agreement');
    await dTeam.execute(stub as never);
    expect(replyOf(stub.editReply).content).toBe(`✅ You accepted the TripSit Team Agreement (v1.1) on <t:${unix(DEC_20)}:D>.`);
  });

  it('refuses a button from an older version instead of accepting the current one', async () => {
    const oldId = await openDocument('agreement');
    TEAM_DOCUMENTS.AGREEMENT.version = '1.1';
    const stub = await click(oldId);
    expect(rows).toEqual([]);
    expect(dbMock.team_document_acceptances.createMany).not.toHaveBeenCalled();
    expect(stub.editReply).toHaveBeenCalledWith({
      content: '⚠️ This is version 1.0 of the TripSit Team Agreement, which has since been updated to version 1.1. '
        + 'Nothing was recorded. Run `/team agreement` to read and accept the current version.',
      embeds: [],
      components: [],
    });
  });

  it("does not let someone else accept another member's document", async () => {
    const id = await openDocument('agreement', 'u1');
    const stub = await click(id, { user: { id: 'u2' } });
    expect(stub.reply).toHaveBeenCalledWith({
      content: 'This button belongs to someone else. Run `/team agreement` or `/team terms` to get your own.',
      flags: MessageFlags.Ephemeral,
    });
    expect(stub.deferUpdate).not.toHaveBeenCalled();
    expect(rows).toEqual([]);
  });

  it.each([
    ['an unknown document type', `${TEAM_ACCEPT_PREFIX}~POLICY~1.0~u1`, {}, 'This button is no longer valid. Run `/team agreement` or `/team terms` again.'],
    ['a malformed id', TEAM_ACCEPT_PREFIX, {}, 'This button belongs to someone else. Run `/team agreement` or `/team terms` to get your own.'],
    ['someone who left the team', 'teamAccept~TERMS~1.0~u1', { member: { roles: { cache: new Map() } } }, 'Only TripSit team members can use this, in the TripSit server.'],
  ])('refuses %s without recording anything', async (_label, customId, extra, message) => {
    const stub = await click(customId, extra);
    expect(stub.reply).toHaveBeenCalledWith({ content: message, flags: MessageFlags.Ephemeral });
    expect(rows).toEqual([]);
  });

  it('does not confirm when the acceptance cannot be saved, and leaves the button to retry', async () => {
    const error = vi.spyOn(log, 'error').mockImplementation(() => undefined as never);
    dbMock.team_document_acceptances.createMany.mockRejectedValueOnce(new Error('database down'));
    const stub = await click(await openDocument('agreement'));
    expect(stub.editReply).not.toHaveBeenCalled();
    expect(stub.followUp).toHaveBeenCalledWith({
      content: 'Your acceptance could not be saved, so nothing was recorded. Please click the button again soon.',
      flags: MessageFlags.Ephemeral,
    });
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });

  it('does not record anything when Discord no longer accepts the click', async () => {
    const warn = vi.spyOn(log, 'warn').mockImplementation(() => undefined as never);
    const stub = await click('teamAccept~AGREEMENT~1.0~u1', { deferUpdate: vi.fn().mockRejectedValue(new Error('Unknown interaction')) });
    expect(rows).toEqual([]);
    expect(stub.editReply).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe('splitDocument', () => {
  it('keeps text that fits on one page', () => {
    expect(splitDocument('short')).toEqual(['short']);
  });

  it('packs whole paragraphs into each page', () => {
    expect(splitDocument('aa\n\nbb\n\ncc', 6)).toEqual(['aa\n\nbb', 'cc']);
  });

  it('breaks long paragraphs between lines, then words, and cuts only words longer than a page', () => {
    expect(splitDocument('one two\nthree', 9)).toEqual(['one two', 'three']);
    expect(splitDocument('one two three', 9)).toEqual(['one two', 'three']);
    expect(splitDocument('x'.repeat(25), 10)).toEqual(['x'.repeat(10), 'x'.repeat(10), 'x'.repeat(5)]);
  });

  it('never exceeds the page length or drops text', () => {
    const text = Array.from({ length: 40 }, (_, i) => `**Section ${i}**\n${'word '.repeat(60 + i).trim()}`).join('\n\n');
    const pages = splitDocument(text);
    expect(pages.length).toBeGreaterThan(1);
    pages.forEach(page => expect(page.length).toBeLessThanOrEqual(PAGE_LENGTH));
    expect(pages.join('\n\n')).toBe(text);
  });
});
