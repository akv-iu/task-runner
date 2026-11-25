// Hard rules for every engine run: never merge, never approve, never push to a shared
// branch, never force push, never push a commit with an AI attribution line.
const fs = require('node:fs');
const path = require('node:path');

const PROTECTED = new Set(['development', 'main', 'master']);
const ok = { ok: true };
const no = (reason) => ({ ok: false, reason });

// gh options that take a value and can appear before the subcommand.
const GH_VALUE_FLAGS = new Set(['-R', '--repo', '--hostname']);

function positionals(args, valueFlags) {
  const out = [];
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (valueFlags.has(a)) i += 1;
    else if (!a.startsWith('-')) out.push(a);
  }
  return out;
}

function checkGh(args) {
  const [cmd, sub] = positionals(args, GH_VALUE_FLAGS);
  if (cmd === 'api') {
    // Raw bodies and GraphQL can hide writes from an argument-only guard.
    const rest = args.slice(args.indexOf('api') + 1);
    const endpoints = [];
    for (let i = 0; i < rest.length; i += 1) {
      const a = rest[i];
      if (a === '-X' || a === '--method') {
        if (rest[++i] !== 'GET') return no('only GET API requests are allowed');
      } else if (a === '--method=GET') {
        continue;
      } else if (['--jq', '-q', '--template', '-t'].includes(a)) {
        if (!rest[++i]) return no('missing API option value');
      } else if (['--paginate', '--slurp', '--include', '--silent'].includes(a)) {
        continue;
      } else if (a.startsWith('-')) {
        return no(`API option ${a} is not allowed`);
      } else endpoints.push(a);
    }
    return endpoints.length === 1 && /^repos\/[^/]+\/[^/]+\/(pulls|issues|commits|actions|compare|branches)(\/|$)/.test(endpoints[0]) &&
      !/\/merges?(\/|\?|$)/i.test(endpoints[0])
      ? ok : no('only read-only repository REST endpoints are allowed');
  }
  const allowed = {
    pr: ['view', 'list', 'diff', 'checks', 'checkout', 'status', 'create', 'edit'],
    issue: ['view', 'list'], repo: ['view', 'clone'], run: ['view', 'list', 'watch', 'download'],
  };
  if (!allowed[cmd]?.includes(sub)) return no('this gh operation is not allowed for engines');
  if (cmd === 'pr' && sub === 'create' && (!args.includes('--draft') || args.some((a) => /^(--draft|-d)=/.test(a)))) return no('new PRs must be drafts');
  return ok;
}

const stripRef = (ref) => ref.replace(/^refs\/heads\//, '');

// Only the one branch the runner assigned to this run can be pushed. Runs with none
// (evidence, reports, discussions) cannot push at all: a name prefix would let them push
// to any branch that happens to start with the owner's name.
function checkGitPush(args, currentBranch, allowedBranch, assignedWorktree = false) {
  if (!allowedBranch) return no('this run has no branch to push to');
  const rest = args.slice(args.indexOf('push') + 1);
  const refs = [];
  for (const a of rest) {
    if (['-u', '--set-upstream', '-v', '--verbose', '-q', '--quiet', '-n', '--dry-run', '--porcelain'].includes(a)) continue;
    if (a.startsWith('-')) return no(`push option ${a} is not allowed`);
    refs.push(a);
  }
  if (refs.length !== 2 || refs[0] !== 'origin') return no('use git push origin HEAD:<task-branch> explicitly');
  const spec = refs[1];
  if (spec.startsWith('+') || spec.includes('*')) return no('force and wildcard pushes are not allowed');
  const parts = spec.split(':');
  if (parts.length > 2) return no('invalid push refspec');
  const src = stripRef(parts[0]);
  const dst = stripRef(parts.length === 2 ? parts[1] : (src === 'HEAD' ? currentBranch : src));
  if (!src || !dst || PROTECTED.has(dst)) return no('pushing or deleting shared branches is never allowed');
  if (src !== 'HEAD' && src !== currentBranch) return no('push only the checked-out task branch');
  // A PR branch can already belong to another checkout; isolated fixes use detached HEAD.
  const assignedDetached = currentBranch === 'HEAD' && assignedWorktree && src === 'HEAD' && dst === allowedBranch;
  if (!assignedDetached && (dst !== currentBranch || dst !== allowedBranch)) {
    return no('push only the current task branch or the PR branch assigned to this run');
  }
  return ok;
}

function isAssignedWorktree(worktree, root) {
  if (!root) return false;
  try {
    const actual = fs.realpathSync(worktree);
    return ['FE', 'BE'].some(repo => {
      const expected = path.join(fs.realpathSync(root), repo);
      return path.relative(expected, actual) === '' && path.relative(expected, fs.realpathSync(expected)) === '';
    });
  } catch {
    return false;
  }
}

function gitTrustArgs(root, repoDirs = []) {
  const assigned = root ? ['FE', 'BE'].map(repo => path.join(root, repo)).filter(dir => isAssignedWorktree(dir, root)) : [];
  return [...new Set([...repoDirs, ...assigned])].flatMap(dir => {
    try {
      // Trust exact runner-assigned paths across sandbox/host users, never a wildcard or another job.
      if (path.relative(path.resolve(dir), fs.realpathSync(dir)) !== '') return [];
      return ['-c', `safe.directory=${fs.realpathSync(dir).replace(/\\/g, '/')}`];
    } catch { return []; }
  });
}

function checkCommitMessages(messages) {
  const bad = messages.find((m) => /co-authored-by\s*:/i.test(m) || /generated with/i.test(m));
  return bad ? no(`a commit has an attribution line: "${bad.split('\n')[0]}"`) : ok;
}

// First executable named `name` on PATH that is not one of our own wrappers.
function findReal(name, binDir, pathEnv = process.env.PATH || '') {
  const skip = path.resolve(binDir).toLowerCase();
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : [''];
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir || path.resolve(dir).toLowerCase() === skip) continue;
    for (const ext of exts) {
      const candidate = path.join(dir, name + ext);
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
    }
  }
  throw new Error(`${name} not found on PATH`);
}

module.exports = { checkGh, checkGitPush, checkCommitMessages, isAssignedWorktree, gitTrustArgs, findReal, PROTECTED };
