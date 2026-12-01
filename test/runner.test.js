const test = require('node:test');
const assert = require('node:assert/strict');
const { load, flush } = require('./helpers');

function fixture(saved, options = {}) {
  const data = saved ? JSON.parse(saved) : { requests: [], handled: [] };
  const handled = new Set(data.handled);
  let snapshot, actionHandler, menuHandler, messageHandler, questions;
  const posts = [], runs = [], gates = [], contexts = [], stops = [], discussions = [], runKinds = [], engines = [], fixPrs = [], pins = [];
  const state = { isNew: false, requests: data.requests, tasks: data.tasks || [],
    handled: (ts) => handled.has(ts), markHandled: (ts) => handled.add(ts),
    save() { snapshot = JSON.stringify({ requests: this.requests, tasks: this.tasks, handled: [...handled] }); },
  };
  const app = {
    action(pattern, fn) { if (pattern === 'task_menu') menuHandler = fn; else actionHandler = fn; }, message(fn) { messageHandler = fn; },
    client: {
      chat: { postMessage: async (p) => { if (options.slackDown?.()) throw new Error('slack is down'); posts.push(p); return { ts: `${posts.length}.000` }; },
        postEphemeral: async (p) => { posts.push({ ...p, ephemeral: true }); return {}; },
        update: options.update || (async () => { throw new Error('simulated cosmetic update failure'); }) },
      pins: { add: options.pinsAdd || (async (p) => { pins.push(p); }) },
      conversations: { history: async () => ({ messages: [] }) },
    },
  };
  const { createRunner } = load('src/runner.js', {
    './config': { config: { projects: 'D:/test', slack: { userId: 'U', channelId: 'C' },
      repos: [{ key: 'FE', slug: 'o/fe' }, { key: 'BE', slug: 'o/be' }] } },
    '@slack/bolt': { App: class {} },
    ...(options.cleanup ? { './cleanup': options.cleanup } : {}),
  }, { console: { error() {}, log() {} } });
  const runner = createRunner({ app, state, maxConcurrent: options.maxConcurrent || 2, jobsFactory: ({ choices, context }) => {
    questions = choices;
    let current;
    const run = async (message, pr) => {
      current = message.ts;
      runs.push(message); contexts.push(context);
      if (options.run) return options.run(message, pr);
      if (gates.length) await gates.shift();
    };
    return {
      chooseEngine: (thread, text) => choices.ask(thread, text, [{ label: 'Claude', value: 'claude' }]),
      pickPr: async (number, _, pickOptions) => ({ repo: pickOptions?.repo || 'FE', number, branch: `Alex_pr_${number}`, state: options.prState || 'OPEN', url: `https://github.com/o/r/pull/${number}` }),
      runTask: (message, engine) => { runKinds.push('task'); engines.push(engine); return run(message); },
      runFix: (message, pr, _, engine) => { runKinds.push('fix'); engines.push(engine); fixPrs.push(pr); return run(message, pr); },
      runResolveAll: async record => record.fixPlan ||= JSON.parse(JSON.stringify(options.fixPlan || [])),
      runEvidence: (record) => { runKinds.push('evidence'); engines.push(record.engine); return run(record.message); },
      runReady: async message => app.client.chat.postMessage({ text: 'Marking PRs ready is disabled by AGENTS.md.', thread_ts: message.thread_ts || message.ts }),
      runDiscussion: async (record) => {
        discussions.push({ engine: record.engine, turns: JSON.parse(JSON.stringify(record.turns)), context, relatedPrs: record.relatedPrs, relatedTaskId: record.relatedTaskId });
        return options.discuss ? options.discuss(record) : { status: 'waiting_reply', engine: record.engine, proposal: options.proposal || null };
      },
      runReport: async ({ threadTs }) => run({ ts: threadTs }),
      stop() { stops.push(current); options.stop?.(); return true; }, status: () => current || 'idle',
      post: async (text, thread_ts) => app.client.chat.postMessage({ text, thread_ts }), done() {}, checkStopped() {},
    };
  } });
  async function click(post, value = 'claude', user = 'U') {
    const button = post.blocks[1].elements.find((el) => el.value === value);
    await actionHandler({ ack: async () => {}, body: { user: { id: user }, channel: { id: 'C' } }, action: button });
    await flush();
  }
  const send = (ts = '1.000', thread_ts) => messageHandler({ message: {
    ts, thread_ts, channel: 'C', user: 'U', files: [{ mimetype: 'image/png' }],
  } });
  return { runner, state, posts, pins, runs, gates, contexts, stops, discussions, runKinds, engines, fixPrs, send, click,
    selectMenu: (value, user = 'U', channel = 'C') => menuHandler({ ack: async () => {}, body: { user: { id: user }, channel: { id: channel }, message: { ts: 'menu.000', thread_ts: '1.000' } }, action: { selected_option: { value } } }),
    deliver: (message) => messageHandler({ message }), snapshot: () => snapshot, ask: (...args) => questions.ask(...args) };
}

test('hi shows options and selection explains a template without queuing work', async () => {
  const f = fixture();
  await f.deliver({ ts: '1.000', channel: 'C', user: 'U', text: 'hi' });
  assert.equal(f.state.requests.length, 0);
  assert.equal(f.runs.length, 0);
  assert.equal(f.posts[0].blocks.find(b => b.type === 'actions').elements[0].action_id, 'task_menu');
  await f.selectMenu('conflicts', 'someone-else');
  await f.selectMenu('conflicts', 'U', 'other-channel');
  assert.equal(f.posts.length, 1);
  await f.selectMenu('conflicts');
  assert.match(f.posts[1].text, /resolve conflicts pr 123/);
  assert.match(f.posts[1].text, /Changes code:/);
  assert.equal(f.posts[1].thread_ts, '1.000');
  assert.equal(f.posts[1].ephemeral, true, 'only Alex sees the explanation');
  assert.equal(f.posts[1].user, 'U');
  assert.equal(f.state.requests.length, 0);
  await f.selectMenu('invalid');
  await f.selectMenu('__proto__');
  assert.equal(f.posts.length, 2);
  assert.ok(JSON.parse(f.snapshot()).handled.includes('1.000'));
});

test('the command menu is pinned once, edited in place, and repaired when unpinned or deleted', async () => {
  // A small Slack: which messages are pinned and which were deleted by hand.
  const updates = [], pinned = new Set(), gone = new Set();
  const slackError = (code) => Object.assign(new Error(code), { data: { error: code } });
  const f = fixture(undefined, {
    update: async (p) => { if (gone.has(p.ts)) throw slackError('message_not_found'); updates.push(p); },
    pinsAdd: async (p) => {
      if (gone.has(p.timestamp)) throw slackError('message_not_found');
      if (pinned.has(p.timestamp)) throw slackError('already_pinned');
      pinned.add(p.timestamp);
    },
  });
  await f.runner.pinMenu();
  assert.equal(f.posts.length, 1);
  assert.equal(f.posts[0].blocks.find(b => b.type === 'actions').elements[0].action_id, 'task_menu');
  assert.deepEqual([...pinned], ['1.000']);
  await f.runner.pinMenu();
  assert.equal(f.posts.length, 1, 'an unchanged menu is not reposted');
  assert.equal(updates.length, 0, 'or edited');
  pinned.clear();
  await f.runner.pinMenu();
  assert.deepEqual([...pinned], ['1.000'], 'a menu someone unpinned is pinned again');
  f.state.menuPin.hash = 'an older menu';
  await f.runner.pinMenu();
  assert.equal(updates.length, 1);
  assert.equal(updates[0].ts, '1.000');
  assert.equal(f.posts.length, 1, 'a changed menu is edited, not reposted');
  gone.add('1.000');
  await f.runner.pinMenu();
  assert.equal(f.posts.length, 2, 'a menu deleted by hand is posted again');
  assert.ok(pinned.has('2.000'));
  f.state.menuPin.channel = 'an old channel';
  await f.runner.pinMenu();
  assert.equal(f.posts.length, 3, 'a new channel gets its own menu');
  assert.equal(f.state.menuPin.channel, 'C');
  assert.ok(pinned.has('3.000'));
});

test('daily cleanup reports kept worktrees when the list changes, not every day', async () => {
  let kept = ['200: FE has uncommitted changes'], down = true, attempts = 0;
  const { summary } = load('src/cleanup.js', { './config': { config: {} }, './guard': { findReal: () => 'git' } });
  const f = fixture(undefined, { slackDown: () => { attempts += 1; return down; },
    cleanup: { summary, cleanup: async () => ({ removed: { logs: 0, media: 0, worktrees: [] }, kept }) } });
  await f.runner.housekeeping();
  assert.equal(attempts, 1);
  assert.equal(f.posts.length, 0, 'Slack refused the warning');
  down = false;
  await f.runner.housekeeping();
  assert.equal(f.posts.length, 1, 'a warning Slack refused is sent on the next pass');
  assert.match(f.posts[0].text, /Kept 1 idle worktree/);
  await f.runner.housekeeping();
  assert.equal(f.posts.length, 1, 'the same list is not posted again');
  kept = [...kept, '300: FE has unpushed commits'];
  await f.runner.housekeeping();
  assert.equal(f.posts.length, 2, 'a changed list is posted');
  await f.runner.housekeeping(undefined, true);
  assert.equal(f.posts.length, 4, 'a cleanup command always answers');
  assert.match(f.posts[2].text, /Cleaning up old logs/, 'first saying it started, then with the result');
});

test('a greeting saved by the old parser recovers into the menu without choosing an engine', async () => {
  const f = fixture(JSON.stringify({ handled: ['1.000'], requests: [{ id: '1.000', stage: 'selecting',
    command: { type: 'discuss', notes: 'hi' }, message: { ts: '1.000', text: 'hi' }, turns: [{ role: 'user', text: 'hi' }] }] }));
  await f.runner.recover(); await flush();
  assert.equal(f.state.requests.length, 0);
  assert.equal(f.runs.length, 0);
  assert.equal(f.posts.length, 1);
  assert.equal(f.posts[0].blocks.find(b => b.type === 'actions').elements[0].action_id, 'task_menu');
});

test('restart restores an unanswered request despite its handled message marker', async () => {
  const first = fixture(); await first.send(); await flush();
  assert.equal(first.state.requests[0].stage, 'selecting');
  const second = fixture(first.snapshot());
  await second.runner.recover(); await flush();
  assert.equal(second.posts.length, 1);
  await second.click(first.posts[0]);
  assert.equal(second.runs.length, 0);
  await second.click(second.posts[0]);
  assert.equal(second.runs.length, 1);
  assert.equal(second.state.requests.length, 0);
});

test('thread replies retain their own IDs and failed button updates do not block execution', async () => {
  const f = fixture(); await f.send('2.000', '1.000'); await flush();
  await f.click(f.posts[0], 'claude', 'someone-else');
  assert.equal(f.runs.length, 0);
  await f.click(f.posts[0]);
  assert.equal(f.runs[0].ts, '2.000');
  assert.equal(f.runs[0].thread_ts, '1.000');
});

test('queued work survives restart while a previously running job asks before resuming', async () => {
  const first = fixture(undefined, { maxConcurrent: 1 });
  first.gates.push(new Promise(() => {}));
  await first.send('1.000'); await flush(); await first.click(first.posts[0]);
  await first.send('2.000'); await flush();
  await first.click(first.posts.find((p) => p.blocks && p.thread_ts === '2.000'));
  assert.equal(first.state.requests[0].stage, 'running');
  assert.equal(first.state.requests[1].stage, 'queued');
  const second = fixture(first.snapshot());
  await second.runner.recover(); await flush();
  assert.equal(second.runs.length, 1);
  assert.equal(second.runs[0].ts, '2.000');
  const question = second.posts.find((p) => p.blocks);
  await second.click(question, 'cancel');
  assert.equal(second.state.requests.length, 0);
});


test('cancelling a Slack question invalidates its buttons', async () => {
  const f = fixture(), controller = new AbortController();
  const waiting = f.ask('1.000', 'Choose', [{ label: 'Claude', value: 'claude' }], 10000, controller.signal);
  await flush(); controller.abort();
  await assert.rejects(waiting, { name: 'AbortError' });
  await f.click(f.posts[0]);
  assert.equal(f.runs.length, 0);
});


const questionFor = (f, ts) => f.posts.find((p) => p.blocks && p.thread_ts === ts);

test('another fix request reuses the latest interrupted workspace for that PR', async () => {
  const context = { id: 'saved', branch: 'Alex_saved', worktreeRoot: 'saved/worktree', frontendPort: 15500, backendPort: 15501 };
  const f = fixture(JSON.stringify({ handled: ['1.000'], requests: [{ id: '1.000', stage: 'interrupted', command: { type: 'fix', pr: 12 },
    message: { ts: '1.000' }, pr: { repo: 'FE', number: 12, branch: 'Alex_pr_12' }, context }] }));
  await f.runner.receive({ ts: '2.000', text: 'resolve conflicts pr 12' }); await flush();
  await f.click(questionFor(f, '2.000'));
  assert.deepEqual(f.contexts[0], context);
});

test('a pasted PR link starts a fix on that repo, and a link to another repo matches nothing', async () => {
  const f = fixture();
  await f.runner.receive({ ts: '2.000', text: 'Fix PR <https://github.com/o/be/pull/12|https://github.com/o/be/pull/12> fix the failing gate' }); await flush();
  await f.click(questionFor(f, '2.000'));
  assert.equal(f.runKinds[0], 'fix', 'no discussion or approval step first');
  assert.deepEqual([f.fixPrs[0].repo, f.fixPrs[0].number], ['BE', 12]);
  const other = fixture();
  await other.runner.receive({ ts: '3.000', text: 'fix https://github.com/someone/else/pull/12' }); await flush();
  await other.click(questionFor(other, '3.000'));
  assert.equal(other.fixPrs[0].repo, 'not configured', 'never FE #12 or BE #12 by number alone');
});

test('resume retains its assigned workspace even when an older task has different context', async () => {
  const context = { id: 'current', branch: 'Alex_current', worktreeRoot: 'current/worktree', frontendPort: 15500, backendPort: 15501 };
  const f = fixture(JSON.stringify({ handled: ['1.000'], requests: [{ id: '1.000', stage: 'interrupted', command: { type: 'fix', pr: 12 },
    engine: 'claude', message: { ts: '1.000' }, pr: { repo: 'FE', number: 12, branch: 'Alex_pr_12' }, context }],
    tasks: [{ id: 'old', prs: [{ repo: 'FE', number: 12 }], context: { ...context, worktreeRoot: 'old/worktree' } }] }));
  await f.runner.receive({ ts: '2.000', thread_ts: '1.000', text: 'resume' }); await flush();
  assert.deepEqual(f.contexts[0], context);
});

test('ready commands are refused before PR selection or queuing', async () => {
  const f = fixture();
  await f.runner.receive({ ts: '1.000', text: 'ready pr 12' }); await flush();
  assert.equal(f.state.requests.length, 0);
  assert.equal(f.runs.length, 0);
  assert.ok(f.posts.some(p => p.text.includes('ready is disabled')));
});

test('two tasks run concurrently, a third waits, and every job has separate ports/worktrees', async () => {
  const f = fixture();
  let release;
  f.gates.push(new Promise((r) => { release = r; }), new Promise(() => {}));
  for (const ts of ['1.000', '2.000', '3.000']) {
    await f.send(ts); await flush(); await f.click(questionFor(f, ts));
  }
  assert.equal(f.runs.length, 2);
  assert.deepEqual(f.state.requests.map((r) => r.stage), ['running', 'running', 'queued']);
  assert.notEqual(f.contexts[0].frontendPort, f.contexts[1].frontendPort);
  assert.notEqual(f.contexts[0].worktreeRoot, f.contexts[1].worktreeRoot);
  assert.notEqual(f.contexts[0].branch, f.contexts[1].branch);
  release(); await flush(); await flush();
  assert.equal(f.runs.length, 3);
});

test('jobs on the same PR wait while unrelated PR work can use the other slot', async () => {
  const f = fixture();
  let release;
  f.gates.push(new Promise((r) => { release = r; }), new Promise(() => {}));
  for (const [ts, number] of [['1.000', 12], ['2.000', 12], ['3.000', 99]]) {
    await f.runner.receive({ ts, text: `fix pr ${number}` }); await flush();
    await f.click(questionFor(f, ts));
  }
  assert.deepEqual(f.runs.map((m) => m.ts), ['1.000', '3.000']);
  release(); await flush(); await flush();
  assert.deepEqual(f.runs.map((m) => m.ts), ['1.000', '3.000', '2.000']);
});

test('stop in a task thread targets that worker without cancelling another run', async () => {
  const f = fixture(); f.gates.push(new Promise(() => {}), new Promise(() => {}));
  for (const ts of ['1.000', '2.000']) { await f.send(ts); await flush(); await f.click(questionFor(f, ts)); }
  await f.runner.receive({ ts: '3.000', thread_ts: '1.000', text: 'stop' });
  assert.deepEqual(f.stops, ['1.000']);
});

test('usage pauses persist, notify once at reset, and resume using the same context', async () => {
  const resetAt = '2030-01-01T12:00:00.000Z';
  const first = fixture(undefined, { run: async () => { throw Object.assign(new Error('limit'), {
    name: 'UsageLimitError', engine: 'claude', resetAt, providerMessage: 'Usage limit reached', logPath: 'log',
  }); } });
  await first.send(); await flush(); await first.click(questionFor(first, '1.000')); await flush();
  assert.equal(first.state.requests[0].stage, 'waiting_usage');
  const context = first.state.requests[0].context;
  const second = fixture(first.snapshot());
  await second.runner.recover(); await flush();
  assert.equal(second.runs.length, 0);
  await second.runner.checkUsageResets(Date.parse(resetAt) - 1);
  assert.equal(second.posts.filter((p) => p.text.includes('reset time for')).length, 0);
  await second.runner.checkUsageResets(Date.parse(resetAt));
  await second.runner.checkUsageResets(Date.parse(resetAt));
  assert.equal(second.posts.filter((p) => p.text.includes('reset time for')).length, 1);
  await second.click(second.posts.find((p) => p.blocks), 'resume');
  assert.equal(second.runs.length, 1);
  assert.equal(second.runs[0].resumed, true);
  assert.deepEqual(JSON.parse(JSON.stringify(second.contexts[0])), JSON.parse(JSON.stringify(context)));
});

test('manual thread resume works when the provider did not reveal a reset time', async () => {
  const f = fixture(JSON.stringify({ handled: ['1.000'], requests: [{ id: '1.000', stage: 'waiting_usage',
    engine: 'claude', message: { ts: '1.000', files: [{ mimetype: 'image/png' }] }, command: { type: 'task' } }] }));
  await f.runner.recover(); await flush();
  assert.match(f.posts[0].text, /did not supply a usable reset/);
  await f.runner.receive({ ts: '2.000', thread_ts: '1.000', text: 'resume codex' }); await flush();
  assert.equal(f.runs.length, 1);
  assert.equal(f.runs[0].resumed, true);
});


test('weekly reports wait for active tasks and block subsequent work until the report ends', async () => {
  const f = fixture();
  let finishTask, finishReport;
  f.gates.push(new Promise((r) => { finishTask = r; }), new Promise((r) => { finishReport = r; }));
  await f.send('1.000'); await flush(); await f.click(questionFor(f, '1.000'));
  await f.runner.receive({ ts: '2.000', text: 'report' }); await flush();
  await f.send('3.000'); await flush(); await f.click(questionFor(f, '3.000'));
  assert.deepEqual(f.runs.map((r) => r.ts), ['1.000']);
  finishTask(); await flush(); await flush();
  assert.deepEqual(f.runs.map((r) => r.ts), ['1.000', '2.000']);
  finishReport(); await flush(); await flush();
  assert.deepEqual(f.runs.map((r) => r.ts), ['1.000', '2.000', '3.000']);
});

test('a usage pause releases its slot and cancelling it keeps all saved task data intact', async () => {
  const f = fixture(undefined, { run: async (message) => {
    if (message.ts === '1.000') throw Object.assign(new Error('limit'), { name: 'UsageLimitError', engine: 'claude', resetAt: null });
  } });
  await f.send(); await flush(); await f.click(questionFor(f, '1.000')); await flush();
  await f.send('2.000'); await flush(); await f.click(questionFor(f, '2.000'));
  assert.equal(f.runs.length, 2);
  f.state.tasks.push({ title: 'preserved' });
  const pause = f.posts.find((p) => p.blocks && p.text.startsWith('Paused:'));
  await f.click(pause, 'cancel');
  assert.equal(f.state.requests.length, 0);
  assert.equal(f.state.tasks[0].title, 'preserved');
});

test('a blocked engine result remains saved and resumes only on request', async () => {
  let attempt = 0;
  const f = fixture(undefined, { run: async () => ++attempt === 1 ? { status: 'blocked', reason: 'Evidence selector failed' } : undefined });
  await f.send(); await flush(); await f.click(questionFor(f, '1.000')); await flush();
  assert.equal(f.state.requests[0]?.stage, 'interrupted');
  assert.equal(f.runs.length, 1);
  const context = JSON.stringify(f.state.requests[0].context);
  await f.runner.receive({ ts: '2.000', thread_ts: '1.000', text: 'resume' }); await flush();
  assert.equal(f.runs.length, 2);
  assert.equal(f.runs[1].resumed, true);
  assert.equal(JSON.stringify(f.contexts[1]), context);
  assert.equal(f.state.requests.length, 0);
});

test('interrupted jobs post recovery steps, redact the error, and keep their workspace', async () => {
  const f = fixture(undefined, { run: async () => { throw Object.assign(new Error('spawn ENAMETOOLONG xoxb-private-token'), { code: 'ENAMETOOLONG' }); } });
  await f.send(); await flush(); await f.click(questionFor(f, '1.000')); await flush();
  const failure = f.posts.find(p => p.text?.startsWith('Job interrupted:'));
  assert.equal(failure.thread_ts, '1.000');
  assert.match(failure.text, /Why:[\s\S]*too long[\s\S]*Next:[\s\S]*stdin-prompt fix/);
  assert.doesNotMatch(failure.text, /xoxb-private-token/);
  assert.equal(f.state.requests[0].stage, 'interrupted');
  assert.ok(f.state.requests[0].context.worktreeRoot);
});

test('recovery keeps the actual failed engine after a fallback', async () => {
  const f = fixture(undefined, { run: async () => { throw Object.assign(new Error('codex not found on PATH'), { engine: 'codex' }); } });
  await f.send(); await flush(); await f.click(questionFor(f, '1.000')); await flush();
  assert.equal(f.state.requests[0].engine, 'codex');
  const failure = f.posts.find(p => p.text?.startsWith('Job interrupted:'));
  assert.match(failure.text, /resume claude/);
  assert.doesNotMatch(failure.text, /resume codex/);
});

const proposal = { kind: 'fix', summary: 'Add a missing boundary test.', pr: { repo: 'FE', number: 123, state: 'OPEN' } };

test('discussion follow-ups keep the selected engine and only implement approves code changes', async () => {
  const f = fixture(undefined, { proposal });
  await f.runner.receive({ ts: '1.000', text: 'Are the tests needed for FE #123?' }); await flush();
  assert.equal(f.discussions.length, 0);
  await f.click(questionFor(f, '1.000'));
  assert.equal(f.state.requests[0].stage, 'waiting_reply');
  assert.equal(f.runs.length, 0);
  await f.runner.receive({ ts: '2.000', thread_ts: '1.000', text: 'Yes, but what about the empty case?' }); await flush();
  assert.equal(f.discussions.length, 2);
  assert.equal(f.discussions[1].engine, 'claude');
  assert.equal(f.runs.length, 0);
  await f.runner.receive({ ts: '3.000', thread_ts: '1.000', text: 'implement' }); await flush(); await flush();
  assert.deepEqual(f.runKinds, ['fix']);
  assert.deepEqual(f.engines, ['claude']);
  assert.match(f.runs[0].text, /The owner approved this scope/);
  assert.equal(f.state.requests[0].proposal, null);
  await f.runner.receive({ ts: '3.000', thread_ts: '1.000', text: 'implement' });
  await f.runner.receive({ ts: '4.000', thread_ts: '1.000', text: 'implement' });
  assert.equal(f.runs.length, 1);
});

test('waiting discussions survive restart without spending a model call', async () => {
  const f = fixture(undefined, { proposal });
  await f.runner.receive({ ts: '1.000', text: 'Question about FE #123' }); await flush(); await f.click(questionFor(f, '1.000'));
  const restarted = fixture(f.snapshot(), { proposal });
  await restarted.runner.recover(); await flush();
  assert.equal(restarted.posts.length, 0);
  assert.equal(restarted.discussions.length, 0);
  await restarted.runner.receive({ ts: '2.000', thread_ts: '1.000', text: 'Could you explain why?' }); await flush();
  assert.equal(restarted.discussions.length, 1);
  assert.equal(restarted.discussions[0].engine, 'claude');
  await restarted.runner.receive({ ts: '3.000', thread_ts: '1.000', text: 'cancel' });
  assert.equal(restarted.state.requests.length, 0);
});

test('a PR merged after findings requires fresh approval for a new follow-up', async () => {
  const f = fixture(undefined, { proposal: JSON.parse(JSON.stringify(proposal)), prState: 'MERGED' });
  await f.runner.receive({ ts: '1.000', text: 'Question about FE #123' }); await flush(); await f.click(questionFor(f, '1.000'));
  await f.runner.receive({ ts: '2.000', thread_ts: '1.000', text: 'implement' });
  assert.equal(f.runs.length, 0);
  assert.equal(f.state.requests[0].proposal.kind, 'task');
  await f.runner.receive({ ts: '3.000', thread_ts: '1.000', text: 'implement' }); await flush(); await flush();
  assert.deepEqual(f.runKinds, ['task']);
  assert.match(f.runs[0].text, /Create a NEW follow-up draft PR/);
  assert.match(f.runs[0].text, /Do not push to the original closed\/merged branch/);
});

test('replies during an active investigation do not start duplicate model calls', async () => {
  let release;
  const f = fixture(undefined, { discuss: () => new Promise(resolve => { release = resolve; }) });
  await f.runner.receive({ ts: '1.000', text: 'Question about FE #123' }); await flush(); await f.click(questionFor(f, '1.000'));
  await f.runner.receive({ ts: '2.000', thread_ts: '1.000', text: 'Another question' });
  await f.runner.receive({ ts: '3.000', thread_ts: '1.000', text: 'implement' });
  assert.equal(f.discussions.length, 1);
  assert.equal(f.runs.length, 0);
  assert.ok(f.posts.some(p => p.text.includes('already has work pending')));
  release({ status: 'waiting_reply', proposal: null }); await flush();
});

test('screenshot replies stay in discussion and forwarded text is restricted to the authorized Slack user', async () => {
  const f = fixture(undefined, { proposal });
  await f.runner.receive({ ts: '1.000', text: 'Question about FE #123' }); await flush(); await f.click(questionFor(f, '1.000'));
  await f.send('2.000', '1.000'); await flush();
  assert.equal(f.discussions.length, 2);
  assert.equal(f.runs.length, 0);
  await f.deliver({ ts: '3.000', thread_ts: '1.000', user: 'OTHER', channel: 'C', text: 'implement' });
  await f.deliver({ ts: '4.000', thread_ts: '1.000', user: 'U', channel: 'OTHER', text: 'implement' });
  assert.equal(f.state.handled('3.000'), false);
  assert.equal(f.state.handled('4.000'), false);
  await f.runner.receive({ ts: '5.000', thread_ts: '1.000', text: 'fix pr 123' });
  assert.equal(f.runs.length, 0);
});

test('discussion usage pauses recover the same selected model and never start code automatically', async () => {
  const f = fixture(undefined, { discuss: () => { throw Object.assign(new Error('limit'), { name: 'UsageLimitError', engine: 'claude', resetAt: null }); } });
  await f.runner.receive({ ts: '1.000', text: 'Question about FE #123' }); await flush(); await f.click(questionFor(f, '1.000')); await flush();
  assert.equal(f.state.requests[0].stage, 'waiting_usage');
  const restarted = fixture(f.snapshot(), { proposal });
  await restarted.runner.recover(); await flush();
  assert.equal(restarted.discussions.length, 0);
  await restarted.runner.receive({ ts: '2.000', thread_ts: '1.000', text: 'Another question' });
  assert.equal(restarted.discussions.length, 0);
  await restarted.click(restarted.posts.find(p => p.blocks), 'resume');
  assert.equal(restarted.discussions.length, 1);
  assert.equal(restarted.discussions[0].engine, 'claude');
  assert.equal(restarted.state.requests[0].stage, 'waiting_reply');
  assert.equal(restarted.runs.length, 0);
});

test('a discussion without a code proposal cannot be approved into a write job', async () => {
  const f = fixture();
  await f.runner.receive({ ts: '1.000', text: 'Do you think the tests are sufficient?' }); await flush(); await f.click(questionFor(f, '1.000'));
  await f.runner.receive({ ts: '2.000', thread_ts: '1.000', text: 'implement' });
  assert.equal(f.runs.length, 0);
  assert.equal(f.state.requests[0].stage, 'waiting_reply');
  assert.ok(f.posts.some(p => p.text.includes('no code-change proposal') && p.text.includes('send `implement`')));
});

test('implement in a completed task thread names the fix command for its PR', async () => {
  const f = fixture(); f.state.tasks.push(completedTask());
  await f.runner.receive({ ts: '2.000', thread_ts: '1.000', text: 'implement' }); await flush();
  assert.equal(f.runs.length, 0);
  assert.ok(f.posts.some(p => p.text?.includes('`fix pr 5874 <what to change>`')));
});

test('task-thread instructions interrupt only that worker and resume its saved work', async () => {
  let interrupt;
  const inputs = [];
  const f = fixture(undefined, {
    run: async (message) => {
      inputs.push(JSON.parse(JSON.stringify(message)));
      if (inputs.length === 1) await new Promise((resolve, reject) => {
        interrupt = () => reject(Object.assign(new Error('redirect'), { name: 'AbortError' }));
      });
    },
    stop: () => interrupt(),
  });
  await f.send(); await flush(); await f.click(questionFor(f, '1.000'));
  const context = JSON.stringify(f.contexts[0]);
  const instruction = { ts: '2.000', thread_ts: '1.000', text: 'Create PR. I will capture evidence.' };
  await f.runner.receive(instruction); await flush(); await flush();
  await f.runner.receive(instruction); // Redelivery must not apply it twice.
  assert.deepEqual(f.stops, ['1.000']);
  assert.equal(inputs.length, 2);
  assert.equal(inputs[1].resumed, true);
  assert.equal(inputs[1].followups[0].text, instruction.text);
  assert.equal(JSON.stringify(f.contexts[1]), context);
  assert.equal(f.discussions.length, 0);
  assert.equal(f.state.requests.length, 0);
  assert.ok(!f.posts.some(p => p.text.includes('already has work pending')));
});

test('instructions on a blocked task resume it; usage-paused instructions wait for resume', async () => {
  for (const stage of ['interrupted', 'waiting_usage']) {
    const f = fixture(JSON.stringify({ handled: ['1.000'], requests: [{ id: '1.000', stage,
      engine: 'claude', message: { ts: '1.000', text: 'Fix chart' }, command: { type: 'task' } }] }));
    await f.runner.receive({ ts: '2.000', thread_ts: '1.000', text: 'Skip recording and create the draft PR.' });
    await flush();
    if (stage === 'waiting_usage') {
      assert.equal(f.runs.length, 0);
      assert.equal(f.state.requests[0].message.followups.length, 1);
      const restarted = fixture(f.snapshot());
      await restarted.runner.receive({ ts: '3.000', thread_ts: '1.000', text: 'resume' }); await flush();
      assert.match(restarted.runs[0].followups[0].text, /Skip recording/);
    } else {
      assert.equal(f.runs.length, 1);
      assert.equal(f.runs[0].resumed, true);
    }
  }
});

test('queued instructions survive restart and a channel-level question is not task steering', async () => {
  const first = fixture();
  await first.send(); await flush(); // Still selecting the engine.
  await first.runner.receive({ ts: '2.000', thread_ts: '1.000', text: 'Use the existing endpoint.' });
  const restarted = fixture(first.snapshot());
  await restarted.runner.recover(); await flush(); await restarted.click(questionFor(restarted, '1.000'));
  assert.equal(restarted.runs[0].followups[0].text, 'Use the existing endpoint.');
  await restarted.runner.receive({ ts: '3.000', text: 'What is happening with the runner?' }); await flush();
  assert.equal(restarted.state.requests[0].command.type, 'discuss');
});

test('rapid task updates are saved together and an explicit stop wins over a pending redirect', async () => {
  let rejectRun;
  const f = fixture(undefined, { run: () => new Promise((resolve, reject) => { rejectRun = reject; }) });
  await f.send(); await flush(); await f.click(questionFor(f, '1.000'));
  await f.runner.receive({ ts: '2.000', thread_ts: '1.000', text: 'Skip screenshots.' });
  await f.runner.receive({ ts: '3.000', thread_ts: '1.000', text: 'Keep the PR draft.' });
  assert.equal(f.state.requests[0].message.followups.length, 2);
  assert.equal(f.runs.length, 1, 'the replacement cannot overlap the old worker');
  await f.runner.receive({ ts: '4.000', thread_ts: '1.000', text: 'stop' });
  rejectRun(Object.assign(new Error('stopped'), { name: 'AbortError' })); await flush();
  assert.equal(f.runs.length, 1);
  assert.equal(f.state.requests.length, 0);
});

test('a redirected task leaves another active task and its context alone', async () => {
  const rejects = new Map();
  const f = fixture(undefined, {
    run: message => new Promise((resolve, reject) => rejects.set(message.ts, reject)),
    stop: () => rejects.get('1.000')(Object.assign(new Error('redirect'), { name: 'AbortError' })),
  });
  for (const ts of ['1.000', '2.000']) { await f.send(ts); await flush(); await f.click(questionFor(f, ts)); }
  await f.runner.receive({ ts: '3.000', thread_ts: '1.000', text: 'Publish without video.' }); await flush();
  assert.deepEqual(f.stops, ['1.000']);
  assert.deepEqual(f.runs.map(m => m.ts), ['1.000', '2.000', '1.000']);
  assert.equal(JSON.stringify(f.contexts[0]), JSON.stringify(f.contexts[2]));
  assert.equal(f.state.requests.find(r => r.id === '2.000').stage, 'running');
});

const completedTask = () => ({ id: 'old', threadTs: '1.000', title: 'Loss Tracking', engine: 'claude',
  prs: [{ repo: 'FE', number: 5874, branch: 'Alex_old' }], folder: 'saved/evidence',
  context: { id: 'old', branch: 'Alex_old', worktreeRoot: 'saved/worktree', frontendPort: 15000, backendPort: 15001 } });

test('completed-task evidence replies reuse the saved engine and context without becoming discussions', async () => {
  const f = fixture(); f.state.tasks.push(completedTask());
  await f.runner.receive({ ts: '2.000', thread_ts: '1.000', text: 'Ok can you get the screenshots and video now of the changes and save it.' }); await flush();
  assert.deepEqual(f.runKinds, ['evidence']);
  assert.deepEqual(f.engines, ['claude']);
  assert.equal(JSON.stringify(f.contexts[0]), JSON.stringify(completedTask().context));
  assert.equal(f.discussions.length, 0);
  assert.equal(f.posts.filter(p => p.blocks).length, 0);
});

test('questions after completion retain the task PR and saved-work references', async () => {
  const f = fixture(); f.state.tasks.push(completedTask());
  await f.runner.receive({ ts: '2.000', thread_ts: '1.000', text: 'Are the tests sufficient for these changes?' }); await flush();
  await f.click(questionFor(f, '1.000'));
  assert.equal(f.discussions[0].relatedTaskId, 'old');
  assert.equal(f.discussions[0].relatedPrs[0].number, 5874);
  assert.equal(f.runs.length, 0);
});

test('evidence requests without a saved task ask for the task thread instead of inventing scope', async () => {
  const f = fixture();
  await f.runner.receive({ ts: '2.000', text: 'capture evidence' }); await flush();
  await f.runner.receive({ ts: '3.000', text: 'capture evidence pr 999' }); await flush();
  assert.equal(f.runs.length, 0);
  assert.ok(f.posts.some(p => p.text.includes('`capture evidence pr <number>`')));
  assert.ok(f.posts.some(p => p.text.includes('no saved work for #999')));
});

test('a top-level evidence request that names a saved PR captures it without the task thread', async () => {
  const f = fixture(); f.state.tasks.push(completedTask());
  await f.runner.receive({ ts: '2.000', text: 'take screenshots of pr 5874' }); await flush();
  assert.deepEqual(f.runKinds, ['evidence']);
  assert.equal(f.contexts[0].id, 'old');
});

test('resume that matches no single job lists what can be resumed', async () => {
  const none = fixture();
  await none.runner.receive({ ts: '1.000', text: 'resume' }); await flush();
  assert.ok(none.posts.some(p => p.text.includes('nothing to resume')));
  const requests = ['1.000', '2.000'].map((id, i) => ({ id, stage: 'interrupted', message: { ts: id }, command: { type: 'fix', pr: 10 + i } }));
  const f = fixture(JSON.stringify({ handled: ['1.000', '2.000'], requests }));
  await f.runner.receive({ ts: '3.000', text: 'resume' }); await flush();
  assert.equal(f.runs.length, 0);
  const list = f.posts.find(p => p.text.includes('Several jobs can be resumed')).text;
  assert.match(list, /p1000\|fix #10>[\s\S]*p2000\|fix #11>/);
});

test('a top-level discussion linked to a saved task by its PR can capture evidence in its own thread', async () => {
  const f = fixture(); f.state.tasks.push(completedTask());
  await f.runner.receive({ ts: '5.000', text: 'I need screenshots from pr 5874' }); await flush();
  await f.click(questionFor(f, '5.000'));
  // runDiscussion links the task when it finds the PR; the stub stands in for that.
  f.state.requests.find(r => r.id === '5.000').relatedTaskId = 'old';
  await f.runner.receive({ ts: '6.000', thread_ts: '5.000', text: 'capture evidence' }); await flush();
  assert.equal(f.runKinds.at(-1), 'evidence');
  assert.equal(f.contexts.at(-1).id, 'old');
  assert.ok(!f.posts.some(p => p.text?.includes('completed task thread')));
});

test('evidence waits for an active fix on the same saved PR', async () => {
  const f = fixture(); f.state.tasks.push(completedTask());
  let release;
  f.gates.push(new Promise(resolve => { release = resolve; }));
  await f.runner.receive({ ts: '3.000', text: 'fix pr 5874' }); await flush(); await f.click(questionFor(f, '3.000'));
  await f.runner.receive({ ts: '4.000', thread_ts: '1.000', text: 'capture evidence' }); await flush();
  assert.deepEqual(f.runKinds, ['fix']);
  assert.equal(f.state.requests.find(r => r.id === '4.000').stage, 'queued');
  release(); await flush(); await flush();
  assert.deepEqual(f.runKinds, ['fix', 'evidence']);
});

test('completed fixes remain reachable from every saved task thread, preferring the latest task', async () => {
  const f = fixture();
  f.state.tasks.push(completedTask(), { ...completedTask(), id: 'newer', context: { ...completedTask().context, id: 'newer' }, threadTs: '9.000', threadIds: ['1.000', '9.000'] });
  await f.runner.receive({ ts: '10.000', thread_ts: '1.000', text: 'capture evidence' }); await flush();
  assert.equal(f.runKinds[0], 'evidence');
  assert.equal(f.contexts[0].id, 'newer');
  await f.runner.receive({ ts: '11.000', thread_ts: '9.000', text: 'Are the tests enough?' }); await flush();
  await f.click(questionFor(f, '9.000'));
  assert.equal(f.discussions[0].relatedTaskId, 'newer');
});

test('resuming a preparation failure still requires the missing PR and engine selection', async () => {
  for (const text of ['resume', 'Use the existing endpoint.']) {
    const f = fixture(JSON.stringify({ handled: ['1.000'], requests: [{ id: '1.000', stage: 'interrupted',
      message: { ts: '1.000' }, command: { type: 'fix', pr: 123, notes: '' } }] }));
    await f.runner.receive({ ts: '2.000', thread_ts: '1.000', text }); await flush();
    assert.equal(f.runs.length, 0, 'must not launch with an undefined engine or PR');
    await f.click(questionFor(f, '1.000'));
    assert.deepEqual(f.runKinds, ['fix']);
    assert.deepEqual(f.engines, ['claude']);
  }
});

const fixPlan = () => [
  { repo: 'FE', number: 123, branch: 'Alex_fe', url: 'https://github.com/o/fe/pull/123', state: 'OPEN' },
  { repo: 'BE', number: 123, branch: 'Alex_be', url: 'https://github.com/o/be/pull/123', state: 'OPEN' },
];

test('resolve all queues separate PR threads with one selected engine and isolated contexts', async () => {
  const f = fixture(undefined, { fixPlan: fixPlan() });
  await f.runner.receive({ ts: '100.000', text: 'resolve all prs under my name' }); await flush();
  await f.click(questionFor(f, '100.000')); await flush();
  assert.deepEqual(f.runKinds, ['fix', 'fix']);
  assert.deepEqual(f.fixPrs.map(p => p.repo), ['FE', 'BE']);
  assert.deepEqual(f.engines, ['claude', 'claude']);
  assert.notEqual(f.runs[0].thread_ts, f.runs[1].thread_ts);
  assert.notEqual(f.contexts[0].worktreeRoot, f.contexts[1].worktreeRoot);
  assert.equal(f.posts.filter(p => p.blocks).length, 1);
  assert.ok(f.posts.some(p => p.thread_ts === '100.000' && /finished/i.test(p.text)));
});

test('another batch reuses an already pending fix rather than scheduling it twice', async () => {
  const f = fixture(undefined, { fixPlan: [fixPlan()[0]], run: () => new Promise(() => {}) });
  await f.runner.receive({ ts: '100.000', text: 'resolve all prs' }); await flush();
  await f.click(questionFor(f, '100.000')); await flush();
  await f.runner.receive({ ts: '200.000', text: 'resolve all prs' }); await flush();
  await f.click(questionFor(f, '200.000')); await flush();
  assert.equal(f.runs.length, 1);
  assert.equal(f.state.requests.filter(r => r.command.type === 'fix').length, 1);
});

test('resuming batch delivery does not recreate a child fix that already finished', async () => {
  const f = fixture(JSON.stringify({ handled: ['100.000'], requests: [{ id: '100.000', stage: 'interrupted', engine: 'claude',
    message: { ts: '100.000', text: 'resolve all prs' }, command: { type: 'resolve' }, fixPlan: [{ ...fixPlan()[0], childId: 'done-child' }] }] }));
  await f.runner.receive({ ts: '200.000', thread_ts: '100.000', text: 'resume' }); await flush(); await flush();
  assert.equal(f.runs.length, 0);
  assert.equal(f.state.requests.length, 0);
});

test('stop in a batch thread also cancels its not-yet-started child fixes', async () => {
  const plan = [...fixPlan(), { ...fixPlan()[0], number: 124 }];
  const f = fixture(undefined, { fixPlan: plan, maxConcurrent: 1, run: () => new Promise(() => {}) });
  await f.runner.receive({ ts: '100.000', text: 'resolve all prs' }); await flush();
  await f.click(questionFor(f, '100.000')); await flush();
  assert.equal(f.runs.length, 1);
  assert.equal(f.state.requests.filter(r => r.stage === 'queued').length, 2);
  await f.runner.receive({ ts: '200.000', thread_ts: '100.000', text: 'stop' }); await flush();
  assert.equal(f.stops.length, 1);
  assert.equal(f.state.requests.filter(r => r.stage === 'queued').length, 0);
  assert.ok(f.posts.some(p => /2.*not started/.test(p.text)));
});

test('a clean bulk scan starts no fixes and cannot be triggered by another user', async () => {
  const f = fixture();
  await f.deliver({ ts: '90.000', user: 'OTHER', channel: 'C', text: 'resolve all prs' });
  assert.equal(f.posts.length, 0);
  await f.runner.receive({ ts: '100.000', text: 'resolve all prs' }); await flush();
  await f.click(questionFor(f, '100.000')); await flush();
  assert.equal(f.runs.length, 0);
  assert.ok(f.posts.some(p => /No.*PR.*fix/i.test(p.text)));
});

test('simultaneous batches cannot queue duplicate fixes across the Slack post await', async () => {
  const f = fixture(undefined, { fixPlan: [fixPlan()[0]], run: () => new Promise(() => {}) });
  for (const ts of ['100.000', '200.000']) { await f.runner.receive({ ts, text: 'resolve all prs' }); await flush(); }
  await Promise.all([f.click(questionFor(f, '100.000')), f.click(questionFor(f, '200.000'))]); await flush();
  assert.equal(f.runs.length, 1);
  assert.equal(f.state.requests.filter(r => r.command.type === 'fix').length, 1);
});

test('batch results report blocked and usage-paused fixes without claiming they finished', async () => {
  for (const kind of ['blocked', 'usage']) {
    const f = fixture(undefined, { fixPlan: [fixPlan()[0]], run: async () => {
      if (kind === 'usage') throw Object.assign(new Error('limit'), { name: 'UsageLimitError', engine: 'claude' });
      return { status: 'blocked', reason: 'A real application assertion failed' };
    } });
    await f.runner.receive({ ts: '100.000', text: 'resolve all prs' }); await flush();
    await f.click(questionFor(f, '100.000')); await flush();
    const updates = f.posts.filter(p => p.thread_ts === '100.000');
    assert.ok(updates.some(p => p.text.includes(kind === 'usage' ? 'paused for usage' : 'blocked: A real application assertion failed')));
    assert.ok(!updates.some(p => p.text.includes('fix run finished')));
  }
});
