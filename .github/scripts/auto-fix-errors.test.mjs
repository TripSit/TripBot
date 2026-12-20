import { URL } from 'node:url';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { test } from 'node:test';

const workflow = readFileSync(new URL('../workflows/AutoFixErrors.yml', import.meta.url), 'utf8');

test('runs on issue creation with the label supplied by the bot', () => {
  assert.match(workflow, /types: \[opened\]/);
  assert.match(workflow, /startsWith\(github\.event\.issue\.title, '\[bot-error\]'\)/);
  assert.match(workflow, /contains\(github\.event\.issue\.labels\.\*\.name, 'bot-error'\)/);
  assert.match(workflow, /vars\.AUTOFIX_ENABLED != 'false'/);
});

test('publishes fixes to UAT and skips PR creation when there are no changes', () => {
  assert.match(workflow, /if git diff --cached --quiet; then[\s\S]*?gh issue comment[\s\S]*?exit 0/);
  assert.match(workflow, /gh pr create --base uat --head "\$branch"/);
  assert.match(workflow, /Fixes #\$ISSUE_NUMBER/);
});
