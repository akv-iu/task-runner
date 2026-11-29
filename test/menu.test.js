const test = require('node:test');
const assert = require('node:assert/strict');
const { menuMessage, templateMessage, SITUATIONS } = require('../src/menu');
const { parseCommand } = require('../src/commands');

// The command each menu example must actually trigger; a menu that teaches a broken command is worse than none.
const EXPECTED = { discuss: 'discuss', fix: 'fix', conflicts: 'fix', batch: 'resolve', check: 'check', instruct: 'discuss',
  implement: 'implement', evidence: 'evidence', resume: 'resume', stop: 'stop', cancel: 'cancel', status: 'status', report: 'report', media: 'media', cleanup: 'cleanup' };

test('menu fits Slack limits, explains every option, and its examples are real commands', () => {
  const select = menuMessage().blocks.find(block => block.type === 'actions').elements[0];
  const values = [];
  for (const group of select.option_groups) {
    assert.ok(group.label.text.length <= 75, group.label.text);
    for (const option of group.options) {
      values.push(option.value);
      assert.ok(option.text.text.length <= 75, option.text.text);
      assert.ok(option.description.text.length <= 75, option.description.text);
      const text = templateMessage(option.value);
      assert.match(text, /What it does:[\s\S]*Send:[\s\S]*Where:[\s\S]*Changes code:/);
      const example = text.match(/```\n([^\n]+)\n```/)?.[1];
      if (option.value === 'task') assert.equal(example, undefined, 'a new task is a screenshot, not a typed command');
      else assert.equal(parseCommand(example, false).type, EXPECTED[option.value], `${option.value}: ${example}`);
    }
  }
  assert.deepEqual(values.sort(), [...Object.keys(EXPECTED), 'task'].sort());
  assert.equal(templateMessage('__proto__'), null);
  assert.ok(menuMessage().blocks.every(block => block.type !== 'section' || block.text.text.length <= 3000));
});

test('every situation in the pinned guide shows a command that really does that', () => {
  for (const { items } of SITUATIONS) {
    for (const item of items) {
      if (item.cmd) assert.equal(parseCommand(item.cmd, false).type, item.type, `${item.when}: ${item.cmd}`);
      else assert.ok(item.send, `${item.when} needs a command or plain instruction`);
    }
  }
  const guide = menuMessage().blocks.filter(block => block.type === 'section').map(block => block.text.text).join('\n');
  assert.match(guide, /Reviewer requested changes → `fix pr 123 &lt;what the reviewer asked&gt;`/);
  assert.doesNotMatch(guide, /<your question>/, 'raw angle brackets would be read as Slack links');
});
