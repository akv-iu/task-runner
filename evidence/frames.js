// Samples frames from a recorded video so the engine can look at them before finishing.
// Usage: node evidence/frames.js <video.webm> <outDir> [count=12]
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { launch } = require('./browser');

(async () => {
  const [video, outDir, count = '12'] = process.argv.slice(2);
  fs.mkdirSync(outDir, { recursive: true });
  // A file:// page next to the video can load it; a blank page cannot.
  const html = path.join(path.dirname(path.resolve(video)), 'frames.html');
  fs.writeFileSync(html, `<!doctype html><body style="margin:0;background:#000"><video id="v" src="${path.basename(video)}" muted style="width:1280px;height:800px"></video></body>`);
  const browser = await launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.goto(pathToFileURL(html).href);
  const duration = await page.evaluate(() => new Promise((resolve) => {
    const v = document.getElementById('v');
    const done = () => {
      // Recorded webm reports Infinity until seeked to the end.
      if (v.duration === Infinity) {
        v.currentTime = 1e9;
        v.ontimeupdate = () => { v.ontimeupdate = null; resolve(v.duration); };
      } else resolve(v.duration);
    };
    if (v.readyState >= 1) done(); else v.onloadedmetadata = done;
  }));
  const n = Number(count);
  for (let i = 0; i < n; i += 1) {
    await page.evaluate((t) => new Promise((r) => {
      const v = document.getElementById('v');
      v.onseeked = () => r();
      v.currentTime = t;
    }), (duration * (i + 0.5)) / n);
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(outDir, `frame-${String(i).padStart(2, '0')}.png`) });
  }
  await browser.close();
  fs.unlinkSync(html);
  console.log(`duration ${Math.round(duration)}s, ${n} frames in ${outDir}`);
})().catch((e) => {
  console.error('ERR', e.message);
  process.exit(1);
});
