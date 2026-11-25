const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadState } = require('../src/state');

test('handled messages survive a reload', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tr-')), 'state.json');
  const s = loadState(file);
  assert.equal(s.isNew, true);
  s.markHandled('1731600000.000100');
  s.lastEngine = 'codex';
  s.save();
  const again = loadState(file);
  assert.equal(again.isNew, false);
  assert.equal(again.handled('1731600000.000100'), true);
  assert.equal(again.handled('1731600000.000200'), false);
  assert.equal(again.lastEngine, 'codex');
});


test('pending requests survive atomic state replacement', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tr-state-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'state.json');
  const state = loadState(file);
  state.requests.push({ id: '1.2', stage: 'queued', engine: 'codex', message: { ts: '1.2' } });
  state.save();
  state.lastEngine = 'claude'; state.nextPort = 15012; state.gmailSeen = ['mail-id']; state.gmailSent = { 'task:1': { status: 'sent' } }; state.save();
  const restored = loadState(file);
  assert.equal(restored.requests[0].stage, 'queued');
  assert.equal(restored.requests[0].engine, 'codex');
  assert.equal(restored.lastEngine, 'claude');
  assert.equal(restored.nextPort, 15012);
  assert.deepEqual(restored.gmailSeen, ['mail-id']);
  assert.equal(restored.gmailSent['task:1'].status, 'sent');
  assert.equal(fs.existsSync(file + '.tmp'), false);
});
