const test = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers');

test('Gmail baselines old mail, paginates new messages, and does not mark failed notifications delivered', async () => {
  const state = { save() {} }, posted = [];
  let phase = 0, fail = true, gets = 0;
  const api = { users: { messages: {
    list: async ({ pageToken, q }) => {
      assert.match(q, /notifications@github.com/);
      return { data: pageToken ? { messages: [{ id: 'old2', threadId: 'b' }] }
        : { messages: [...(phase ? [{ id: 'new', threadId: 'c' }] : []), { id: 'old1', threadId: 'a' }], nextPageToken: 'page2' } };
    },
    get: async ({ format }) => { gets++; assert.equal(format, 'metadata'); return {
      data: { payload: { headers: [{ name: 'Subject', value: '@here review <untrusted>' }] } },
    }; },
  } } };
  const { createGmailMonitor } = load('src/gmail.js', {
    './config': { config: { secretsDir: 'private', gmail: {} } },
  });
  const monitor = createGmailMonitor({ state, apiFactory: () => api, post: async (message) => {
    if (fail) throw new Error('Slack offline'); posted.push(message);
  } });
  await monitor.poll(); assert.equal(gets, 0); assert.equal(state.gmailSeen.length, 2);
  phase = 1;
  await assert.rejects(monitor.poll(), /Slack offline/);
  assert.ok(!state.gmailSeen.includes('new'));
  fail = false; await monitor.poll(); await monitor.poll();
  assert.equal(posted.length, 1);
  assert.equal(posted[0].mrkdwn, false);
  assert.match(posted[0].text, /mail.google.com/);
  assert.equal(state.gmailSeen.length, 3);
});

test('Gmail OAuth uses separate read-only credentials, PKCE, and checks callback state before writing', async () => {
  const { createHash } = require('node:crypto');
  let callback, authOptions, tokenRequest;
  const writes = [];
  const server = { listen(_port, _host, fn) { fn(); }, address: () => ({ port: 12345 }), close() {}, on() {} };
  const client = { generateAuthUrl(options) { authOptions = options; return 'https://accounts.google.com/test'; },
    getToken: async (options) => { tokenRequest = options; return { tokens: { access_token: 'test', refresh_token: 'test-refresh' } }; } };
  load('scripts/google-login.js', {
    'node:fs': { existsSync: () => true, mkdirSync() {}, writeFileSync: (...args) => writes.push(args) },
    'node:http': { createServer(fn) { callback = fn; return server; } },
    'node:child_process': { execFile() {} },
    '../src/gmail': { CLIENT_PATH: 'private/client.json', oauthClient: () => client, GMAIL_SCOPES: ['gmail.readonly'], GMAIL_TOKEN_PATH: 'private/gmail.json' },
  }, { process: { argv: ['node', 'login', '--gmail'] }, setTimeout: () => 1, clearTimeout() {}, console: { log() {}, error() {} } });
  const response = { writeHead(status) { this.status = status; return this; }, end() {} };
  await callback({ method: 'GET', url: '/oauth2callback?code=fake&state=wrong' }, response);
  assert.equal(response.status, 400); assert.equal(writes.length, 0);
  await callback({ method: 'GET', url: `/oauth2callback?code=fake&state=${authOptions.state}` }, response);
  assert.deepEqual(Array.from(authOptions.scope), ['gmail.readonly']);
  assert.equal(authOptions.code_challenge_method, 'S256');
  assert.equal(createHash('sha256').update(tokenRequest.codeVerifier).digest('base64url'), authOptions.code_challenge);
  assert.equal(writes.length, 1); assert.equal(writes[0][0], 'private/gmail.json');
});

test('report MIME keeps one self recipient and cannot inject headers, even with Unicode subjects', () => {
  const { reportMessage } = require('../src/gmail');
  const subject = `R\u00e9sum\u00e9 ${'long title '.repeat(12)}\r\nBcc: attacker@example.test`;
  const raw = reportMessage('owner@example.test', { key: 'task:1', subject, text: 'Result \u2713', to: 'attacker@example.test' });
  const message = Buffer.from(raw, 'base64url').toString();
  const [headers, body] = message.split('\r\n\r\n');
  assert.match(headers, /From: owner@example.test\r\nTo: owner@example.test\r\n/);
  assert.doesNotMatch(headers, /\r\n(?:Bcc|Cc):/i);
  const words = [...headers.matchAll(/=\?UTF-8\?B\?([^?]+)\?=/g)];
  assert.ok(words.every((m) => m[0].length <= 75));
  assert.equal(words.map((m) => Buffer.from(m[1], 'base64').toString()).join(''), subject.replace(/\s+/g, ' ').slice(0, 200));
  assert.equal(Buffer.from(body.replace(/\r\n/g, ''), 'base64').toString(), 'Result \u2713');
  assert.throws(() => reportMessage('owner@example.test\r\nBcc: other@example.test', { key: 'task:1', subject: 's', text: 't' }), /valid email/);
});

test('self reports use the Gmail profile recipient and suppress duplicate concurrent or restored sends', async () => {
  const { sendSelfReport } = require('../src/gmail');
  const state = { save() {} };
  let calls = 0;
  const api = { users: { getProfile: async () => ({ data: { emailAddress: 'owner@example.test' } }), messages: {
    send: async (request, options) => {
      calls++;
      assert.equal(options.retry, false);
      assert.match(Buffer.from(request.requestBody.raw, 'base64url').toString(), /To: owner@example.test/);
      return { data: { id: 'sent-id' } };
    },
  } } };
  const report = { key: 'task:duplicate', subject: 'Completed task', text: 'Result' };
  const result = await Promise.all([sendSelfReport(state, report, () => api), sendSelfReport(state, report, () => api)]);
  assert.deepEqual(result.map((r) => r.status), ['sent', 'already_sent']);
  const restored = { ...JSON.parse(JSON.stringify(state)), save() {} };
  assert.equal((await sendSelfReport(restored, report, () => api)).status, 'already_sent');
  assert.equal(calls, 1);
});

test('uncertain email delivery is never resent automatically; definite API rejections can be retried', async () => {
  const { sendSelfReport } = require('../src/gmail');
  const state = { save() {} };
  let calls = 0, reject = true;
  const api = { users: { getProfile: async () => ({ data: { emailAddress: 'owner@example.test' } }), messages: {
    send: async () => { calls++; throw Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }); },
  } } };
  const report = { key: 'task:uncertain', subject: 'Task', text: 'Result' };
  await assert.rejects(sendSelfReport(state, report, () => api), /timeout/);
  assert.equal(state.gmailSent[report.key].status, 'uncertain');
  assert.equal((await sendSelfReport(state, report, () => api)).status, 'uncertain');
  assert.equal(calls, 1);
  api.users.messages.send = async () => {
    if (reject) throw Object.assign(new Error('scope'), { response: { status: 403 } });
    return { data: { id: 'sent' } };
  };
  const next = { ...report, key: 'task:rejected' };
  await assert.rejects(sendSelfReport(state, next, () => api), /scope/);
  assert.equal(state.gmailSent[next.key].status, 'failed');
  reject = false;
  assert.equal((await sendSelfReport(state, next, () => api)).status, 'sent');
});

test('sending OAuth permission is requested only with the explicit --send flag', () => {
  let scopes;
  const server = { listen(_p, _h, fn) { fn(); }, address: () => ({ port: 12345 }), on() {} };
  load('scripts/google-login.js', {
    'node:fs': { existsSync: () => true },
    'node:http': { createServer: () => server },
    'node:child_process': { execFile() {} },
    '../src/gmail': { CLIENT_PATH: 'client', oauthClient: () => ({ generateAuthUrl: (options) => { scopes = options.scope; return 'url'; } }),
      GMAIL_SCOPES: ['gmail.readonly'], GMAIL_SEND_SCOPE: 'gmail.send', GMAIL_TOKEN_PATH: 'gmail' },
  }, { process: { argv: ['node', 'login', '--gmail', '--send'] }, setTimeout() {}, console: { log() {}, error() {} } });
  assert.deepEqual(Array.from(scopes), ['gmail.readonly', 'gmail.send']);
});
