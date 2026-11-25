const test = require('node:test');
const assert = require('node:assert/strict');
const { weekRange } = require('../src/week');

test('Friday Nov 13 2026 is in the Nov 8 to Nov 14 week', () => {
  assert.equal(weekRange(new Date(2026, 10, 13, 20, 0)).label, '2026-11-08 to 2026-11-14');
});

test('a Sunday starts its own week', () => {
  const w = weekRange(new Date(2026, 10, 15, 0, 5));
  assert.equal(w.label, '2026-11-15 to 2026-11-21');
  assert.equal(w.start.getDay(), 0);
});

test('Saturday 23:59 is the end of the same week', () => {
  assert.equal(weekRange(new Date(2026, 10, 14, 23, 59)).label, '2026-11-08 to 2026-11-14');
});
