// A PR is `pr 123`, `pr #123` or a pasted GitHub PR link (with or without "pr"). Slack wraps
// pasted links as <url|text>. A bare number needs "pr", so "fix 2 bugs" stays a question.
const PR_REF = /^(?:pr\s+#?(\d+)|(?:pr\s+)?<?https:\/\/github\.com\/([^/\s<>|]+\/[^/\s<>|]+)\/pull\/(\d+)[^\s>]*>?)\s*([\s\S]*)$/i;
function prAfter(rest) {
  const m = PR_REF.exec(rest);
  return m && { pr: Number(m[1] || m[3]), ...(m[2] ? { repoSlug: m[2] } : {}), notes: m[4].trim() };
}

// Turns a Slack message into a command. A command-like text wins over an attached image,
// so "fix pr 12" with a screenshot is a fix that carries the screenshot.
function parseCommand(text, hasImage) {
  const t = (text || '').trim();
  if (/^(?:hi|hello|hey|help|menu)[!.?]*$/i.test(t)) return { type: 'help' };
  let m = t.match(/^(?:resolve|fix)\s+(?:merge\s+)?conflicts\s+(?:on\s+)?([\s\S]*)$/i);
  const conflicts = m && prAfter(m[1]);
  if (conflicts) return { type: 'fix', ...conflicts, notes: `Resolve merge conflicts only. ${conflicts.notes}`.trim() };
  m = t.match(/^fix\s+([\s\S]*)$/i);
  const fix = m && prAfter(m[1]);
  if (fix) return { type: 'fix', ...fix };
  m = t.match(/^ready\s+pr\s+#?(\d+)\s*$/i);
  if (m) return { type: 'ready', pr: Number(m[1]) };
  if (/^check\s+prs?$/i.test(t)) return { type: 'check' };
  if (/^(?:resolve|fix)\s+all\s+(?:my\s+)?prs(?:\s+under\s+my\s+name)?$/i.test(t)) return { type: 'resolve' };
  if (/^report$/i.test(t)) return { type: 'report' };
  if (/^clean\s*up$/i.test(t)) return { type: 'cleanup' };
  if (/^status$/i.test(t)) return { type: 'status' };
  if (/^(?:media|photos?(?:\s+and\s+videos?)?|videos?)(?:\s+this\s+week)?$/i.test(t)) return { type: 'media' };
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
