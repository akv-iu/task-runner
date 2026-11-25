// Only configured repositories and validated proposals can reach the implementation queue.
function prReferences(text, repos) {
  const refs = [];
  for (const match of text.matchAll(/https:\/\/github\.com\/([^/\s<>|]+\/[^/\s<>|]+)\/pull\/([1-9]\d*)(?=[/?#\s<>|]|$)/gi)) {
    const repo = repos.find((r) => r.slug.toLowerCase() === match[1].toLowerCase());
    if (repo) refs.push({ repo: repo.key, number: Number(match[2]) });
  }
  for (const match of text.matchAll(/\b(FE|BE)\s*(?:PR\s*)?#\s*([1-9]\d*)\b/gi)) refs.push({ repo: match[1].toUpperCase(), number: Number(match[2]) });
  for (const match of text.matchAll(/\bPR\s*#?\s*([1-9]\d*)\b/gi)) {
    const number = Number(match[1]);
    if (!refs.some((r) => r.number === number)) refs.push({ number });
  }
  return refs.filter((r, i) => Number.isSafeInteger(r.number) && refs.findIndex((other) => other.repo === r.repo && other.number === r.number) === i);
}

function parseFindings(text) {
  const result = JSON.parse(text.trim().replace(/^```(?:json)?\s*\n?/, '').replace(/\n?```$/, ''));
  if (typeof result.reply !== 'string' || !result.reply.trim() || result.reply.length > 12000) throw new Error('Invalid discussion reply');
  if (result.proposal != null) {
    const p = result.proposal;
    if (!['task', 'fix'].includes(p.kind) || typeof p.summary !== 'string' || !p.summary.trim() || p.summary.length > 6000 ||
        (p.kind === 'fix' && !p.pr) || (p.pr && (!['FE', 'BE'].includes(p.pr.repo) || !Number.isSafeInteger(p.pr.number) || p.pr.number < 1))) {
      throw new Error('Invalid discussion proposal');
    }
    return { reply: result.reply, proposal: { kind: p.kind, summary: p.summary, ...(p.pr ? { pr: { repo: p.pr.repo, number: p.pr.number } } : {}) } };
  }
  return { reply: result.reply, proposal: null };
}

module.exports = { prReferences, parseFindings };
