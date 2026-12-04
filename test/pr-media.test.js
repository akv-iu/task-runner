const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { load } = require('./helpers');

const BODY = '# Original task\n\n(Original task screenshot to be added here.)\n\n## Screenshots or videos of changes:\n(Screenshots to be added.)\n\n## Note:\nN/A';

function setup({ body = BODY, repoExists = true, putError } = {}) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-media-test-'));
  fs.mkdirSync(path.join(folder, 'Images'));
  fs.writeFileSync(path.join(folder, 'task.png'), 'task');
  fs.writeFileSync(path.join(folder, 'Images', 'light.png'), 'light');
  fs.writeFileSync(path.join(folder, 'Images', 'tests.png'), 'runner-made');
  fs.writeFileSync(path.join(folder, 'Images', 'checks-FE-5.png'), 'runner-made');
  fs.mkdirSync(path.join(folder, 'Video'));
  fs.writeFileSync(path.join(folder, 'Video', 'video.webm'), 'video');
  const calls = [];
  let edited, commented;
  const gh = async (args) => {
    calls.push(args);
    if (args[0] === 'repo' && args[1] === 'view' && !repoExists) throw new Error('not found');
    if (args[0] === 'api' && putError) throw new Error(putError);
    if (args[0] === 'pr' && args[1] === 'view') return JSON.stringify({ body });
    if (args[0] === 'pr' && args[1] === 'edit') edited = fs.readFileSync(args[args.indexOf('--body-file') + 1], 'utf8');
    if (args[0] === 'pr' && args[1] === 'comment') commented = fs.readFileSync(args[args.indexOf('--body-file') + 1], 'utf8');
    return '';
  };
  const config = { ghLogin: 'alex', repos: [{ key: 'FE', slug: 'o/fe' }] };
  const { makePrMedia } = load('src/pr-media.js', { './config': { config }, './prs': { realGh: gh } });
  return { media: makePrMedia(gh), folder, calls, edited: () => edited, commented: () => commented };
}
const pr = { repo: 'FE', number: 5 };
const uploads = (calls) => calls.filter((a) => a[0] === 'api').map((a) => a[3]);

test('fills both PR placeholders, skips runner images and never uploads video', async () => {
  const s = setup();
  await s.media.attachTaskMedia([pr], s.folder);
  const body = s.edited();
  assert.ok(!body.includes('to be added'));
  assert.match(body, /# Original task\n\n<img [^>]*raw\.githubusercontent\.com\/alex\/pr-media\/main\/FE-5\/\w+-task\.png/);
  assert.match(body, /changes:\n<img [^>]*-light\.png/);
  assert.deepEqual(uploads(s.calls).map((p) => p.replace(/\/[0-9a-f]{10}-/, '/')), ['repos/alex/pr-media/contents/FE-5/task.png', 'repos/alex/pr-media/contents/FE-5/light.png']);
});

test('leaves a PR body alone when its sections are already filled', async () => {
  const s = setup({ body: '# Original task\n\n<img src="x" />' });
  const out = await s.media.attachTaskMedia([pr], s.folder);
  assert.equal(s.edited(), undefined);
  assert.match(out, /already filled/);
});

test('creates the public media repo when it is missing', async () => {
  const s = setup({ repoExists: false });
  await s.media.attachTaskMedia([pr], s.folder);
  assert.ok(s.calls.some((a) => a[0] === 'repo' && a[1] === 'create' && a.includes('--public') && a[2] === 'alex/pr-media'));
});

test('an image already in the repo reuses its link instead of failing', async () => {
  const s = setup({ putError: 'HTTP 422: "sha" wasn\'t supplied' });
  await s.media.attachTaskMedia([pr], s.folder);
  assert.ok(s.edited().includes('raw.githubusercontent.com'));
});

test('fix comment includes only screenshots from this run', async () => {
  const s = setup();
  const old = Date.now() - 60000;
  fs.utimesSync(path.join(s.folder, 'Images', 'light.png'), old / 1000, old / 1000);
  assert.equal(await s.media.commentFixShots(pr, s.folder, Date.now() - 1000, 'Shots:'), '');
  fs.writeFileSync(path.join(s.folder, 'Images', 'dark.png'), 'dark');
  await s.media.commentFixShots(pr, s.folder, Date.now() - 1000, 'Shots:');
  assert.match(s.commented(), /^Shots:\n\n<img [^>]*-dark\.png/);
  assert.ok(!s.commented().includes('light.png'));
});
