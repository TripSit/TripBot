import { DateTime } from 'luxon';
import {
  help, link, linkByDiscordId, profile, unlink,
} from '../../commands/g.learn';

const mocks = vi.hoisted(() => ({
  tripbot: {
    users: { findUnique: vi.fn(), findFirst: vi.fn(), update: vi.fn() },
  },
  moodle: {
    mdl_user: { findFirst: vi.fn(), findMany: vi.fn(), findUnique: vi.fn() },
    mdl_user_enrolments: { findMany: vi.fn() },
    mdl_auth_oidc_token: { findMany: vi.fn() },
  },
  keycloakUser: vi.fn(),
}));

vi.mock('../../../prisma/tripbot/client', () => ({ default: mocks.tripbot }));
vi.mock('../../../prisma/moodle/client', () => ({ default: mocks.moodle }));
vi.mock('../../utils/keycloak', () => ({ getKeycloakUserByDiscordId: mocks.keycloakUser }));

describe('learn help', () => {
  it('describes TripSit Learn', async () => {
    const info = await help();
    expect(info.title).toBe('TripSitLearn Info');
    expect(info.description).toContain('/learn');
  });
});

describe('learn link', () => {
  it('requires a known user', async () => {
    mocks.tripbot.users.findUnique.mockResolvedValueOnce(null);
    expect(await link('a@b.c', '1')).toMatch(/No user found with that Discord/);
  });

  it('requires a matching moodle email', async () => {
    mocks.tripbot.users.findUnique.mockResolvedValueOnce({ id: 'u' });
    mocks.moodle.mdl_user.findFirst.mockResolvedValueOnce(null);
    expect(await link('a@b.c', '1')).toMatch(/No user found with that email/);
  });

  it('stores the moodle username', async () => {
    mocks.tripbot.users.findUnique.mockResolvedValueOnce({ id: 'u' });
    mocks.moodle.mdl_user.findFirst.mockResolvedValueOnce({ username: 'mu' });
    mocks.tripbot.users.update.mockResolvedValueOnce({});
    expect(await link('a@b.c', '1')).toContain('(mu)');
    expect(mocks.tripbot.users.update).toHaveBeenCalledWith({ where: { id: 'u' }, data: { moodle_id: 'mu' } });
  });
});

describe('learn linkByDiscordId', () => {
  const { mdl_user: moodleUsers, mdl_auth_oidc_token: logins } = mocks.moodle;

  beforeEach(() => {
    moodleUsers.findMany.mockReset().mockResolvedValue([]);
    logins.findMany.mockReset().mockResolvedValue([]);
    mocks.tripbot.users.update.mockReset().mockResolvedValue({});
    mocks.keycloakUser.mockReset().mockResolvedValue({ id: 'kc', email: 'a@b.c', emailVerified: true });
  });

  it('links the account that signed in with the Keycloak ID, without reading its tokens', async () => {
    logins.findMany.mockResolvedValue([{ userid: 5n }]);
    moodleUsers.findMany.mockResolvedValue([{ username: 'mu' }]);
    expect(await linkByDiscordId('1')).toBe('linked');
    expect(logins.findMany).toHaveBeenCalledWith(expect.objectContaining({ select: { userid: true } }));
    expect(moodleUsers.findMany).toHaveBeenCalledTimes(1);
    expect(mocks.tripbot.users.update).toHaveBeenCalledWith({ where: { discord_id: '1' }, data: { moodle_id: 'mu' } });
  });

  it('falls back to the verified email, also when the login table is unreadable', async () => {
    moodleUsers.findMany.mockResolvedValue([{ username: 'mu' }]);
    expect(await linkByDiscordId('1')).toBe('linked');
    logins.findMany.mockRejectedValue(new Error('denied'));
    expect(await linkByDiscordId('1')).toBe('linked');
    expect(moodleUsers.findMany).toHaveBeenLastCalledWith(expect.objectContaining({
      where: {
        email: 'a@b.c', mnethostid: 1, deleted: false, confirmed: true, suspended: false,
      },
    }));
  });

  it('never matches on an unverified email or picks between several accounts', async () => {
    moodleUsers.findMany.mockResolvedValue([{ username: 'mu' }]);
    mocks.keycloakUser.mockResolvedValue({ id: 'kc', email: 'a@b.c', emailVerified: false });
    expect(await linkByDiscordId('1')).toBe('not_found');
    mocks.keycloakUser.mockResolvedValue({ id: 'kc', email: 'a@b.c', emailVerified: true });
    moodleUsers.findMany.mockResolvedValue([{ username: 'a' }, { username: 'b' }]);
    expect(await linkByDiscordId('1')).toBe('not_found');
    mocks.keycloakUser.mockResolvedValue(null);
    expect(await linkByDiscordId('1')).toBe('not_found');
    expect(mocks.tripbot.users.update).not.toHaveBeenCalled();
  });

  it('reports an outage as a failure, not as a missing account', async () => {
    moodleUsers.findMany.mockRejectedValue(new Error('down'));
    expect(await linkByDiscordId('1')).toBe('failed');
    mocks.keycloakUser.mockRejectedValue(new Error('down'));
    expect(await linkByDiscordId('1')).toBe('failed');
  });
});

describe('learn unlink', () => {
  it('reports unknown users', async () => {
    mocks.tripbot.users.findUnique.mockResolvedValueOnce(null);
    expect(await unlink('1')).toMatch(/No user found/);
  });

  it('unlinks by discord id', async () => {
    mocks.tripbot.users.findUnique.mockResolvedValueOnce({ id: 'u' });
    mocks.tripbot.users.update.mockResolvedValueOnce({});
    expect(await unlink('1')).toContain('unlinked');
    expect(mocks.tripbot.users.update).toHaveBeenCalledWith({ where: { id: 'u' }, data: { moodle_id: null } });
  });

  it('unlinks by matrix id', async () => {
    mocks.tripbot.users.findFirst.mockResolvedValueOnce({ id: 'u' });
    mocks.tripbot.users.update.mockResolvedValueOnce({});
    expect(await unlink(undefined, '@m:x')).toContain('unlinked');
  });

  // Regression test for TripSit/TripBot#1336: a failed write must not be reported as an unlink
  it('says the account is still linked when the database update fails', async () => {
    mocks.tripbot.users.findFirst.mockResolvedValueOnce({ id: 'u' });
    mocks.tripbot.users.update.mockRejectedValueOnce(new Error('db'));
    const reply = await unlink(undefined, '@m:x');
    expect(reply).toContain('still linked');
    expect(reply).not.toContain('You have unlinked');
  });
});

describe('learn profile', () => {
  it('is empty for unlinked users', async () => {
    mocks.tripbot.users.findUnique.mockResolvedValueOnce({ id: 'u', moodle_id: null });
    expect(await profile('1')).toEqual({});
    mocks.tripbot.users.findFirst.mockResolvedValueOnce(null);
    expect(await profile(undefined, '@m:x')).toEqual({});
  });

  it('marks moodle as unreachable when the lookup fails', async () => {
    mocks.tripbot.users.findUnique.mockResolvedValueOnce({ id: 'u', moodle_id: 'mu' });
    mocks.moodle.mdl_user.findUnique.mockRejectedValueOnce(new Error('down'));
    expect(await profile('1')).toEqual({});
    expect(global.moodleConnection.status).toBe(false);
  });

  it('marks moodle as unreachable when the enrolment lookup fails', async () => {
    mocks.tripbot.users.findUnique.mockResolvedValueOnce({ id: 'u', moodle_id: 'mu' });
    mocks.moodle.mdl_user.findUnique.mockResolvedValueOnce({ id: 5, firstname: 'A', lastname: 'B' });
    mocks.moodle.mdl_user_enrolments.findMany.mockRejectedValueOnce(new Error('down'));
    global.moodleConnection = { status: true, date: DateTime.now() };
    expect(await profile('1')).toEqual({});
    expect(global.moodleConnection.status).toBe(false);
  });

  // Regression test for TripSit/TripBot#1337: no unrestricted read of the whole Moodle user table
  it('looks up only the linked account and selects only the profile fields', async () => {
    mocks.tripbot.users.findUnique.mockResolvedValueOnce({ id: 'u', moodle_id: 'mu' });
    mocks.moodle.mdl_user.findUnique.mockResolvedValueOnce({ id: 5, firstname: 'A', lastname: 'B' });
    mocks.moodle.mdl_user_enrolments.findMany.mockResolvedValueOnce([]);
    await profile('1');
    expect(mocks.moodle.mdl_user.findMany).not.toHaveBeenCalled();
    expect(mocks.moodle.mdl_user.findUnique).toHaveBeenCalledWith(expect.objectContaining({
      where: { mnethostid_username: { username: 'mu', mnethostid: 1 } },
      select: {
        id: true, firstname: true, lastname: true, institution: true, department: true,
      },
    }));
  });

  it('is empty when the moodle account is gone', async () => {
    mocks.tripbot.users.findUnique.mockResolvedValueOnce({ id: 'u', moodle_id: 'mu' });
    mocks.moodle.mdl_user.findUnique.mockResolvedValueOnce(null);
    expect(await profile('1')).toEqual({});
  });

  it('splits completed and incomplete courses', async () => {
    mocks.tripbot.users.findUnique.mockResolvedValueOnce({ id: 'u', moodle_id: 'mu' });
    mocks.moodle.mdl_user.findUnique.mockResolvedValueOnce({
      id: 5, firstname: 'A', lastname: 'B', institution: 'Inst', department: null,
    });
    const course = (fullname: string, completions: object[]) => ({ enrol: { course: { fullname, completions } } });
    mocks.moodle.mdl_user_enrolments.findMany.mockResolvedValueOnce([
      course('Done', [{ timecompleted: 1 }]),
      course('Started', [{ timecompleted: null }]),
      course('New', []),
    ]);
    expect(await profile('1')).toEqual({
      fullName: 'A B',
      institution: 'Inst',
      department: null,
      completedCourses: ['Done'],
      incompleteCourses: ['Started', 'New'],
    });
  });

  it('handles users with no enrolments', async () => {
    mocks.tripbot.users.findUnique.mockResolvedValueOnce({ id: 'u', moodle_id: 'mu' });
    mocks.moodle.mdl_user.findUnique.mockResolvedValueOnce({ id: 5, firstname: 'A', lastname: 'B' });
    mocks.moodle.mdl_user_enrolments.findMany.mockResolvedValueOnce([]);
    expect(await profile('1')).toMatchObject({ completedCourses: [], incompleteCourses: [] });
  });
});
