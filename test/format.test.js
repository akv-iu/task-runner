const test = require('node:test');
const assert = require('node:assert/strict');
const { prLink, prUrl } = require('../src/format');

test('prLink is a clickable Slack link', () => {
  assert.equal(
    prLink('FE', 5846),
    '<https://github.com/OneCommunityGlobal/HighestGoodNetworkApp/pull/5846|FE #5846>',
  );
  assert.equal(prLink('BE', 2493), '<https://github.com/OneCommunityGlobal/HGNRest/pull/2493|BE #2493>');
});

test('prUrl', () => {
  assert.equal(prUrl('BE', 1), 'https://github.com/OneCommunityGlobal/HGNRest/pull/1');
});

test('evidence folder is named after the frontend PR, or BE-<n> for backend-only tasks', () => {
  const { evidenceFolderName } = require('../src/format');
  assert.equal(evidenceFolderName([{ repo: 'BE', number: 2493 }, { repo: 'FE', number: 5846 }]), '5846');
  assert.equal(evidenceFolderName([{ repo: 'BE', number: 2494 }]), 'BE-2494');
  assert.equal(evidenceFolderName([]), null);
});

test('prList joins clickable links', () => {
  const { prList } = require('../src/format');
  assert.equal(
    prList([{ repo: 'FE', number: 1 }, { repo: 'BE', number: 2 }]),
    '<https://github.com/OneCommunityGlobal/HighestGoodNetworkApp/pull/1|FE #1> · <https://github.com/OneCommunityGlobal/HGNRest/pull/2|BE #2>',
  );
});
