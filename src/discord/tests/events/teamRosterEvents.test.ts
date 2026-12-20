import { Collection } from 'discord.js';
import { guildMemberAdd } from '../../events/guildMemberAdd';
import { guildMemberRemove } from '../../events/guildMemberRemove';
import * as roster from '../../utils/teamRoster';

vi.mock('../../../global/utils/dbRecords', async importOriginal => ({
  ...(await importOriginal<object>()),
  getOrCreateGuild: vi.fn(async () => ({ channel_mod_log: null })),
}));

const GUILD = '123456789012345678';
const ROLE = '223456789012345678';
const MEMBER = '323456789012345678';

function memberWithRole(role: string) {
  return {
    id: MEMBER,
    guild: { id: GUILD, name: 'Test' },
    roles: { cache: new Collection([[role, { id: role }]]) },
    fetch: async () => { throw Object.assign(new Error('left'), { code: 10007 }); },
  };
}

beforeEach(() => {
  vi.stubGlobal('env', { ...env, DISCORD_GUILD_ID: GUILD });
  vi.stubGlobal('db', { users: { upsert: async () => ({ joined_at: null }) } });
  roster.setRosterRoles(GUILD, [ROLE]);
  vi.spyOn(roster, 'scheduleRoster').mockImplementation(() => undefined);
});

afterEach(() => {
  roster.clearRosterRoles(GUILD);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('schedules a refresh for a joining member with a tracked role', async () => {
  await guildMemberAdd.execute(memberWithRole(ROLE) as never);
  expect(roster.scheduleRoster).toHaveBeenCalledOnce();
});

it('schedules a refresh when a tracked member leaves', async () => {
  await guildMemberRemove.execute(memberWithRole(ROLE) as never);
  expect(roster.scheduleRoster).toHaveBeenCalledOnce();
});

it('refreshes for a partial departure without cached roles', async () => {
  await guildMemberRemove.execute({ ...memberWithRole(ROLE), partial: true, roles: null } as never);
  expect(roster.scheduleRoster).toHaveBeenCalledOnce();
});

it('ignores members without tracked roles', async () => {
  const member = memberWithRole('other');
  await guildMemberAdd.execute(member as never);
  await guildMemberRemove.execute(member as never);
  expect(roster.scheduleRoster).not.toHaveBeenCalled();
});
