const test = require('node:test');
const assert = require('node:assert/strict');
const { load, flush } = require('./helpers');

test('health distinguishes startup from a recovered Slack connection and identifies the process', async () => {
  let handler, connected;
  const connection = new Promise(resolve => { connected = resolve; });
  const { start } = load('src/runner.js', {
    './config': { missingEnv: () => [], config: { root: 'runner-root', slack: {}, triggerPort: 47800, gmail: {}, ghLogin: 'alex', owner: { first: 'Alex' } } },
    './state': { loadState: () => ({ requests: [], tasks: [], handled: () => false }) },
    './log': { logEvent() {} },
    '@slack/bolt': { App: class {
      constructor() { this.client = { conversations: { history: async () => ({ messages: [] }) } }; }
      action() {} message() {} start() { return connection; }
    } },
    'node:http': { createServer(fn) { handler = fn; return { on() {}, listen(_, __, callback) { callback(); } }; } },
  }, { process: { platform: 'test', pid: 42 } });
  const pending = start(); await flush();
  const health = () => {
    const response = { writeHead(code) { this.code = code; }, end(body) { this.body = JSON.parse(body); } };
    handler({ method: 'GET', url: '/health' }, response);
    return response;
  };
  assert.equal(health().code, 503);
  assert.equal(health().body.ready, false);
  connected(); await pending;
  assert.equal(health().code, 200);
  assert.deepEqual(health().body, { ready: true, pid: 42, root: 'runner-root' });
});

test('without OWNER_NAME and GITHUB_LOGIN, startup takes both from the gh account, or says what to set', async () => {
  const boot = (realGh) => {
    const config = { root: 'runner-root', slack: {}, triggerPort: 47800, gmail: {}, ghLogin: '', owner: { first: '' } };
    const { start } = load('src/runner.js', {
      './config': { missingEnv: () => [], config, setOwner: (name) => { config.owner = { name, first: name.split(' ')[0] }; } },
      './prs': { realGh },
      './state': { loadState: () => ({ requests: [], tasks: [], handled: () => false }) },
      './log': { logEvent() {} },
      '@slack/bolt': { App: class {
        constructor() { this.client = { conversations: { history: async () => ({ messages: [] }) } }; }
        action() {} message() {} start() { return Promise.resolve(); }
      } },
      'node:http': { createServer() { return { on() {}, listen(_, __, callback) { callback(); } }; } },
    }, { process: { platform: 'test', pid: 42 } });
    return { config, started: start() };
  };
  const ok = boot(async (args) => { assert.equal(args.join(' '), 'api user'); return '{"login":"alex-gh","name":"Alex Rivera"}'; });
  await ok.started;
  assert.equal(ok.config.ghLogin, 'alex-gh');
  assert.equal(ok.config.owner.name, 'Alex Rivera');
  await assert.rejects(boot(async () => { throw new Error('not logged in'); }).started, /Set GITHUB_LOGIN and OWNER_NAME in \.env/);
});

test('scheduled console logs are written before the process can exit', () => {
  const writes = [], scope = {};
  load('scripts/file-log.js', { 'node:fs': { mkdirSync() {}, appendFileSync(file, chunk) { writes.push([file, chunk.toString()]); } } },
    { global: scope, process: { argv: ['node', 'src/runner.js'] } });
  scope.console.log('ready');
  scope.console.error('failed');
  assert.ok(writes.every(([file]) => file.endsWith('runner.log')));
  assert.deepEqual(writes.map(([, text]) => text), ['ready\n', 'failed\n']);
});
