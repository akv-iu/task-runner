const test = require('node:test');
const assert = require('node:assert/strict');
const { prReferences, parseFindings } = require('../src/discussion');
const repos = [{ key: 'FE', slug: 'OneCommunityGlobal/HighestGoodNetworkApp' }, { key: 'BE', slug: 'OneCommunityGlobal/HGNRest' }];

test('PR references stay inside configured repos and qualified replies resolve bare numbers', () => {
  assert.deepEqual(prReferences('PR #123\nFE #123\n<https://github.com/OneCommunityGlobal/HGNRest/pull/45|backend>\nhttps://github.com/evil/repo/pull/123', repos), [
    { repo: 'BE', number: 45 }, { repo: 'FE', number: 123 },
  ]);
  assert.deepEqual(prReferences('Is PR 123 okay?', repos), [{ number: 123 }]);
  assert.deepEqual(prReferences('https://github.com/evil/repo/pull/123', repos), []);
  assert.deepEqual(prReferences('https://github.com/OneCommunityGlobal/HGNRest/pull/123abc', repos), []);
});

test('discussion results reject missing findings, invalid actions, and invented repo identifiers', () => {
  assert.deepEqual(parseFindings('{"reply":"Tests cover a regression.","proposal":null}'), { reply: 'Tests cover a regression.', proposal: null });
  for (const proposal of [{ kind: 'merge', summary: 'Merge' }, { kind: 'fix', summary: 'Fix without PR' },
    { kind: 'fix', summary: 'Fix', pr: { repo: 'OTHER', number: 1 } }, { kind: 'fix', summary: 'Fix', pr: { repo: 'FE', number: '../other' } }]) {
    assert.throws(() => parseFindings(JSON.stringify({ reply: 'Findings', proposal })), /Invalid discussion proposal/);
  }
  assert.throws(() => parseFindings('{"reply":""}'), /Invalid discussion reply/);
});
