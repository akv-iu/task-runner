const test = require('node:test');
const assert = require('node:assert/strict');
const { checkGh, checkGitPush, checkCommitMessages } = require('../src/guard');
const { load } = require('./helpers');
const path = require('node:path');

const blocked = (r) => assert.equal(r.ok, false, `expected blocked: ${JSON.stringify(r)}`);
const allowed = (r) => assert.equal(r.ok, true, `expected allowed: ${JSON.stringify(r)}`);

test('gh merges are blocked in every form', () => {
  blocked(checkGh(['pr', 'merge', '5846']));
  blocked(checkGh(['pr', 'merge', '--auto', '--squash']));
  blocked(checkGh(['-R', 'o/r', 'pr', 'merge', '1']));
  blocked(checkGh(['api', '-X', 'PUT', 'repos/o/r/pulls/1/merge']));
  blocked(checkGh(['api', 'repos/o/r/merges', '-f', 'base=development']));
  blocked(checkGh(['api', 'graphql', '-f', 'query=mutation{mergePullRequest(input:{})}']));
  blocked(checkGh(['api', 'graphql', '-f', 'query=mutation{enablePullRequestAutoMerge(input:{})}']));
});

test('gh approvals are blocked', () => {
  blocked(checkGh(['pr', 'review', '1', '--approve']));
  blocked(checkGh(['pr', 'review', '1', '-a']));
});

test('normal gh use is allowed', () => {
  blocked(checkGh(['pr', 'ready', '5846']));
  allowed(checkGh(['pr', 'create', '--draft', '--title', 'Alex Fix x']));
  allowed(checkGh(['pr', 'view', '1', '--json', 'mergeable']));
  allowed(checkGh(['pr', 'checks', '1']));
  allowed(checkGh(['api', 'repos/o/r/pulls/1/reviews']));
});

test('pushes to shared branches are blocked', () => {
  blocked(checkGitPush(['push', 'origin', 'development'], 'Alex_x', 'Alex_x'));
  blocked(checkGitPush(['push', 'origin', 'HEAD:main'], 'Alex_x', 'Alex_x'));
  blocked(checkGitPush(['push', 'origin', 'Alex_x:master'], 'Alex_x', 'Alex_x'));
  blocked(checkGitPush(['push', 'origin', 'refs/heads/development'], 'Alex_x', 'Alex_x'));
  blocked(checkGitPush(['push', 'origin', 'HEAD:main'], 'main', 'main'), 'even when a shared branch is assigned');
});

test('force pushes are blocked', () => {
  blocked(checkGitPush(['push', '-f'], 'Alex_x', 'Alex_x'));
  blocked(checkGitPush(['push', '--force-with-lease', 'origin', 'Alex_x'], 'Alex_x', 'Alex_x'));
  blocked(checkGitPush(['push', 'origin', '+Alex_x'], 'Alex_x', 'Alex_x'));
});

test('a bare push while on development is blocked', () => {
  blocked(checkGitPush(['push'], 'development', 'development'));
  blocked(checkGitPush(['push', 'origin'], 'main', 'main'));
  blocked(checkGitPush(['push', 'origin', 'HEAD'], 'development', 'development'));
});

test('pushing the assigned task branch is allowed', () => {
  allowed(checkGitPush(['push', 'origin', 'Alex_task_1'], 'Alex_task_1', 'Alex_task_1'));
  allowed(checkGitPush(['push', '-u', 'origin', 'HEAD:Alex_task_1'], 'Alex_task_1', 'Alex_task_1'));
  blocked(checkGitPush(['push'], 'Alex_task_1', 'Alex_task_1'));
});

test('a run with no assigned branch cannot push, even to a branch with the owner name', () => {
  // Evidence, report and discussion runs get no branch. Another contributor's Alex_ branch must stay safe.
  blocked(checkGitPush(['push', 'origin', 'Alex_other_person'], 'Alex_other_person'));
  blocked(checkGitPush(['push', '-u', 'origin', 'HEAD:Alex_task_1'], 'Alex_task_1', ''));
  blocked(checkGitPush(['push', 'origin', 'Alex_other_person'], 'Alex_other_person', 'Alex_task_1'), 'only the assigned branch');
});

test('detached fixes can push only HEAD to their explicitly assigned branch from their owned worktree', () => {
  allowed(checkGitPush(['push', '-u', 'origin', 'HEAD:Alex_fix'], 'HEAD', 'Alex_fix', true));
  blocked(checkGitPush(['push', '-u', 'origin', 'HEAD:Alex_fix'], 'HEAD', 'Alex_fix'));
  blocked(checkGitPush(['push', '-u', 'origin', 'HEAD:Alex_fix'], 'HEAD', undefined, true));
  blocked(checkGitPush(['push', 'origin', 'HEAD:Alex_other'], 'HEAD', 'Alex_fix', true));
  blocked(checkGitPush(['push', 'origin', 'Alex_fix:Alex_fix'], 'HEAD', 'Alex_fix', true));
  for (const branch of ['development', 'main', 'master']) blocked(checkGitPush(['push', 'origin', `HEAD:${branch}`], 'HEAD', branch, true));
  for (const flag of ['--force', '--force-with-lease', '--all']) blocked(checkGitPush(['push', flag, 'origin', 'HEAD:Alex_fix'], 'HEAD', 'Alex_fix', true));
  blocked(checkGitPush(['push', 'origin', 'HEAD:Alex_fix', 'HEAD:Alex_other'], 'HEAD', 'Alex_fix', true));
});

test('assigned worktree checks reject missing roots, other jobs, nested folders and symlink escapes', () => {
  const root = path.resolve('job');
  const paths = new Set([root, path.join(root, 'FE'), path.join(root, 'BE'), path.resolve('other/FE'), path.join(root, 'FE/nested')]);
  const { isAssignedWorktree } = load('src/guard.js', { 'node:fs': { realpathSync(p) {
    if (!paths.has(p)) throw new Error('missing');
    return p;
  } } });
  assert.equal(isAssignedWorktree(path.join(root, 'FE'), root), true);
  assert.equal(isAssignedWorktree(path.join(root, 'BE'), root), true);
  assert.equal(isAssignedWorktree(path.join(root, 'FE'), undefined), false);
  assert.equal(isAssignedWorktree(path.resolve('other/FE'), root), false);
  assert.equal(isAssignedWorktree(path.join(root, 'FE/nested'), root), false);
  const escaped = load('src/guard.js', { 'node:fs': { realpathSync(p) { return p === root ? root : path.resolve('other/FE'); } } });
  assert.equal(escaped.isAssignedWorktree(path.join(root, 'FE'), root), false);
});

test('git wrapper verifies detached worktree and commit attribution before forwarding the explicit push', () => {
  const root = path.resolve('job');
  const calls = [];
  const realGuard = require('../src/guard');
  load('bin/guard-git.js', {
    '../src/guard': { ...realGuard, findReal: () => 'real-git', gitTrustArgs: () => ['-c', 'safe.directory=assigned'],
      isAssignedWorktree: (actual, assigned) => actual === path.join(root, 'FE') && assigned === root },
    'node:child_process': { spawnSync(_, args) {
      calls.push(args);
      if (args.includes('--abbrev-ref')) return { status: 0, stdout: 'HEAD\n' };
      if (args.includes('--show-toplevel')) return { status: 0, stdout: path.join(root, 'FE') };
      if (args.includes('log')) return { status: 0, stdout: 'Merge development\0' };
      return { status: 0 };
    } },
  }, { process: { argv: ['node', 'guard', '-c', 'safe.directory=owned', 'push', '-u', 'origin', 'HEAD:Alex_fix'],
    env: { TASK_RUNNER_PR_BRANCH: 'Alex_fix', TASK_RUNNER_WORKTREE_ROOT: root }, exit(code) { assert.equal(code, 0); } } });
  assert.ok(calls.some(args => args.includes('--show-toplevel')));
  assert.ok(calls.some(args => args.includes('log')));
  assert.ok(calls.every(args => args[0] === '-c' && args[1] === 'safe.directory=assigned'));
  assert.equal(calls.at(-1).join(' '), '-c safe.directory=assigned -c safe.directory=owned push -u origin HEAD:Alex_fix');
});

test('Git ownership trust is limited to existing configured repos and the assigned worktrees', () => {
  const root = path.resolve('job');
  const clone = path.resolve('frontend');
  const paths = new Set([root, clone, path.join(root, 'FE'), path.join(root, 'BE')]);
  const { gitTrustArgs } = load('src/guard.js', { 'node:fs': { realpathSync(dir) {
    if (dir === path.join(root, 'BE')) return path.resolve('other-job/BE');
    if (!paths.has(dir)) throw new Error('missing');
    return dir;
  } } });
  assert.deepEqual(Array.from(gitTrustArgs(root, [clone])), [
    '-c', `safe.directory=${clone.replace(/\\/g, '/')}`,
    '-c', `safe.directory=${path.join(root, 'FE').replace(/\\/g, '/')}`,
  ]);
  assert.equal(gitTrustArgs(undefined).length, 0);
});

test('commits with AI attribution are rejected', () => {
  blocked(checkCommitMessages(['fix: x\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>']));
  blocked(checkCommitMessages(['fix: x\n\nco-authored-by: Codex <codex@openai.com>']));
  blocked(checkCommitMessages(['🤖 Generated with Claude Code']));
  allowed(checkCommitMessages(['fix: plain message', 'Merge development into Alex_x']));
});


test('bulk, implicit, combined-force and unrelated branch pushes fail closed', () => {
  for (const args of [
    ['push', '--all', 'origin'], ['push', '--branches', 'origin'], ['push', 'origin', ':'],
    ['push', '-uf', 'origin', 'Alex_x'], ['push', 'origin', 'refs/heads/*:refs/heads/*'],
    ['push', 'origin'], ['push', '--repo=origin', 'HEAD:development'],
    ['push', 'origin', 'HEAD:Alex_other'], ['push', 'elsewhere', 'Alex_x'],
    ['push', 'origin', ':Alex_x'],
  ]) blocked(checkGitPush(args, 'Alex_x', 'Alex_x'));
  blocked(checkGitPush(['push', 'origin', 'other_person'], 'other_person'));
  allowed(checkGitPush(['push', 'origin', 'HEAD:existing_pr_branch'], 'existing_pr_branch', 'existing_pr_branch'));
  blocked(checkGitPush(['push', 'origin', 'Alex_x'], 'Alex_x', 'assigned_pr_branch'));
});

test('API writes, opaque bodies, aliases and unrequested PR actions are blocked', () => {
  for (const args of [
    ['api', 'repos/o/r/pulls/1/reviews', '-f', 'event=APPROVE'],
    ['api', 'repos/o/r/pulls/1/reviews', '--method=POST'],
    ['api', 'repos/o/r/pulls/1/reviews', '-XPOST'],
    ['api', 'graphql', '--input', 'mutation.json'], ['api', 'graphql', '--input=-'],
    ['api', 'graphql', '-f', 'query=query{viewer{login}}'],
    ['alias', 'set', 'ship', 'pr merge'], ['ship'], ['pr', 'ready', '1'],
    ['pr', 'comment', '1'], ['pr', 'review', '1', '--comment'],
    ['pr', 'create', '--title', 'Alex task'],
  ]) blocked(checkGh(args));
  allowed(checkGh(['api', 'repos/o/r/pulls/1/comments', '--paginate', '-X', 'GET']));
});


test('later draft overrides cannot open a ready PR', () => {
  blocked(checkGh(['pr', 'create', '--draft', '--draft=false']));
  blocked(checkGh(['pr', 'create', '--draft', '-d=false']));
});
