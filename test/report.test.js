const test = require('node:test');
const assert = require('node:assert/strict');
const { isAfterWeeklyReport, weekTasks } = require('../src/report');

// Week of Sun Nov 8 to Sat Nov 14, 2026.
const fri2005 = new Date(2026, 10, 13, 20, 5);

test('a task started after this week\'s report is flagged', () => {
  assert.equal(isAfterWeeklyReport(new Date(2026, 10, 13, 21, 0), fri2005), true);
});

test('no report yet means not after', () => {
  assert.equal(isAfterWeeklyReport(new Date(2026, 10, 12, 10, 0), undefined), false);
});

test('last week\'s report does not flag this week\'s task', () => {
  assert.equal(isAfterWeeklyReport(new Date(2026, 10, 16, 9, 0), fri2005), false);
});

test('a task started before the report is not flagged', () => {
  assert.equal(isAfterWeeklyReport(new Date(2026, 10, 13, 9, 0), fri2005), false);
});

test('weekTasks keeps only tasks started this Sunday to Saturday', () => {
  const tasks = [
    { title: 'last week', startedAt: new Date(2026, 10, 7, 23, 0).toISOString() },
    { title: 'sunday', startedAt: new Date(2026, 10, 8, 0, 1).toISOString() },
    { title: 'friday', startedAt: new Date(2026, 10, 13, 12, 0).toISOString() },
  ];
  assert.deepEqual(weekTasks(tasks, fri2005).map((t) => t.title), ['sunday', 'friday']);
});

test('reports include this week\'s work on older tasks, without including older completed work', () => {
  const tasks = [
    { title: 'Old PR fixed this week', startedAt: '2026-11-01T12:00:00Z', activity: [{ at: '2026-11-12T18:00:00Z', summary: 'Fixed review comments' }] },
    { title: 'Only old work', startedAt: '2026-11-01T12:00:00Z', activity: [{ at: '2026-11-06T18:00:00Z', summary: 'Original implementation' }] },
  ];
  assert.deepEqual(weekTasks(tasks, fri2005).map(t => t.title), ['Old PR fixed this week']);
});
