#!/usr/bin/env node
// Stands in for git on engine runs: blocks pushes to shared branches, force pushes, and
// pushes of new commits that carry AI attribution lines. Only supported commands pass through.
const { spawnSync } = require('node:child_process');
const { checkGitPush, checkCommitMessages, isAssignedWorktree, gitTrustArgs, findReal } = require('../src/guard');

const args = process.argv.slice(2);
const real = findReal('git', __dirname);
const trust = gitTrustArgs(process.env.TASK_RUNNER_WORKTREE_ROOT, JSON.parse(process.env.TASK_RUNNER_REPO_DIRS || '[]'));

// Global options that come before the subcommand (git -C dir -c k=v push ...).
const globals = [];
let i = 0;
while (i < args.length && args[i].startsWith('-')) {
  globals.push(args[i]);
  if (args[i] === '-C' || args[i] === '-c') globals.push(args[++i]);
  i += 1;
}
const block = (reason) => {
  process.stderr.write(`BLOCKED by task-runner: ${reason}\n`);
  process.exit(1);
};
const git = (...a) => {
  const result = spawnSync(real, [...trust, ...globals, ...a], { encoding: 'utf8', windowsHide: true });
  if (result.status !== 0) block(`could not verify the branch or outgoing commits: ${result.stderr?.trim() || result.error?.message || 'git failed'}`);
  return result.stdout;
};
// Unknown commands may be aliases or low-level push commands that bypass validation.
const commands = new Set('add branch checkout cherry-pick clean commit config diff fetch log merge mv pull rebase remote reset restore rev-parse rm show stash status switch tag worktree ls-files ls-remote check-ignore check-ref-format describe symbolic-ref shortlog'.split(' '));
if (args[i] && !commands.has(args[i]) && args[i] !== 'push') block('unsupported git command');

if (args[i] === 'push') {
  const branch = git('rev-parse', '--abbrev-ref', 'HEAD').trim();
  const assignedWorktree = branch === 'HEAD' && isAssignedWorktree(git('rev-parse', '--show-toplevel').trim(), process.env.TASK_RUNNER_WORKTREE_ROOT);
  const pushVerdict = checkGitPush(args.slice(i), branch, process.env.TASK_RUNNER_PR_BRANCH, assignedWorktree);
  if (!pushVerdict.ok) block(pushVerdict.reason);
  // Only commits that are on no remote yet are this run's own work.
  const log = git('log', '--format=%B%x00', 'HEAD', '--not', '--remotes');
  const msgVerdict = checkCommitMessages(log.split('\0').map((m) => m.trim()).filter(Boolean));
  if (!msgVerdict.ok) block(msgVerdict.reason);
}

const r = spawnSync(real, [...trust, ...args], { stdio: 'inherit' });
process.exit(r.status ?? 1);
