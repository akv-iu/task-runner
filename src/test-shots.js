// Screenshots of test results for Slack: the PR's GitHub checks page and the local test summary.
const fs = require('node:fs');
const { chromium } = require('playwright-core');
const { config } = require('./config');

const escapeHtml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function testsSummaryHtml(text) {
  return `<!doctype html><html><body style="margin:0;background:#0d1117;color:#e6edf3">
<pre style="font:14px/1.45 Consolas,monospace;padding:20px;margin:0;white-space:pre-wrap">${escapeHtml(text)}</pre>
</body></html>`;
}

async function withPage(fn, viewport = { width: 1280, height: 900 }) {
  const browser = await chromium.launch({ executablePath: config.chromePath, headless: true });
  try {
    const page = await browser.newPage({ viewport });
    return await fn(page);
  } finally {
    await browser.close();
  }
}

// The repos are public, so the checks page renders without signing in.
async function checksScreenshot(prUrl, outFile) {
  await withPage(async (page) => {
    const response = await page.goto(`${prUrl}/checks`, { waitUntil: 'domcontentloaded', timeout: 90000 });
    if (!response?.ok() || !new URL(page.url()).pathname.endsWith('/checks')) {
      throw new Error('GitHub checks page did not load');
    }
    // Check suites start collapsed; open them so each check and its status shows.
    // (The commit picker is also a <details>; leave it closed.)
    await page.evaluate(() =>
      document.querySelectorAll('details').forEach((d) => {
        if (!d.textContent.includes('Select commit')) d.open = true;
      }),
    );
    await page.waitForTimeout(800);
    await page.screenshot({ path: outFile, fullPage: false });
  });
  if (!fs.existsSync(outFile)) throw new Error(`no screenshot written to ${outFile}`);
}

async function testsSummaryImage(text, outFile) {
  await withPage(async (page) => {
    await page.setContent(testsSummaryHtml(text));
    await page.locator('pre').screenshot({ path: outFile });
  }, { width: 1100, height: 600 });
}

module.exports = { testsSummaryHtml, checksScreenshot, testsSummaryImage };
