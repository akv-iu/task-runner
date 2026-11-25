// Thursday PR check: one Slack message, one line per open PR.
const { prLink } = require('./format');

const needsFix = p => p.mergeable === 'CONFLICTING' || p.reviewDecision === 'CHANGES_REQUESTED' || p.newComments > 0 || p.failingChecks.length > 0;

function summarizePrs(prs, devFailing) {
  if (!prs.length) return '*PR check*: No open PRs.';
  const lines = prs.map((p) => {
    const issues = [];
    let needsFix = false;
    if (p.mergeable === 'UNKNOWN') issues.push('mergeability not available yet');
    if (p.mergeable === 'CONFLICTING') { issues.push('merge conflicts'); needsFix = true; }
    if (p.reviewDecision === 'CHANGES_REQUESTED') { issues.push('changes requested'); needsFix = true; }
    if (p.newComments > 0) { issues.push(`${p.newComments} new comment${p.newComments === 1 ? '' : 's'}`); needsFix = true; }
    if (p.ciStatus === 'pending') issues.push('checks still running');
    if (p.ciStatus === 'missing') issues.push('no checks registered');
    const pre = new Set(devFailing[p.repo] || []);
    const failing = p.failingChecks.map((c) => (pre.has(c) ? `${c} (also failing on development; compare the failures)` : c));
    if (failing.length) issues.push(`failing: ${failing.join(', ')}`);
    if (p.failingChecks.length) needsFix = true;
    const status = issues.length ? issues.join(', ') : 'OK';
    const command = p.mergeable === 'CONFLICTING' && p.reviewDecision !== 'CHANGES_REQUESTED' && !p.newComments && !p.failingChecks.length
      ? `resolve conflicts pr ${p.number}` : `fix pr ${p.number}`;
    return `• ${prLink(p.repo, p.number)} ${p.title}: ${status}${needsFix ? ` → \`${command}\`` : ''}`;
  });
  const flagged = prs.length - lines.filter((l) => l.endsWith(': OK')).length;
  return [`*PR check*: ${prs.length} open, ${flagged} need${flagged === 1 ? 's' : ''} attention`, ...lines].join('\n');
}

async function runCheckPrs(prs = require('./prs')) {
  const [list, devFailing] = await Promise.all([prs.listMyOpenPrs(), prs.devFailingChecks()]);
  return summarizePrs(list, devFailing);
}

module.exports = { summarizePrs, runCheckPrs, needsFix };
