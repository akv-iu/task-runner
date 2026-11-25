const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

test('native Windows guards preserve GitHub CLI regexes and literal shell characters', { skip: process.platform !== 'win32' }, () => {
  const build = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.resolve('scripts/build-guards.ps1')], { encoding: 'utf8', windowsHide: true });
  assert.equal(build.status, 0, build.stderr || build.stdout);
  const guard = path.resolve('bin/git.exe');
  const literal = 'spaces | merge & echo %PATH% "quoted" trailing\\';
  const result = spawnSync(guard, ['-c', `runner.literal=${literal}`, 'config', '--get', 'runner.literal'], { encoding: 'utf8', windowsHide: true });
  assert.equal(result.status, 0, result.error?.message || result.stderr);
  assert.equal(result.stdout.trimEnd(), literal);
  const regex = spawnSync(guard, ['config', '--get-regexp', '^branch\\..*\\.(remote|merge)$'], { encoding: 'utf8', windowsHide: true });
  assert.ok([0, 1].includes(regex.status), regex.error?.message || regex.stderr);
  assert.equal(regex.stderr, '');
  const blocked = spawnSync(path.resolve('bin/gh.exe'), ['pr', 'merge', '1'], { encoding: 'utf8', windowsHide: true });
  assert.equal(blocked.status, 1);
  assert.match(blocked.stderr, /BLOCKED by task-runner/);
  const push = spawnSync(guard, ['push', 'origin', 'HEAD:main'], { encoding: 'utf8', windowsHide: true });
  assert.equal(push.status, 1);
  assert.match(push.stderr, /BLOCKED by task-runner/);
});
