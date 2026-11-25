const test = require('node:test');
const assert = require('node:assert/strict');
const { testsSummaryHtml } = require('../src/test-shots');

test('test summary html escapes markup and keeps the text', () => {
  const html = testsSummaryHtml('<b>3 passed</b> & 0 failed');
  assert.match(html, /&lt;b&gt;3 passed&lt;\/b&gt; &amp; 0 failed/);
  assert.doesNotMatch(html, /<b>3 passed/);
  assert.match(html, /<pre/);
});


test('navigation failures cannot produce a misleading checks screenshot', async () => {
  const { load } = require('./helpers');
  let closed = false, captured = false;
  const { checksScreenshot } = load('src/test-shots.js', {
    './config': { config: { chromePath: 'mock' } },
    'playwright-core': { chromium: { launch: async () => ({
      newPage: async () => ({ goto: async () => { throw new Error('navigation failed'); },
        screenshot: async () => { captured = true; } }),
      close: async () => { closed = true; },
    }) } },
  });
  await assert.rejects(checksScreenshot('https://example.test/pull/1', 'unused.png'), /navigation failed/);
  assert.equal(captured, false);
  assert.equal(closed, true);
});
