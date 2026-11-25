// Small JSON state: which Slack messages were handled, which engine ran last, when the
// weekly report went out, and the tasks of each week.
const fs = require('node:fs');

const MAX_HANDLED = 500;

function loadState(file) {
  const exists = fs.existsSync(file);
  const data = exists ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
  const handledList = data.handled || [];
  const state = {
    isNew: !exists,
    lastEngine: data.lastEngine,
    lastReportAt: data.lastReportAt,
    tasks: data.tasks || [],
    requests: data.requests || [],
    nextPort: data.nextPort || 15000,
    gmailSeen: data.gmailSeen,
    gmailSent: data.gmailSent || {},
    menuPin: data.menuPin,
    handled: (ts) => handledList.includes(ts),
    markHandled: (ts) => {
      if (!handledList.includes(ts)) handledList.push(ts);
      if (handledList.length > MAX_HANDLED) handledList.splice(0, handledList.length - MAX_HANDLED);
    },
    save: () => {
      const out = {
        handled: handledList,
        lastEngine: state.lastEngine,
        lastReportAt: state.lastReportAt,
        tasks: state.tasks,
        requests: state.requests,
        nextPort: state.nextPort,
        gmailSeen: state.gmailSeen,
        gmailSent: state.gmailSent,
        menuPin: state.menuPin,
      };
      // Replace atomically so an interrupted write cannot corrupt the only state copy.
      fs.writeFileSync(`${file}.tmp`, JSON.stringify(out, null, 2));
      fs.renameSync(`${file}.tmp`, file);
    },
  };
  return state;
}

module.exports = { loadState };
