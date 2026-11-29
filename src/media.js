// Lists this week's screenshots and videos so the owner can attach them to PRs. Only Images/
// and Video/ hold reviewed evidence (AGENTS.md), so task screenshots and raw frames stay out.
const fs = require('node:fs');
const path = require('node:path');
const { config } = require('./config');
const { weekRange, ymd } = require('./week');
const { prList } = require('./format');

// Real entries only: links and junctions report neither isFile nor isDirectory, so they are skipped.
const entries = (dir, want) => {
  try { return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e[want]()).map((e) => path.join(dir, e.name)); } catch { return []; }
};

function weekMedia(state, now = new Date()) {
  const since = weekRange(now).start.getTime();
  const groups = [];
  for (const folder of entries(config.evidenceRoot, 'isDirectory')) {
    const files = ['Images', 'Video'].flatMap((sub) => entries(path.join(folder, sub), 'isFile'))
      .map((file) => ({ file, mtime: fs.statSync(file).mtimeMs })).filter((f) => f.mtime >= since);
    if (!files.length) continue;
    const name = path.basename(folder);
    const prs = state.tasks.find((t) => t.folder && path.basename(t.folder) === name)?.prs;
    groups.push({ title: prs?.length ? prList(prs) : name, files, newest: Math.max(...files.map((f) => f.mtime)) });
  }
  const range = `${ymd(new Date(since))} to ${ymd(now)}`;
  if (!groups.length) return `No screenshots or videos saved from ${range}.`;
  const count = groups.reduce((n, g) => n + g.files.length, 0);
  return [`*Screenshots and videos, ${range}*: ${count} file(s) in ${groups.length} folder(s). Paste a path into the PR's file picker.`,
    ...groups.sort((a, b) => b.newest - a.newest).map((g) => [`\n*${g.title}*`, ...g.files.map((f) => '`' + f.file + '`')].join('\n'))].join('\n');
}

module.exports = { weekMedia };
