# Evidence kit

How a task run captures screenshots and a video of its change, on seeded local data. `<kit>` below is this folder; the run prompt gives its full path.

This kit is built for One Community's HighestGoodNetworkApp and HGNRest: `stack.js` seeds an HGNRest admin and starts that backend, and `frontend.js` reuses the app's Vite setup. `browser.js` and `frames.js` work for any web app.

## 1. Start the local stack

```bash
# Backend: build the worktree once
cd <HGNRest worktree> && npm run build && mkdir -p dist/data && cp -r src/data/* dist/data/

# Backend + in-memory MongoDB + seed + test token (run in the background)
node <kit>/stack.js \
  --backend <HGNRest worktree> --seed <run folder>/seed.js --out <run folder>
# Wait for "SEEDED" in its output; the token is in <run folder>/token.txt

# Frontend (run in the background)
node <kit>/frontend.js --frontend <FE worktree>
```

`seed.js` exports `async function seed({ db, ObjectId, adminId })` and inserts only what the scenes need, with raw `db.collection(...)` inserts. Check the model files for the real collection names and discriminators first. For example, the Tools List reads `buildingInventoryItems` documents with `__t: 'tool_item'`, not the `buildingTools` collection.

Use a CommonJS function export, not a named export:

```js
module.exports = async function seed({ db, ObjectId, adminId }) {
  // Insert this task's local fixtures here.
};
```

The helper validates the seed export before starting MongoDB and allows up to two minutes for a cold database startup on Windows. Conflict-only PR maintenance skips this stack entirely.

## 2. Write a scene

`<run folder>/scene.js`, run with `node <run folder>/scene.js`:

```js
const fs = require('node:fs');
const path = require('node:path');
const b = require('<kit>/browser');
const OUT = __dirname;
const CAPTURES = path.join(OUT, 'capture-tmp');
fs.mkdirSync(CAPTURES, { recursive: true });

(async () => {
  const token = fs.readFileSync(path.join(OUT, 'token.txt'), 'utf8').trim();
  const browser = await b.launch();
  // One app startup and one recorded walkthrough also produce the screenshots.
  const { context, page } = await b.newSignedInPage(browser, token, {
    recordDir: path.join(OUT, 'video-tmp'),
  });
  await b.goto(page, '/bmdashboard/tools');
  for (const dark of [false, true]) {
    await b.setTheme(page, dark);
    await b.caption(page, `Tools list in ${dark ? 'dark' : 'light'} mode`);
    // ...select filters and demonstrate the change, then:
    await page.screenshot({ path: path.join(CAPTURES, `1-tools-list-${dark ? 'dark' : 'light'}.png`) });
  }
  await b.saveVideo(context, page, CAPTURES);
  await browser.close();
})();
```

The example records the video while taking screenshots. Start this recording before final manual UI verification and capture screenshots as you verify the final code, before stopping the apps. Reuse that same app stack; do not finish verification and then replay the scene for screenshots or video. If needed for another scene, create the page with `newSignedInPage(browser, token, { recordDir: path.join(OUT, 'video-tmp') })`, add `b.caption(page, '...')` at each step, then `await b.saveVideo(context, page, CAPTURES)`. Stage captures in `capture-tmp/` until reviewed, so a failed attempt cannot overwrite accepted evidence.

Write the final test output to `tests.txt`. The runner renders that text and GitHub checks into gate screenshots after the engine finishes; producing those images does not require restarting the apps or rerunning tests.

Things that bit before:
- The app scrolls `<body>`, not the window: use `b.scrollToEl` / `b.scrollBy`, not `window.scrollTo`.
- Dashboard cards are 250px tall and scroll. Use `b.expandCards(page)` to show a whole chart, and say so in a caption and in the PR Note.
- Dark mode is switched with `b.setTheme(page, true)` after the page loads.
- Use `b.pointAt` to hover chart parts; `locator.hover()` can time out inside scrolling cards.

## 3. Check the video

```bash
node <kit>/frames.js <run folder>/capture-tmp/video.webm <run folder>/frames
```

Look at the frames: captions must match what is on screen. Move only the reviewed final screenshots into `Images/` and the accepted video to `Video/video.webm`, replacing superseded results. Delete `capture-tmp/`, `frames/` and `video-tmp/` when done, and stop the stack and the frontend. Delete failed, duplicate, superseded and obscured captures; write the failure reason in notes instead. Keep input screenshots, logs, scripts and recovery files outside these folders.


## Concurrent tasks and resuming

The runner assigns unique `TASK_RUNNER_FRONTEND_PORT` and `TASK_RUNNER_BACKEND_PORT` values and a worktree root to each task. The stack, frontend, and browser helpers inherit those values. The frontend helper sets both API variable names to `http://localhost:<frontend port>/api`, preserves the backend's `/api` prefix, forwards timer/messaging WebSockets and removes the browser Origin header on local proxy requests. The absolute same-origin address supports the app's WebSocket URL construction and avoids production CORS restrictions on assigned ports without changing committed app source. Default ports (5173/4500) are only for manual runs without a task context.

Capture failures alone do not block a draft PR when implementation checks pass. After one fix still fails, keep diagnostics and publish with evidence marked pending. If the owner says they will run the app or capture evidence, hand those steps to them. Do not classify a failed assertion about app behavior as merely a recording failure.

Use `--strictPort` behavior (provided by the frontend helper), verify both servers started, and stop on a port conflict instead of using somebody else's app. Keep owned PIDs and completed capture/check steps in `notes.md`. On resume, reuse unchanged artifacts and only restart servers that are no longer running.
