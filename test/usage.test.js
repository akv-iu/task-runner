const test = require('node:test');
const assert = require('node:assert/strict');
const { usageDetails } = require('../src/usage');
const { classifyExit } = require('../src/engine');

test('reset reminders use explicit epoch, ISO, or duration values only', () => {
  const now = Date.parse('2026-11-14T12:00:00Z');
  assert.equal(usageDetails('Claude AI usage limit reached|1794659400', now).resetAt, '2026-11-14T12:30:00.000Z');
  assert.equal(usageDetails('{"type":"usage_limit_reached","resets_at":1794659400}', now).resetAt, '2026-11-14T12:30:00.000Z');
  assert.equal(usageDetails('Usage limit reached; try again at 2026-11-14T15:30:00+03:00', now).resetAt, '2026-11-14T12:30:00.000Z');
  assert.equal(usageDetails('Usage limit reached. Resets in 2h 30m', now).resetAt, '2026-11-14T14:30:00.000Z');
  assert.equal(usageDetails('Rate limit reached. Retry after 60 seconds', now).resetAt, '2026-11-14T12:01:00.000Z');
  assert.equal(usageDetails('Usage limit reached. Resets 5pm', now).resetAt, null);
  assert.equal(usageDetails('Usage limit reached', now).resetAt, null);
});

test('structured limit errors pause work without confusing ordinary instructions for a limit', () => {
  assert.equal(classifyExit(1, '{"error":{"code":"usage_limit_reached"}}'), 'limit');
  assert.equal(classifyExit(0, 'Before stopping for a usage limit, save notes.\nCompleted the task.'), 'ok');
});
