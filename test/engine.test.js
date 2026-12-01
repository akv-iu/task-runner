const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { buildEngineCommand, classifyExit } = require('../src/engine');
const { reportPrompt, newTaskPrompt } = require('../src/prompts');
const { Writable } = require('node:stream');
const inputStream = () => new Writable({ write(chunk, encoding, callback) { callback(); } });

// The runner's own root (drive letter normalized), not this file's __dirname.
const { root } = require('../src/config').config;
const has = (args, ...seq) => {
  const i = args.indexOf(seq[0]);
  assert.ok(i >= 0, `missing ${seq[0]} in ${args.join(' ')}`);
  seq.forEach((s, k) => assert.equal(args[i + k], s));
};

test('claude command', () => {
  const { cmd, args, input } = buildEngineCommand({
    engine: 'claude', effort: 'high', prompt: 'do it', cwd: 'D:\\x', lastMessageFile: 'D:\\x\\last.txt',
  });
  assert.equal(cmd, 'claude');
  assert.ok(args.includes('-p'));
  has(args, '--model', 'claude-opus-5-5');
  has(args, '--effort', 'high');
  has(args, '--permission-mode', 'auto');
  has(args, '--settings', path.join(root, 'config', 'claude-settings.json'));
  has(args, '--append-system-prompt-file', path.join(root, 'AGENTS.md'));
  assert.ok(!args.includes('do it'));
  assert.equal(input, 'do it');
});

test('codex command', () => {
  const { cmd, args } = buildEngineCommand({
    engine: 'codex', effort: 'medium', prompt: 'do it', imagePath: 'D:\\x\\task.png', cwd: 'D:\\x', lastMessageFile: 'D:\\x\\last.txt',
  });
  assert.equal(cmd, 'codex');
  assert.equal(args[0], 'exec');
  has(args, '-m', 'gpt-6.1-sol');
  has(args, '-c', 'model_reasoning_effort=medium');
  assert.ok(args.includes('--approve-for-me'));
  assert.ok(!args.includes('--full-auto'));
  assert.ok(args.includes('--skip-git-repo-check'));
  assert.ok(args.includes('sandbox_workspace_write.network_access=true'));
  has(args, '-i', 'D:\\x\\task.png');
  has(args, '-o', 'D:\\x\\last.txt');
  has(args, '-C', 'D:\\x');
});

test('classifyExit', () => {
  assert.equal(classifyExit(1, 'You have hit your usage limit. Try again later.'), 'limit');
  assert.equal(classifyExit(1, "Claude AI usage limit reached|1731600000"), 'limit');
  assert.equal(classifyExit(1, 'Please run /login · Invalid API key'), 'auth');
  assert.equal(classifyExit(1, 'Not logged in. Run codex login'), 'auth');
  assert.equal(classifyExit(0, ''), 'ok');
  assert.equal(classifyExit(2, 'some crash'), 'failed');
});

test('a limit message wins even when the run exits 0', () => {
  assert.equal(classifyExit(0, 'partial work...\nYou have hit your usage limit'), 'limit');
});

test('report prompt carries the weekly summary rules', () => {
  const p = reportPrompt({ weekLabel: '2026-11-08 to 2026-11-14', tasks: [{ title: 'Tool charts', notes: 'n' }], outFile: 'D:\\r.txt' });
  assert.match(p, /Start the paragraph with 'This week'/);
  assert.match(p, /It must be only one paragraph/);
  assert.match(p, /Tool charts/);
  assert.match(p, /D:\\r\.txt/);
});

test('new task prompt names the folder and contract files', () => {
  const p = newTaskPrompt({ folder: 'D:\\ev\\pending-x', imagePath: 'D:\\ev\\pending-x\\task.png', note: 'urgent' });
  assert.match(p, /progress\.txt/);
  assert.match(p, /result\.json/);
  assert.match(p, /task\.png/);
  assert.match(p, /urgent/);
  assert.match(p, /tests\.txt/);
});

test('report prompt uses the accepted weekly summary wording exactly', () => {
  const { WEEKLY_SUMMARY_PROMPT } = require('../src/prompts');
  assert.ok(WEEKLY_SUMMARY_PROMPT.includes(
    'do not use the following words or phrases: "diligently, meticulously, successfully, steadfastly, adeptly, persisted, commenced, embarked on, conducted, conducted a review, in the upcoming week, dedicate, notably, thoroughly, comprehensive". Do not add a final summary sentence.',
  ));
  assert.doesNotMatch(WEEKLY_SUMMARY_PROMPT, /etc\./);
});


test('child environment strips runner tokens and isolates the assigned branch', () => {
  const { buildEngineEnvironment } = require('../src/engine');
  const env = buildEngineEnvironment({ Path: 'tools', SLACK_BOT_TOKEN: 'fake', slack_app_token: 'fake',
    HC_REPORT_URL: 'fake', TASK_RUNNER_PR_BRANCH: 'untrusted', HOME: 'home' }, 'assigned');
  assert.equal(env.SLACK_BOT_TOKEN, undefined);
  assert.equal(env.slack_app_token, undefined);
  assert.equal(env.HC_REPORT_URL, undefined);
  assert.equal(env.Path, undefined);
  assert.equal(env.HOME, 'home');
  assert.equal(env.TASK_RUNNER_PR_BRANCH, 'assigned');
  assert.deepEqual(JSON.parse(env.TASK_RUNNER_REPO_DIRS), require('../src/config').config.repos.map(repo => repo.dir));
  assert.ok(env.PATH.endsWith('tools'));
});

test('spawn errors reject the engine promise and close its log', async () => {
  const { EventEmitter } = require('node:events');
  const { load } = require('./helpers');
  let ended = false;
  const log = new EventEmitter(); log.write = () => {}; log.end = () => { ended = true; };
  const child = new EventEmitter(); child.stdin = inputStream(); child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
  const { runEngine } = load('src/engine.js', {
    './config': { config: { root: '.', binDir: 'bin', logsDir: 'logs', models: { claude: 'mock' } } },
    './guard': { findReal: () => 'mock.exe' },
    'node:fs': { mkdirSync() {}, createWriteStream: () => log },
    'node:child_process': { spawn: () => { queueMicrotask(() => child.emit('error', new Error('spawn EACCES'))); return child; } },
  });
  await assert.rejects(runEngine({ engine: 'claude', effort: 'high', prompt: 'test', folder: '.', jobId: 'test' }), /EACCES/);
  assert.equal(ended, true);
});


test('abort terminates the Windows process tree and waits for close', async () => {
  const { EventEmitter } = require('node:events');
  const { load } = require('./helpers');
  const controller = new AbortController(), killed = [];
  const log = new EventEmitter(); log.write = () => {}; log.end = () => {};
  const child = new EventEmitter(); Object.assign(child, { pid: 12345, exitCode: null, signalCode: null,
    stdin: inputStream(), stdout: new EventEmitter(), stderr: new EventEmitter() });
  const { runEngine } = load('src/engine.js', {
    './config': { config: { root: '.', binDir: 'bin', logsDir: 'logs', models: { claude: 'mock' } } },
    './guard': { findReal: () => 'mock.exe' },
    'node:fs': { mkdirSync() {}, createWriteStream: () => log },
    'node:child_process': { spawn: () => child, execFile: (cmd, args, opts, callback) => {
      killed.push([cmd, args.join(' ')]);
      queueMicrotask(() => { child.exitCode = 1; callback(null); child.emit('close', 1); });
    } },
  }, { process: { platform: 'win32', env: { PATH: 'tools' } } });
  const result = await runEngine({ engine: 'claude', folder: '.', jobId: 'test', signal: controller.signal },
    { onSpawn: () => controller.abort() });
  assert.equal(result.status, 'cancelled');
  assert.equal(killed[0][0], 'taskkill');
  assert.match(killed[0][1], /\/pid 12345 \/T \/F/);
});


test('Codex screenshot input cannot consume the task instructions as another image', () => {
  for (const imagePath of [undefined, 'D:\\task images\\screenshot.png']) {
    const { args, input } = buildEngineCommand({ engine: 'codex', effort: 'high', prompt: 'Fix the screenshot issue',
      imagePath, cwd: root, lastMessageFile: path.join(root, 'last.txt') });
    const separator = args.indexOf('--');
    assert.ok(separator > 0);
    assert.equal(args.length - separator - 1, 1);
    assert.equal(args[separator + 1], '-');
    assert.match(input, /Fix the screenshot issue$/);
    if (imagePath) assert.equal(args[separator - 1], imagePath);
  }
});


test('quiet engines send honest heartbeats, reset on milestones, and stop updates on cancellation', async () => {
  const { EventEmitter } = require('node:events');
  const { load, memoryFs } = require('./helpers');
  const fs = memoryFs(), updates = [], cleared = [];
  let now = 0, tick;
  const log = new EventEmitter(); log.write = () => {}; log.end = () => {};
  fs.createWriteStream = () => log;
  const child = new EventEmitter(); Object.assign(child, { pid: 123, exitCode: null, signalCode: null,
    stdin: inputStream(), stdout: new EventEmitter(), stderr: new EventEmitter() });
  const controller = new AbortController();
  const { runEngine } = load('src/engine.js', {
    './config': { config: { root: '.', binDir: 'bin', logsDir: 'logs', models: { claude: 'mock' } } },
    './guard': { findReal: () => 'mock.exe' }, 'node:fs': fs,
    'node:child_process': { spawn: () => child, execFile() {} },
  }, { process: { platform: 'win32', env: { PATH: 'tools' } }, Date: { now: () => now },
    setInterval: (fn) => { tick = fn; return 'poll'; }, clearInterval: (id) => cleared.push(id),
    setTimeout: () => 'limit', clearTimeout: (id) => cleared.push(id) });
  const run = runEngine({ engine: 'claude', folder: '.', jobId: 'heartbeat', signal: controller.signal },
    { onProgress: (line) => updates.push(line) });
  now = 119999; tick(); assert.equal(updates.length, 0);
  now = 120000; tick();
  assert.match(updates[0], /process still running \(2 min elapsed\).*No new milestone/);
  tick(); assert.equal(updates.length, 1);
  fs.writeFileSync(path.join('.', 'progress.txt'), 'Testing: running the relevant suite');
  now = 150000; tick();
  assert.equal(updates[1], 'Testing: running the relevant suite');
  now = 269999; tick(); assert.equal(updates.length, 2);
  now = 270000; tick(); assert.match(updates[2], /Last update: Testing:/);
  controller.abort();
  now = 500000; tick(); assert.equal(updates.length, 3);
  child.exitCode = 1; child.emit('close', 1);
  assert.equal((await run).status, 'cancelled');
  assert.deepEqual(cleared.sort(), ['limit', 'poll']);
});

test('new tasks and PR fixes request estimates and stage updates without assuming success', () => {
  const { fixPrPrompt } = require('../src/prompts');
  const prompts = [newTaskPrompt({ folder: 'evidence', imagePath: 'task.png' }),
    fixPrPrompt({ folder: 'evidence', pr: { repo: 'FE', number: 1 }, context: '' })];
  for (const prompt of prompts) {
    assert.match(prompt, /rough total time estimate as a range/);
    assert.match(prompt, /too early to estimate/);
    assert.match(prompt, /do not claim tests passed or PRs exist until verified/);
  }
  assert.match(prompts[0], /Coding, Testing, Preparing draft PRs, Capturing evidence/);
  assert.match(prompts[0], /Start video recording before final manual UI verification/);
  assert.match(prompts[0], /do not rerun tests just to photograph their output/);
  assert.doesNotMatch(prompts[1], /Start video recording before final manual UI verification/);
});


test('concurrent engine environments receive only their assigned ports and workspace', () => {
  const { buildEngineEnvironment } = require('../src/engine');
  const context = { id: 'task1', worktreeRoot: 'work/task1', frontendPort: 15000, backendPort: 15001 };
  const env = buildEngineEnvironment({ PATH: 'tools', TASK_RUNNER_FRONTEND_PORT: '9999', GMAIL_QUERY: 'private query' }, 'Alex_task1', context);
  assert.equal(env.TASK_RUNNER_FRONTEND_PORT, '15000');
  assert.equal(env.TASK_RUNNER_BACKEND_PORT, '15001');
  assert.equal(env.REACT_APP_API_URL, 'http://localhost:15000/api');
  assert.equal(env.REACT_APP_APIENDPOINT, 'http://localhost:15000/api');
  assert.equal(env.TASK_RUNNER_WORKTREE_ROOT, 'work/task1');
  assert.equal(env.GMAIL_QUERY, undefined);
});

test('engines get push rights only for the branch assigned to their run', () => {
  const { buildEngineEnvironment } = require('../src/engine');
  const parent = { PATH: 'tools', TASK_RUNNER_PR_BRANCH: 'Mallory_x', TASK_RUNNER_BRANCH_PREFIX: 'Mallory_' };
  assert.equal(buildEngineEnvironment(parent, 'Alex_task_1').TASK_RUNNER_PR_BRANCH, 'Alex_task_1');
  const none = buildEngineEnvironment(parent);
  assert.equal(none.TASK_RUNNER_PR_BRANCH, undefined, 'a run with no branch inherits none from the parent');
  assert.equal(none.TASK_RUNNER_BRANCH_PREFIX, undefined);
});

test('owner names become branch-safe first names, falling back to the GitHub login', () => {
  const { config, setOwner } = require('../src/config');
  setOwner('José Rivera');
  assert.equal(config.owner.branchPrefix, 'Jose_', 'accents are dropped');
  setOwner('李明', 'he/him', 'li-ming');
  assert.equal(config.owner.name, '李明', 'the real name stays for prose');
  assert.equal(config.owner.branchPrefix, 'liming_', 'a name with no Latin letters uses the login');
  setOwner('', undefined, 'alex-gh');
  assert.equal(config.owner.name, 'alex-gh');
  setOwner('');
  assert.equal(config.owner.branchPrefix, '');
});

test('discussion launches restrict tools and never enable automatic write approval', () => {
  const codex = buildEngineCommand({ engine: 'codex', effort: 'medium', prompt: 'Investigate', cwd: root, lastMessageFile: 'last.txt', readOnly: true }).args;
  assert.ok(!codex.includes('--approve-for-me'));
  assert.equal(codex[codex.indexOf('--sandbox') + 1], 'read-only');
  assert.ok(codex.includes('approval_policy="never"'));
  assert.ok(codex.includes('--ignore-user-config'));
  assert.ok(codex.includes('windows.sandbox="elevated"'));
  const claude = buildEngineCommand({ engine: 'claude', effort: 'medium', prompt: 'Investigate', readOnly: true }).args;
  assert.equal(claude[claude.indexOf('--permission-mode') + 1], 'plan');
  assert.equal(claude[claude.indexOf('--tools') + 1], 'Read,Glob,Grep');
  assert.ok(claude.includes('--safe-mode'));
  assert.ok(claude.includes('--strict-mcp-config'));
});

test('discussion findings use the final response instead of combined diagnostic output', async () => {
  const { EventEmitter } = require('node:events');
  const { load, memoryFs } = require('./helpers');
  for (const engine of ['claude', 'codex']) {
    const fs = memoryFs();
    const log = new EventEmitter(); log.write = () => {}; log.end = () => {};
    fs.createWriteStream = () => log;
    const child = new EventEmitter(); Object.assign(child, { pid: 123, exitCode: null, signalCode: null,
      stdin: inputStream(), stdout: new EventEmitter(), stderr: new EventEmitter() });
    const json = '{"reply":"The boundary test is useful.","proposal":null}';
    const { runEngine } = load('src/engine.js', {
      './config': { config: { root: '.', binDir: 'bin', logsDir: 'logs', models: { claude: 'mock', codex: 'mock' } } },
      './guard': { findReal: () => 'mock.exe' }, 'node:fs': fs,
      'node:child_process': { spawn: () => {
        queueMicrotask(() => {
          child.stderr.emit('data', Buffer.from('Diagnostic message\n'));
          child.stdout.emit('data', Buffer.from(engine === 'claude' ? json : 'Working...'));
          if (engine === 'codex') fs.writeFileSync(path.join('.', 'last-message.txt'), json);
          child.exitCode = 0; child.emit('close', 0);
        });
        return child;
      }, execFile() {} },
    });
    const result = await runEngine({ engine, effort: 'medium', folder: '.', jobId: 'analysis', readOnly: true });
    assert.equal(result.finalMessage, json);
    assert.match(result.output, /Diagnostic message/);
  }
});

test('engine attempt logs join split UTF-8 output, label streams, redact tokens, and record exit', async () => {
  const { EventEmitter } = require('node:events');
  const { load } = require('./helpers');
  const lines = [];
  const log = new EventEmitter(); log.write = (line) => lines.push(line); log.end = () => {};
  const child = new EventEmitter(); child.stdin = inputStream(); child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
  const { runEngine } = load('src/engine.js', {
    './config': { config: { root: '.', binDir: 'bin', logsDir: 'logs', models: { claude: 'mock' } } },
    './guard': { findReal: () => 'mock.exe' },
    'node:fs': { mkdirSync() {}, createWriteStream: () => log },
    'node:child_process': { spawn: () => { queueMicrotask(() => {
      const text = Buffer.from('caf\u00e9 xoxb-private-token\n');
      child.stdout.emit('data', text.subarray(0, 4)); child.stdout.emit('data', text.subarray(4));
      child.stderr.emit('data', Buffer.from('warning without newline'));
      child.emit('close', 0);
    }); return child; } },
  });
  const result = await runEngine({ engine: 'claude', folder: '.', jobId: 'logged' });
  assert.equal(result.status, 'ok');
  assert.match(lines.join(''), /\[stdout\] caf\u00e9 \[REDACTED\]/);
  assert.match(lines.join(''), /\[stderr\] warning without newline/);
  assert.match(lines.join(''), /Finished: exit=0; ok/);
  assert.doesNotMatch(lines.join(''), /xoxb-private/);
});

test('both engines deliver a large UTF-8 prompt intact over stdin with short launch arguments', async () => {
  const { load } = require('./helpers');
  const { EventEmitter } = require('node:events');
  const { spawn } = require('node:child_process');
  const { createHash } = require('node:crypto');
  for (const engine of ['claude', 'codex']) {
    const prompt = 'PR context: caf\u00e9 \u674e\u660e\n'.repeat(10000);
    const log = new EventEmitter(); log.write = () => {}; log.end = () => {};
    const { runEngine } = load('src/engine.js', {
      './config': { config: { root: '.', projects: '.', binDir: 'bin', logsDir: 'logs', models: { claude: 'mock', codex: 'mock' } } },
      './guard': { findReal: () => 'mock.exe' },
      'node:fs': { mkdirSync() {}, existsSync: () => false, createWriteStream: () => log },
      'node:child_process': { spawn(_, args, options) {
        assert.ok(args.join(' ').length < 2000);
        assert.ok(!args.includes(prompt));
        assert.deepEqual(Array.from(options.stdio), ['pipe', 'pipe', 'pipe']);
        // A real child verifies pipe delivery and EOF without invoking an AI service.
        return spawn(process.execPath, ['-e', "const h=require('node:crypto').createHash('sha256');process.stdin.on('data',d=>h.update(d));process.stdin.on('end',()=>process.stdout.write(h.digest('hex')));"], options);
      } },
    });
    const result = await runEngine({ engine, effort: 'medium', prompt, folder: '.', jobId: 'large-input' });
    assert.equal(result.status, 'ok');
    const input = engine === 'codex' ? `Read and follow AGENTS.md before anything else.\n\n${prompt}` : prompt;
    assert.equal(result.finalMessage, createHash('sha256').update(input).digest('hex'));
  }
});

test('an early CLI exit closing stdin preserves its actual error output', async () => {
  const { load } = require('./helpers');
  const { EventEmitter } = require('node:events');
  const log = new EventEmitter(); log.write = () => {}; log.end = () => {};
  const child = new EventEmitter();
  Object.assign(child, { stdin: inputStream(), stdout: new EventEmitter(), stderr: new EventEmitter() });
  const { runEngine } = load('src/engine.js', {
    './config': { config: { root: '.', binDir: 'bin', logsDir: 'logs', models: { claude: 'mock' } } },
    './guard': { findReal: () => 'mock.exe' },
    'node:fs': { mkdirSync() {}, createWriteStream: () => log },
    'node:child_process': { spawn: () => {
      queueMicrotask(() => {
        child.stdin.emit('error', Object.assign(new Error('broken pipe'), { code: 'EPIPE' }));
        child.stderr.emit('data', Buffer.from('unknown option --new'));
        child.emit('close', 1);
      });
      return child;
    } },
  });
  const result = await runEngine({ engine: 'claude', prompt: 'test', folder: '.', jobId: 'early-exit' });
  assert.equal(result.status, 'failed');
  assert.match(result.output, /unknown option/);
});
