const test = require('node:test');
const assert = require('node:assert/strict');
const { summarizePrs } = require('../src/check-prs');
const { makePrs } = require('../src/prs');

// PRs count as the owner's by author login or by the owner's "Alex ..." / "Alex_..." naming.
const ownerConfig = require('../src/config');
ownerConfig.setOwner('Alex');
ownerConfig.config.ghLogin = 'alex-gh';

const pr = (over) => ({
  repo: 'FE', number: 5639, title: 'Alex Restore Reset Password', mergeable: 'MERGEABLE',
  reviewDecision: 'REVIEW_REQUIRED', newComments: 0, failingChecks: [], ...over,
});
const noDev = { FE: [], BE: [] };

test('conflict-only context makes one lightweight query without reviews or failed logs', async () => {
  const calls = [];
  const prs = makePrs(async args => {
    calls.push(args);
    assert.equal(args.at(-1), 'title,headRefName,mergeable');
    return JSON.stringify({ title: 'Task', headRefName: 'Alex_task', mergeable: 'CONFLICTING' });
  });
  const context = await prs.prContext('FE', 123, { conflictsOnly: true });
  assert.equal(calls.length, 1);
  assert.match(context, /Mergeable: CONFLICTING/);
});

test('checks from the same failed workflow download its logs only once', async () => {
  let logCalls = 0;
  const prs = makePrs(async args => {
    if (args[0] === 'api') return '[]';
    if (args[0] === 'run') { logCalls += 1; return 'failure details'; }
    return JSON.stringify({ title: 'Task', headRefName: 'Alex_task', mergeable: 'MERGEABLE', reviews: [], comments: [],
      statusCheckRollup: [1, 2].map(i => ({ name: `job ${i}`, conclusion: 'FAILURE', detailsUrl: `https://github.com/o/r/actions/runs/123/job/${i}` })) });
  });
  const context = await prs.prContext('FE', 123);
  assert.equal(logCalls, 1);
  assert.match(context, /job 1/);
  assert.match(context, /job 2/);
  assert.match(context, /failure details/);
});

test('merge conflicts get a fix suggestion', () => {
  const s = summarizePrs([pr({ mergeable: 'CONFLICTING' })], noDev);
  assert.match(s, /merge conflicts/);
  assert.match(s, /`resolve conflicts pr 5639`/);
  assert.match(s, /<https:\/\/github\.com\/OneCommunityGlobal\/HighestGoodNetworkApp\/pull\/5639\|FE #5639>/);
});

test('changes requested and new comments are listed', () => {
  const s = summarizePrs([pr({ mergeable: 'CONFLICTING', reviewDecision: 'CHANGES_REQUESTED', newComments: 2 })], noDev);
  assert.match(s, /changes requested/);
  assert.match(s, /2 new comments/);
  assert.match(s, /`fix pr 5639`/);
});

test('a matching failed check name does not prove the PR failure is pre-existing', () => {
  const s = summarizePrs([pr({ failingChecks: ['test'] })], { FE: ['test'], BE: [] });
  assert.match(s, /also failing on development/);
  assert.match(s, /fix pr 5639/);
});

test('a clean PR shows OK', () => {
  assert.match(summarizePrs([pr({})], noDev), /FE #5639>.*: OK/);
});

test('no open PRs', () => {
  assert.match(summarizePrs([], noDev), /No open PRs/);
});

test('findPr returns every repo that has that number', async () => {
  const gh = async (args) => {
    const slug = args[args.indexOf('-R') + 1];
    return JSON.stringify({
      number: 2335, url: `https://github.com/${slug}/pull/2335`, headRefName: `b-${slug}`, state: 'OPEN', isDraft: true,
    });
  };
  const found = await makePrs(gh).findPr(2335);
  assert.deepEqual(found.map((p) => p.repo), ['FE', 'BE']);
  assert.equal(found[1].branch, 'b-OneCommunityGlobal/HGNRest');
});

test('findPr skips repos where the PR does not exist', async () => {
  const gh = async (args) => {
    if (args.includes('OneCommunityGlobal/HGNRest')) throw new Error('no pull requests found');
    return JSON.stringify({ number: 5846, url: 'u', headRefName: 'b', state: 'OPEN', isDraft: true });
  };
  const found = await makePrs(gh).findPr(5846);
  assert.deepEqual(found.map((p) => p.repo), ['FE']);
});

test('bots do not count as review comments', () => {
  const { isBot } = require('../src/prs');
  assert.equal(isBot('sonarqubecloud'), true);
  assert.equal(isBot('netlify'), true);
  assert.equal(isBot('github-actions[bot]'), true);
  assert.equal(isBot('someone', 'Bot'), true);
  assert.equal(isBot('jae-reviewer', 'User'), false);
  assert.equal(isBot(undefined), true);
});

test('GitHub search dates have no milliseconds', () => {
  const { searchDate } = require('../src/prs');
  assert.equal(searchDate('2026-11-13T21:04:05.123Z'), '2026-11-13T21:04:05Z');
});

test('waitForChecks polls until GitHub has registered checks', async () => {
  let calls = 0;
  // Pending checks make `gh pr checks` exit non-zero, so the runner reads the rollup instead.
  const gh = async (args) => {
    calls += 1;
    assert.ok(args.includes('statusCheckRollup'));
    return JSON.stringify({ statusCheckRollup: calls < 3 ? [] : [{ name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS' }] });
  };
  const ok = await makePrs(gh).waitForChecks('FE', 5846, { pollMs: 1, maxPolls: 10 });
  assert.equal(ok.status, 'passed');
  assert.equal(calls, 3);
});

test('waitForChecks gives up after maxPolls', async () => {
  const gh = async () => JSON.stringify({ statusCheckRollup: [] });
  assert.equal((await makePrs(gh).waitForChecks('FE', 1, { pollMs: 1, maxPolls: 2 })).status, 'missing');
});


test('CI errors, unknown results and cancellation cannot become passing checks', async () => {
  const { checkStatus } = require('../src/prs');
  assert.equal(checkStatus([{ status: 'IN_PROGRESS' }]).status, 'pending');
  assert.equal(checkStatus([{ conclusion: 'ACTION_REQUIRED' }]).status, 'failed');
  assert.equal(checkStatus([{ conclusion: 'STARTUP_FAILURE' }]).status, 'failed');
  assert.equal(checkStatus([{ state: 'SUCCESS' }, { conclusion: 'SKIPPED' }]).status, 'passed');
  await assert.rejects(makePrs(async () => { throw new Error('offline'); }).waitForChecks('FE', 1), /offline/);
  const controller = new AbortController();
  const waiting = makePrs(async () => JSON.stringify({ statusCheckRollup: [] }))
    .waitForChecks('FE', 1, { pollMs: 10000, signal: controller.signal });
  controller.abort();
  await assert.rejects(waiting, { name: 'AbortError' });
});


test('unknown mergeability is not reported as OK', () => {
  const summary = summarizePrs([pr({ mergeable: 'UNKNOWN' })], noDev);
  assert.match(summary, /mergeability not available/);
  assert.doesNotMatch(summary, /: OK/);
});


test('all review comment pages are included in PR context and status checks', async () => {
  const pages = [[{ user: { login: 'reviewer', type: 'User' }, created_at: '2026-11-13T12:00:00Z', path: 'a.js', line: 1, body: 'First page' }],
    [{ user: { login: 'reviewer', type: 'User' }, created_at: '2026-11-13T12:00:00Z', path: 'b.js', line: 2, body: 'Second page' }]];
  const gh = async (args) => {
    if (args[0] === 'api') {
      assert.ok(args.includes('--paginate'));
      assert.ok(args.includes('--slurp'));
      return JSON.stringify(pages);
    }
    if (args[1] === 'list') return JSON.stringify([{ number: 123, title: 'Alex Task' }]);
    return JSON.stringify({ number: 123, title: 'Task', headRefName: 'Alex_task', mergeable: 'MERGEABLE',
      reviews: [], comments: [], statusCheckRollup: [], commits: [{ committedDate: '2026-11-12T12:00:00Z' }] });
  };
  const prs = makePrs(gh);
  const context = await prs.prContext('FE', 123);
  assert.match(context, /First page/);
  assert.match(context, /Second page/);
  const statuses = await prs.listMyOpenPrs();
  assert.ok(statuses.length > 0);
  assert.ok(statuses.every((p) => p.newComments === 2));
});

test('PR context marks feedback newer than the last commit and leaves out bots', async () => {
  const prs = makePrs(async (args) => {
    if (args[0] === 'api') return JSON.stringify([[
      { user: { login: 'reviewer', type: 'User' }, created_at: '2026-11-20T00:00:00Z', path: 'a.js', line: 3, body: 'Rename this' },
      { user: { login: 'sonarqubecloud[bot]', type: 'Bot' }, created_at: '2026-11-20T00:00:00Z', path: 'a.js', line: 4, body: 'Code smell' },
    ]]);
    return JSON.stringify({ title: 'Task', headRefName: 'Alex_task', mergeable: 'MERGEABLE', reviewDecision: 'CHANGES_REQUESTED', statusCheckRollup: [],
      commits: [{ committedDate: '2026-11-15T00:00:00Z' }],
      reviews: [{ author: { login: 'reviewer' }, state: 'CHANGES_REQUESTED', submittedAt: '2026-11-10T00:00:00Z', body: 'Old ask, already pushed' }],
      comments: [{ author: { login: 'netlify' }, createdAt: '2026-11-20T00:00:00Z', body: 'Deploy preview ready' }] });
  });
  const context = await prs.prContext('FE', 123);
  assert.match(context, /reviewer on a\.js:3 \[new since last commit\]: Rename this/);
  assert.match(context, /reviewer \(CHANGES_REQUESTED\): Old ask/, 'older feedback stays, unmarked');
  assert.doesNotMatch(context, /Code smell|Deploy preview/);
});

test('batch discovery restricts writes to the configured author, not another Alex title', async () => {
  const calls = [];
  const gh = async (args) => {
    calls.push(args);
    if (args[0] === 'api') return '[]';
    if (args[1] === 'list') return JSON.stringify([
      { number: 1, title: 'Alex task', author: { login: 'somebody-else' }, headRefName: 'Alex_other' },
      { number: 2, title: 'My task', author: { login: 'alex-gh' }, headRefName: 'Alex_mine', url: 'pr-url', isDraft: false },
    ]);
    assert.equal(args[2], '2');
    return JSON.stringify({ number: 2, title: 'My task', mergeable: 'CONFLICTING', reviewDecision: '', comments: [], reviews: [], commits: [], statusCheckRollup: [] });
  };
  const found = await makePrs(gh).listMyOpenPrs({ authorOnly: true });
  assert.ok(found.length > 0);
  assert.ok(found.every(p => p.number === 2 && p.branch === 'Alex_mine' && p.author === 'alex-gh'));
  assert.ok(calls.filter(args => args[1] === 'list').every(args => args.includes('--author')));
});

test('pending and unregistered checks are not called OK or sent for automatic fixes', () => {
  const { needsFix } = require('../src/check-prs');
  for (const ciStatus of ['pending', 'missing']) {
    const item = pr({ ciStatus });
    assert.doesNotMatch(summarizePrs([item], noDev), /: OK/);
    assert.equal(needsFix(item), false);
  }
});

test('stopping the queued-PR recheck aborts lookup instead of treating it as a missing PR', async () => {
  const controller = new AbortController(); controller.abort();
  let calls = 0;
  const prs = makePrs(async (_, { signal }) => { calls += 1; signal.throwIfAborted(); });
  await assert.rejects(prs.findPr(123, { signal: controller.signal }), { name: 'AbortError' });
  assert.equal(calls, 1);
});
