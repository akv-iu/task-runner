// Turns a Slack message into a command. A command-like text wins over an attached image,
// so "fix pr 12" with a screenshot is a fix that carries the screenshot.
function parseCommand(text, hasImage) {
  const t = (text || '').trim();
  if (/^(?:hi|hello|hey|help|menu)[!.?]*$/i.test(t)) return { type: 'help' };
  const conflicts = t.match(/^(?:resolve|fix)\s+(?:merge\s+)?conflicts\s+(?:on\s+)?pr\s+#?(\d+)\s*([\s\S]*)$/i);
  if (conflicts) return { type: 'fix', pr: Number(conflicts[1]), notes: `Resolve merge conflicts only. ${conflicts[2].trim()}`.trim() };
  let m = t.match(/^fix\s+pr\s+#?(\d+)\s*([\s\S]*)$/i);
  if (m) return { type: 'fix', pr: Number(m[1]), notes: m[2].trim() };
  m = t.match(/^ready\s+pr\s+#?(\d+)\s*$/i);
  if (m) return { type: 'ready', pr: Number(m[1]) };
  if (/^check\s+prs?$/i.test(t)) return { type: 'check' };
  if (/^(?:resolve|fix)\s+all\s+(?:my\s+)?prs(?:\s+under\s+my\s+name)?$/i.test(t)) return { type: 'resolve' };
  if (/^report$/i.test(t)) return { type: 'report' };
  if (/^clean\s*up$/i.test(t)) return { type: 'cleanup' };
  if (/^status$/i.test(t)) return { type: 'status' };
  const resume = /^resume(?:\s+(codex|claude))?$/i.exec(t);
  if (resume) return { type: 'resume', engine: resume[1]?.toLowerCase() };
  if (/^stop$/i.test(t)) return { type: 'stop' };
  if (/^implement$/i.test(t)) return { type: 'implement' };
  if (/^cancel$/i.test(t)) return { type: 'cancel' };
  if (/^ask(?:\s|$)/i.test(t)) return { type: 'discuss', notes: t.replace(/^ask\s*/i, '') };
  if (/^(?:ok(?:ay)?[,.]?\s+)?(?:please\s+)?(?:(?:can|could|would)\s+you\s+)?(?:get|take|capture|record|save|recapture|retry)\s+(?:the\s+)?(?:screenshots?|video|recording|evidence)\b/i.test(t)) return { type: 'evidence', notes: t };
  if (hasImage) return { type: 'task', notes: t };
  if (t) return { type: 'discuss', notes: t };
  return { type: 'unknown' };
}

module.exports = { parseCommand };
