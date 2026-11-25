// Weekly report helpers. Weeks run Sunday to Saturday; the report goes out Friday 20:00.
const { weekRange } = require('./week');

const sameWeek = (a, b) => weekRange(new Date(a)).label === weekRange(new Date(b)).label;

// True when this week's report was already posted before the task started.
function isAfterWeeklyReport(startedAt, lastReportAt) {
  if (!lastReportAt) return false;
  return sameWeek(startedAt, lastReportAt) && new Date(startedAt) > new Date(lastReportAt);
}

function workThisWeek(task, now) {
  const { start, end } = weekRange(now);
  return (task.activity || [{ at: task.startedAt, summary: task.summary }]).filter(entry => {
    const at = new Date(entry.at);
    return at >= start && at <= end;
  });
}

const weekTasks = (tasks, now) => tasks.filter(task => workThisWeek(task, now).length);

module.exports = { isAfterWeeklyReport, weekTasks, workThisWeek };
