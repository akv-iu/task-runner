// Browser helpers for evidence screenshots and videos (headless Chrome via playwright-core).
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright-core');

const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const APP = `http://localhost:${require('./ports').ports().frontend}`;
const nav = { waitUntil: 'domcontentloaded', timeout: 180000 };
const pause = (page, ms) => page.waitForTimeout(ms);

const launch = () => chromium.launch({ executablePath: CHROME, headless: true });

// Signs in with the stack's test token. Pass recordDir to record a video of the context.
async function newSignedInPage(browser, token, { viewport = { width: 1280, height: 800 }, recordDir } = {}) {
  const context = await browser.newContext({
    viewport,
    storageState: { cookies: [], origins: [{ origin: APP, localStorage: [
      { name: 'token', value: token }, { name: 'darkMode', value: 'false' },
    ] }] },
    ...(recordDir ? { recordVideo: { dir: recordDir, size: viewport } } : {}),
  });
  return { context, page: await context.newPage() };
}

const goto = (page, route) => page.goto(`${APP}${route}`, nav);

// Fixed caption bar for videos. It is an overlay added by the script, not part of the app.
async function caption(page, text) {
  await page.evaluate((t) => {
    let el = document.getElementById('demo-caption');
    if (!el) {
      el = document.createElement('div');
      el.id = 'demo-caption';
      Object.assign(el.style, {
        position: 'fixed', left: '50%', bottom: '24px', transform: 'translateX(-50%)', maxWidth: '1100px',
        padding: '12px 20px', background: 'rgba(17, 24, 39, 0.92)', color: '#fff',
        font: '600 18px/1.4 system-ui, sans-serif', borderRadius: '10px', zIndex: 2147483647,
        textAlign: 'center', pointerEvents: 'none', boxShadow: '0 4px 16px rgba(0,0,0,0.35)',
      });
      document.body.appendChild(el);
    }
    el.textContent = t;
  }, text);
}

// The app syncs dark mode between tabs through the storage event; use the same path.
async function setTheme(page, dark) {
  await page.evaluate((d) => window.dispatchEvent(new StorageEvent('storage', { key: 'darkMode', newValue: String(d) })), dark);
  await pause(page, 800);
}

// Dashboard cards are 250px tall and scroll. Expanding them is a capture aid: say so on screen.
async function expandCards(page, selector = '[class*="weeklyProjectSummaryCard"], [class*="toolDonutWrapper"]') {
  await page.evaluate((sel) => {
    document.querySelectorAll(sel).forEach((el) => {
      for (const [k, v] of [['height', 'auto'], ['max-height', 'none'], ['flex', 'none'], ['overflow', 'visible']]) {
        el.style.setProperty(k, v, 'important');
      }
    });
  }, selector);
  await pause(page, 400);
}

// This app scrolls <body> (overflow: auto, height 100vh), not the window.
const SCROLLER = `(el) => {
  for (let e = el.parentElement; e && e !== document.documentElement; e = e.parentElement) {
    const cs = getComputedStyle(e);
    if (/(auto|scroll)/.test(cs.overflowY) && e.scrollHeight > e.clientHeight) return e;
  }
  return document.scrollingElement;
}`;

async function scrollToEl(page, locator, offset = 20) {
  await locator.evaluate((el, [off, js]) => {
    // eslint-disable-next-line no-eval
    const sc = eval(js)(el);
    const top = el.getBoundingClientRect().top - sc.getBoundingClientRect().top + sc.scrollTop - off;
    sc.scrollTo({ top, behavior: 'smooth' });
  }, [offset, SCROLLER]);
  await pause(page, 1500);
}

async function scrollBy(page, locator, dy) {
  await locator.evaluate((el, [d, js]) => {
    // eslint-disable-next-line no-eval
    eval(js)(el).scrollBy({ top: d, behavior: 'smooth' });
  }, [dy, SCROLLER]);
  await pause(page, 1500);
}

// Moves the mouse onto an element like a user would (no actionability waits).
async function pointAt(page, locator) {
  const box = await locator.boundingBox({ timeout: 3000 }).catch(() => null);
  if (box) await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 12 });
}

// Closes the recording context and saves the video as <outDir>/video.webm.
async function saveVideo(context, page, outDir) {
  const video = page.video();
  await context.close();
  const dest = path.join(outDir, 'video.webm');
  fs.copyFileSync(await video.path(), dest);
  return dest;
}

module.exports = {
  APP, launch, newSignedInPage, goto, pause, caption, setTheme, expandCards, scrollToEl, scrollBy, pointAt, saveVideo,
};
