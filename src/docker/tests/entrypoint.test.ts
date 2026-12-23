import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

it('replaces the shell with PM2 in production so container stop signals reach the bot', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tripbot-entrypoint-test-'));
  try {
    writeFileSync(path.join(dir, 'npx'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    writeFileSync(path.join(dir, 'pm2-runtime'), '#!/bin/sh\necho "pm2 pid $$"\n', { mode: 0o755 });
    const child = spawn('sh', [path.resolve('src/docker/entrypoint.sh')], {
      env: { PATH: `${dir}:${process.env.PATH}`, NODE_ENV: 'production' },
    });
    let output = '';
    child.stdout.on('data', chunk => { output += String(chunk); });
    await once(child, 'close');
    expect(output).toContain(`pm2 pid ${child.pid}\n`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
