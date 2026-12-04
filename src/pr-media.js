// Puts screenshots on GitHub PRs. GitHub's API has no image upload, so images go to a
// public <login>/pr-media repo through `gh` (works on any machine signed in to gh, no browser)
// and the PR links them. Videos stay local in Video/.
// Runs in the runner, not the engine: agents still never comment on GitHub.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { config } = require('./config');
const { realGh } = require('./prs');

const MEDIA_REPO = 'pr-media';
const IMAGE = /\.(png|jpe?g|gif|webp)$/i;
// Placeholders from the AGENTS.md PR body template; filled once, so resumes never duplicate.
const TASK_SLOT = '(Original task screenshot to be added here.)';
const SHOTS_SLOT = '(Screenshots to be added.)';
// Runner-made CI/test images are posted to Slack, not the PR.
const isEvidenceShot = (name) => IMAGE.test(name) && !/^checks-|^tests\.png$/i.test(name);
const isNotFound = (error) => /HTTP 404|Not Found/i.test(error.message);
const hashOf = (file) => createHash('sha1').update(fs.readFileSync(file)).digest('hex').slice(0, 10);

// Each write gets its own temp file, so concurrent uploads never delete each other's input.
async function withTempFile(ext, content, use) {
  const file = path.join(os.tmpdir(), `pr-media-${randomUUID()}${ext}`);
  fs.writeFileSync(file, content);
  try { return await use(file); } finally { fs.rmSync(file, { force: true }); }
}

function makePrMedia(gh = realGh) {
  const repoSlug = () => `${config.ghLogin}/${MEDIA_REPO}`;
  const prSlug = (pr) => config.repos.find((r) => r.key === pr.repo)?.slug;
  let branchReady;

  const defaultBranch = async (signal) => (await gh(['api', `repos/${repoSlug()}`, '--jq', '.default_branch'], { signal })).trim();
  // Resolves the repo's default branch, creating the repo only when GitHub says it does not exist.
  // Created on first use, so a fresh machine (or the VM) needs no manual setup.
  function ensureRepo(signal) {
    branchReady ||= defaultBranch(signal)
      .catch(async (error) => {
        if (!isNotFound(error)) throw error;
        signal?.throwIfAborted();
        await gh(['repo', 'create', repoSlug(), '--public', '--description', 'Screenshots linked from pull requests'], { signal });
        return defaultBranch(signal);
      })
      .then((branch) => branch || 'main')
      .catch((error) => { branchReady = null; throw error; });
    return branchReady;
  }

  // Content-addressed path: re-uploading the same image reuses the same URL.
  async function upload(file, prefix, signal) {
    const branch = await ensureRepo(signal);
    signal?.throwIfAborted();
    const bytes = fs.readFileSync(file);
    const name = `${prefix}/${hashOf(file)}-${path.basename(file).replace(/[^\w.-]/g, '_')}`;
    const api = `repos/${repoSlug()}/contents/${name}`;
    const payload = JSON.stringify({ message: `Add ${name}`, branch, content: bytes.toString('base64') });
    // Base64 images exceed the Windows command-line limit, so the body goes through a file.
    await withTempFile('.json', payload, (input) => gh(['api', '-X', 'PUT', api, '--input', input], { signal })).catch(async (error) => {
      signal?.throwIfAborted();
      // A failed PUT is fine only if this exact path is already there (same hash, same bytes).
      await gh(['api', `${api}?ref=${branch}`, '--jq', '.sha'], { signal }).catch(() => { throw error; });
    });
    return `https://raw.githubusercontent.com/${repoSlug()}/${branch}/${name}`;
  }

  const imgs = (urls, width) => urls.map((u) => `<img width="${width}" alt="${path.basename(u)}" src="${u}" />`).join('\n');
  const list = (dir, keep) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter(keep).sort().map((f) => path.join(dir, f)) : []);
  const readBody = async (pr, signal) => JSON.parse(await gh(['pr', 'view', String(pr.number), '-R', prSlug(pr), '--json', 'body'], { signal })).body || '';

  // New task: fill the "Original task" and "Screenshots" placeholders of each PR body.
  // signal: the run's Stop signal; nothing is published to a PR once it fires.
  async function attachTaskMedia(prs, folder, { signal } = {}) {
    const taskShots = list(folder, (f) => /^task(-\d+)?\./.test(f) && IMAGE.test(f));
    const shots = list(path.join(folder, 'Images'), isEvidenceShot);
    if (!taskShots.length && !shots.length) return 'No screenshots to attach.';
    const out = [];
    for (const pr of prs) {
      const prefix = `${pr.repo}-${pr.number}`;
      const wanted = await readBody(pr, signal);
      const fillTask = taskShots.length && wanted.includes(TASK_SLOT);
      const fillShots = shots.length && wanted.includes(SHOTS_SLOT);
      if (!fillTask && !fillShots) { out.push(`#${pr.number}: screenshot sections already filled, left as is.`); continue; }
      const taskHtml = fillTask ? imgs(await Promise.all(taskShots.map((f) => upload(f, prefix, signal))), 650) : '';
      const shotsHtml = fillShots ? imgs(await Promise.all(shots.map((f) => upload(f, prefix, signal))), 600) : '';
      // Re-read after the slow uploads and edit that copy, so edits made meanwhile are kept.
      // ponytail: gh has no conditional PR edit, so a change in the last second can still be lost.
      let body = await readBody(pr, signal);
      if (fillTask) body = body.replace(TASK_SLOT, taskHtml);
      if (fillShots) body = body.replace(SHOTS_SLOT, shotsHtml);
      signal?.throwIfAborted();
      await withTempFile('.md', body, (file) => gh(['pr', 'edit', String(pr.number), '-R', prSlug(pr), '--body-file', file], { signal }));
      out.push(`#${pr.number}: attached ${fillTask ? taskShots.length : 0} task and ${fillShots ? shots.length : 0} result screenshot(s).`);
    }
    return out.join('\n');
  }

  // Fix run: post screenshots this run produced (newer than sinceMs and not already posted,
  // by content hash) as one PR comment. Returns the hashes posted, for the caller to persist.
  async function commentFixShots(pr, folder, sinceMs, heading, postedHashes = [], { signal } = {}) {
    const shots = list(path.join(folder, 'Images'), isEvidenceShot)
      .filter((f) => fs.statSync(f).mtimeMs >= sinceMs && !postedHashes.includes(hashOf(f)));
    if (!shots.length) return { text: '', hashes: [] };
    const hashes = shots.map(hashOf);
    // Same images, same marker: if GitHub took the comment but the reply was lost, a retry finds it.
    const marker = `<!-- pr-media:${[...hashes].sort().join('-')} -->`;
    const existing = await gh(['api', `repos/${prSlug(pr)}/issues/${pr.number}/comments`, '--paginate', '--jq', '.[].body'], { signal });
    if (existing.includes(marker)) return { text: '', hashes };
    const urls = await Promise.all(shots.map((f) => upload(f, `${pr.repo}-${pr.number}`, signal)));
    signal?.throwIfAborted();
    await withTempFile('.md', `${heading}\n\n${imgs(urls, 600)}\n${marker}\n`, (file) => gh(['pr', 'comment', String(pr.number), '-R', prSlug(pr), '--body-file', file], { signal }));
    return { text: `Posted ${shots.length} screenshot(s) as a comment on #${pr.number}.`, hashes };
  }

  return { attachTaskMedia, commentFixShots };
}

module.exports = { makePrMedia, isEvidenceShot, TASK_SLOT, SHOTS_SLOT, ...makePrMedia() };
