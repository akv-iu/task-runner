#!/usr/bin/env node
// Stands in for gh on engine runs: blocks merges and approvals, passes everything else on.
const { spawnSync } = require('node:child_process');
const { checkGh, findReal } = require('../src/guard');

const args = process.argv.slice(2);
const verdict = checkGh(args);
if (!verdict.ok) {
  process.stderr.write(`BLOCKED by task-runner: ${verdict.reason}\n`);
  process.exit(1);
}
const r = spawnSync(findReal('gh', __dirname), args, { stdio: 'inherit' });
process.exit(r.status ?? 1);
