const test = require('node:test');
const assert = require('node:assert/strict');
const { recoveryAdvice } = require('../src/recovery');

test('recognized failures explain the cause and give a concrete recovery step', () => {
  for (const [error, expected] of [
    [{ code: 'ENAMETOOLONG' }, /too long[\s\S]*stdin-prompt fix[\s\S]*old version will fail again/],
    [{ code: 'ENOENT', syscall: 'spawn claude' }, /CLI executable[\s\S]*workspace[\s\S]*PATH/],
    [{ message: 'claude not found on PATH' }, /CLI executable[\s\S]*resume codex/],
    [{ code: 'ENOENT' }, /file or folder is missing[\s\S]*restore/],
    [{ code: 'ENOSPC' }, /disk space[\s\S]*Free space/],
    [{ code: 'EACCES' }, /denied access[\s\S]*locking/],
    [{ code: 'EPERM' }, /denied access/],
    [{ code: 'ETIMEDOUT' }, /network[\s\S]*connection[\s\S]*resume/],
    [{ message: 'fetch failed' }, /network/],
    [{ message: 'unexpected argument --new-flag' }, /CLI rejected[\s\S]*compatible version/],
    [{ message: 'model xyz does not exist' }, /model is unavailable[\s\S]*resume codex/],
    [{ message: 'To get started, run gh auth login' }, /GitHub authentication[\s\S]*`gh auth login`/],
    [{ code: 'ENGINE_AUTH' }, /authenticate[\s\S]*`claude`[\s\S]*`\/login`[\s\S]*resume codex/],
  ]) {
    assert.match(recoveryAdvice(error, 'claude'), expected);
  }
  assert.match(recoveryAdvice({ code: 'ENGINE_AUTH' }, 'codex'), /`codex login`[\s\S]*resume claude/);
});

test('retry-limit stops warn that a plain resume repeats and ask for a corrected instruction', () => {
  // Both wordings come from real blocked PR fix runs.
  for (const message of [
    'Regression harness still fails after the permitted repair. Stopped under the one-fix retry limit; proposed source fix is saved in the assigned worktree.',
    'Regression test stylesheet inspection fails. One attempted repair also failed; stopped per the requested one-fix limit.',
  ]) {
    const advice = recoveryAdvice({ message }, 'codex');
    assert.match(advice, /retry limit[\s\S]*plain `resume`[\s\S]*same way[\s\S]*corrected instruction/);
    assert.doesNotMatch(advice, /could not be identified/);
  }
});

test('unknown failures do not invent a cause or suggest bypassing a guard', () => {
  const unknown = recoveryAdvice({ message: 'an unfamiliar error including xoxb-private-token' });
  assert.match(unknown, /could not be identified[\s\S]*before retrying/);
  assert.doesNotMatch(unknown, /xoxb-|resume undefined|resume codex/);
  const blocked = recoveryAdvice({ message: 'BLOCKED by task-runner: forbidden push' }, 'claude');
  assert.match(blocked, /Do not bypass the guard/);
  assert.doesNotMatch(blocked, /resume codex/);
});
