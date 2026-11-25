function redact(value) {
  return String(value).replace(/(?:xox[baprs]-|xapp-|sk-(?:proj-)?)[A-Za-z0-9_-]+/g, '[REDACTED]')
    .replace(/https:\/\/(?:hc-ping\.com|hooks\.slack\.com)\/[^\s"'<>]+/g, '[REDACTED URL]');
}

function logEvent(event, fields = {}) {
  console.log(redact(JSON.stringify({ time: new Date().toISOString(), event, ...fields })));
}

const timestamp = () => new Date().toISOString();
module.exports = { redact, logEvent, timestamp };
