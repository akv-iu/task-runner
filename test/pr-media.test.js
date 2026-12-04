const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { load } = require('./helpers');

const BODY = '# Original task\n\n(Original task screenshot to be added here.)\n\n## Screenshots or videos of changes:\n(Screenshots to be added.)\n\n## Note:\nN/A';

// Fake gh. `lookup` controls the repo lookup: 'ok', 'missing' (404) or 'offline'.
// `existing` lists contents paths already in the media repo. `bodies` are returned by successive pr views.
function setup({ bodies = [BODY], lookup = 'ok', branch = 'main', putError, existing = [], comments = '', onPut } = {}) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-media-test-'));
  fs.mkdirSync(path.join(folder, 'Images'));
  fs.writeFileSync(path.join(folder, 'task.png'), 'task');
  fs.writeFileSync(path.join(folder, 'Images', 'light.png'), 'light');
  fs.writeFileSync(path.join(folder, 'Images', 'tests.png'), 'runner-made');
  fs.writeFileSync(path.join(folder, 'Images', 'checks-FE-5.png'), 'runner-made');
  fs.mkdirSync(path.join(folder, 'Video'));
  fs.writeFileSync(path.join(folder, 'Video', 'video.webm'), 'video');
  const calls = [], puts = [];
  let edited, commented, views = 0, created = false;
  const gh = async (args) => {
    calls.push(args);
    const [cmd, sub] = args;
    if (cmd === 'api' && args[1] === 'repos/alex/pr-media') {
      if (lookup === 'offline') throw new Error('dial tcp: i/o timeout');
      if (lookup === 'missing' && !created) throw new Error('gh: Not Found (HTTP 404)');
      return `${branch}\n`;
    }
    if (cmd === 'repo' && sub === 'create') { created = true; return ''; }
    if (cmd === 'api' && args[1] === '-X') {
      const input = JSON.parse(fs.readFileSync(args[args.indexOf('--input') + 1], 'utf8'));
      puts.push({ path: args[3], branch: input.branch });
      onPut?.();
      if (putError) throw new Error(putError);
      return '';
    }
    if (cmd === 'api' && args[1].endsWith('/comments')) return comments;
    if (cmd === 'api') {
      const file = args[1].replace(/\?ref=.*/, '').replace('repos/alex/pr-media/contents/', '');
      if (existing.some((e) => file.endsWith(e))) return 'sha\n';
      throw new Error('gh: Not Found (HTTP 404)');
    }
    if (cmd === 'pr' && sub === 'view') return JSON.stringify({ body: bodies[Math.min(views++, bodies.length - 1)] });
    if (cmd === 'pr' && sub === 'edit') edited = fs.readFileSync(args[args.indexOf('--body-file') + 1], 'utf8');
    if (cmd === 'pr' && sub === 'comment') commented = fs.readFileSync(args[args.indexOf('--body-file') + 1], 'utf8');
    return '';
  };
  const config = { ghLogin: 'alex', repos: [{ key: 'FE', slug: 'o/fe' }] };
  const { makePrMedia } = load('src/pr-media.js', { './config': { config }, './prs': { realGh: gh } });
  return { media: makePrMedia(gh), folder, calls, puts, edited: () => edited, commented: () => commented };
}
const pr = { repo: 'FE', number: 5 };

test('fills both PR placeholders, skips runner images and never uploads video', async () => {
  const s = setup();
  await s.media.attachTaskMedia([pr], s.folder);
  const body = s.edited();
  assert.ok(!body.includes('to be added'));
  assert.match(body, /# Original task\n\n<img [^>]*raw\.githubusercontent\.com\/alex\/pr-media\/main\/FE-5\/\w+-task\.png/);
  assert.match(body, /changes:\n<img [^>]*-light\.png/);
  assert.deepEqual(s.puts.map((p) => p.path.replace(/\/[0-9a-f]{10}-/, '/')), ['repos/alex/pr-media/contents/FE-5/task.png', 'repos/alex/pr-media/contents/FE-5/light.png']);
});

test('leaves a PR body alone when its sections are already filled', async () => {
  const s = setup({ bodies: ['# Original task\n\n<img src="x" />'] });
  const out = await s.media.attachTaskMedia([pr], s.folder);
  assert.equal(s.edited(), undefined);
  assert.match(out, /already filled/);
});

test('keeps PR body edits made while images were uploading', async () => {
  const edited = BODY.replace('N/A', 'Owner note added during upload.');
  const s = setup({ bodies: [BODY, edited] });
  await s.media.attachTaskMedia([pr], s.folder);
  assert.match(s.edited(), /Owner note added during upload\./);
  assert.ok(!s.edited().includes('to be added'));
});

test('creates the media repo only when GitHub says it does not exist', async () => {
  const missing = setup({ lookup: 'missing' });
  await missing.media.attachTaskMedia([pr], missing.folder);
  assert.ok(missing.calls.some((a) => a[0] === 'repo' && a[1] === 'create' && a.includes('--public') && a[2] === 'alex/pr-media'));

  const offline = setup({ lookup: 'offline' });
  await assert.rejects(offline.media.attachTaskMedia([pr], offline.folder), /timeout/);
  assert.ok(!offline.calls.some((a) => a[0] === 'repo' && a[1] === 'create'));
  assert.equal(offline.edited(), undefined);
});

test('uploads to and links the repo default branch, not a hard-coded main', async () => {
  const s = setup({ branch: 'trunk' });
  await s.media.attachTaskMedia([pr], s.folder);
  assert.ok(s.puts.every((p) => p.branch === 'trunk'));
  assert.match(s.edited(), /pr-media\/trunk\/FE-5\//);
});

test('a failed upload counts as done only when that exact file already exists', async () => {
  const exists = setup({ putError: 'HTTP 422: "sha" wasn\'t supplied', existing: ['task.png', 'light.png'] });
  await exists.media.attachTaskMedia([pr], exists.folder);
  assert.ok(exists.edited().includes('raw.githubusercontent.com'));

  const rejected = setup({ putError: 'HTTP 422: Validation Failed' });
  await assert.rejects(rejected.media.attachTaskMedia([pr], rejected.folder), /Validation Failed/);
  assert.equal(rejected.edited(), undefined);
});

test('identical images uploaded at once use separate temp files', async () => {
  const s = setup();
  fs.writeFileSync(path.join(s.folder, 'Images', 'copy.png'), 'light');
  await s.media.attachTaskMedia([pr], s.folder);
  const inputs = s.calls.filter((a) => a[1] === '-X').map((a) => a[a.indexOf('--input') + 1]);
  assert.equal(new Set(inputs).size, inputs.length);
});

test('fix comment skips old and already posted screenshots', async () => {
  const s = setup();
  const old = Date.now() - 60000;
  fs.utimesSync(path.join(s.folder, 'Images', 'light.png'), old / 1000, old / 1000);
  assert.equal(JSON.stringify(await s.media.commentFixShots(pr, s.folder, Date.now() - 1000, 'Shots:')), JSON.stringify({ text: '', hashes: [] }));

  fs.writeFileSync(path.join(s.folder, 'Images', 'dark.png'), 'dark');
  const first = await s.media.commentFixShots(pr, s.folder, Date.now() - 1000, 'Shots:');
  assert.match(s.commented(), /^Shots:\n\n<img [^>]*-dark\.png/);
  assert.ok(!s.commented().includes('light.png'));
  assert.equal(first.hashes.length, 1);

  // A follow-up whose cutoff still predates dark.png must not post it again.
  const again = await s.media.commentFixShots(pr, s.folder, Date.now() - 1000, 'Shots:', first.hashes);
  assert.equal(again.text, '');
});

test('Stop during an upload publishes nothing to the PR', async () => {
  const controller = new AbortController();
  const s = setup({ onPut: () => controller.abort() });
  await assert.rejects(s.media.attachTaskMedia([pr], s.folder, { signal: controller.signal }), /abort/i);
  assert.equal(s.edited(), undefined);

  const c = new AbortController();
  const fix = setup({ onPut: () => c.abort() });
  fs.writeFileSync(path.join(fix.folder, 'Images', 'dark.png'), 'dark');
  await assert.rejects(fix.media.commentFixShots(pr, fix.folder, 0, 'Shots:', [], { signal: c.signal }), /abort/i);
  assert.equal(fix.commented(), undefined);
});

test('a retry finds a comment GitHub already accepted and does not repost it', async () => {
  const first = setup();
  const posted = await first.media.commentFixShots(pr, first.folder, 0, 'Shots:');
  const marker = first.commented().match(/<!-- pr-media:[\w-]+ -->/)[0];

  const retry = setup({ comments: `Shots:

<img />
${marker}
` });
  const again = await retry.media.commentFixShots(pr, retry.folder, 0, 'Shots:');
  assert.equal(retry.commented(), undefined);
  assert.equal(JSON.stringify(again.hashes), JSON.stringify(posted.hashes));
});
