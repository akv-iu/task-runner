// Read-only GitHub queries through the real gh (never the guarded one; nothing here writes).
const { execFile } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { config } = require('./config');
const { findReal } = require('./guard');

const realGh = (args, { signal, timeout = 60000 } = {}) =>
  new Promise((resolve, reject) => {
    execFile(findReal('gh', config.binDir), args, { maxBuffer: 32 * 1024 * 1024, windowsHide: true, signal, timeout }, (err, out, errOut) =>
      err ? reject(Object.assign(err, { message: errOut || err.message })) : resolve(out),
    );
  });

const FAILED = new Set(['FAILURE', 'ERROR', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED', 'STARTUP_FAILURE']);
// CI and preview bots comment on every PR; they are not review feedback.
const BOT_LOGINS = new Set(['sonarqubecloud', 'sonarcloud', 'netlify', 'vercel', 'codecov', 'github-actions', 'dependabot']);
const isBot = (login, type) => !login || type === 'Bot' || /\[bot\]$/i.test(login) || BOT_LOGINS.has(login.toLowerCase());
// GitHub search wants ISO dates without milliseconds.
const searchDate = (iso) => iso.replace(/\.\d{3}Z$/, 'Z');
const sleep = (ms, signal) => delay(ms, undefined, { signal });
// Authored by the owner, or named by the owner's convention: "<First> Title" and "<First>_branch".
const isMine = (p) => p.author?.login === config.ghLogin || Boolean(config.owner?.first
  && (p.title?.startsWith(`${config.owner.first} `) || p.headRefName?.startsWith(config.owner.branchPrefix)));

function checkStatus(checks) {
  if (!Array.isArray(checks)) throw new Error('GitHub returned an invalid check list');
  if (!checks.length) return { status: 'missing', checks };
  if (checks.some((c) => FAILED.has(c.conclusion || c.state))) return { status: 'failed', checks };
  const passed = checks.every((c) => ['SUCCESS', 'NEUTRAL', 'SKIPPED'].includes(c.conclusion || c.state));
  return { status: passed ? 'passed' : 'pending', checks };
}

function makePrs(gh = realGh) {
  const json = async (args, options) => JSON.parse(await gh(args, options));

  async function findPr(number, options) {
    const found = [];
    for (const repo of config.repos) {
      try {
        const p = await json(['pr', 'view', String(number), '-R', repo.slug, '--json', 'number,url,headRefName,state,isDraft'], options);
        found.push({ repo: repo.key, number: p.number, url: p.url, branch: p.headRefName, state: p.state, isDraft: p.isDraft });
      } catch (error) {
        if (error.name === 'AbortError') throw error;
        // not in this repo
      }
    }
    return found;
  }

  // Comments and reviews from others, newer than the PR's last commit.
  async function newComments(slug, number, lastCommitAt, options) {
    const since = new Date(lastCommitAt);
    const fresh = (when, who, type) => who !== config.ghLogin && !isBot(who, type) && new Date(when) > since;
    const v = await json(['pr', 'view', String(number), '-R', slug, '--json', 'comments,reviews'], options);
    const inline = (await json(['api', `repos/${slug}/pulls/${number}/comments`, '--paginate', '--slurp'], options)).flat();
    return (
      v.comments.filter((c) => fresh(c.createdAt, c.author?.login)).length +
      v.reviews.filter((r) => r.body && fresh(r.submittedAt, r.author?.login)).length +
      inline.filter((c) => fresh(c.created_at, c.user?.login, c.user?.type)).length
    );
  }

  async function listMyOpenPrs({ authorOnly = false, signal } = {}) {
    const out = [];
    for (const repo of config.repos) {
      // List with light fields only (heavy fields across ~300 open PRs exceed GitHub's
      // GraphQL node limit), then fetch details for the owner's PRs one by one.
      signal?.throwIfAborted();
      const all = await json(['pr', 'list', '-R', repo.slug, '--state', 'open', ...(authorOnly ? ['--author', config.ghLogin] : []),
        '--limit', authorOnly ? '1000' : '300', '--json', 'number,title,author,headRefName,url,isDraft'], { signal });
      const fields = 'number,title,mergeable,reviewDecision,statusCheckRollup,commits';
      for (const mine of all.filter(p => authorOnly ? p.author?.login === config.ghLogin : isMine(p))) {
        signal?.throwIfAborted();
        let p = await json(['pr', 'view', String(mine.number), '-R', repo.slug, '--json', fields], { signal });
        if (p.mergeable === 'UNKNOWN') {
          // GitHub computes mergeability lazily; ask once more.
          await sleep(3000, signal);
          p = { ...p, ...(await json(['pr', 'view', String(p.number), '-R', repo.slug, '--json', 'mergeable'], { signal })) };
        }
        const lastCommitAt = p.commits.at(-1)?.committedDate || 0;
        out.push({
          repo: repo.key,
          number: p.number,
          title: p.title,
          author: mine.author?.login, branch: mine.headRefName, url: mine.url, isDraft: mine.isDraft, state: 'OPEN',
          mergeable: p.mergeable,
          reviewDecision: p.reviewDecision,
          ciStatus: checkStatus(p.statusCheckRollup).status,
          newComments: await newComments(repo.slug, p.number, lastCommitAt, { signal }),
          failingChecks: [...new Set(p.statusCheckRollup.filter((c) => FAILED.has(c.conclusion || c.state)).map((c) => c.name || c.context))],
        });
      }
    }
    return out;
  }

  // Failing job names from the latest run of each workflow on development, per repo.
  async function devFailingChecks() {
    const result = {};
    for (const repo of config.repos) {
      const runs = await json(['run', 'list', '-R', repo.slug, '--branch', 'development', '--limit', '20', '--json', 'databaseId,workflowName,conclusion,status']);
      const latest = new Map();
      runs.filter((r) => r.status === 'completed').forEach((r) => latest.has(r.workflowName) || latest.set(r.workflowName, r));
      const names = [];
      for (const r of latest.values()) {
        if (r.conclusion === 'success') continue;
        const { jobs } = await json(['run', 'view', String(r.databaseId), '-R', repo.slug, '--json', 'jobs']);
        jobs.filter((j) => j.conclusion !== 'success' && j.conclusion !== 'skipped').forEach((j) => names.push(j.name));
      }
      result[repo.key] = names;
    }
    return result;
  }

  // Everything on a PR an engine needs to fix it, as plain text.
  async function prContext(repoKey, number, options = {}) {
    const readJson = (args) => json(args, options);
    const { slug } = config.repos.find((r) => r.key === repoKey);
    const v = await readJson(['pr', 'view', String(number), '-R', slug, '--json', options.conflictsOnly
      ? 'title,headRefName,mergeable'
      : 'title,headRefName,mergeable,reviewDecision,reviews,comments,statusCheckRollup,body,commits']);
    if (options.conflictsOnly) return `Title: ${v.title}\nBranch: ${v.headRefName}\nMergeable: ${v.mergeable}\nScope: resolve merge conflicts only; unrelated reviews and CI logs were not fetched.`;
    const inline = (await readJson(['api', `repos/${slug}/pulls/${number}/comments`, '--paginate', '--slurp'])).flat();
    // Feedback after the latest commit is what still needs work; older items may already be addressed.
    const lastCommitAt = new Date(v.commits?.at(-1)?.committedDate || 0);
    const tag = (when) => (new Date(when) > lastCommitAt ? ' [new since last commit]' : '');
    const lines = [
      `Title: ${v.title}`,
      `Branch: ${v.headRefName}`,
      `Mergeable: ${v.mergeable}${v.mergeable === 'CONFLICTING' ? ' (merge origin/development into the branch and resolve)' : ''}`,
      `Review decision: ${v.reviewDecision || 'none'}`,
      'Items marked [new since last commit] arrived after the latest push; older items may already be addressed. Bot comments are left out.',
      '',
      'Reviews:',
      ...v.reviews.filter((r) => (r.body || r.state === 'CHANGES_REQUESTED') && !isBot(r.author?.login))
        .map((r) => `- ${r.author?.login} (${r.state})${tag(r.submittedAt)}: ${r.body}`),
      '',
      'Inline review comments:',
      ...inline.filter((c) => !isBot(c.user?.login, c.user?.type))
        .map((c) => `- ${c.user?.login} on ${c.path}:${c.line ?? c.original_line}${tag(c.created_at)}: ${c.body}`),
      '',
      'Discussion:',
      ...v.comments.filter((c) => !isBot(c.author?.login)).map((c) => `- ${c.author?.login}${tag(c.createdAt)}: ${c.body}`),
    ];
    const failing = v.statusCheckRollup.filter((c) => FAILED.has(c.conclusion || c.state));
    const fetchedRuns = new Set();
    if (failing.length) {
      lines.push('', 'Failing checks:');
      for (const c of failing) {
        lines.push(`- ${c.name || c.context}`);
        const runId = /\/runs\/(\d+)/.exec(c.detailsUrl || '')?.[1];
        if (runId && !fetchedRuns.has(runId)) {
          fetchedRuns.add(runId);
          const log = await gh(['run', 'view', runId, '-R', slug, '--log-failed'], options).catch(() => '');
          lines.push(log.split('\n').slice(-60).join('\n'));
        }
      }
    }
    return lines.join('\n');
  }

  async function mergedSince(iso) {
    const merged = [];
    for (const repo of config.repos) {
      const list = await json(['pr', 'list', '-R', repo.slug, '--state', 'merged', '--search', `merged:>=${searchDate(iso)}`, '--limit', '100', '--json', 'number,title,author,headRefName']);
      list.filter(isMine).forEach((p) => merged.push({ repo: repo.key, number: p.number }));
    }
    return merged;
  }

  const prDiff = (repoKey, number, options) => gh(['pr', 'diff', String(number), '-R', config.repos.find((r) => r.key === repoKey).slug], options);

  // Bounded polling, including registration delay, with cancellation between queries.
  // CI takes about 6 minutes; 15 minutes covers a queue without holding a worker slot for 40.
  async function waitForChecks(repoKey, number, { pollMs = 20000, maxPolls = 45, signal } = {}) {
    const { slug } = config.repos.find((r) => r.key === repoKey);
    let result = { status: 'missing', checks: [] };
    for (let i = 0; i < maxPolls; i += 1) {
      signal?.throwIfAborted();
      const { statusCheckRollup } = await json(['pr', 'view', String(number), '-R', slug, '--json', 'statusCheckRollup'], { signal });
      result = checkStatus(statusCheckRollup);
      if (result.status === 'passed' || result.status === 'failed') return result;
      if (i + 1 < maxPolls) await sleep(pollMs, signal);
    }
    return result;
  }

  return { findPr, listMyOpenPrs, devFailingChecks, prContext, prDiff, mergedSince, waitForChecks };
}

module.exports = { checkStatus, makePrs, realGh, isBot, searchDate, ...makePrs() };
