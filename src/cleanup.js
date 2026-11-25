// Daily housekeeping so runs do not pile up on disk: old logs, old evidence media and idle
// runner worktrees. It never deletes work: a worktree with any uncommitted change or unpushed
// commit is kept and reported, only folders the runner recorded are touched, links or
// junctions are never followed (one could point anywhere on the disk), and anything that
// cannot be read in full is kept.
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { config } = require('./config');
const { findReal } = require('./guard');

const DAY = 24 * 60 * 60 * 1000;
const DAYS = { logs: 30, media: 30, worktrees: 14 };
const ROTATE_BYTES = 10 * 1024 * 1024;
const LIVE_LOGS = ['runner.log', 'trigger.log'];
const MEDIA_DIRS = ['Images', 'Video', 'capture-tmp', 'video-tmp', 'frames'];
const MEDIA_FILE = /\.(?:png|jpe?g|gif|webm|mp4)$/i;

const runGit = (args, cwd) => new Promise((resolve, reject) => {
  // Codex sandbox runs create worktrees owned by another Windows user.
  execFile(findReal('git', config.binDir), ['-c', 'safe.directory=*', ...args], { cwd, windowsHide: true, timeout: 60000 },
    (error, out) => (error ? reject(error) : resolve(out.trimEnd())));
});

// Only a path that does not exist reads as absent. Any other failure (access denied, a locked
// folder) throws, and the caller keeps whatever it was inspecting: an unreadable FE folder
// must never look like a missing one. lstat never follows a link or junction.
const absent = (error) => error.code === 'ENOENT';
const info = (file) => { try { return fs.lstatSync(file); } catch (error) { if (absent(error)) return null; throw error; } };
const list = (dir) => { try { return fs.readdirSync(dir); } catch (error) { if (absent(error)) return []; throw error; } };
const isRealDir = (file) => info(file)?.isDirectory() === true;
// Newest change anywhere inside, so a fresh capture in an old folder counts as fresh. A file
// that vanished mid-walk counts as brand new.
function newest(file, now) {
  const st = info(file);
  if (!st) return now;
  let latest = st.mtimeMs;
  if (st.isDirectory()) for (const name of list(file)) latest = Math.max(latest, newest(path.join(file, name), now));
  return latest;
}
const ageDays = (file, now) => (now - newest(file, now)) / DAY;
// Windows paths compare without case: saved state may say d:\ where config says D:\.
const key = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
const samePr = (a, b) => a && b && a.repo === b.repo && a.number === b.number;
const remove = (file) => {
  try { fs.rmSync(file, { recursive: true, force: true }); return true; } catch { return false; }
};

// Calls fn for each entry of a cleanup root (logs, tmp, pr-evidence, worktrees). The root must
// be a real folder inside the folder that holds it; if it is a link or junction, or cannot be
// read, the whole root is skipped. An entry whose inspection fails is kept.
async function eachEntry(dir, fn, onError = () => {}) {
  let names;
  try {
    const inside = key(fs.realpathSync(dir)) === key(path.join(fs.realpathSync(path.dirname(dir)), path.basename(dir)));
    if (!isRealDir(dir) || !inside) return;
    names = list(dir);
  } catch { return; }
  for (const name of names) {
    try { await fn(name, path.join(dir, name)); } catch (error) { onError(name, error); }
  }
}
const why = (error) => error.code || String(error.message).split('\n')[0];

// Paths that queued, running, paused or interrupted work still needs, including the task a
// discussion asks about (relatedTaskId / relatedPrs) while it runs or waits for a reply.
function inUse(state) {
  const ids = state.requests.map((r) => String(r.id).replace(/[^a-zA-Z0-9_-]/g, '')).filter(Boolean);
  const linked = state.tasks.filter((t) => state.requests.some((r) => [r.taskId, r.id, r.relatedTaskId].includes(t.id)
    || [r.pr, ...(r.relatedPrs || [])].some((p) => t.prs?.some((saved) => samePr(saved, p)))));
  const paths = new Set([...state.requests.map((r) => r.context?.worktreeRoot), ...linked.flatMap((t) => [t.folder, t.context?.worktreeRoot])]
    .filter(Boolean).map(key));
  return (p) => paths.has(key(p)) || ids.some((id) => path.basename(p).includes(id));
}

async function cleanLogs(now, removed) {
  for (const dir of [config.logsDir, path.join(config.root, 'tmp')]) {
    await eachEntry(dir, (name, file) => {
      if (LIVE_LOGS.includes(name)) {
        // The file logger reopens the log by name on each write, so renaming rotates it.
        try { if (fs.statSync(file).size > ROTATE_BYTES) fs.renameSync(file, `${file}.1`); } catch { /* busy; next pass */ }
      } else if (ageDays(file, now) > DAYS.logs && remove(file)) removed.logs += 1;
    });
  }
}

async function cleanMedia(state, busy, now, removed) {
  // Only folders the runner made: tracked task folders and discussion folders.
  // Unknown folders (hand-made, or runs that never finished) are left alone.
  const ours = new Set(state.tasks.filter((t) => t.folder).map((t) => key(t.folder)));
  await eachEntry(config.evidenceRoot, (name, folder) => {
    if (!(ours.has(key(folder)) || name.startsWith('discussion-')) || busy(folder) || !isRealDir(folder)) return;
    for (const item of list(folder)) {
      const file = path.join(folder, item);
      try {
        if (info(file)?.isSymbolicLink() !== false) continue;
        if ((MEDIA_DIRS.includes(item) || MEDIA_FILE.test(item)) && ageDays(file, now) > DAYS.media && remove(file)) removed.media += 1;
      } catch { /* unreadable: keep it */ }
    }
  });
}

async function unsavedWork(dir, git) {
  let where = 'the folder';
  try {
    // Engines leave build and test logs beside FE and BE; any other file may be someone's work.
    const extra = list(dir).filter((name) => !['FE', 'BE'].includes(name) && !/\.log$/i.test(name));
    if (extra.length) return `has files outside FE and BE (${extra.slice(0, 3).join(', ')})`;
    for (const repo of ['FE', 'BE']) {
      where = repo;
      const sub = path.join(dir, repo);
      if (!info(sub)) continue;
      // git walks up to a parent repository when a folder is not its own worktree; that status says nothing about this folder.
      const top = await git(['rev-parse', '--show-toplevel'], sub);
      if (key(top) !== key(sub)) return `${repo} is not its own git worktree`;
      // Every change counts, lockfiles too, and untracked files whatever status.showUntrackedFiles says.
      const changed = (await git(['status', '--porcelain', '--untracked-files=all'], sub)).split('\n').filter(Boolean).map((line) => line.slice(3));
      if (changed.length) return `${repo} has uncommitted changes (${changed.slice(0, 3).join(', ')}${changed.length > 3 ? ', ...' : ''})`;
      if (await git(['rev-list', '-n1', 'HEAD', '--not', '--remotes'], sub)) return `${repo} has unpushed commits`;
    }
    return null;
  } catch (error) {
    return `${where} could not be checked (${why(error)})`;
  }
}

async function cleanWorktrees(state, now, git, removed, kept) {
  const owners = (dir) => state.tasks.filter((t) => t.context?.worktreeRoot && key(t.context.worktreeRoot) === key(dir));
  // The folder's own time plus its tasks' activity: walking node_modules would take minutes.
  const lastUsed = (dir) => Math.max(info(dir).mtimeMs, ...owners(dir)
    .flatMap((t) => [t.startedAt, ...(t.activity || []).map((a) => a.at)]).map((d) => Date.parse(d) || 0));
  // Only worktrees a saved task records (folder names are job ids). Folders made by hand are
  // never touched; a job folder no task owns is only reported. A link or junction is never entered.
  await eachEntry(path.join(config.projects, 'worktrees'), async (id, dir) => {
    if (!/^\d+$/.test(id) || !isRealDir(dir) || inUse(state)(dir) || (now - lastUsed(dir)) / DAY < DAYS.worktrees) return;
    if (!owners(dir).length) {
      kept.push(`${id}: no saved task owns it; delete it by hand if you no longer need it`);
      return;
    }
    const reason = await unsavedWork(dir, git);
    // Re-check: a job may have claimed this worktree while git was running.
    if (reason) kept.push(`${id}: ${reason}`);
    if (reason || inUse(state)(dir)) return;
    try {
      await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 3 });
      removed.worktrees.push(id);
    } catch (error) {
      kept.push(`${id}: could not delete (${why(error)})`);
    }
  }, (id, error) => { if (/^\d+$/.test(id)) kept.push(`${id}: could not be checked (${why(error)})`); });
  if (removed.worktrees.length) for (const repo of config.repos) await git(['worktree', 'prune'], repo.dir).catch(() => {});
}

async function cleanup(state, { now = Date.now(), git = runGit } = {}) {
  const removed = { logs: 0, media: 0, worktrees: [] };
  const kept = [];
  await cleanLogs(now, removed);
  await cleanMedia(state, inUse(state), now, removed);
  await cleanWorktrees(state, now, git, removed, kept);
  return { removed, kept };
}

// Slack text; empty when a scheduled pass removed and kept nothing, so quiet days post nothing.
function summary({ removed, kept }, always = false) {
  const parts = [
    removed.worktrees.length && `${removed.worktrees.length} idle worktree(s) (${removed.worktrees.join(', ')})`,
    removed.media && `${removed.media} evidence media item(s) older than ${DAYS.media} days`,
    removed.logs && `${removed.logs} log/tmp file(s) older than ${DAYS.logs} days`,
  ].filter(Boolean);
  if (!parts.length && !kept.length && !always) return '';
  return [`Cleanup removed ${parts.join('; ') || 'nothing'}.`,
    ...(kept.length ? [`Kept ${kept.length} idle worktree(s); check them and delete by hand if unneeded:`, ...kept.map((k) => `- ${k}`)] : [])].join('\n');
}

module.exports = { cleanup, summary, DAYS };
