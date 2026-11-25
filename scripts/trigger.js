// Started by Windows Task Scheduler: `node scripts/trigger.js check` (Thursday 15:00) or
// `node scripts/trigger.js report` (Friday 20:00). Hands the job to the running runner.
// If the runner is down: the PR check runs here on its own (it needs no engine); the
// report cannot (it needs the engine buttons), so it says so in Slack and does NOT ping
// Healthchecks, which then raises the missed-run alert.
const { config, missingEnv } = require('../src/config');

const kind = process.argv[2];
if (!['check', 'report'].includes(kind)) {
  console.error('usage: node scripts/trigger.js check|report');
  process.exit(2);
}
if (missingEnv().length) {
  console.error(`missing .env values: ${missingEnv().join(', ')}`);
  process.exit(1);
}

(async () => {
  try {
    const res = await fetch(`http://127.0.0.1:${config.triggerPort}/${kind}`, { method: 'POST' });
    console.log(`runner: ${await res.text()}`);
    return;
  } catch {
    // runner not running
  }
  const { WebClient } = require('@slack/web-api');
  const slack = new WebClient(config.slack.botToken);
  const channel = config.slack.channelId;
  if (kind === 'check') {
    const { runCheckPrs } = require('../src/check-prs');
    const top = await slack.chat.postMessage({ channel, text: '*Thursday PR check* (runner was not running, ran it directly)' });
    await slack.chat.postMessage({ channel, thread_ts: top.ts, text: await runCheckPrs(), unfurl_links: false });
    if (config.healthchecks.check) await fetch(config.healthchecks.check).catch(() => {});
  } else {
    await slack.chat.postMessage({
      channel,
      text: 'The Friday weekly report could not start because the task runner is not running. Start it (or log in to the laptop), then send `report`.',
    });
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
