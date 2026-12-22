/// <reference types="vite/client" />
import { Collection, MessageFlags } from 'discord.js';
import {
  dHelp, HELP_MENU_ID, HELP_PAGES, helpMenu, NOT_IN_HELP, renderHelpPage,
} from '../../commands/global/d.help';
import { clearCommandMentionCache } from '../../utils/commandMentions';
import { lastReply, slashStub } from '../../../vitest/utils/commandStubs';
import { ComponentJson, componentsOf, componentTexts } from '../../../vitest/utils/discordStubs';
import tripsit from '../../../global/commands/g.about';

vi.mock('../../utils/context', () => ({ default: vi.fn(async () => 'ctx') }));

type CommandJson = { name: string; type?: number; options?: Array<{ name: string; type: number }> };

// Every command TripBot registers, as Discord receives it
const registered: CommandJson[] = Object.values(import.meta.glob<Record<string, unknown>>(
  ['../../commands/global/*.ts', '../../commands/guild/*.ts', '!**/_d.*'],
  { eager: true },
)).flatMap(module => Object.values(module)
  .filter((value): value is { data: { toJSON: () => CommandJson } } => (
    typeof value === 'object' && value !== null && 'data' in value
  ))
  .slice(0, 1)
  .map(command => command.data.toJSON()));

const SUBCOMMAND = 1;
const SUBCOMMAND_GROUP = 2;
const plainMention = (command: string) => `/${command}`;
const listedEntries = HELP_PAGES.flatMap(page => (page.groups ?? []).flatMap(group => group.entries));
const listedCommands = listedEntries.flatMap(entry => entry.commands);

function countComponents(component: ComponentJson & { accessory?: ComponentJson }): number {
  return 1
    + (component.components ?? []).reduce((total, child) => total + countComponents(child), 0)
    + (component.accessory ? countComponents(component.accessory) : 0);
}

const selectMenuOf = (payload: { components?: unknown }) => {
  const rows = componentsOf(payload)[0].components ?? [];
  return rows.flatMap(row => row.components ?? [])
    .find(component => component.custom_id === HELP_MENU_ID) as ComponentJson & {
      options: Array<{ value: string; default?: boolean }>;
    };
};

const appCommands = (entries: Array<[string, number]>) => new Collection(entries.map(([name, type], index) => [
  `${index}`, { name, type, id: `${name}-id` },
]));

describe('help catalog', () => {
  it('finds the registered commands', () => {
    expect(registered.length).toBeGreaterThan(50);
    expect(registered.map(command => command.name)).toContain('help');
  });

  it('lists every registered command, or says why it is left out', () => {
    const listedNames = new Set([
      ...listedCommands.map(command => command.split(' ')[0]),
      ...listedEntries.flatMap(entry => entry.menus ?? []),
    ]);
    const missing = registered
      .map(command => command.name)
      .filter(name => !listedNames.has(name) && !(name in NOT_IN_HELP));
    expect(missing).toEqual([]);
  });

  it('only lists commands and subcommands that exist', () => {
    const byName = new Map(registered.map(command => [command.name, command]));
    const unknown = listedCommands.filter(listed => {
      const [name, sub] = listed.split(' ');
      const command = byName.get(name);
      const subs = (command?.options ?? [])
        .filter(option => option.type === SUBCOMMAND || option.type === SUBCOMMAND_GROUP)
        .map(option => option.name);
      // A command with subcommands can only be run through one of them
      return !command || (sub ? !subs.includes(sub) : subs.length > 0);
    });
    const menus = listedEntries.flatMap(entry => entry.menus ?? [])
      .filter(menu => !registered.some(command => command.name === menu && (command.type ?? 1) > 1));
    expect(unknown).toEqual([]);
    expect(menus).toEqual([]);
  });

  it('only leaves out commands that exist', () => {
    const names = registered.map(command => command.name);
    expect(Object.keys(NOT_IN_HELP).filter(name => !names.includes(name))).toEqual([]);
  });

  it('gives every page a unique id', () => {
    expect(new Set(HELP_PAGES.map(page => page.id)).size).toBe(HELP_PAGES.length);
  });

  it.each(HELP_PAGES.map(page => page.id))('page %s fits in one Components V2 message', pageId => {
    const page = renderHelpPage(pageId, plainMention);
    expect(page.flags).toBe(MessageFlags.IsComponentsV2);
    const textLength = componentTexts(page).join('').length;
    expect(textLength).toBeGreaterThan(0);
    expect(textLength).toBeLessThanOrEqual(4000);
    const componentCount = componentsOf(page).reduce((total, component) => total + countComponents(component), 0);
    expect(componentCount).toBeLessThanOrEqual(40);
    const menu = selectMenuOf(page);
    expect(menu.options.filter(option => option.default).map(option => option.value)).toEqual([pageId]);
  });

  it('falls back to the start page for an unknown page', () => {
    expect(componentTexts(renderHelpPage('nope', plainMention))[0]).toContain('Welcome to TripSit');
  });

  it('points people in danger to emergency help first, and keeps the disclaimer and privacy policy', () => {
    const texts = componentTexts(renderHelpPage('Start', plainMention)).join('\n');
    expect(texts.indexOf('Need help right now?')).toBeLessThan(texts.indexOf('About TripSit'));
    expect(texts).toContain('call your local emergency number');
    expect(texts).toContain('/hr crisis');
    expect(texts).toContain(tripsit.webchat);
    expect(texts).toContain(tripsit.disclaimer);
    expect(texts).toContain(tripsit.privacyPolicyUrl);
  });

  it('writes each entry with its commands and right-click menus', () => {
    const texts = componentTexts(renderHelpPage('TripSitOnly', plainMention)).join('\n');
    expect(texts).toContain('- /report **TripBot Report User** **TripBot Report Message** — Report a user');
  });
});

describe('/help', () => {
  beforeEach(() => clearCommandMentionCache());

  it.each([undefined, true, false])('defaults to a private reply (ephemeral=%s)', async ephemeral => {
    const stub = slashStub({ options: { ephemeral } });
    expect(await dHelp.execute(stub as never)).toBe(true);
    expect(stub.deferReply).toHaveBeenCalledWith({
      flags: ephemeral === false ? undefined : MessageFlags.Ephemeral,
    });
    expect(lastReply(stub).flags).toBe(MessageFlags.IsComponentsV2);
  });

  it('turns commands into clickable mentions using the ids Discord registered', async () => {
    const stub = slashStub({
      client: { application: { commands: { fetch: vi.fn(async () => appCommands([['hr', 1], ['ems', 1]])) } } },
      guild: { id: 'g1', commands: { fetch: vi.fn(async () => appCommands([['profile', 1]])) } },
    });
    await dHelp.execute(stub as never);
    const texts = componentTexts(lastReply(stub)).join('\n');
    expect(texts).toContain('</hr crisis:hr-id>');
    expect(texts).toContain('</ems:ems-id>');
    expect(texts).toContain('`/privacy get`');
  });
});

describe('help menu', () => {
  const menuInteraction = (value: string, owner?: string) => ({
    values: [value],
    user: { id: 'u1' },
    client: {},
    guild: null,
    message: { interactionMetadata: owner ? { user: { id: owner } } : null },
    update: vi.fn(),
    reply: vi.fn(),
  });

  it('switches the page in place for the person who ran /help', async () => {
    const interaction = menuInteraction('HarmReduction', 'u1');
    await helpMenu(interaction as never);
    const [page] = interaction.update.mock.calls[0] as [{ components: unknown[] }];
    expect(componentTexts(page)[0]).toContain('Harm Reduction Tools');
    expect(interaction.reply).not.toHaveBeenCalled();
  });

  it('switches the page in place when the message has no command metadata', async () => {
    const interaction = menuInteraction('Fun');
    await helpMenu(interaction as never);
    expect(interaction.update).toHaveBeenCalledTimes(1);
  });

  it('shows someone else\'s public help page privately instead of changing it', async () => {
    const interaction = menuInteraction('Credits', 'someone-else');
    await helpMenu(interaction as never);
    expect(interaction.update).not.toHaveBeenCalled();
    const [page] = interaction.reply.mock.calls[0] as [{ flags: unknown; components: unknown[] }];
    expect(page.flags).toEqual([MessageFlags.Ephemeral, MessageFlags.IsComponentsV2]);
    expect(componentTexts(page)[0]).toContain('Credits');
  });
});
