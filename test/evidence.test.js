const test = require('node:test');
const assert = require('node:assert/strict');
const { ports } = require('../evidence/ports');
const { frontendOptions } = require('../evidence/frontend');
const { load } = require('./helpers');

test('invalid seed exports fail before database startup', () => {
  const path = require('node:path');
  assert.throws(() => load('evidence/stack.js', { [path.resolve('seed.js')]: { seed: async () => {} } }, {
    process: { argv: ['node', 'stack.js', '--backend', 'backend', '--seed', 'seed.js', '--out', 'out'], env: {} },
  }), /seed.js must use module.exports/);
});

test('evidence database permits a cold Windows startup without a custom retry wrapper', async () => {
  const path = require('node:path');
  const { flush } = require('./helpers');
  let launchOptions;
  load('evidence/stack.js', {
    [path.resolve('seed.js')]: async () => {},
    [path.resolve('backend/node_modules/mongoose')]: { Types: { ObjectId: class {} }, connect() {}, connection: { once() {} } },
    [path.resolve('backend/node_modules/mongodb-memory-server')]: { MongoMemoryServer: { create: async options => { launchOptions = options; return { getUri: () => 'mongodb://127.0.0.1/test' }; } } },
    [path.resolve('backend/node_modules/jsonwebtoken')]: {},
    [path.resolve('backend/dist/server.js')]: {},
    'node:fs': { mkdirSync() {} },
  }, { process: { argv: ['node', 'stack.js', '--backend', 'backend', '--seed', 'seed.js', '--out', 'out'], env: {} } });
  await flush();
  assert.equal(launchOptions.instance.launchTimeout, 120000);
});

test('task ports control the frontend, proxy, and API URL without editing app source', () => {
  const env = { TASK_RUNNER_FRONTEND_PORT: '15000', TASK_RUNNER_BACKEND_PORT: '15001' };
  assert.deepEqual(ports(env), { frontend: 15000, backend: 15001 });
  const options = frontendOptions('worktree', env);
  assert.equal(options.server.port, 15000);
  assert.equal(options.server.strictPort, true);
  assert.equal(options.server.proxy['/api'].target, 'http://localhost:15001');
  const requestPath = '/api/bm/materials';
  assert.equal(options.server.proxy['/api'].rewrite(requestPath), requestPath);
  assert.equal(options.define['process.env.REACT_APP_APIENDPOINT'], '"http://localhost:15000/api"');
  assert.equal(options.define['process.env.REACT_APP_API_URL'], '"http://localhost:15000/api"');
  for (const route of ['/api', '/timer-service', '/messaging-service']) {
    const handlers = {};
    const proxy = options.server.proxy[route];
    assert.equal(proxy.target, 'http://localhost:15001');
    assert.equal(proxy.ws, true);
    proxy.configure({ on: (event, handler) => { handlers[event] = handler; } });
    for (const event of ['proxyReq', 'proxyReqWs']) {
      const removed = [];
      handlers[event]({ removeHeader: header => removed.push(header) });
      assert.deepEqual(removed, ['origin']);
    }
  }
  assert.throws(() => ports({ TASK_RUNNER_FRONTEND_PORT: 'abc' }), /Evidence ports/);
  assert.throws(() => ports({ TASK_RUNNER_FRONTEND_PORT: '4500' }), /distinct/);
});

test('one signed-in recording context can capture screenshots and video together', async () => {
  const contexts = [];
  const browser = { newContext: async (options) => {
    const context = { newPage: async () => ({ screenshot() {} }), options };
    contexts.push(context); return context;
  } };
  const { newSignedInPage } = load('evidence/browser.js', { 'playwright-core': { chromium: {} } });
  const { context, page } = await newSignedInPage(browser, 'local-test-token', { recordDir: 'recordings' });
  assert.equal(contexts.length, 1);
  assert.equal(context.options.recordVideo.dir, 'recordings');
  assert.equal(context.options.storageState.origins[0].localStorage[0].value, 'local-test-token');
  assert.equal(typeof page.screenshot, 'function');
});
