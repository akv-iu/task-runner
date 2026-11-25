const test = require('node:test');
const assert = require('node:assert/strict');
const { setOwner } = require('../src/config');
const { fixPrPrompt, newTaskPrompt } = require('../src/prompts');

setOwner('Alex Rivera', 'she/her');

test('PR maintenance honors explicit scope without the full task/evidence contract', () => {
  const prompt = fixPrPrompt({ folder: 'run', pr: { repo: 'FE', number: 123, branch: 'Alex_fix', url: 'https://example.com' }, notes: 'Resolve merge conflicts only.', context: 'Unrelated failing CI and review requests' });
  assert.match(prompt, /PR MAINTENANCE/);
  assert.match(prompt, /Scope is the owner's explicit request/);
  assert.match(prompt, /Owner: Alex Rivera \(she\/her\)\. Start PR titles with "Alex"/, 'every run says whose name goes on the PR');
  assert.match(prompt, /Do not fix unrelated CI failures/);
  assert.match(prompt, /smallest tests relevant to the change/);
  assert.match(prompt, /Do not run the full suites locally/);
  assert.match(prompt, /HEAD:Alex_fix/);
  assert.match(prompt, /detached HEAD in your assigned FE\/BE worktree/);
  assert.match(prompt, /result.json/);
  assert.doesNotMatch(prompt, /Address everything below|Start video recording|Stage new captures/);
  assert.match(newTaskPrompt({ folder: 'run' }), /Start video recording/);
});
