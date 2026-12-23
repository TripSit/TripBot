import { execFileSync, spawnSync } from 'node:child_process';
import {
  mkdtempSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const script = path.resolve('src/docker/wait-for-ready.sh');
const probe = readFileSync('src/docker/readiness.js', 'utf8');
const uatPipeline = '.drone-uat.yml';

function runProbe(failures: number, mode = 'starting') {
  const dir = mkdtempSync(path.join(tmpdir(), 'tripbot-readiness-test-'));
  try {
    writeFileSync(path.join(dir, 'docker'), [
      '#!/bin/sh',
      'echo "$*" >> "$CHECK_DIR/commands"',
      'count=0',
      '[ ! -f "$CHECK_DIR/count" ] || read -r count < "$CHECK_DIR/count"',
      'count=$((count + 1))',
      'echo "$count" > "$CHECK_DIR/count"',
      '[ "$MODE" != docker-error ] || exit 1',
      'if [ "$count" -gt "$FAILURES" ]; then echo healthy; else echo "$MODE"; fi',
      '',
    ].join('\n'), { mode: 0o755 });
    writeFileSync(path.join(dir, 'sleep'), '#!/bin/sh\necho "$*" >> "$CHECK_DIR/sleeps"\n', { mode: 0o755 });
    const result = spawnSync('sh', [script], {
      env: {
        PATH: `${dir}:${process.env.PATH}`, CHECK_DIR: dir, FAILURES: String(failures), MODE: mode,
      },
      encoding: 'utf8',
      timeout: 5000,
    });
    return {
      result,
      count: Number(readFileSync(path.join(dir, 'count'), 'utf8')),
      commands: readFileSync(path.join(dir, 'commands'), 'utf8'),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

it('reads readiness through container inspection without remote command execution', () => {
  const { result, count, commands } = runProbe(0);
  expect(result.error).toBeUndefined();
  expect(result.status).toBe(0);
  expect(count).toBe(1);
  expect(commands).toContain('inspect --format');
  expect(commands).toContain('.State.Health.Status');
  expect(commands).toContain('.State.Running');
  expect(commands).toContain('.State.Restarting');
  expect(commands).toContain('tripbot');
  expect(commands).not.toMatch(/exec|compose|restart|prune/);
});

it('waits through transient startup failures', () => {
  const { result, count } = runProbe(2);
  expect(result.status).toBe(0);
  expect(count).toBe(3);
  expect(result.stdout).toContain('Waiting for TripBot readiness (2/30)');
});

it.each(['starting', 'unhealthy', 'stopped', 'missing', 'docker-error'])('fails after bounded retries when health is %s', mode => {
  const { result, count } = runProbe(100, mode);
  expect(result.status).toBe(1);
  expect(count).toBe(30);
  expect(result.stderr).toBe('TripBot did not become ready; deployment failed.\n');
});

it('uses valid POSIX shell syntax', () => {
  expect(() => execFileSync('sh', ['-n', script])).not.toThrow();
});

it('asks the UAT server to deploy and notifies failures', () => {
  // Each Drone server reads its own file: drone.tripsit.me .drone.yml, drone.tripsit.io .drone-uat.yml.
  // The server's deployer rebuilds TripBot and waits for the health check, so no job needs Docker access.
  const uat = readFileSync(uatPipeline, 'utf8');
  expect(uat).toContain('http://tripbot-deployer:9000/hooks/deploy-tripbot');
  expect(uat).toContain("grep -qx 'DEPLOY_RESULT=success' deploy.log");
  expect(uat).toContain('when:\n      status: [success, failure]');
  expect(uat).not.toMatch(/DOCKER_HOST|docker compose|image: docker\b/);
  // The signing key and the two Discord webhook values, and none of the bot's own secrets.
  expect(uat.match(/(?<=from_secret: )\w+/g)).toEqual([
    'TRIPBOT_UAT_DEPLOY_HOOK_SECRET', 'WEBHOOK_ID', 'WEBHOOK_TOKEN',
  ]);
});

// `drone sign` appends this block. Checking the HMAC itself needs Drone's repository key, so only Drone can do that.
const droneSignature = /\n---\nkind: signature\nhmac: [0-9a-f]{64}\n\n\.\.\.\n$/;

it('keeps the UAT pipeline signed', () => {
  expect(readFileSync(uatPipeline, 'utf8')).toMatch(droneSignature);
});

// Both Drone servers receive every push, and Drone creates a build for any pipeline whose branch and event match
// before it checks `trigger: instance`. A pipeline for the other server's branch left builds that never ran.
it.each([
  ['.drone.yml', 'main', 'uat'],
  [uatPipeline, 'uat', 'main'],
])('keeps %s to one pipeline that triggers on %s only', (file, branch, otherBranch) => {
  const config = readFileSync(file, 'utf8').replace(droneSignature, '\n');
  expect(config).not.toContain('\n---\n');
  expect(config).toContain(`trigger:\n  branch:\n  - ${branch}\n`);
  expect(config).not.toContain(`  - ${otherBranch}\n`);
});

it('installs the health probe in the runtime image as the application user', () => {
  const dockerfile = readFileSync('src/docker/Dockerfile.tripbot', 'utf8');
  expect(dockerfile).toContain('COPY src/docker/readiness.js ./readiness.js');
  expect(dockerfile).toContain('USER node\nHEALTHCHECK --interval=5s --timeout=5s --start-period=15s --retries=3');
  expect(dockerfile).toContain('CMD ["node", "/workspaces/tripbot/readiness.js"]');
});

it.each([
  ['ready', true, 0], ['unavailable', true, 1], ['rejected', true, 1], ['ready', false, 1],
] as const)('checks the HTTP result %s with credentials %s', (http, credentials, expected) => {
  const fetch = http === 'rejected'
    ? "global.fetch = async () => { throw new Error('connection failed'); };"
    : `global.fetch = async () => ({ ok: ${http === 'ready'} });`;
  const result = spawnSync(process.execPath, ['-e', fetch + probe], {
    env: credentials ? { DISCORD_CLIENT_TOKEN: 'synthetic-test-token' } : {},
    encoding: 'utf8',
    timeout: 5000,
  });
  expect(result.error).toBeUndefined();
  expect(result.status).toBe(expected);
});

it('probes the configured API port', () => {
  const fetch = "global.fetch = async url => ({ ok: url === 'http://127.0.0.1:1447/api/health' });";
  const result = spawnSync(process.execPath, ['-e', fetch + probe], {
    env: { DISCORD_CLIENT_TOKEN: 'synthetic-test-token', API_PORT: '1447' },
    encoding: 'utf8',
    timeout: 5000,
  });
  expect(result.status).toBe(0);
});
