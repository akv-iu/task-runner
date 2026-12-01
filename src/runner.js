// One private Slack channel, one authorized user, and one persisted job queue.
const http = require('node:http');
const { randomUUID, createHash } = require('node:crypto');
const { config, missingEnv, setOwner } = require('./config');
const { App } = require('@slack/bolt');
const { parseCommand } = require('./commands');
const { menuMessage, templateMessage } = require('./menu');
const { loadState } = require('./state');
const { createJobs } = require('./jobs');
const { weekRange } = require('./week');
const path = require('node:path');
const { logEvent, redact } = require('./log');
const { prLink } = require('./format');
const { cleanup, summary } = require('./cleanup');
const { weekMedia } = require('./media');
const { recoveryAdvice } = require('./recovery');
const { prReferences } = require('./discussion');

// Replies that name the next command, so a refused request never ends in a guess.
function noEvidenceTaskHint(refs) {
  if (!refs.length) return 'Which PR? Send `capture evidence pr <number>`, or reply `capture evidence` in its task thread.';
  const names = refs.map(r => (r.repo ? `${r.repo} #${r.number}` : `#${r.number}`)).join(', ');
  return `I have no saved work for ${names}, so there is nothing to capture from. Capture works for PRs this runner created or fixed.`;
}

function noProposalHint(discussion, completed) {
  if (discussion) return 'The last reply has no code-change proposal to approve. Describe the change you want in this thread; once I propose it, send `implement`.';
  if (completed?.prs?.length) return `There is no proposal to approve here. To change this task's PR, send ${completed.prs.map(p => `\`fix pr ${p.number} <what to change>\``).join(' or ')}.`;
  return 'There is no proposal to approve here. Send `ask <question or change>` first; once I propose a change, reply `implement` in that thread.';
}

const jobLabel = (r) => {
  if (r.pr) return `${r.command.type} ${r.pr.repo} #${r.pr.number}`;
  return r.command.pr ? `${r.command.type} #${r.command.pr}` : r.command.type;
};

function resumeHint(candidateCount, paused) {
  if (!paused.length) return 'Nothing is paused or stopped, so there is nothing to resume.';
  const lead = candidateCount ? 'Several jobs can be resumed.' : 'Nothing in this thread can be resumed.';
  const list = paused.map((r) => `• ${r.link} (${r.stage === 'waiting_usage' ? 'usage pause' : 'stopped'})`).join('\n');
  return `${lead} Reply \`resume\` in the thread of the one you want, or use its Resume button:\n${list}`;
}

function createRunner({ app, state, jobsFactory = createJobs, maxConcurrent = 2 }) {
  const { client } = app;
  const pending = new Map();
  const preparing = new Set();
  const queue = [];
  const recovered = state.requests.slice();
  const active = new Map();
  const waiting = new Map();
  const resetNotices = new Set();

  const choices = {
    ask(threadTs, text, options, timeoutMs, signal) {
      signal?.throwIfAborted();
      // Old buttons must never match a new question after a restart.
      const id = randomUUID();
      return new Promise((resolve, reject) => {
        let timer;
        const finish = (value, error) => {
          if (!pending.delete(id)) return;
          clearTimeout(timer);
          signal?.removeEventListener('abort', abort);
          if (error) reject(error); else resolve(value);
        };
        const abort = () => finish(undefined, signal.reason);
        const question = { text, options, finish };
        pending.set(id, question);
        signal?.addEventListener('abort', abort, { once: true });
        if (timeoutMs) timer = setTimeout(() => finish(undefined), timeoutMs);
        client.chat.postMessage({
          channel: config.slack.channelId, thread_ts: threadTs, text,
          blocks: [
            { type: 'section', text: { type: 'mrkdwn', text } },
            { type: 'actions', elements: options.map((o) => ({
              type: 'button', text: { type: 'plain_text', text: o.label },
              action_id: `choose:${id}:${o.value}`, value: o.value,
            })) },
          ],
        }).then((msg) => { question.ts = msg.ts; }).catch((error) => finish(undefined, error));
      });
    },
  };

  app.action('task_menu', async ({ ack, body, action }) => {
    await ack();
    if (body.user.id !== config.slack.userId || body.channel?.id !== config.slack.channelId) return;
    const text = templateMessage(action.selected_option?.value);
    // Only you see the explanation, so the pinned menu never collects a thread of help replies.
    if (text) await client.chat.postEphemeral({ channel: config.slack.channelId, user: body.user.id, thread_ts: body.message?.thread_ts, text });
  });

  // One pinned copy of the menu keeps every command in view without sending `hi`. It is
  // edited in place when the menu changes, so the channel never collects copies. Every start
  // pins it again: that repairs a menu someone unpinned and finds one deleted by hand.
  async function pinMenu() {
    const channel = config.slack.channelId;
    const menu = menuMessage();
    const hash = createHash('sha256').update(JSON.stringify(menu)).digest('hex');
    // A saved menu from before channels were recorded belongs to the current channel.
    const saved = state.menuPin?.ts && (state.menuPin.channel || channel) === channel ? state.menuPin : {};
    const pin = { ts: saved.ts, hash: saved.hash, channel };
    const slackError = (error) => error.data?.error || error.message;
    const deleted = (error) => {
      if (slackError(error) !== 'message_not_found') throw error;
      pin.ts = null;
    };
    try {
      if (pin.ts && pin.hash !== hash) await client.chat.update({ channel, ts: pin.ts, ...menu }).catch(deleted);
      if (pin.ts) await client.pins.add({ channel, timestamp: pin.ts }).catch((error) => slackError(error) === 'already_pinned' || deleted(error));
      if (!pin.ts) {
        pin.ts = (await client.chat.postMessage({ channel, ...menu })).ts;
        await client.pins.add({ channel, timestamp: pin.ts });
      }
      pin.hash = hash;
    } catch (error) {
      logEvent('menu_pin_failed', { error: slackError(error) });
      if (slackError(error) === 'missing_scope') {
        await client.chat.postMessage({ channel, text: 'I could not pin the command menu: the Slack app needs the `pins:write` permission. Add it, reinstall the app and restart the runner.' }).catch(() => {});
      }
    } finally {
      state.menuPin = pin;
      state.save();
    }
  }

  app.action(/^choose:/, async ({ ack, body, action }) => {
    await ack();
    if (body.user.id !== config.slack.userId || body.channel?.id !== config.slack.channelId) return;
    const [, id, value] = action.action_id.split(':');
    const question = pending.get(id);
    const option = question?.options.find((o) => o.value === value);
    if (!option) return;
    // A cosmetic Slack update failure must not strand the waiting job.
    question.finish(value);
    await client.chat.update({
      channel: config.slack.channelId, ts: question.ts || body.message?.ts,
      text: `${question.text} -> ${option.label}`, blocks: [],
    }).catch((error) => console.error('button update failed', error.message));
  });

  const jobs = jobsFactory({ client, state, choices });
  const thread = (record) => record.message.thread_ts || record.message.ts;
  const finish = (record) => {
    state.requests = state.requests.filter((r) => r.id !== record.id);
    state.save();
  };

  function contextFor(record) {
    if (record.context) return record.context;
    const existing = state.tasks.find((task) => task.id === record.taskId || task.id === record.id || task.prs?.some((p) => p.repo === record.pr?.repo && p.number === record.pr?.number));
    if (existing?.context) return existing.context;
    const interrupted = record.pr && state.requests.findLast(other => other.id !== record.id && other.command.type === 'fix'
      && ['interrupted', 'waiting_usage'].includes(other.stage) && other.pr?.repo === record.pr.repo && other.pr.number === record.pr.number && other.context);
    if (interrupted) return interrupted.context;
    const port = state.nextPort || 15000;
    if (port > 65000) throw new Error('Evidence port range exhausted');
    state.nextPort = port + 2;
    const id = record.id.replace(/[^a-zA-Z0-9_-]/g, '');
    return { id, branch: `${config.owner?.branchPrefix || ''}task_${id}`, worktreeRoot: path.join(config.projects, 'worktrees', id), frontendPort: port, backendPort: port + 1 };
  }

  function locks(record) {
    const prs = [...(record.pr ? [record.pr] : []), ...(record.relatedPrs || []), ...(state.tasks.find((t) => t.id === record.taskId || t.id === record.id || t.prs?.some((p) => p.repo === record.pr?.repo && p.number === record.pr?.number))?.prs || [])];
    return new Set([record.context?.worktreeRoot,
      ...(record.command.type === 'task' && record.context ? ['FE', 'BE'].map((repo) => `${repo}:branch:${record.context.branch}`) : []),
      ...prs.flatMap((p) => [`${p.repo}:pr:${p.number}`, ...(p.branch ? [`${p.repo}:branch:${p.branch}`] : [])])].filter(Boolean));
  }

  function canStart(record) {
    if (record.command.type === 'report') return active.size === 0;
    const keys = locks(record);
    return [...active.values()].every((entry) => entry.record.command.type !== 'report' && ![...locks(entry.record)].some((key) => keys.has(key)));
  }

  function enqueue(record) {
    record.stage = 'queued';
    state.save();
    const question = waiting.get(record.id);
    waiting.delete(record.id);
    question?.abort();
    if (!queue.includes(record)) queue.push(record);
    drain();
  }

  async function offerUsageResume(record) {
    if (waiting.has(record.id)) return;
    const controller = new AbortController();
    waiting.set(record.id, controller);
    try {
      const other = record.engine === 'codex' ? 'claude' : 'codex';
      const reset = record.resetAt ? `Provider-reported reset: ${record.resetAt}. I will notify this thread when that time arrives; restored allowance is not verified.` : 'The provider did not supply a usable reset timestamp. You can resume manually when allowance is available.';
      const pick = await choices.ask(thread(record),
        `Paused: ${record.engine} reached its usage limit. Work and evidence are saved. ${reset}\n${redact(record.limitMessage || '')}`,
        [{ label: `Resume ${record.engine}`, value: 'resume' }, { label: `Use ${other}`, value: other }, { label: 'Cancel task', value: 'cancel' }], undefined, controller.signal);
      if (pick === 'cancel') { finish(record); return; }
      if (pick && record.stage === 'waiting_usage') {
        if (pick !== 'resume') record.engine = pick;
        record.message.resumed = true;
        enqueue(record);
      }
    } catch (error) {
      if (error.name !== 'AbortError') logEvent('usage_question_failed', { id: record.id, error: error.message });
    } finally { if (waiting.get(record.id) === controller) waiting.delete(record.id); }
  }

  async function checkUsageResets(now = Date.now()) {
    for (const record of state.requests.filter((r) => r.stage === 'waiting_usage' && r.resetAt && !r.resetNotified && Date.parse(r.resetAt) <= now)) {
      if (resetNotices.has(record.id)) continue;
      resetNotices.add(record.id);
      try {
        await jobs.post(`The provider-reported reset time for ${record.engine} has arrived. Allowance has not been verified. Use the Resume button above, or reply here with \`resume\`. Your saved work will be inspected before continuing.`, thread(record));
        record.resetNotified = true;
        state.save();
        logEvent('usage_reset_notice', { id: record.id, engine: record.engine });
      } finally { resetNotices.delete(record.id); }
    }
  }

  const jobLink = (id, label) => `<https://app.slack.com/archives/${config.slack.channelId}/p${id.replace('.', '')}|${label}>`;
  const batchUpdate = (record, text) => record.batchThreadTs
    ? jobs.post(`${prLink(record.pr.repo, record.pr.number)}: ${text}\n${jobLink(thread(record), 'PR work thread')}`, record.batchThreadTs)
      .catch(error => logEvent('batch_update_failed', { id: record.id, error: error.message }))
    : Promise.resolve();

  async function queueFixes(record, worker) {
    const plan = await worker.runResolveAll(record);
    const t = thread(record);
    for (const pr of plan) {
      worker.checkStopped();
      if (pr.childId) continue;
      const pendingFix = () => state.requests.find(r => r.command.type === 'fix' && r.pr?.repo === pr.repo && r.pr.number === pr.number);
      let existing = pendingFix();
      if (!existing) {
        const top = await jobs.post(`*PR maintenance*: ${prLink(pr.repo, pr.number)}\nRequested from ${jobLink(t, 'the batch thread')}. Updates and task instructions go in this PR thread.`);
        worker.checkStopped();
        existing = pendingFix(); // Another batch may have queued this PR while Slack replied.
        if (!existing) {
          const child = { id: top.ts, message: { ts: top.ts, thread_ts: top.ts, files: [] },
            command: { type: 'fix', pr: pr.number, notes: 'Resolve merge conflicts, requested changes, human review feedback and failing checks or quality gates on this PR, all in this PR. A check that also fails on development is still fixed here, with the smallest change.' },
            pr: { ...pr }, engine: record.engine, stage: 'queued', batchThreadTs: t };
          child.context = contextFor(child);
          state.requests.push(child);
          queue.push(child);
          existing = child;
        }
      }
      pr.childId = existing.id;
      state.save();
    }
    worker.checkStopped();
    await jobs.post(plan.length
      ? `PR maintenance: ${plan.length} PR(s) queued or already pending. The existing worker limit and PR locks apply. New fixes post results here; already-pending work stays in its linked thread. Use each PR thread for instructions or recovery. Reply \`stop\` here to stop active batch fixes and cancel batch fixes not yet started.\n${plan.map(pr => `${prLink(pr.repo, pr.number)}: ${jobLink(pr.childId, 'work thread')}`).join('\n')}`
      : 'No authored open PRs need a fix for conflicts, requested changes, new human feedback or failing checks. Use `check prs` for the full status, including unknown mergeability.', t);
    worker.checkStopped();
  }

  async function execute(record, worker) {
    logEvent('job_start', { id: record.id, type: record.command.type, engine: record.engine, context: record.context });
    try {
      const { message, command, engine, pr } = record;
      let result;
      switch (command.type) {
        case 'task': result = await worker.runTask(message, engine); break;
        case 'fix': result = await worker.runFix(message, pr, command.notes, engine); break;
        case 'discuss': result = await worker.runDiscussion(record); break;
        case 'evidence': result = await worker.runEvidence(record); break;
        case 'resolve': await queueFixes(record, worker); break;
        case 'ready': await worker.runReady(message, pr); break;
        case 'report': await worker.runReport({ threadTs: thread(record), auto: message.auto, engine, resumed: message.resumed, request: record }); break;
      }
      if (record.redirectRequested) return;
      if (result?.status === 'waiting_reply') {
        Object.assign(record, { stage: 'waiting_reply', proposal: result.proposal, engine: result.engine || record.engine });
        state.save();
        logEvent('discussion_waiting_reply', { id: record.id, engine: record.engine });
        return;
      }
      if (result?.status === 'blocked') {
        record.stage = 'interrupted';
        record.engine = result.engine || record.engine;
        state.save();
        await jobs.post(`Saved for recovery. ${result.recovery ? 'Follow the recovery steps above before resuming.' : recoveryAdvice({ message: result.reason || '' }, record.engine)}`, thread(record));
        await batchUpdate(record, `blocked: ${redact(result.reason || 'see the work thread')}`);
        logEvent('job_blocked', { id: record.id, reason: result.reason });
        return;
      }
      if (record.discussionId) {
        const discussion = state.requests.find((r) => r.id === record.discussionId);
        const task = state.tasks.find((t) => t.engineRequestId === record.id || t.id === record.id);
        if (discussion) {
          discussion.relatedPrs = task?.prs || discussion.relatedPrs;
          discussion.turns.push({ role: 'assistant', text: `Approved implementation finished. ${task?.summary || ''} PRs: ${JSON.stringify(task?.prs || [])}` });
        }
      }
      finish(record);
      await batchUpdate(record, result?.status === 'skipped' ? result.reason : `fix run finished.${result?.checks ? `\n${result.checks}` : ''}`);
      logEvent('job_finish', { id: record.id });
    } catch (error) {
      if (error.name === 'UsageLimitError') {
        delete record.redirectRequested;
        Object.assign(record, { stage: 'waiting_usage', engine: error.engine, resetAt: error.resetAt, resetNotified: false, limitMessage: redact(error.providerMessage || ''), logPath: error.logPath });
        state.save();
        logEvent('job_paused_usage', { id: record.id, engine: error.engine, resetAt: error.resetAt, logPath: error.logPath });
        void offerUsageResume(record);
      } else if (record.redirectRequested) {
        // The owner changed direction; resume only after the old worker has stopped.
      } else if (error.name === 'AbortError') {
        await jobs.post('Stopped. Any changes already pushed are kept.', thread(record)).catch(() => {});
        finish(record);
        logEvent('job_cancelled', { id: record.id });
      } else {
        record.stage = 'interrupted';
        record.engine = error.engine || record.engine;
        state.save();
        await jobs.post(`Job interrupted: ${redact(error.message).slice(0, 1200)}\nSaved work is kept.${error.recovery ? '' : `\n${recoveryAdvice(error, error.engine || record.engine)}`}`, thread(record)).catch(() => {});
        logEvent('job_interrupted', { id: record.id, error: error.message, stack: error.stack });
      }
      if (!record.redirectRequested) await batchUpdate(record, error.name === 'UsageLimitError' ? 'paused for usage; resume in its work thread.'
        : error.name === 'AbortError' ? 'stopped; any already pushed changes are kept.' : `interrupted: ${redact(error.message).slice(0, 500)}; see recovery steps in its work thread.`);
    } finally {
      worker.done();
      active.delete(record.id);
      if (record.redirectRequested) {
        delete record.redirectRequested;
        record.message.resumed = true;
        enqueue(record);
      }
      void Promise.resolve().then(drain);
    }
  }

  function drain() {
    while (active.size < maxConcurrent && queue.length) {
      let index = -1;
      for (let i = 0; i < queue.length; i += 1) {
        if (canStart(queue[i])) { index = i; break; }
        if (queue[i].command.type === 'report') break;
      }
      if (index < 0) break;
      const [record] = queue.splice(index, 1);
      record.context = contextFor(record);
      record.stage = 'running';
      delete record.redirectRequested;
      record.message.startedAt ||= new Date().toISOString();
      state.save();
      const worker = jobsFactory({ client, state, choices, context: record.context });
      active.set(record.id, { record, worker });
      void execute(record, worker).catch((error) => logEvent('worker_failed', { id: record.id, error: error.message }));
    }
  }

  async function prepare(record) {
    if (preparing.has(record.id)) return;
    preparing.add(record.id);
    try {
      const t = thread(record);
      // Greetings saved by the old parser must not recover into an engine question.
      if (record.command.type === 'discuss' && !record.proposal && !record.analysis && (record.turns?.length || 0) <= 1
          && parseCommand(record.message.text || '', false).type === 'help') {
        await client.chat.postMessage({ channel: config.slack.channelId, thread_ts: t, ...menuMessage() });
        finish(record);
        return;
      }
      if (record.stage === 'waiting_reply') return;
      if (record.command.type === 'ready') {
        await jobs.runReady(record.message, record.pr);
        finish(record);
        return;
      }
      if (record.stage === 'waiting_usage') { void offerUsageResume(record); return; }
      if (record.stage === 'interrupted' || record.stage === 'running') {
        record.stage = 'interrupted';
        state.save();
        const action = await choices.ask(t,
          'This job was interrupted. It may already have pushed work or opened a PR. Resume by inspecting the existing work first?',
          [{ label: 'Resume existing work', value: 'resume' }, { label: 'Cancel job', value: 'cancel' }]);
        if (action !== 'resume') { finish(record); return; }
        record.message.resumed = true;
      }
      record.stage = 'selecting';
      state.save();
      if (['fix', 'ready'].includes(record.command.type)) {
        // A pasted link names its repo; a link to any other repo must not match FE or BE by number.
        const slug = record.command.repoSlug?.toLowerCase();
        const repo = slug && (config.repos.find((r) => r.slug.toLowerCase() === slug)?.key || 'not configured');
        record.pr ||= await jobs.pickPr(record.command.pr, t, { repo });
        if (!record.pr) { finish(record); return; }
        state.save();
      }
      if (['task', 'fix', 'discuss', 'evidence', 'resolve'].includes(record.command.type)) {
        record.engine ||= await jobs.chooseEngine(t, 'Which engine should work on this task?');
      }
      record.context = contextFor(record);
      enqueue(record);
      if (record.stage === 'queued') await jobs.post(`Queued: ${active.size}/${maxConcurrent} slots active; waiting for a free slot or this PR's current job.`, t).catch(() => {});
    } catch (error) {
      record.stage = 'interrupted';
      state.save();
      await jobs.post(`Could not prepare the job: ${redact(error.message).slice(0, 1200)}\nSaved for recovery.\n${recoveryAdvice(error, record.engine)}`, thread(record)).catch(() => {});
    } finally { preparing.delete(record.id); }
  }

  async function receive(message) {
    if (state.handled(message.ts) || state.requests.some((r) => r.id === message.ts)) return;
    let command = parseCommand(message.text || '', (message.files || []).some((f) => /^image\//.test(f.mimetype)));
    const t = message.thread_ts || message.ts;
    state.markHandled(message.ts);
    if (command.type === 'help') {
      state.save();
      return client.chat.postMessage({ channel: config.slack.channelId, thread_ts: t, ...menuMessage() });
    }
    if (command.type === 'ready') {
      state.save();
      return jobs.runReady(message);
    }
    const discussion = message.thread_ts && state.requests.find((r) => r.command.type === 'discuss' && thread(r) === t);
    const task = message.thread_ts && state.requests.find((r) => ['task', 'fix', 'evidence'].includes(r.command.type) && thread(r) === t);
    // A discussion linked to a saved task by its PR reaches that task too, so its suggested commands work here.
    const completed = message.thread_ts && (state.tasks.findLast(task => task.threadTs === t || task.threadIds?.includes(t)) ||
      (discussion?.relatedTaskId && state.tasks.find(task => task.id === discussion.relatedTaskId)));
    if (discussion && completed) {
      discussion.relatedTaskId = completed.id;
      discussion.relatedPrs = completed.prs;
    }
    const followup = task || (discussion && discussion.stage !== 'waiting_reply' ? discussion : null);
    if (followup && (['discuss', 'task'].includes(command.type) || (task && command.type === 'evidence'))) {
      if (task) (task.message.followups ||= []).push({ ts: message.ts, text: command.notes || '', files: message.files || [] });
      else {
        discussion.message = message;
        discussion.turns.push({ role: 'user', text: command.notes || 'Please inspect the attached image.' });
        discussion.proposal = null;
        discussion.analysis = null;
      }
      const running = active.get(followup.id);
      if (running) followup.redirectRequested = true;
      state.save();
      if (running) running.worker.stop();
      else if (followup.stage === 'interrupted' && !preparing.has(followup.id)) {
        followup.message.resumed = true;
        followup.stage = 'selecting';
        void prepare(followup);
      }
      return jobs.post(followup.stage === 'waiting_usage'
        ? 'Instruction saved for this task. It will apply when you resume after the usage pause.'
        : running ? 'Instruction saved. Stopping this worker, then resuming the same work with your update.'
          : 'Instruction saved for the existing task; it will be included when its worker starts.', t);
    }
    if (command.type === 'evidence') {
      // Outside a task thread, a named PR still identifies the saved work to capture.
      const refs = prReferences(command.notes || '', config.repos);
      const saved = completed?.context ? completed
        : state.tasks.findLast(x => x.context && x.prs?.some(p => refs.some(r => r.number === p.number && (!r.repo || r.repo === p.repo))));
      if (!saved) {
        state.save();
        return jobs.post(noEvidenceTaskHint(refs), t);
      }
      if (discussion && !active.has(discussion.id) && !preparing.has(discussion.id)) finish(discussion);
      const record = { id: message.ts, message, command, stage: 'selecting', taskId: saved.id,
        context: saved.context, engine: saved.engine || discussion?.engine || state.lastEngine };
      state.requests.push(record);
      state.save();
      void prepare(record);
      return;
    }
    if (discussion && command.type === 'task') command = { type: 'discuss', notes: message.text || 'Please inspect the attached image.' };
    const busyThread = state.requests.some((r) => thread(r) === t && (r.stage !== 'waiting_reply' || preparing.has(r.id)));
    if (['discuss', 'implement', 'cancel'].includes(command.type) && message.thread_ts && busyThread) {
      state.save();
      return jobs.post('This thread already has work pending. Wait for the findings, or use `status`, `stop`, or `resume` for its current job before sending another instruction.', t);
    }
    if (command.type === 'cancel') {
      state.save();
      if (!discussion) return jobs.post('`cancel` closes a discussion, and there is none here. To stop a running job, send `stop`; a paused job has a Cancel button in its thread.', t);
      finish(discussion);
      return jobs.post('Discussion closed. Saved files are kept.', t);
    }
    if (command.type === 'implement') {
      state.save();
      if (!discussion || discussion.stage !== 'waiting_reply' || !discussion.proposal) return jobs.post(noProposalHint(discussion, completed), t);
      preparing.add(discussion.id);
      try {
        const proposal = discussion.proposal;
        let pr;
        if (proposal.pr) {
          pr = await jobs.pickPr(proposal.pr.number, t, { repo: proposal.pr.repo, includeClosed: true });
          if (!pr) return;
          if (proposal.kind === 'fix' && pr.state !== 'OPEN') {
            proposal.kind = 'task'; proposal.pr = pr;
            state.save();
            return jobs.post('That PR is now merged or closed. The proposed change must become a new follow-up draft PR. Send `implement` again if you approve that change in scope.', t);
          }
        }
        const type = proposal.kind === 'fix' ? 'fix' : 'task';
        const notes = `The owner approved this scope in Slack:\n${proposal.summary}\n${pr ? `Related original PR: ${pr.url} (${pr.state}). ${type === 'task' ? 'Create a NEW follow-up draft PR from current development and link the original. Do not push to the original closed/merged branch.' : 'Update this existing open PR.'}` : ''}\nRead the saved discussion and images for context: ${discussion.discussionFile}`;
        const record = { id: message.ts, message: { ...message, text: notes }, command: { type, notes }, stage: 'selecting',
          engine: discussion.engine, ...(type === 'fix' ? { pr } : {}), discussionId: discussion.id };
        discussion.proposal = null;
        discussion.turns.push({ role: 'user', text: `Approved implementation: ${proposal.summary}` });
        state.requests.push(record);
        state.save();
        void prepare(record);
      } catch (error) {
        await jobs.post(`Could not prepare the approved change: ${redact(error.message)}. No implementation was started; the proposal is kept.`, t);
      } finally { preparing.delete(discussion.id); }
      return;
    }
    if (command.type === 'discuss' && discussion) {
      discussion.message = message;
      discussion.turns.push({ role: 'user', text: command.notes });
      discussion.proposal = null;
      enqueue(discussion);
      return;
    }
    if (discussion && ['task', 'fix', 'ready'].includes(command.type)) {
      state.save();
      return jobs.post('In this discussion, approve the current proposal with `implement`, or ask a follow-up question first.', t);
    }
    if (['task', 'fix', 'ready', 'report', 'discuss', 'resolve'].includes(command.type)) {
      // Persist the original message ID, not the parent thread ID.
      const record = { id: message.ts, message, command, stage: 'selecting', ...(command.type === 'discuss' ? {
        turns: [{ role: 'user', text: command.notes }], relatedPrs: completed?.prs || [], relatedTaskId: completed?.id,
      } : {}) };
      state.requests.push(record);
      state.save();
      void prepare(record);
      return;
    }
    state.save();
    switch (command.type) {
      case 'check': return jobs.runCheck(t).catch((error) => jobs.post(`PR check failed: ${error.message}`, t));
      case 'cleanup': return housekeeping(t, true);
      case 'media': return jobs.post(weekMedia(state), t);
      case 'status': {
        const details = [...active.values()].map(({ record, worker }) => `<https://app.slack.com/archives/${config.slack.channelId}/p${record.message.ts.replace('.', '')}|Task ${record.id}>: ${worker.status()}`);
        return jobs.post(`${active.size}/${maxConcurrent} active | waiting: ${queue.length} | discussions awaiting reply: ${state.requests.filter((r) => r.stage === 'waiting_reply').length} | paused for usage: ${state.requests.filter((r) => r.stage === 'waiting_usage').length} | interrupted: ${state.requests.filter((r) => r.stage === 'interrupted').length}\n${details.join('\n') || jobs.status()}`, t);
      }
      case 'resume': {
        const candidates = state.requests.filter((r) => ['waiting_usage', 'interrupted'].includes(r.stage) && (!message.thread_ts || thread(r) === t));
        if (candidates.length !== 1) {
          const paused = state.requests.filter((r) => ['waiting_usage', 'interrupted'].includes(r.stage));
          return jobs.post(resumeHint(candidates.length, paused.map((r) => ({ ...r, link: jobLink(thread(r), jobLabel(r)) }))), t);
        }
        const record = candidates[0];
        if (preparing.has(record.id)) return jobs.post('Use the existing Resume button in this thread to finish recovery.', t);
        record.engine = command.engine || record.engine;
        record.message.resumed = true;
        record.context ||= contextFor(record);
        record.stage = 'selecting';
        void prepare(record);
        return;
      }
      case 'stop': {
        const targets = [...active.values()].filter(({ record }) => !message.thread_ts || thread(record) === t || record.batchThreadTs === t);
        const cancelled = message.thread_ts ? queue.filter(r => r.batchThreadTs === t) : [];
        for (const record of cancelled) {
          queue.splice(queue.indexOf(record), 1);
          finish(record);
        }
        let stopped = 0;
        for (const { record, worker } of targets) {
          delete record.redirectRequested;
          if (worker.stop()) stopped += 1;
        }
        state.save();
        return jobs.post(stopped || cancelled.length
          ? `Stopping ${stopped} active task(s). Cancelled ${cancelled.length} batch fix(es) not started. Already pushed changes are kept. Other queued tasks remain queued.`
          : 'No active task matches this thread. Paused tasks can be cancelled using their buttons.', t);
      }
      default: return jobs.post('Paste a question or PR link to investigate first; use `ask <question>` with a screenshot. Reply in its thread to discuss, `implement` to approve a proposal, or `cancel` to close it. Existing commands: `fix pr <n> [notes]`, `resolve all prs`, `ready pr <n>`, `check prs`, `report`, `status`, `stop`, `resume [codex|claude]`.', t);
    }
  }

  const fromOwner = (m) => m.user === config.slack.userId && (!m.subtype || m.subtype === 'file_share');
  app.message(async ({ message }) => {
    if (message.channel === config.slack.channelId && fromOwner(message)) await receive(message);
  });

  async function recover() {
    for (const record of recovered) void prepare(record);
    await checkUsageResets();
  }

  async function catchUp() {
    const { messages = [] } = await client.conversations.history({ channel: config.slack.channelId, limit: 50 });
    const mine = messages.filter(fromOwner).reverse();
    if (state.isNew) {
      mine.forEach((m) => state.markHandled(m.ts));
      state.isNew = false;
      state.save();
      return;
    }
    for (const message of mine) {
      if (state.handled(message.ts)) continue;
      await receive({ ...message, channel: config.slack.channelId });
    }
  }

  let cleaning = false;
  let lastKept = '';
  async function housekeeping(threadTs, always = false) {
    if (cleaning) return always ? jobs.post('Cleanup is already running.', threadTs) : undefined;
    cleaning = true;
    try {
      if (always) await jobs.post('Cleaning up old logs, media and idle worktrees. The result follows in this thread.', threadTs);
      const result = await cleanup(state);
      logEvent('cleanup', result);
      // The daily pass repeats the kept list only when it changes, so one old worktree is not a daily ping.
      const keptNow = result.kept.join('\n');
      const text = summary(always || keptNow !== lastKept ? result : { ...result, kept: [] }, always);
      if (text) await jobs.post(text, threadTs);
      // Only after Slack took it: a failed post is retried on the next pass.
      lastKept = keptNow;
    } catch (error) {
      logEvent('cleanup_failed', { error: error.message });
      if (always) await jobs.post(`Cleanup failed: ${redact(error.message)}`, threadTs).catch(() => {});
    } finally { cleaning = false; }
  }

  async function scheduledReport() {
    // Scheduler retries in the same week must not enqueue duplicate reports.
    const id = `scheduled-report-${weekRange(new Date()).label}`;
    if (state.handled(id)) return;
    const top = await jobs.post('*Weekly report*');
    await receive({ ts: id, thread_ts: top.ts, text: 'report', auto: true });
  }

  return { receive, recover, catchUp, scheduledReport, checkUsageResets, housekeeping, pinMenu, jobs };
}

async function start() {
  if (process.platform === 'win32') require('node:child_process').execFileSync('powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(config.root, 'scripts', 'build-guards.ps1')], { windowsHide: true, stdio: 'inherit' });
  const missing = missingEnv();
  if (missing.length) throw new Error(`Set these in ${config.root}\\.env first: ${missing.join(', ')}`);
  // Who the runner works for: .env wins, otherwise the GitHub account gh is logged in as.
  if (!config.ghLogin || !config.owner.first) {
    const me = await require('./prs').realGh(['api', 'user']).then(JSON.parse).catch((error) => {
      throw new Error(`Set GITHUB_LOGIN and OWNER_NAME in .env, or log in with \`gh auth login\` (${error.message.trim()})`);
    });
    config.ghLogin ||= me.login;
    if (!config.owner.first) setOwner(config.owner.name || me.name, config.owner.pronouns, me.login);
  }
  const state = loadState(config.statePath);
  const app = new App({ token: config.slack.botToken, appToken: config.slack.appToken, socketMode: true });
  const runner = createRunner({ app, state });
  let ready = false;
  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/health') {
      res.writeHead(ready ? 200 : 503, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ready, pid: process.pid, root: config.root }));
    }
    if (req.method !== 'POST') return res.writeHead(405).end();
    if (req.url === '/check') {
      runner.jobs.post('*Thursday PR check*').then((top) => runner.jobs.runCheck(top.ts)).catch(console.error);
      return res.end('queued');
    }
    if (req.url === '/report') {
      runner.scheduledReport().then(() => res.end('queued')).catch((error) => {
        console.error(error);
        res.writeHead(500).end('could not queue report');
      });
      return;
    }
    return res.writeHead(404).end();
  });
  server.on('error', (error) => { console.error(error); process.exit(1); });
  await new Promise((resolve) => server.listen(config.triggerPort, '127.0.0.1', resolve));
  await app.start();
  await runner.recover();
  app.receiver?.client?.on?.('connected', () => runner.catchUp().catch((error) => console.error('catch-up failed', error)));
  await runner.catchUp();
  // The pinned menu is a convenience; it must never keep the runner from becoming ready.
  await runner.pinMenu().catch((error) => logEvent('menu_pin_failed', { error: error.message }));
  ready = true;
  const reminder = setInterval(() => runner.checkUsageResets().catch((error) => logEvent('reset_notice_failed', { error: error.message })), 60000);
  reminder.unref();
  // Daily housekeeping; the first pass waits until startup recovery has settled.
  setTimeout(() => runner.housekeeping(), 10 * 60000).unref();
  setInterval(() => runner.housekeeping(), 24 * 60 * 60000).unref();
  if (config.gmail.enabled) {
    const { createGmailMonitor } = require('./gmail');
    const monitor = createGmailMonitor({ state, post: (message) => app.client.chat.postMessage({ channel: config.slack.channelId, ...message }) });
    // An expired token fails every minute; report each distinct failure once, not 1440 times a day.
    let lastMailError = null;
    const poll = () => monitor.poll().then(() => { lastMailError = null; }).catch((error) => {
      if (error.message === lastMailError) return;
      lastMailError = error.message;
      logEvent('gmail_poll_failed', { error: error.message });
      app.client.chat.postMessage({ channel: config.slack.channelId, text: `Gmail check failed: ${redact(error.message)}. Reconnect with \`node scripts/google-login.js --gmail\`. I will stay quiet until the error changes.` }).catch(() => {});
    });
    await poll();
    const mailTimer = setInterval(poll, 60000);
    mailTimer.unref();
  }
  logEvent('runner_ready', { port: config.triggerPort, concurrency: 2 });
}

if (require.main === module) start().catch((error) => { console.error(error.message); process.exit(1); });
module.exports = { createRunner, start };
