const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { load } = require('./helpers');

test('cleanup removes old junk but keeps live work, unsaved work and anything it does not own', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cleanup-'));
  const at = (...p) => path.join(root, ...p);
  const now = Date.now();
  const old = new Date(now - 40 * 24 * 3600 * 1000);
  const age = (file) => fs.utimesSync(file, old, old);
  const make = (file, { dir = false, aged = true } = {}) => {
    if (dir) fs.mkdirSync(file, { recursive: true });
    else { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, 'x'); }
    if (aged) age(file);
  };
  // Links point outside the runner's folders; cleanup must never reach through them.
  make(at('outside', 'archive', 'Images', 'keep.png'));
  make(at('outside', 'worktree', 'FE', 'keep.js'));

  make(at('logs', 'old-task.log'));
  make(at('logs', 'new-task.log'), { aged: false });
  make(at('logs', 'runner.log'));
  const folders = ['5000', '6000', '9000', '10000', 'pending-2026-01-01-111', 'hand-made', 'discussion-222'];
  for (const id of folders) make(at('evidence', id, 'Images', 'a.png'));
  make(at('evidence', '5000', 'notes.md'));
  make(at('evidence', '6000', 'Images', 'recaptured.png'), { aged: false });
  for (const id of folders) { age(at('evidence', id, 'Images')); age(at('evidence', id)); }
  fs.symlinkSync(at('outside', 'archive'), at('evidence', 'discussion-999'), 'junction');

  const worktrees = ['100', '200', '300', '400', '500', '600', '700', '900', 'manual'];
  for (const id of worktrees) make(at('projects', 'worktrees', id, 'FE'), { dir: true });
  make(at('projects', 'worktrees', '700', 'notes.txt'));
  make(at('projects', 'worktrees', '100', 'be-build.log'));
  for (const id of worktrees.filter((w) => w !== '300')) age(at('projects', 'worktrees', id));
  fs.symlinkSync(at('outside', 'worktree'), at('projects', 'worktrees', '800'), 'junction');

  const config = { root, logsDir: at('logs'), evidenceRoot: at('evidence'), projects: at('projects'), binDir: at('bin'), repos: [{ dir: root }] };
  const { cleanup, summary } = load('src/cleanup.js', { './config': { config }, './guard': { findReal: () => 'git' } });
  const git = async (args, cwd) => {
    // 400/FE is a plain folder: git answers for the parent repository, which must not count as clean.
    if (args[0] === 'rev-parse') return cwd.includes(`${path.sep}400${path.sep}`) ? root : cwd;
    if (args[0] !== 'status') return '';
    if (cwd.includes(`${path.sep}200${path.sep}`)) return ' M src/a.js';
    return cwd.includes(`${path.sep}500${path.sep}`) ? ' M yarn.lock' : '';
  };
  const task = (id, extra) => ({ id, context: { worktreeRoot: at('projects', 'worktrees', id) }, ...extra });
  const state = {
    tasks: [
      task('100'), task('200'), task('300'), task('400'), task('500'), task('700'), task('800'),
      { id: 't5', folder: at('evidence', '5000') }, { id: 't6', folder: at('evidence', '6000') },
      task('900', { id: 't9', folder: at('evidence', '9000') }),
      { id: 't10', folder: at('evidence', '10000'), prs: [{ repo: 'BE', number: 42 }] },
    ],
    requests: [
      { id: '1.11', command: { type: 'task' } },
      // Follow-up discussions about finished work keep that work's folders.
      { id: '3.33', command: { type: 'discuss' }, relatedTaskId: 't9', relatedPrs: [] },
      { id: '4.44', command: { type: 'discuss' }, relatedPrs: [{ repo: 'BE', number: 42 }] },
    ],
  };
  const result = await cleanup(state, { now, git });
  const exists = (...p) => fs.existsSync(at(...p));

  assert.ok(!exists('logs', 'old-task.log'));
  assert.ok(exists('logs', 'new-task.log'));
  assert.ok(exists('logs', 'runner.log'), 'live logs rotate by size, never by age');
  assert.ok(!exists('evidence', '5000', 'Images'), 'old task media goes');
  assert.ok(exists('evidence', '5000', 'notes.md'), 'notes stay');
  assert.ok(exists('evidence', '6000', 'Images', 'recaptured.png'), 'a fresh capture in an old folder stays');
  assert.ok(exists('evidence', '9000', 'Images'), 'a discussion keeps the task it asks about');
  assert.ok(exists('evidence', '10000', 'Images'), 'a discussion keeps the task of the PRs it asks about');
  assert.ok(exists('evidence', 'pending-2026-01-01-111', 'Images'), 'a live request keeps its folder');
  assert.ok(exists('evidence', 'hand-made', 'Images'), 'folders the runner did not make stay');
  assert.ok(!exists('evidence', 'discussion-222', 'Images'), 'old discussion media goes');
  assert.ok(exists('outside', 'archive', 'Images', 'keep.png'), 'a junction in the evidence folder is never followed');
  assert.ok(exists('outside', 'worktree', 'FE', 'keep.js'), 'a junction in the worktrees folder is never followed');
  assert.ok(exists('projects', 'worktrees', '800'), 'and is not removed');

  assert.ok(!exists('projects', 'worktrees', '100'), 'an idle, clean, recorded worktree goes, with the build logs engines leave');
  for (const id of ['200', '300', '400', '500', '600', '700', '900', 'manual']) assert.ok(exists('projects', 'worktrees', id), `worktree ${id} stays`);
  assert.equal(result.removed.worktrees.join(), '100');
  assert.deepEqual([...result.kept], [
    '200: FE has uncommitted changes (src/a.js)',
    '400: FE is not its own git worktree',
    '500: FE has uncommitted changes (yarn.lock)',
    '600: no saved task owns it; delete it by hand if you no longer need it',
    '700: has files outside FE and BE (notes.txt)',
  ]);
  assert.match(summary(result), /1 idle worktree/);
  const nothing = { logs: 0, media: 0, worktrees: [] };
  assert.equal(summary({ removed: nothing, kept: [] }), '', 'a quiet day posts nothing');
  assert.match(summary({ removed: nothing, kept: ['200: FE has uncommitted changes'] }), /Kept 1 idle worktree/, 'kept work is reported even when nothing was removed');
  fs.rmSync(root, { recursive: true, force: true });
});

test('a junction at a cleanup root is never followed', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cleanup-roots-'));
  const at = (...p) => path.join(root, ...p);
  const old = new Date(Date.now() - 40 * 24 * 3600 * 1000);
  const make = (file) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, 'x'); fs.utimesSync(file, old, old); };
  // Each cleanup root is a junction into an archive the runner does not own.
  make(at('archive', 'logs', 'old.log'));
  make(at('archive', 'tmp', 'old.txt'));
  make(at('archive', 'evidence', 'discussion-1', 'Images', 'a.png'));
  make(at('archive', 'worktrees', '100', 'FE', 'a.js'));
  fs.mkdirSync(at('runner')); fs.mkdirSync(at('projects'));
  for (const [link, target] of [['runner/logs', 'logs'], ['runner/tmp', 'tmp'], ['projects/pr-evidence', 'evidence'], ['projects/worktrees', 'worktrees']]) {
    fs.symlinkSync(at('archive', target), at(...link.split('/')), 'junction');
  }
  const config = { root: at('runner'), logsDir: at('runner', 'logs'), evidenceRoot: at('projects', 'pr-evidence'), projects: at('projects'), binDir: at('bin'), repos: [] };
  const { cleanup } = load('src/cleanup.js', { './config': { config }, './guard': { findReal: () => 'git' } });
  const state = { tasks: [{ id: '100', context: { worktreeRoot: at('projects', 'worktrees', '100') } }], requests: [] };
  const result = await cleanup(state, { git: async (args, cwd) => (args[0] === 'rev-parse' ? cwd : '') });
  for (const file of [['logs', 'old.log'], ['tmp', 'old.txt'], ['evidence', 'discussion-1', 'Images', 'a.png'], ['worktrees', '100', 'FE', 'a.js']]) {
    assert.ok(fs.existsSync(at('archive', ...file)), `${file.join('/')} behind a root junction stays`);
  }
  assert.equal(result.removed.logs + result.removed.media + result.removed.worktrees.length, 0);
  fs.rmSync(root, { recursive: true, force: true });
});

test('anything cleanup cannot read is kept, never treated as missing', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cleanup-denied-'));
  const at = (...p) => path.join(root, ...p);
  const old = new Date(Date.now() - 40 * 24 * 3600 * 1000);
  const age = (file) => fs.utimesSync(file, old, old);
  for (const id of ['100', '200']) { fs.mkdirSync(at('projects', 'worktrees', id, 'FE'), { recursive: true }); age(at('projects', 'worktrees', id)); }
  fs.mkdirSync(at('projects', 'pr-evidence', '5000', 'Images'), { recursive: true });
  fs.writeFileSync(at('projects', 'pr-evidence', '5000', 'Images', 'a.png'), 'x');
  for (const p of [['5000', 'Images', 'a.png'], ['5000', 'Images'], ['5000']]) age(at('projects', 'pr-evidence', ...p));
  fs.mkdirSync(at('logs')); fs.writeFileSync(at('logs', 'old.log'), 'x'); age(at('logs', 'old.log'));
  // Windows refuses access to these, the way a locked or permission-limited folder does.
  // Folder 200 can be seen but not listed; the others cannot even be looked at.
  const unseen = [at('projects', 'worktrees', '100', 'FE'), at('projects', 'pr-evidence', '5000', 'Images'), at('logs', 'old.log')];
  const refuse = (real, paths) => (p, ...rest) => {
    if (paths.some((d) => d.toLowerCase() === path.resolve(String(p)).toLowerCase())) throw Object.assign(new Error(`EACCES: permission denied, ${p}`), { code: 'EACCES' });
    return real(p, ...rest);
  };
  const lockedFs = { ...fs, lstatSync: refuse(fs.lstatSync, unseen), readdirSync: refuse(fs.readdirSync, [...unseen, at('projects', 'worktrees', '200')]) };
  const config = { root, logsDir: at('logs'), evidenceRoot: at('projects', 'pr-evidence'), projects: at('projects'), binDir: at('bin'), repos: [] };
  const { cleanup } = load('src/cleanup.js', { 'node:fs': lockedFs, './config': { config }, './guard': { findReal: () => 'git' } });
  const task = (id) => ({ id, context: { worktreeRoot: at('projects', 'worktrees', id) } });
  const state = { tasks: [task('100'), task('200'), { id: 't5', folder: at('projects', 'pr-evidence', '5000') }], requests: [] };
  const gitCalls = [];
  const result = await cleanup(state, { git: async (args, cwd) => { gitCalls.push(cwd); return args[0] === 'rev-parse' ? cwd : ''; } });
  assert.ok(fs.existsSync(at('projects', 'worktrees', '100')), 'an unreadable FE is not skipped as missing');
  assert.ok(fs.existsSync(at('projects', 'worktrees', '200')), 'an unreadable worktree folder is not read as empty');
  assert.ok(fs.existsSync(at('projects', 'pr-evidence', '5000', 'Images', 'a.png')), 'unreadable media stays');
  assert.ok(fs.existsSync(at('logs', 'old.log')), 'an unreadable log stays');
  assert.equal(gitCalls.length, 0);
  assert.deepEqual([...result.kept], ['100: FE could not be checked (EACCES)', '200: the folder could not be checked (EACCES)']);
  fs.rmSync(root, { recursive: true, force: true });
});

test('untracked files count as work even when git is set to hide them', async () => {
  const { execFileSync } = require('node:child_process');
  const gitPath = require('../src/guard').findReal('git', 'no-bin-dir');
  // The long-path form, so git's answer for the worktree top matches the folder name.
  const root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'cleanup-git-'));
  const fe = path.join(root, 'projects', 'worktrees', '100', 'FE');
  fs.mkdirSync(fe, { recursive: true });
  const git = (...args) => execFileSync(gitPath, ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: fe, encoding: 'utf8' });
  git('init', '-q');
  fs.writeFileSync(path.join(fe, 'a.js'), 'x');
  git('add', 'a.js'); git('commit', '-q', '-m', 'first');
  git('config', 'status.showUntrackedFiles', 'no');
  fs.writeFileSync(path.join(fe, 'new.js'), 'unsaved work');
  assert.equal(git('status', '--porcelain'), '', 'this setting hides new.js from a plain status');
  const old = new Date(Date.now() - 40 * 24 * 3600 * 1000);
  fs.utimesSync(path.dirname(fe), old, old);
  const config = { root, logsDir: path.join(root, 'logs'), evidenceRoot: path.join(root, 'projects', 'pr-evidence'), projects: path.join(root, 'projects'), binDir: path.join(root, 'bin'), repos: [] };
  const { cleanup } = load('src/cleanup.js', { './config': { config }, './guard': { findReal: () => gitPath } });
  const result = await cleanup({ tasks: [{ id: '100', context: { worktreeRoot: path.dirname(fe) } }], requests: [] });
  assert.ok(fs.existsSync(path.join(fe, 'new.js')));
  assert.deepEqual([...result.kept], ['100: FE has uncommitted changes (new.js)']);
  fs.rmSync(root, { recursive: true, force: true });
});
