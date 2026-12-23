'use strict';

// Loads and exercises the native modules from inside the built image, because a binary built for another libc or
// architecture installs fine and only fails when it is first required (this is how a musl/glibc mix-up crash-looped UAT).
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { createRequire } = require('node:module');

const appRequire = createRequire('/workspaces/tripbot/package.json');

async function main() {
  const { createCanvas } = appRequire('@napi-rs/canvas');
  const canvas = createCanvas(16, 16);
  const context = canvas.getContext('2d');
  context.fillStyle = '#ff00ff';
  context.fillRect(0, 0, 16, 16);
  assert.ok(canvas.toBuffer('image/png').length > 0, 'canvas could not render a PNG');

  const argon2 = appRequire('argon2');
  const hash = await argon2.hash('tripbot-smoke');
  assert.ok(await argon2.verify(hash, 'tripbot-smoke'), 'argon2 could not verify its own hash');

  // The generated Prisma clients live outside node_modules and must be present and loadable
  assert.ok(appRequire('/workspaces/tripbot/src/prisma/tripbot/generated').PrismaClient, 'TripBot Prisma client missing');
  assert.ok(appRequire('/workspaces/tripbot/src/prisma/moodle/generated').PrismaClient, 'Moodle Prisma client missing');

  // The image build deletes files Prisma should not need. Getting as far as a refused connection proves that the query
  // compiler, the migration CLI and its engine binary all still load.
  const url = 'postgres://smoke:smoke@127.0.0.1:1/smoke';
  const { PrismaClient } = appRequire('/workspaces/tripbot/src/prisma/tripbot/generated');
  const { PrismaPg } = appRequire('@prisma/adapter-pg');
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  await assert.rejects(prisma.users.findFirst(), /ECONNREFUSED|Can't reach database server/);

  const migrate = spawnSync('npx', ['prisma', 'migrate', 'status'], {
    cwd: '/workspaces/tripbot', env: { ...process.env, PRISMA_DB_URL: url }, encoding: 'utf8', timeout: 30_000,
  });
  assert.match(`${migrate.stdout}${migrate.stderr}`, /P1001/, 'Prisma migration CLI did not load');

  process.stdout.write('NATIVE_SMOKE_OK\n');
}

main().catch(error => {
  process.stderr.write(`${error.stack ?? error}\n`);
  process.exit(1);
});
