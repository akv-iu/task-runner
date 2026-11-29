const test = require('node:test');
const assert = require('node:assert/strict');
const { parseCommand } = require('../src/commands');

test('greetings open help locally, while questions remain discussions', () => {
  for (const text of ['hi', 'Hello!', 'hey', 'help', 'menu']) assert.equal(parseCommand(text, false).type, 'help');
  assert.equal(parseCommand('Hi, can you explain FE #123?', false).type, 'discuss');
});

test('media lists this week\'s files, but a sentence about videos is still a question', () => {
  for (const text of ['media', 'Media this week', 'photos and videos', 'videos']) assert.equal(parseCommand(text, false).type, 'media');
  assert.equal(parseCommand('why is the video blank?', false).type, 'discuss');
});

test('conflict command carries a narrow scope into the existing fix flow', () => {
  assert.deepEqual(parseCommand('resolve conflicts pr #123', false), { type: 'fix', pr: 123, notes: 'Resolve merge conflicts only.' });
  assert.deepEqual(parseCommand('fix merge conflicts on pr 123 keep both styles', true), { type: 'fix', pr: 123, notes: 'Resolve merge conflicts only. keep both styles' });
});

test('fix pr with notes', () => {
  assert.deepEqual(parseCommand('fix pr 5846 make it darker', false), {
    type: 'fix',
    pr: 5846,
    notes: 'make it darker',
  });
});

test('a pasted PR link is a fix on that PR, not a discussion', () => {
  // Slack delivers a pasted link as <url|text>.
  const link = '<https://github.com/OneCommunityGlobal/HighestGoodNetworkApp/pull/5874|https://github.com/OneCommunityGlobal/HighestGoodNetworkApp/pull/5874>';
  assert.deepEqual(parseCommand(`Fix PR ${link} fix the failing quality gate`, false),
    { type: 'fix', pr: 5874, repoSlug: 'OneCommunityGlobal/HighestGoodNetworkApp', notes: 'fix the failing quality gate' });
  assert.deepEqual(parseCommand('fix https://github.com/OneCommunityGlobal/HGNRest/pull/2451/files', false),
    { type: 'fix', pr: 2451, repoSlug: 'OneCommunityGlobal/HGNRest', notes: '' });
  assert.deepEqual(parseCommand(`resolve conflicts ${link}`, false),
    { type: 'fix', pr: 5874, repoSlug: 'OneCommunityGlobal/HighestGoodNetworkApp', notes: 'Resolve merge conflicts only.' });
  assert.equal(parseCommand('fix 2 bugs in the chart', false).type, 'discuss', 'a bare number without "pr" is not a PR');
  assert.equal(parseCommand('fix conflicts on the chart', false).type, 'discuss');
});

test('image with no text is a new task', () => {
  assert.deepEqual(parseCommand('', true), { type: 'task', notes: '' });
});

test('image with a fix command is a fix, not a new task', () => {
  assert.equal(parseCommand('fix pr 12', true).type, 'fix');
});

test('ready pr accepts # and any case', () => {
  assert.deepEqual(parseCommand('Ready PR #5639', false), { type: 'ready', pr: 5639 });
});

test('simple commands', () => {
  assert.equal(parseCommand('check prs', false).type, 'check');
  assert.equal(parseCommand('report', false).type, 'report');
  assert.equal(parseCommand('status', false).type, 'status');
  assert.equal(parseCommand('stop', false).type, 'stop');
});

test('manual PR maintenance commands are explicit and questions remain discussions', () => {
  for (const text of ['resolve all prs', 'resolve all prs under my name', 'fix all my prs']) {
    assert.equal(parseCommand(text, false).type, 'resolve');
  }
  assert.equal(parseCommand('Can it resolve all prs?', false).type, 'discuss');
  assert.equal(parseCommand('check prs', false).type, 'check');
  assert.equal(parseCommand('report', false).type, 'report');
});

test('plain text and ask-prefixed screenshots start a discussion', () => {
  assert.equal(parseCommand('Are these tests necessary for FE #123?', false).type, 'discuss');
  assert.deepEqual(parseCommand('ask Is this correct?', true), { type: 'discuss', notes: 'Is this correct?' });
  assert.equal(parseCommand('implement', false).type, 'implement');
  assert.equal(parseCommand('cancel', false).type, 'cancel');
  assert.equal(parseCommand('please implement this', false).type, 'discuss');
  assert.equal(parseCommand('', false).type, 'unknown');
});

test('evidence actions are distinct from questions about evidence', () => {
  for (const text of ['capture evidence', 'take screenshots and video', 'Ok can you get the screenshots and video now of the changes and save it.']) {
    assert.deepEqual(parseCommand(text, false), { type: 'evidence', notes: text });
  }
  assert.equal(parseCommand('Do we need screenshots?', false).type, 'discuss');
  assert.equal(parseCommand('ask Can you explain this screenshot?', true).type, 'discuss');
});
