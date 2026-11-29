// The command menu: one list feeds the dropdown, the at-a-glance summary and each explanation.
// Picking an option only explains it; it never starts work.
const GROUPS = [
  { label: 'Start work', items: [
    { value: 'task', label: 'New task', hint: 'Fixes it and opens draft PRs. Changes code.',
      does: 'Investigates the task, fixes it, tests it and opens draft PRs with screenshots and video.',
      send: 'A screenshot of the task. Add a note in the same message if you want, for example "only the frontend".',
      where: 'The channel, not a thread.', code: 'Yes. It opens draft PRs; you mark them ready.' },
    { value: 'discuss', label: 'Ask a question', hint: 'Investigates and answers. No code changes.',
      does: 'Looks into a question or owner feedback and answers. If a change is needed it proposes one and waits.',
      send: 'Any message, or start it with ask.', example: 'ask For FE #123, why does the chart show N/A?',
      where: 'The channel. In a finished task\'s thread it asks about that task.', code: 'No. Reply `implement` in its thread to approve a proposed change.' },
  ] },
  { label: 'Your PRs', items: [
    { value: 'fix', label: 'Fix one PR', hint: 'Makes the change you describe on an open PR.',
      does: 'Makes only the change you describe on that PR, tests it and pushes. With no description it fixes what blocks the PR: conflicts, review comments not yet addressed, or failing CI. Use this when a reviewer requested changes. The summary lists which comments it handled.',
      send: 'fix pr, the PR number or a pasted PR link, then what to change. The change goes into that same PR.', example: 'fix pr 123 make the legend stop overlapping the chart',
      where: 'The channel.', code: 'Yes. It pushes to that PR.' },
    { value: 'conflicts', label: 'Fix merge conflicts', hint: 'Only resolves conflicts with development.',
      does: 'Merges development into the PR and resolves only the conflicts. It does not read review comments; use Fix one PR for those.',
      send: 'resolve conflicts pr and the PR number.', example: 'resolve conflicts pr 123',
      where: 'The channel.', code: 'Yes. It pushes the merge to that PR.' },
    { value: 'batch', label: 'Fix all my PRs', hint: 'Conflicts, review comments and failing CI, on each.',
      does: 'Checks every open PR you authored and starts a fix for each one that has conflicts, review comments or failing CI. Each fix gets its own thread.',
      send: 'resolve all prs', example: 'resolve all prs',
      where: 'The channel.', code: 'Yes, on several PRs.' },
    { value: 'check', label: 'Check my PRs', hint: 'Status of your PRs. No changes.',
      does: 'Lists your open PRs with conflicts, review decisions and CI status. It answers at once, then posts the list in its thread in about a minute. Also runs on its own every Thursday.',
      send: 'check prs', example: 'check prs', where: 'The channel.', code: 'No.' },
  ] },
  { label: 'Reply inside a task thread', items: [
    { value: 'instruct', label: 'Change a running task', hint: 'Reply with new instructions; it continues with them.',
      does: 'Saves your instruction, stops the current run and continues the same task with it.',
      send: 'Plain text, optionally with a screenshot.', example: 'Create the PR now. I will capture evidence myself.',
      where: 'That task\'s thread.', code: 'Yes, it continues the task.' },
    { value: 'implement', label: 'Approve a proposal', hint: 'Starts the change a discussion proposed.',
      does: 'Starts the exact change the discussion proposed, as a fix or a new draft PR.',
      send: 'implement, after reading the proposal.', example: 'implement',
      where: 'That discussion\'s thread.', code: 'Yes.' },
    { value: 'evidence', label: 'Capture evidence', hint: 'Screenshots and video of a finished task.',
      does: 'Starts the app with test data and records screenshots and a video of the finished change.',
      send: 'capture evidence', example: 'capture evidence',
      where: 'The finished task\'s thread.', code: 'No.' },
    { value: 'resume', label: 'Resume a paused task', hint: 'Continues saved work after a usage limit or interruption.',
      does: 'Inspects the saved work and continues it. Add claude or codex to switch engine. A task you stopped cannot be resumed; send it again instead.',
      send: 'resume, or resume claude / resume codex.', example: 'resume claude',
      where: 'The paused task\'s thread.', code: 'Yes, it continues the task.' },
    { value: 'stop', label: 'Stop a task', hint: 'Ends it for good. Anything already pushed stays.',
      does: 'Ends the running task; it cannot be resumed afterwards, so send the task again to restart it. Sent at the top of the channel, it stops every running task.',
      send: 'stop', example: 'stop', where: 'The task\'s thread.', code: 'No.' },
    { value: 'cancel', label: 'Close a discussion', hint: 'Ends a discussion. Saved files are kept.',
      does: 'Closes the discussion so it stops waiting for your reply.',
      send: 'cancel', example: 'cancel', where: 'The discussion\'s thread.', code: 'No.' },
  ] },
  { label: 'Status and upkeep', items: [
    { value: 'status', label: 'Status', hint: 'What is running, queued or paused.',
      does: 'Shows running, queued and paused work, with each task\'s latest progress line.',
      send: 'status', example: 'status', where: 'Anywhere.', code: 'No.' },
    { value: 'report', label: 'Weekly report', hint: 'Writes this week\'s report. Runs Fridays on its own.',
      does: 'Writes the weekly report paragraph from this week\'s recorded work and posts it here.',
      send: 'report', example: 'report', where: 'The channel.', code: 'No.' },
    { value: 'media', label: 'This week\'s media', hint: 'Local paths of screenshots and videos since Sunday.',
      does: 'Lists every screenshot and video saved in the evidence Images and Video folders since Sunday, grouped by PR, so you can attach them.',
      send: 'media', example: 'media', where: 'Anywhere.', code: 'No.' },
    { value: 'cleanup', label: 'Clean up old files', hint: 'Old logs, media and idle worktrees. Runs daily.',
      does: 'Deletes logs older than 30 days, screenshots and videos older than 30 days in runner folders (notes stay) and worktrees of saved tasks idle for 14 days. Worktrees with unsaved work, or that no saved task owns, are kept and listed.',
      send: 'cleanup', example: 'cleanup', where: 'The channel.', code: 'No.' },
  ] },
];
const ITEMS = new Map(GROUPS.flatMap((group) => group.items.map((item) => [item.value, item])));

// The pinned message lists situations, not commands, because that is how people look for help.
// `type` is the command each example must parse to (checked in test/menu.test.js).
const SITUATIONS = [
  { label: 'Start work', items: [
    { when: 'New task', send: 'send the task screenshot, with a note in the same message if you want' },
    { when: 'A question or owner feedback, no code changes yet', cmd: 'ask For FE #123, <your question>', type: 'discuss' },
  ] },
  { label: 'A PR needs work', items: [
    { when: 'Only merge conflicts', cmd: 'resolve conflicts pr 123', type: 'fix' },
    { when: 'Reviewer requested changes', cmd: 'fix pr 123 <what the reviewer asked>', type: 'fix', after: 'or just `fix pr 123` to fix every comment not yet addressed' },
    { when: 'Merge conflicts and review comments', cmd: 'fix pr 123', type: 'fix' },
    { when: 'Failing CI checks or quality gate', cmd: 'fix pr 123 fix the failing quality gate', type: 'fix', after: '(fixed in the same PR)' },
    { when: 'Reviewer asked a question, not for a change', cmd: 'ask For FE #123, the reviewer asks <question>', type: 'discuss' },
    { when: 'Several PRs need attention', cmd: 'check prs', type: 'check', after: 'to see them, then `resolve all prs`' },
  ] },
  { label: 'Reply in that task\'s thread', items: [
    { when: 'Change direction or add an instruction', send: 'any reply, for example "Create the PR now"' },
    { when: 'Approve a proposed change', cmd: 'implement', type: 'implement' },
    { when: 'Screenshots and video of a finished task', cmd: 'capture evidence', type: 'evidence' },
    { when: 'Continue a task paused by a usage limit or an error', cmd: 'resume', type: 'resume' },
    { when: 'Stop the task for good', cmd: 'stop', type: 'stop' },
    { when: 'Close a discussion', cmd: 'cancel', type: 'cancel' },
  ] },
];

const plain = (text) => ({ type: 'plain_text', text });
const mrkdwn = (text) => ({ type: 'section', text: { type: 'mrkdwn', text } });
// Slack reads <...> as link markup, so placeholders like <your question> must be escaped.
const escape = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const line = ({ when, send, cmd, after }) => {
  const what = cmd ? '`' + escape(cmd) + '`' : send;
  return `• ${when} → ${what}${after ? ' ' + after : ''}`;
};

function menuMessage() {
  return {
    text: 'Task Runner: what to send for each situation.',
    blocks: [
      mrkdwn('*Task Runner: what to send*\nFind your situation and send the message shown. Anything that changes code asks for Claude or Codex first. New work opens as draft PRs; a fix pushes to the PR you name and leaves its draft or ready state as it is.'),
      ...SITUATIONS.map((group) => mrkdwn([`*${group.label}*`, ...group.items.map(line)].join('\n'))),
      mrkdwn('*Anytime:* `status` · `check prs` · `media` (this week\'s screenshots and videos) · `report` (also runs Fridays) · `cleanup` (also runs daily)'),
      { type: 'actions', elements: [{ type: 'static_select', action_id: 'task_menu', placeholder: plain('Details for one command'),
        option_groups: GROUPS.map((group) => ({ label: plain(group.label),
          options: group.items.map((item) => ({ text: plain(item.label), description: plain(item.hint), value: item.value })) })) }] },
      { type: 'context', elements: [{ type: 'mrkdwn', text: 'Picking from the menu only explains a command; it never starts work. The runner never merges, approves, marks PRs ready or replies on GitHub. Those steps are yours.' }] },
    ],
  };
}

function templateMessage(value) {
  if (!ITEMS.has(value)) return null;
  const item = ITEMS.get(value);
  return [`*${item.label}*`, `*What it does:* ${item.does}`, `*Send:* ${item.send}`,
    ...(item.example ? [`\`\`\`\n${item.example}\n\`\`\``] : []),
    `*Where:* ${item.where}`, `*Changes code:* ${item.code}`].join('\n');
}

module.exports = { menuMessage, templateMessage, GROUPS, SITUATIONS };
