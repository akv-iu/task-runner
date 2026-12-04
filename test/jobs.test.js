const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { load, memoryFs, flush } = require('./helpers');
const { weekRange } = require('../src/week');

function fixture({ engine, waitForChecks, prContext, choose, upload, post, fetchResponse, shotError = false, mail = false, mailError = false, prState = 'OPEN', listMyOpenPrs, checkPrs, prMedia } = {}) {
  const fs = memoryFs(), posts = [], uploads = [], runs = [], emails = [], media = [];
  const config = { root: 'D:/review', projects: 'D:/review', evidenceRoot: 'D:/review/evidence',
    slack: { channelId: 'C', botToken: 'fake' }, gmail: { sendReports: mail }, healthchecks: {}, repos: [{ key: 'FE', slug: 'o/fe' }] };
  const pr = { repo: 'FE', number: 123, branch: 'Alex_x', isDraft: true, state: prState, url: 'https://github.com/o/fe/pull/123' };
  const state = { tasks: [], save() {} };
  const { createJobs } = load('src/jobs.js', {
    'node:fs': fs, './config': { config },
    './engine': { runEngine: async (job) => {
      runs.push(job);
      if (engine) return engine(job, fs, runs);
      fs.writeFileSync(path.join(job.folder, 'result.json'), JSON.stringify({ status: 'done', title: 'Task', prs: [pr], summary: 'Fixed' }));
      return { status: 'ok' };
    } },
    './prs': { findPr: async () => [pr], prContext: prContext || (async () => 'context'), prDiff: async () => 'diff', mergedSince: async () => [], listMyOpenPrs,
      waitForChecks: waitForChecks || (async () => ({ status: 'passed', checks: [] })) },
    './test-shots': { checksScreenshot: async (_, file) => { fs.writeFileSync(file, 'image'); if (shotError) throw new Error('browser unavailable'); },
      testsSummaryImage: async (_, file) => fs.writeFileSync(file, 'image') },
    './gmail': { sendSelfReport: async (_state, report) => { emails.push(report); if (mailError) throw new Error('Mail offline'); return { status: 'sent' }; } },
    './pr-media': prMedia || {
      attachTaskMedia: async (prs, folder) => { media.push(['attach', prs.map((p) => p.number), folder]); return 'Attached screenshots.'; },
      commentFixShots: async (p, folder, _since, _heading, posted) => { media.push(['comment', p.number, posted]); return { text: 'Posted screenshot comment.', hashes: ['abc'] }; },
    },
    ...(checkPrs ? { './check-prs': checkPrs } : {}),
  }, { fetch: async () => fetchResponse || ({ ok: true, arrayBuffer: async () => new ArrayBuffer(0) }) });
  const jobs = createJobs({ state,
    client: { chat: { postMessage: async (p) => { if (post) await post(p); posts.push(p.text); return { ts: '1.0' }; } },
      files: { uploadV2: async (p) => { if (upload) await upload(p); uploads.push(p); } } },
    choices: { ask: choose || (async () => 'claude') },
  });
  return { jobs, state, fs, config, pr, posts, uploads, runs, emails, media };
}
const message = { ts: '123.456', thread_ts: '100.000', files: [] };

test('check prs answers at once, before GitHub has replied', async () => {
  let reply;
  const github = new Promise((resolve) => { reply = resolve; });
  const f = fixture({ checkPrs: { needsFix: () => false, runCheckPrs: () => github } });
  const done = f.jobs.runCheck('100.000');
  await flush();
  assert.equal(f.posts.length, 1, 'one reply while GitHub is still answering');
  assert.match(f.posts[0], /Checking your open PRs/);
  reply('*PR check*: No open PRs.');
  await done;
  assert.equal(f.posts.at(-1), '*PR check*: No open PRs.');
});

test('ready commands cannot change GitHub state or upload evidence', async () => {
  const f = fixture();
  await f.jobs.runReady(message, f.pr);
  assert.ok(f.posts.some(text => text.includes('Marking PRs ready is disabled')));
  assert.equal(f.runs.length, 0);
  assert.equal(f.uploads.length, 0);
});

test('conflict maintenance skips unrelated context and CI polling', async () => {
  let contextOptions, checkOptions;
  const f = fixture({
    prContext: async (_, __, options) => { contextOptions = options; return 'conflicts'; },
    waitForChecks: async (_, __, options) => { checkOptions = options; return { status: 'pending', checks: [] }; },
  });
  await f.jobs.runFix(message, f.pr, 'Resolve merge conflicts only.', 'claude');
  assert.equal(contextOptions.conflictsOnly, true);
  assert.equal(checkOptions.maxPolls, 1);
  assert.equal(f.runs[0].maintenance, true);
  assert.ok(f.posts.some(p => p.includes('checks pending; use check prs later')));
  assert.ok(!f.posts.some(p => p.includes('checks passed')));
});

test('new task delivery still waits for CI', async () => {
  let checkOptions;
  const f = fixture({ waitForChecks: async (_, __, options) => { checkOptions = options; return { status: 'passed', checks: [] }; } });
  await f.jobs.runTask({ ...message, files: [{ name: 'task.png', mimetype: 'image/png', url_private_download: 'https://files.slack.com/test' }] }, 'claude');
  assert.equal(checkOptions.maxPolls, undefined);
  assert.ok(f.posts.some(p => p.startsWith('Waiting for GitHub checks')));
});

test('new task attaches the Slack screenshot and results to the PR', async () => {
  const f = fixture();
  await f.jobs.runTask({ ...message, files: [{ name: 'task.png', mimetype: 'image/png', url_private_download: 'https://files.slack.com/test' }] }, 'claude');
  assert.equal(JSON.stringify(f.media.map(([kind, prs]) => [kind, prs])), JSON.stringify([['attach', [123]]]));
  assert.ok(f.posts.includes('Attached screenshots.'));
});

test('a failed screenshot upload is reported and does not fail the task', async () => {
  const f = fixture({ prMedia: { attachTaskMedia: async () => { throw new Error('gh offline'); }, commentFixShots: async () => '' } });
  await f.jobs.runTask({ ...message, files: [{ name: 'task.png', mimetype: 'image/png', url_private_download: 'https://files.slack.com/test' }] }, 'claude');
  assert.ok(f.posts.includes('Could not attach screenshots to GitHub: gh offline'));
  assert.ok(f.posts.some((p) => p.startsWith('Evidence:')));
});

test('a fix remembers posted screenshots so the next run skips them', async () => {
  const f = fixture();
  await f.jobs.runFix(message, f.pr, '', 'claude');
  await f.jobs.runFix({ ...message, resumed: true }, f.pr, '', 'claude');
  const comments = f.media.filter(([kind]) => kind === 'comment');
  assert.equal(JSON.stringify(comments.map(([, , posted]) => posted)), JSON.stringify([[], ['abc']]));
});

test('a failed fix screenshot upload is not remembered, so the next run retries it', async () => {
  const seen = [];
  const f = fixture({ prMedia: { attachTaskMedia: async () => '', commentFixShots: async (_p, _f, _s, _h, posted) => { seen.push(posted); throw new Error('gh offline'); } } });
  await f.jobs.runFix(message, f.pr, '', 'claude');
  await f.jobs.runFix({ ...message, resumed: true }, f.pr, '', 'claude');
  assert.equal(JSON.stringify(seen), JSON.stringify([[], []]));
  assert.ok(f.posts.includes('Could not attach screenshots to GitHub: gh offline'));
});

test('a failing Slack notice about screenshots does not interrupt delivery', async () => {
  let failed = false;
  const f = fixture({ post: async ({ text }) => { if (text === 'Attached screenshots.') { failed = true; throw new Error('Slack down'); } } });
  await f.jobs.runTask({ ...message, files: [{ name: 'task.png', mimetype: 'image/png', url_private_download: 'https://files.slack.com/test' }] }, 'claude');
  assert.ok(failed);
  assert.ok(f.posts.some((p) => p.startsWith('Evidence:')));
});

test('fixing an untracked PR creates a task', async () => {
  const f = fixture();
  await f.jobs.runFix(message, f.pr, '', 'claude');
  assert.equal(f.state.tasks.length, 1);
  assert.equal(f.state.tasks[0].prs[0].number, 123);
  assert.equal(f.state.tasks[0].threadTs, '100.000');
  assert.equal(f.runs[0].allowedBranch, 'Alex_x');
  assert.ok(f.posts.some((p) => p.startsWith('Checking current GitHub status')));
});

test('CI lookup failure is reported without claiming success or losing the task', async () => {
  const f = fixture({ waitForChecks: async () => { throw new Error('GitHub offline'); } });
  await f.jobs.runFix(message, f.pr, '', 'claude');
  assert.ok(f.posts.some((p) => p.includes('checks unavailable')));
  assert.ok(!f.posts.some((p) => /checks passed/i.test(p)));
  assert.equal(f.state.tasks.length, 1);
});

test('stop cancels a pending engine fallback without launching another engine', async () => {
  let offered = false;
  const f = fixture({ engine: async () => ({ status: 'auth' }),
    choose: (_, __, ___, ____, signal) => new Promise((resolve, reject) => {
      offered = true;
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }),
  });
  const run = f.jobs.runFix(message, f.pr, '', 'claude');
  await flush(); assert.equal(offered, true);
  assert.equal(f.jobs.stop(), true);
  await assert.rejects(run, { name: 'AbortError' });
  assert.equal(f.runs.length, 1);
});

test('engine authentication failures offer login steps and remain resumable', async () => {
  let question;
  const f = fixture({ engine: async () => ({ status: 'auth', logPath: 'attempt.log' }),
    choose: async (_, text) => { question = text; return 'stop'; } });
  const result = await f.jobs.runFix(message, f.pr, '', 'claude');
  assert.match(question, /Save for recovery[\s\S]*\/login[\s\S]*resume codex/);
  assert.equal(result.status, 'blocked');
  assert.equal(result.engine, 'claude');
  assert.match(result.recovery, /Why:[\s\S]*authenticate[\s\S]*resume/);
});

test('failed engines explain recognized CLI failures without publishing raw output', async () => {
  const f = fixture({ engine: async (job, fs) => {
    fs.writeFileSync(path.join(job.folder, 'result.json'), JSON.stringify({ status: 'blocked', blockedReason: 'Saved partial work.' }));
    return { status: 'failed', logPath: 'attempt.log', output: 'unexpected argument --new xoxb-private-token' };
  } });
  const result = await f.jobs.runFix(message, f.pr, '', 'codex');
  assert.equal(result.status, 'blocked');
  assert.match(result.reason, /Saved partial work/);
  assert.match(result.reason, /CLI rejected[\s\S]*compatible version[\s\S]*resume claude/);
  assert.ok(f.posts.some(p => /compatible version/.test(p)));
  assert.ok(f.posts.every(p => !p.includes('xoxb-private-token')));
});

test('stop aborts CI polling and keeps completed PR work recorded', async () => {
  let waiting = false;
  const f = fixture({ waitForChecks: (_, __, { signal }) => new Promise((resolve, reject) => {
    waiting = true; signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  }) });
  const run = f.jobs.runFix(message, f.pr, '', 'claude');
  await flush(); assert.equal(waiting, true);
  f.jobs.stop();
  await assert.rejects(run, { name: 'AbortError' });
  assert.equal(f.state.tasks.length, 1);
});

test('failed report regeneration cannot publish an existing report', async () => {
  const f = fixture({ engine: async () => ({ status: 'failed' }) });
  f.state.tasks.push({ title: 'Task', startedAt: new Date().toISOString(), folder: 'old', summary: 'Work' });
  const report = path.join(f.config.evidenceRoot, 'reports', weekRange(new Date()).label, 'report.txt');
  f.fs.writeFileSync(report, 'This week OLD REPORT');
  const result = await f.jobs.runReport({ threadTs: '1.0' });
  assert.ok(!f.posts.some((p) => p.includes('OLD REPORT')));
  assert.ok(f.posts.some((p) => p.includes('report was not written')));
  assert.equal(result.status, 'blocked', 'report failure stays available for resume');
  assert.equal(f.state.lastReportAt, undefined);
});

test('invalid engine PR results cannot reach the tracker', async () => {
  const f = fixture({ engine: async (job, fs) => {
    fs.writeFileSync(path.join(job.folder, 'result.json'), JSON.stringify({ status: 'done', title: 'Bad', prs: [{ repo: 'FE', number: '../other' }] }));
    return { status: 'ok' };
  } });
  await f.jobs.runFix(message, f.pr, '', 'claude');
  assert.equal(f.state.tasks.length, 0);
  assert.ok(f.posts.some((p) => p.startsWith('Stopped:')));
});

module.exports = { fixture };


test('new tasks keep unique message IDs and move their evidence into the PR folder', async () => {
  const f = fixture();
  await f.jobs.runTask({ ...message, files: [{ name: 'task.png', mimetype: 'image/png', url_private_download: 'https://files.slack.com/test' }] }, 'claude');
  assert.equal(f.state.tasks[0].id, message.ts);
  assert.equal(f.state.tasks[0].threadTs, message.thread_ts);
  assert.equal(f.state.tasks[0].folder, path.join(f.config.evidenceRoot, '123'));
  assert.ok(f.fs.existsSync(path.join(f.state.tasks[0].folder, 'task.png')));
});

test('a pre-existing PR folder is not substituted for new evidence', async () => {
  const f = fixture();
  const oldFolder = path.join(f.config.evidenceRoot, '123');
  f.fs.mkdirSync(oldFolder);
  f.fs.writeFileSync(path.join(oldFolder, 'old.txt'), 'old');
  await f.jobs.runTask({ ...message, files: [{ name: 'task.png', mimetype: 'image/png' }] }, 'claude');
  assert.notEqual(f.state.tasks[0].folder, oldFolder);
  assert.ok(f.fs.existsSync(path.join(f.state.tasks[0].folder, 'task.png')));
  assert.equal(f.fs.readFileSync(path.join(oldFolder, 'old.txt')), 'old');
});

test('failed image downloads do not launch an engine', async () => {
  const f = fixture({ fetchResponse: { ok: false, status: 403 } });
  await assert.rejects(f.jobs.runTask({ ...message, files: [{ name: 'task.png', mimetype: 'image/png' }] }, 'claude'), /403/);
  assert.equal(f.runs.length, 0);
});

test('a failed screenshot cannot upload an old checks image', async () => {
  const f = fixture({ shotError: true });
  const out = path.join(f.config.evidenceRoot, '123', 'Images', 'checks-FE-123.png');
  f.fs.writeFileSync(out, 'stale');
  await f.jobs.runFix(message, f.pr, '', 'claude');
  assert.equal(f.fs.existsSync(out), false);
  assert.equal(f.uploads.length, 0);
  assert.ok(f.posts.some((p) => p.includes('screenshot unavailable')));
});


test('missing local test output cannot reuse a previous test screenshot', async () => {
  const f = fixture();
  const out = path.join(f.config.evidenceRoot, '123', 'Images', 'tests.png');
  f.fs.writeFileSync(out, 'stale');
  await f.jobs.runFix(message, f.pr, '', 'claude');
  assert.equal(f.fs.existsSync(out), false);
  assert.ok(f.posts.some((p) => p.includes('No local test summary provided')));
});


test('usage limits preserve completed test output for checkpoint recovery', async () => {
  const f = fixture({ engine: async () => ({ status: 'limit', output: 'Usage limit reached. Retry after 1 hour', logPath: 'attempt.log' }) });
  const tests = path.join(f.config.evidenceRoot, '123', 'tests.txt');
  f.fs.writeFileSync(tests, '5 tests passed before the pause');
  await assert.rejects(f.jobs.runFix({ ...message, resumed: true }, f.pr, '', 'claude'), (error) => {
    assert.equal(error.name, 'UsageLimitError');
    assert.equal(error.engine, 'claude');
    assert.ok(error.resetAt);
    return true;
  });
  assert.equal(f.fs.readFileSync(tests), '5 tests passed before the pause');
});


test('completed task emails include PR links and honest failed CI status when explicitly enabled', async () => {
  const f = fixture({ mail: true, waitForChecks: async () => ({ status: 'failed', checks: [] }) });
  await f.jobs.runFix(message, f.pr, '', 'claude');
  assert.equal(f.emails.length, 1);
  assert.equal(f.emails[0].key, `fix:${message.ts}`);
  assert.match(f.emails[0].text, /checks failed/);
  assert.match(f.emails[0].text, /github.com\/OneCommunityGlobal\/HighestGoodNetworkApp\/pull\/123/);
  assert.match(f.emails[0].text, /Evidence directory:/);
  assert.ok(f.posts.some((p) => p.includes('Report emailed')));
});

test('email delivery failure cannot lose a completed task, and sending is disabled by default', async () => {
  const f = fixture({ mail: true, mailError: true });
  await f.jobs.runFix(message, f.pr, '', 'claude');
  assert.equal(f.state.tasks.length, 1);
  assert.ok(f.posts.some((p) => p.includes('email report could not be confirmed')));
  const disabled = fixture();
  await disabled.jobs.runFix(message, disabled.pr, '', 'claude');
  assert.equal(disabled.emails.length, 0);
});

test('weekly report emails contain the generated summary and a stable content key', async () => {
  const f = fixture({ mail: true, engine: async (job, fs) => {
    fs.writeFileSync(path.join(job.folder, 'report.txt'), 'This week he fixed the task and verified the result.');
    return { status: 'ok' };
  } });
  f.state.tasks.push({ title: 'Task', startedAt: new Date().toISOString(), folder: 'old', summary: 'Work' });
  await f.jobs.runReport({ threadTs: '1.0', engine: 'claude' });
  assert.equal(f.emails.length, 1);
  assert.match(f.emails[0].key, /^report:.*:[a-f0-9]{64}$/);
  assert.match(f.emails[0].text, /This week he fixed/);
  assert.match(f.emails[0].subject, /weekly report/);
});

test('resuming result delivery never reruns a completed task or fix engine', async () => {
  for (const kind of ['task', 'fix']) {
    let fail = true;
    const f = fixture({ upload: async () => { if (fail) throw new Error('Slack unavailable'); } });
    const msg = { ...message, files: [{ name: 'task.png', mimetype: 'image/png' }] };
    const run = (input) => kind === 'task' ? f.jobs.runTask(input, 'claude') : f.jobs.runFix(input, f.pr, '', 'claude');
    await assert.rejects(run(msg), /Slack unavailable/);
    f.jobs.done(); fail = false;
    await run({ ...msg, resumed: true });
    assert.equal(f.runs.length, 1, kind);
    assert.equal(f.state.tasks.length, 1);
    assert.equal(f.uploads.length, 1);
    f.jobs.done();
    await run({ ...msg, ts: '124.456' });
    assert.equal(f.runs.length, 2, 'a different request must run the engine');
  }
});

test('new tasks and weekly summaries use medium effort', async () => {
  const f = fixture();
  await f.jobs.runTask({ ...message, files: [{ name: 'task.png', mimetype: 'image/png' }] }, 'claude');
  assert.equal(f.runs[0].effort, 'medium');
  f.jobs.done();
  await f.jobs.runReport({ threadTs: '2.000', engine: 'claude' });
  assert.equal(f.runs[1].effort, 'medium');
});

test('resuming delivery reuses the generated weekly summary', async () => {
  let fail = true;
  const f = fixture({ engine: async (job, fs) => {
    fs.writeFileSync(path.join(job.folder, 'report.txt'), 'This week he fixed a chart.');
    return { status: 'ok' };
  }, post: async (p) => { if (fail && p.text.startsWith('This week')) throw new Error('Slack unavailable'); } });
  f.state.tasks.push({ title: 'Task', startedAt: new Date().toISOString(), folder: 'old', summary: 'Work' });
  const request = {};
  await assert.rejects(f.jobs.runReport({ threadTs: '1.0', engine: 'claude', request }), /Slack unavailable/);
  f.jobs.done(); fail = false;
  await f.jobs.runReport({ threadTs: '1.0', engine: 'claude', request, resumed: true });
  assert.equal(f.runs.length, 1);
  assert.ok(f.posts.some(p => p.startsWith('This week')));
});

test('discussion inspects without writes, normalizes merged PRs into follow-ups, and caches delivery', async () => {
  let fail = true;
  const f = fixture({ prState: 'MERGED', post: async (p) => { if (fail && p.text.startsWith('Existing tests')) throw new Error('Slack offline'); },
    engine: async (job) => {
      assert.equal(job.readOnly, true);
      assert.match(job.prompt, /DISCUSSION ONLY/);
      return { status: 'ok', finalMessage: JSON.stringify({ reply: 'Existing tests need a boundary case.', proposal: { kind: 'fix', summary: 'Add the missing boundary regression.', pr: { repo: 'FE', number: 123 } } }) };
    } });
  f.state.tasks.push({ id: 'unrelated', prs: [] });
  const record = { id: '123.456', message, engine: 'claude', turns: [{ role: 'user', text: 'Are tests needed for FE #123?' }] };
  await assert.rejects(f.jobs.runDiscussion(record), /Slack offline/);
  assert.equal(record.analysis.proposal.kind, 'task');
  f.jobs.done(); fail = false;
  const outcome = await f.jobs.runDiscussion(record);
  assert.equal(outcome.status, 'waiting_reply');
  assert.equal(f.runs.length, 1);
  assert.ok(f.posts.some(p => p.includes('send exactly `implement`')));
  assert.equal(record.turns.length, 2);
});

test('approved text-only tasks use the normal draft PR and evidence pipeline', async () => {
  const f = fixture();
  await f.jobs.runTask({ ...message, text: 'Approved: add the missing boundary regression.' }, 'claude');
  assert.equal(f.runs.length, 1);
  assert.ok(!f.runs[0].readOnly);
  assert.ok(!f.runs[0].prompt.includes('screenshot is undefined'));
  assert.equal(f.state.tasks.length, 1);
});

test('a model cannot propose changing a PR absent from the supplied references', async () => {
  const f = fixture({ engine: async () => ({ status: 'ok', finalMessage: JSON.stringify({ reply: 'Findings',
    proposal: { kind: 'fix', summary: 'Change another PR', pr: { repo: 'BE', number: 999 } } }) }) });
  const record = { id: '123.456', message, engine: 'claude', turns: [{ role: 'user', text: 'Question about FE #123' }] };
  await assert.rejects(f.jobs.runDiscussion(record), /not identified in this discussion/);
  assert.equal(record.analysis, undefined);
  assert.equal(f.state.tasks.length, 0);
});

test('PowerShell BOM-prefixed results preserve the actual blocker for tasks and fixes', async () => {
  for (const kind of ['task', 'fix']) {
    const f = fixture({ engine: async (job, fs) => {
      fs.writeFileSync(path.join(job.folder, 'result.json'), '\ufeff' + JSON.stringify({
        status: 'blocked', blockedReason: 'The application regression still fails.',
      }));
      return { status: 'ok', logPath: 'run.log' };
    } });
    const outcome = kind === 'task'
      ? await f.jobs.runTask({ ...message, text: 'Fix chart' }, 'claude')
      : await f.jobs.runFix(message, f.pr, '', 'claude');
    assert.equal(outcome.reason, 'The application regression still fails.');
  }
});

test('missing or invalid task results explain the result failure instead of reporting status ok', async () => {
  for (const content of [undefined, '{bad json', '{"status":"done","prs":[]}']) {
    const f = fixture({ engine: async (job, fs) => {
      if (content) fs.writeFileSync(path.join(job.folder, 'result.json'), content);
      return { status: 'ok', logPath: 'run.log' };
    } });
    const outcome = await f.jobs.runFix(message, f.pr, '', 'claude');
    assert.match(outcome.reason, /result\.json/);
    assert.doesNotMatch(outcome.reason, /status "ok"/);
    assert.equal(f.state.tasks.length, 0);
  }
});

test('latest owner instructions reach task and fix prompts and invalidate only stale engine checkpoints', async () => {
  for (const kind of ['task', 'fix']) {
    const f = fixture();
    const msg = { ...message, text: 'Fix chart' };
    const run = input => kind === 'task' ? f.jobs.runTask(input, 'claude') : f.jobs.runFix(input, f.pr, 'Original notes', 'claude');
    await run(msg); f.jobs.done();
    const followups = [{ ts: 'new', text: 'Create PR; I will capture evidence.', files: [] }];
    await run({ ...msg, resumed: true, followups }); f.jobs.done();
    assert.equal(f.runs.length, 2);
    assert.match(f.runs[1].prompt, /Create PR; I will capture evidence\./);
    await run({ ...msg, resumed: true, followups });
    assert.equal(f.runs.length, 2, 'delivery recovery must reuse the latest completed engine');
  }
});

test('evidence-only work preserves the completed task and retries delivery without recording twice', async () => {
  let failDelivery = true;
  const f = fixture({ post: async p => {
    if (failDelivery && p.text.startsWith('Evidence saved for')) throw new Error('Slack offline');
  }, engine: async (job, fs) => {
    assert.match(job.prompt, /EVIDENCE ONLY/);
    assert.match(job.prompt, /Do not edit application source, commit, push/);
    assert.match(job.prompt, /saved\/workspace/);
    assert.ok(!job.readOnly);
    fs.writeFileSync(path.join(job.folder, 'evidence-result-123456.json'), JSON.stringify({
      status: 'done', title: 'Task', prs: [{ repo: 'FE', number: 123 }], summary: 'Light/dark screenshots and video saved.',
    }));
    return { status: 'ok' };
  } });
  const task = { id: 'old', title: 'Task', status: 'draft', summary: 'Original change', prs: [f.pr],
    folder: 'saved/evidence', weekLabel: 'week', context: { worktreeRoot: 'saved/workspace' } };
  f.state.tasks.push(task);
  const record = { id: message.ts, taskId: 'old', message: { ...message, text: 'capture evidence' }, engine: 'claude' };
  await assert.rejects(f.jobs.runEvidence(record), /Slack offline/); f.jobs.done();
  failDelivery = false;
  await f.jobs.runEvidence(record);
  assert.equal(f.runs.length, 1);
  assert.equal(f.state.tasks.length, 1);
  assert.equal(task.summary, 'Original change');
  assert.equal(task.status, 'draft');
  assert.equal(task.folder, 'saved/evidence');
  assert.equal(task.prs[0].number, 123);
  assert.equal(task.evidenceRequestId, message.ts);
});

test('evidence results cannot substitute another PR for the saved task', async () => {
  const f = fixture({ engine: async (job, fs) => {
    fs.writeFileSync(path.join(job.folder, 'evidence-result-123456.json'), JSON.stringify({
      status: 'done', title: 'Wrong PR', prs: [{ repo: 'FE', number: 999 }],
    }));
    return { status: 'ok' };
  } });
  const task = { id: 'old', title: 'Task', prs: [f.pr], folder: 'saved', context: {} };
  f.state.tasks.push(task);
  const result = await f.jobs.runEvidence({ id: message.ts, taskId: 'old', message, engine: 'claude' });
  assert.equal(result.status, 'blocked');
  assert.equal(task.prs[0].number, 123);
  assert.equal(task.evidenceRequestId, undefined);
});

test('completed-task discussions include the saved workspace and PR context', async () => {
  const f = fixture({ engine: async () => ({ status: 'ok', finalMessage: '{"reply":"The saved chart tests cover the calculation.","proposal":null}' }) });
  f.state.tasks.push({ id: 'old', title: 'Loss Tracking', folder: 'saved/evidence', prs: [f.pr], context: { worktreeRoot: 'saved/workspace' } });
  const record = { id: message.ts, message, engine: 'claude', relatedTaskId: 'old', relatedPrs: [f.pr], turns: [{ role: 'user', text: 'Are the tests enough?' }] };
  await f.jobs.runDiscussion(record);
  const saved = JSON.parse(f.fs.readFileSync(record.discussionFile));
  assert.equal(saved.task.folder, 'saved/evidence');
  assert.equal(saved.task.context.worktreeRoot, 'saved/workspace');
  assert.equal(saved.prs[0].number, 123);
  assert.equal(f.runs[0].readOnly, true);
});

test('discussions end with the command to send, only when it can run from that thread', async () => {
  const engine = async () => ({ status: 'ok', finalMessage: JSON.stringify({ reply: 'Fresh screenshots are needed.', command: 'capture evidence of FE #123 in a new Images subfolder', proposal: null }) });
  const turns = [{ role: 'user', text: 'I need screenshots from FE #123' }];
  const f = fixture({ engine });
  f.state.tasks.push({ id: 'old', title: 'Task', folder: 'saved', prs: [f.pr], context: { worktreeRoot: 'saved/workspace' } });
  const record = { id: message.ts, message, engine: 'claude', turns: [...turns] };
  await f.jobs.runDiscussion(record);
  assert.equal(record.relatedTaskId, 'old');
  assert.ok(f.posts.some(p => p.includes('To do this, reply here with:\ncapture evidence of FE #123 in a new Images subfolder')));

  // No saved task for the PR: the capture command would only be refused, so it is not offered.
  const g = fixture({ engine });
  await g.jobs.runDiscussion({ id: message.ts, message, engine: 'claude', turns: [...turns] });
  assert.ok(!g.posts.some(p => p.includes('To do this')));
});

test('a fix request for a merged PR says so and names the follow-up request', async () => {
  const f = fixture({ prState: 'MERGED' });
  assert.equal(await f.jobs.pickPr(123, '1.0'), null);
  assert.ok(f.posts.some(p => p.includes('FE #123 is MERGED') && p.includes('`ask follow-up to FE #123: <what to change>`')));
});

test('fixes preserve every thread that can later request saved task evidence', async () => {
  const f = fixture();
  await f.jobs.runFix(message, f.pr, '', 'claude'); f.jobs.done();
  await f.jobs.runFix({ ...message, ts: '200.000', thread_ts: undefined }, f.pr, '', 'claude'); f.jobs.done();
  await f.jobs.runFix({ ...message, ts: '300.000', thread_ts: undefined }, f.pr, '', 'claude');
  assert.deepEqual(Array.from(f.state.tasks[0].threadIds), ['100.000', '200.000', '300.000']);
  assert.equal(f.state.tasks[0].threadTs, '100.000');
});

test('duplicate evidence PRs cannot stand in for a missing saved PR', async () => {
  const f = fixture({ engine: async (job, fs) => {
    fs.writeFileSync(path.join(job.folder, 'evidence-result-123456.json'), JSON.stringify({
      status: 'done', title: 'Wrong set', prs: [{ repo: 'FE', number: 123 }, { repo: 'FE', number: 123 }],
    }));
    return { status: 'ok' };
  } });
  f.state.tasks.push({ id: 'old', title: 'Task', prs: [f.pr, { repo: 'BE', number: 456 }], folder: 'saved', context: {} });
  const result = await f.jobs.runEvidence({ id: message.ts, taskId: 'old', message, engine: 'claude' });
  assert.equal(result.status, 'blocked');
});

test('bulk discovery checkpoints only actionable authored PRs and never launches a model', async () => {
  let calls = 0;
  const f = fixture({ listMyOpenPrs: async options => {
    calls += 1; assert.equal(options.authorOnly, true);
    return [
      { number: 1, mergeable: 'CONFLICTING', failingChecks: [] },
      { number: 2, reviewDecision: 'CHANGES_REQUESTED', failingChecks: [] },
      { number: 3, newComments: 1, failingChecks: [] },
      { number: 4, failingChecks: ['test'] },
      { number: 5, mergeable: 'UNKNOWN', failingChecks: [] },
      { number: 6, mergeable: 'MERGEABLE', failingChecks: [] },
    ];
  } });
  const record = { id: 'batch' };
  const plan = await f.jobs.runResolveAll(record);
  assert.deepEqual(Array.from(plan, p => p.number), [1, 2, 3, 4]);
  f.jobs.done(); await f.jobs.runResolveAll(record);
  assert.equal(calls, 1);
  assert.equal(f.runs.length, 0);
});

test('a queued fix rechecks that its PR is still open before launching a model', async () => {
  const f = fixture({ prState: 'MERGED' });
  const result = await f.jobs.runFix(message, { ...f.pr, state: 'OPEN' }, '', 'claude');
  assert.equal(result.status, 'skipped');
  assert.equal(f.runs.length, 0);
  assert.ok(f.posts.some(p => /MERGED/.test(p)));
});

test('reports use dated work from this week and delivery recovery does not duplicate activity', async () => {
  let fixRuns = 0;
  const f = fixture({ engine: async (job, fs) => {
    if (job.jobId.startsWith('report-')) {
      assert.match(job.prompt, /Fixed current review feedback/);
      assert.doesNotMatch(job.prompt, /OLD IMPLEMENTATION/);
      fs.writeFileSync(path.join(job.folder, 'report.txt'), 'This week he fixed review feedback.');
    } else {
      fixRuns += 1;
      fs.writeFileSync(path.join(job.folder, 'result.json'), JSON.stringify({ status: 'done', title: 'Old PR', prs: [f.pr], summary: 'Fixed current review feedback' }));
    }
    return { status: 'ok' };
  } });
  const task = { id: 'old', title: 'Old PR', prs: [f.pr], startedAt: '2020-01-01T00:00:00Z', folder: 'saved',
    activity: [{ id: 'old', at: '2020-01-01T00:00:00Z', summary: 'OLD IMPLEMENTATION' }] };
  f.state.tasks.push(task);
  f.fs.writeFileSync(path.join(task.folder, 'notes.md'), 'OLD IMPLEMENTATION');
  await f.jobs.runFix(message, f.pr, '', 'claude'); f.jobs.done();
  await f.jobs.runFix({ ...message, resumed: true }, f.pr, '', 'claude'); f.jobs.done();
  assert.equal(task.activity.length, 2);
  assert.equal(fixRuns, 1);
  await f.jobs.runReport({ threadTs: 'report', engine: 'claude' });
  assert.ok(f.posts.some(p => p.startsWith('This week he fixed')));
});

test('the first tracked fix keeps an older task\'s original summary and date', async () => {
  const f = fixture();
  f.state.tasks.push({ id: 'old', title: 'Existing task', summary: 'Original completed work', startedAt: '2020-01-01T12:00:00Z', folder: 'saved', prs: [f.pr] });
  await f.jobs.runFix(message, f.pr, '', 'claude');
  const entries = f.state.tasks[0].activity;
  assert.equal(entries.length, 2);
  assert.equal(entries[0].summary, 'Original completed work');
  assert.equal(entries[0].at, '2020-01-01T12:00:00Z');
  assert.equal(entries[1].summary, 'Fixed');
});

test('stopping bulk discovery aborts GitHub reads without saving an incomplete plan', async () => {
  const f = fixture({ listMyOpenPrs: ({ signal }) => new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })) });
  const record = { id: 'batch' };
  const run = f.jobs.runResolveAll(record);
  assert.equal(f.jobs.stop(), true);
  await assert.rejects(run, { name: 'AbortError' });
  assert.equal(record.fixPlan, undefined);
});
