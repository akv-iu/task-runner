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

test('a requested check or quality-gate fix stays in the same PR', () => {
  const { discussionPrompt } = require('../src/prompts');
  const fix = fixPrPrompt({ folder: 'run', pr: { repo: 'FE', number: 5874, branch: 'Alex_task_1', url: 'https://example.com' }, notes: 'fix the failing quality gate', context: '' });
  assert.match(fix, /failing checks, tests or quality gate .* in scope wherever their cause is/);
  assert.match(fix, /Do not open another PR/);
  const ask = discussionPrompt('context.json');
  assert.match(ask, /propose kind fix on that same PR/);
  assert.match(ask, /new PR \(kind task\) only when the PR is merged or closed, the owner asks for a new one/);
});
