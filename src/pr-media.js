// Puts screenshots on GitHub PRs. GitHub's API has no image upload, so images go to a
// public <login>/pr-media repo through `gh` (works on any machine signed in to gh, no browser)
// and the PR links them. Videos stay local in Video/.
// Runs in the runner, not the engine: agents still never comment on GitHub.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { config } = require('./config');
const { realGh } = require('./prs');

const MEDIA_REPO = 'pr-media';
const IMAGE = /\.(png|jpe?g|gif|webp)$/i;
// Placeholders from the AGENTS.md PR body template; filled once, so resumes never duplicate.
const TASK_SLOT = '(Original task screenshot to be added here.)';
const SHOTS_SLOT = '(Screenshots to be added.)';
// Runner-made CI/test images are posted to Slack, not the PR.
const isEvidenceShot = (name) => IMAGE.test(name) && !/^checks-|^tests\.png$/i.test(name);

function makePrMedia(gh = realGh) {
  const repoSlug = () => `${config.ghLogin}/${MEDIA_REPO}`;
  const prSlug = (pr) => config.repos.find((r) => r.key === pr.repo)?.slug;
  let repoReady;

  // Created on first use, so a fresh machine (or the VM) needs no manual setup.
  function ensureRepo() {
    repoReady ||= gh(['repo', 'view', repoSlug(), '--json', 'name']).catch(() =>
      gh(['repo', 'create', repoSlug(), '--public', '--description', 'Screenshots linked from pull requests']))
      .catch((error) => { repoReady = null; throw error; });
    return repoReady;
  }

  // Content-addressed path: re-uploading the same image reuses the same URL.
  async function upload(file, prefix) {
    const bytes = fs.readFileSync(file);
    const hash = createHash('sha1').update(bytes).digest('hex').slice(0, 10);
    const name = `${prefix}/${hash}-${path.basename(file).replace(/[^\w.-]/g, '_')}`;
    const url = `https://raw.githubusercontent.com/${repoSlug()}/main/${name}`;
    // Base64 images exceed the Windows command-line limit, so the body goes through a file.
    const body = path.join(os.tmpdir(), `pr-media-${process.pid}-${hash}.json`);
    fs.writeFileSync(body, JSON.stringify({ message: `Add ${name}`, content: bytes.toString('base64') }));
    try {
      await gh(['api', '-X', 'PUT', `repos/${repoSlug()}/contents/${name}`, '--input', body]);
    } catch (error) {
      // 422 means this exact file is already there.
      if (!/sha|already exists|422/i.test(error.message)) throw error;
    } finally {
      fs.rmSync(body, { force: true });
    }
    return url;
  }

  const imgs = (urls, width) => urls.map((u) => `<img width="${width}" alt="${path.basename(u)}" src="${u}" />`).join('\n');
  const list = (dir, keep) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter(keep).sort().map((f) => path.join(dir, f)) : []);

  // New task: fill the "Original task" and "Screenshots" placeholders of each PR body.
  async function attachTaskMedia(prs, folder) {
    const taskShots = list(folder, (f) => /^task(-\d+)?\./.test(f) && IMAGE.test(f));
    const shots = list(path.join(folder, 'Images'), isEvidenceShot);
    if (!taskShots.length && !shots.length) return 'No screenshots to attach.';
    await ensureRepo();
    const out = [];
    for (const pr of prs) {
      const slug = prSlug(pr);
      const prefix = `${pr.repo}-${pr.number}`;
      let body = JSON.parse(await gh(['pr', 'view', String(pr.number), '-R', slug, '--json', 'body'])).body || '';
      const before = body;
      if (taskShots.length && body.includes(TASK_SLOT)) {
        body = body.replace(TASK_SLOT, imgs(await Promise.all(taskShots.map((f) => upload(f, prefix))), 650));
      }
      if (shots.length && body.includes(SHOTS_SLOT)) {
        body = body.replace(SHOTS_SLOT, imgs(await Promise.all(shots.map((f) => upload(f, prefix))), 600));
      }
      if (body === before) { out.push(`#${pr.number}: screenshot sections already filled, left as is.`); continue; }
      const file = path.join(os.tmpdir(), `pr-body-${process.pid}-${pr.number}.md`);
      fs.writeFileSync(file, body);
      try { await gh(['pr', 'edit', String(pr.number), '-R', slug, '--body-file', file]); } finally { fs.rmSync(file, { force: true }); }
      out.push(`#${pr.number}: attached ${taskShots.length} task and ${shots.length} result screenshot(s).`);
    }
    return out.join('\n');
  }

  // Fix run: post screenshots this run produced (newer than sinceMs) as one PR comment.
  async function commentFixShots(pr, folder, sinceMs, heading) {
    const shots = list(path.join(folder, 'Images'), isEvidenceShot).filter((f) => fs.statSync(f).mtimeMs >= sinceMs);
    if (!shots.length) return '';
    await ensureRepo();
    const urls = await Promise.all(shots.map((f) => upload(f, `${pr.repo}-${pr.number}`)));
    const file = path.join(os.tmpdir(), `pr-comment-${process.pid}-${pr.number}.md`);
    fs.writeFileSync(file, `${heading}\n\n${imgs(urls, 600)}\n`);
    try { await gh(['pr', 'comment', String(pr.number), '-R', prSlug(pr), '--body-file', file]); } finally { fs.rmSync(file, { force: true }); }
    return `Posted ${shots.length} screenshot(s) as a comment on #${pr.number}.`;
  }

  return { attachTaskMedia, commentFixShots };
}

module.exports = { makePrMedia, isEvidenceShot, TASK_SLOT, SHOTS_SLOT, ...makePrMedia() };
