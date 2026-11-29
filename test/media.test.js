const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { load } = require('./helpers');

test('media lists only Images and Video files saved since Sunday, labelled by PR', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'media-'));
  const now = new Date(2026, 10, 28, 15, 0); // Saturday
  const make = (rel, when) => {
    const file = path.join(root, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'x');
    fs.utimesSync(file, when, when);
    return file;
  };
  const sunday = new Date(2026, 10, 22, 0, 30);
  const shot = make('5445/Images/01-light.png', sunday);
  const video = make('5445/Video/video.webm', new Date(2026, 10, 27));
  const pending = make('pending-x/Images/a.png', new Date(2026, 10, 25));
  make('5445/Images/old.png', new Date(2026, 10, 21, 23, 59)); // last Saturday
  make('5445/task.png', sunday); // input screenshot, not evidence
  make('5445/frames/f1.png', sunday);

  const { weekMedia } = load('src/media.js', { './config': { config: { evidenceRoot: root } } });
  const state = { tasks: [{ folder: path.join(root, '5445'), prs: [{ repo: 'FE', number: 5445 }, { repo: 'BE', number: 2493 }] }] };
  const text = weekMedia(state, now);

  assert.match(text, /2026-11-22 to 2026-11-28\*: 3 file\(s\) in 2 folder\(s\)/);
  assert.match(text, /FE #5445.*BE #2493/);
  assert.match(text, /\*pending-x\*/);
  for (const file of [shot, video, pending]) assert.ok(text.includes('`' + file + '`'), file);
  assert.doesNotMatch(text, /old\.png|task\.png|f1\.png/);
  assert.match(weekMedia(state, new Date(2026, 11, 7)), /^No screenshots or videos saved from 2026-12-06 to 2026-12-07\.$/);
  fs.rmSync(root, { recursive: true, force: true });
});
