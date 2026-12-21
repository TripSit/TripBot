import { issueTestPass, testPassHolder } from './v2/webchat/webchat.testPass';

const now = 1_800_000_000_000;
const hour = 60 * 60 * 1000;

it('names the team member a pass was issued to, for an hour', () => {
  const pass = issueTestPass('123456789012345678', now);
  expect(testPassHolder(pass, now + hour - 1)).toBe('123456789012345678');
  expect(testPassHolder(pass, now + hour)).toBeNull();
});

it('refuses a pass that was changed', () => {
  const [member, expires, signature] = issueTestPass('123', now).split('.');
  expect(testPassHolder(`456.${expires}.${signature}`, now)).toBeNull();
  expect(testPassHolder(`${member}.${Number(expires) + hour}.${signature}`, now)).toBeNull();
  expect(testPassHolder(`${member}.${expires}.${signature}A`, now)).toBeNull();
  expect(testPassHolder(`${member}.${expires}.${signature}.extra`, now)).toBeNull();
});

it.each([undefined, null, 42, '', 'a.b', '.1.x', `1.${now + hour}.${'x'.repeat(200)}`])('refuses %j', value => {
  expect(testPassHolder(value, now)).toBeNull();
});
