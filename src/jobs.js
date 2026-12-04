// Each worker has its own cancellation state; runner.js owns concurrency and PR locks.
const fs = require('node:fs');
const path = require('node:path');
const { config } = require('./config');
const { prList, prLink, prUrl, evidenceFolderName } = require('./format');
const { weekRange, ymd } = require('./week');
const { runEngine } = require('./engine');
const { createHash } = require('node:crypto');
const { UsageLimitError } = require('./usage');
const { newTaskPrompt, fixPrPrompt, discussionPrompt, evidencePrompt, reportPrompt } = require('./prompts');
const { prReferences, parseFindings } = require('./discussion');
const { parseCommand } = require('./commands');

// A merged or closed PR cannot be changed; name the request that makes a follow-up PR instead.
const followUpHint = (pr) => `To change it, send \`ask follow-up to ${pr.repo} #${pr.number}: <what to change>\` and I will propose a new draft PR.`;
const prsApi = require('./prs');
const { runCheckPrs, needsFix } = require('./check-prs');
const { checksScreenshot, testsSummaryImage } = require('./test-shots');
const prMedia = require('./pr-media');
const { isAfterWeeklyReport, weekTasks, workThisWeek } = require('./report');
const { recoveryAdvice } = require('./recovery');

const ENGINE_LABEL = {
  claude: 'Claude Opus 5.5',
  codex: 'Codex (gpt-6.1-sol)',
};
const REPORT_ENGINE_WAIT_MS = 30 * 60 * 1000;
const FALLBACK_WAIT_MS = 2 * 60 * 60 * 1000;
const read = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '');

function createJobs({ client, state, choices, context }) {
  const channel = config.slack.channelId;
  let active = null;
  const begin = (name, folder) => { active = { name, folder, controller: new AbortController() }; };
  const signal = () => active?.controller.signal;
  const checkStopped = () => signal()?.throwIfAborted();

  const post = (text, threadTs) => client.chat.postMessage({ channel, text, thread_ts: threadTs, unfurl_links: false });

  function recordWork(task, id, summary, at = new Date().toISOString()) {
    task.activity ||= [];
    if (!task.activity.some(entry => entry.id === id)) task.activity.push({ id, at, summary });
  }

  async function emailReport(report, threadTs) {
    if (!config.gmail?.sendReports) return;
    checkStopped();
    try {
      const { sendSelfReport } = require('./gmail');
      const result = await sendSelfReport(state, { ...report, signal: signal() });
      if (result.status === 'uncertain') {
        await post('Email delivery is uncertain. Check the connected Gmail account before resending; automatic retries are disabled to avoid duplicates.', threadTs).catch(() => {});
      } else if (result.status === 'sent') {
        await post('Report emailed to your connected Gmail account.', threadTs).catch(() => {});
      }
    } catch (error) {
      checkStopped();
      await post(`The work is saved, but its email report could not be confirmed (${error.code || error.name}). Check Gmail authorization and logs.`, threadTs).catch(() => {});
    }
  }

  async function emailTask(task, key, checks, threadTs) {
    if (!config.gmail?.sendReports) return;
    const plainChecks = checks.replace(/<([^>|]+)\|([^>]+)>/g, '$2 ($1)');
    const text = `${task.title}\nStatus: ${task.status}\n${task.summary || ''}\n\nPull requests:\n${task.prs.map((p) => prUrl(p.repo, p.number)).join('\n')}\n\nChecks for this run:\n${plainChecks}\n\nLocal test summary:\n${(read(path.join(task.folder, 'tests.txt')) || 'No local test summary provided.').slice(0, 20000)}\n\nEvidence directory: ${task.folder}`;
    await emailReport({ key, subject: `One Community task: ${task.title}`, text }, threadTs);
  }

  // Screenshots are optional delivery: neither the upload nor its Slack notice may fail a finished run.
  const mediaError = (error) => `Could not attach screenshots to GitHub: ${error.message}`;
  async function postMedia(work, threadTs) {
    // A Stop is not a media failure: let it end the run like everywhere else.
    const text = await work.catch((error) => { checkStopped(); return mediaError(error); });
    if (text) await post(text, threadTs).catch(() => {});
  }

  async function uploadToThread(files, threadTs, comment) {
    const present = files.filter((f) => fs.existsSync(f));
    if (!present.length) return;
    await client.files.uploadV2({
      channel_id: channel,
      thread_ts: threadTs,
      initial_comment: comment,
      file_uploads: present.map((f) => ({ file: f, filename: path.basename(f) })),
    });
  }

  const chooseEngine = (threadTs, text, timeoutMs, abortSignal) =>
    choices.ask(threadTs, text, [
      { label: ENGINE_LABEL.claude, value: 'claude' },
      { label: ENGINE_LABEL.codex, value: 'codex' },
    ], timeoutMs, abortSignal);

  // Runs the engine; on a usage limit or logged-out engine, offers the other one once.
  async function runWithEngine(engine, job, threadTs) {
    checkStopped();
    await post(`Started with ${ENGINE_LABEL[engine]} (${job.effort})`, threadTs);
    const run = (e) =>
      runEngine({ ...job, context, signal: signal(), engine: e, jobId: `${job.jobId}-${e}` }, {
        onProgress: (line) => post(`› ${line}`, threadTs).catch(() => {}),
      }).catch((error) => { error.engine = e; throw error; });
    let result = await run(engine);
    checkStopped();
    if (result.status === 'limit') throw new UsageLimitError(engine, result.output || '', result.logPath);
    if (result.status === 'auth') {
      const other = engine === 'claude' ? 'codex' : 'claude';
      const pick = await choices.ask(threadTs, `${ENGINE_LABEL[engine]} could not sign in. Continue with ${ENGINE_LABEL[other]}, or choose Save for recovery to fix login first?\n${recoveryAdvice({ code: 'ENGINE_AUTH' }, engine)}`, [
        { label: `Use ${ENGINE_LABEL[other]}`, value: other },
        { label: 'Save for recovery', value: 'stop' },
      ], FALLBACK_WAIT_MS, signal());
      checkStopped();
      if (pick && pick !== 'stop') {
        await post(`Continuing with ${ENGINE_LABEL[other]}`, threadTs);
        engine = other;
        result = await run(other);
        checkStopped();
        if (result.status === 'limit') throw new UsageLimitError(engine, result.output || '', result.logPath);
      }
    }
    if (result.status === 'ok') {
      state.lastEngine = engine;
      state.save();
    }
    if (['auth', 'failed'].includes(result.status)) {
      // Explain recognized failures without posting raw CLI output, which may include private task data.
      result.recovery = recoveryAdvice({ code: result.status === 'auth' ? 'ENGINE_AUTH' : '', message: result.output || '' }, engine);
    }
    return { ...result, engine };
  }

  const readResult = (folder, filename = 'result.json') => {
    try {
      const result = JSON.parse(read(path.join(folder, filename)).replace(/^\uFEFF/, ''));
      if (result.status === 'blocked') return result;
      if (result.status !== 'done' || typeof result.title !== 'string' || !result.title.trim() ||
          !Array.isArray(result.prs) || !result.prs.length || result.prs.some((p) =>
            !['FE', 'BE'].includes(p.repo) || !Number.isSafeInteger(p.number) || p.number < 1)) return null;
      if (new Set(result.prs.map(p => `${p.repo}:${p.number}`)).size !== result.prs.length) return null;
      return result;
    } catch {
      return null;
    }
  };

  const resultFailure = (result, res) => [res?.blockedReason || (result.status === 'ok'
    ? `Missing or invalid result.json, or its result does not complete this request (log: ${result.logPath})`
    : `engine finished with status "${result.status}" (log: ${result.logPath})`), result.recovery].filter(Boolean).join('\n');

  async function postTestResults(prs, folder, threadTs, { waitForCi = true } = {}) {
    const statuses = [];
    const shots = [];
    const imageDir = path.join(folder, 'Images');
    fs.mkdirSync(imageDir, { recursive: true });
    for (const p of prs) {
      checkStopped();
      await post(waitForCi
        ? `Waiting for GitHub checks on ${prLink(p.repo, p.number)}. Code changes are pushed; CI may take several minutes.`
        : `Checking current GitHub status on ${prLink(p.repo, p.number)}. Code changes are pushed; this maintenance run will not wait for CI.`, threadTs);
      try {
        const result = await prsApi.waitForChecks(p.repo, p.number, { signal: signal(), ...(!waitForCi ? { maxPolls: 1 } : {}) });
        const descriptions = {
          passed: 'checks passed (including any skipped checks)',
          failed: 'checks failed', pending: waitForCi ? 'checks still pending after the wait limit' : 'checks pending; use check prs later for the final status',
          missing: waitForCi ? 'no checks registered before the wait limit' : 'no checks registered yet; use check prs later',
        };
        statuses.push(`${prLink(p.repo, p.number)}: ${descriptions[result.status]}`);
      } catch (error) {
        checkStopped();
        statuses.push(`${prLink(p.repo, p.number)}: checks unavailable (${error.message})`);
      }
      checkStopped();
      const out = path.join(imageDir, `checks-${p.repo}-${p.number}.png`);
      fs.rmSync(out, { force: true });
      await checksScreenshot(prUrl(p.repo, p.number), out).then(() => shots.push(out)).catch((error) => {
        fs.rmSync(out, { force: true });
        statuses.push(`Checks screenshot unavailable: ${error.message}`);
      });
    }
    checkStopped();
    const testsTxt = read(path.join(folder, 'tests.txt'));
    const out = path.join(imageDir, 'tests.png');
    fs.rmSync(out, { force: true });
    if (testsTxt) {
      await testsSummaryImage(testsTxt, out).then(() => shots.push(out)).catch((error) => {
        fs.rmSync(out, { force: true });
        statuses.push(`Test screenshot unavailable: ${error.message}`);
      });
    } else {
      statuses.push('No local test summary provided.');
    }
    checkStopped();
    await post(statuses.join('\n'), threadTs);
    await uploadToThread(shots, threadTs, 'Check and local test evidence');
    return statuses.join('\n');
  }

  async function downloadImages(files, folder, prefix = 'task') {
    const saved = [];
    for (const [i, f] of (files || []).filter((x) => /^image\//.test(x.mimetype)).entries()) {
      const res = await fetch(f.url_private_download, { headers: { Authorization: `Bearer ${config.slack.botToken}` }, signal: AbortSignal.any([signal(), AbortSignal.timeout(60000)].filter(Boolean)) });
      if (!res.ok) throw new Error(`Image download failed: HTTP ${res.status}`);
      const name = `${prefix}${i ? `-${i + 1}` : ''}${path.extname(f.name) || '.png'}`;
      const file = path.join(folder, name);
      fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
      saved.push(file);
    }
    return saved;
  }

  async function instructionNotes(msg, folder) {
    const notes = [];
    for (const instruction of msg.followups || []) {
      const images = await downloadImages(instruction.files, folder, `instruction-${instruction.ts}`);
      notes.push(`Owner (${instruction.ts}): ${instruction.text}${images.map(f => `\nAttached screenshot: ${f}`).join('')}`);
    }
    return notes.length ? `Latest task instructions from the owner, in order. Apply these to the saved work; later instructions supersede earlier workflow preferences. Questions should be answered without inventing a change in scope. Hard rules still apply.\n${notes.join('\n')}` : '';
  }

  async function alertIfMerged(sinceIso, threadTs) {
    const merged = await prsApi.mergedSince(sinceIso).catch(async (error) => {
      await post(`Could not verify merged PRs after this run: ${error.message}`, threadTs);
      return [];
    });
    if (merged.length) {
      await post(`:rotating_light: These PRs show as MERGED since this run started: ${prList(merged)}. The runner never merges; check them now.`, threadTs);
    }
  }

  async function runDiscussion(record) {
    const msg = record.message;
    const threadTs = msg.thread_ts || msg.ts;
    const folder = path.join(config.evidenceRoot, `discussion-${record.id.replace(/[^a-zA-Z0-9_-]/g, '')}`);
    fs.mkdirSync(folder, { recursive: true });
    begin('investigating question', folder);
    if (record.analysis?.turnId !== msg.ts) {
      const images = await downloadImages(msg.files, folder, msg.ts.replace('.', ''));
      record.images = [...new Set([...(record.images || []), ...images])];
      const refs = [...prReferences(record.turns.filter((t) => t.role === 'user').map((t) => t.text).join('\n'), config.repos), ...(record.relatedPrs || [])]
        .filter((r, i, all) => all.findIndex((p) => p.repo === r.repo && p.number === r.number) === i).slice(-4);
      const prContexts = [];
      let ambiguous = false;
      for (const ref of refs) {
        const found = (await prsApi.findPr(ref.number)).filter((p) => !ref.repo || p.repo === ref.repo);
        checkStopped();
        if (found.length !== 1) { ambiguous = true; prContexts.push({ requested: ref, issue: 'PR missing or ambiguous; ask for an explicit FE #number / BE #number or supported GitHub PR link.' }); continue; }
        const pr = found[0];
        const contextFile = path.join(folder, `pr-${pr.repo}-${pr.number}.txt`);
        const diffFile = path.join(folder, `pr-${pr.repo}-${pr.number}.diff`);
        fs.writeFileSync(contextFile, await prsApi.prContext(pr.repo, pr.number, { signal: signal() }));
        fs.writeFileSync(diffFile, await prsApi.prDiff(pr.repo, pr.number, { signal: signal() }));
        prContexts.push({ ...pr, contextFile, diffFile });
      }
      const contextFile = path.join(folder, 'discussion-context.json');
      record.discussionFile = contextFile;
      // A thread that names a PR the runner worked on can use that task's saved work (e.g. `capture evidence`).
      record.relatedTaskId ||= state.tasks.findLast(t => t.context && t.prs?.some(p => prContexts.some(c => c.repo === p.repo && c.number === p.number)))?.id;
      const task = state.tasks.find(t => t.id === record.relatedTaskId);
      fs.writeFileSync(contextFile, JSON.stringify({ turns: record.turns, images: record.images, prs: prContexts,
        task: task ? { title: task.title, summary: task.summary, folder: task.folder, prs: task.prs, context: task.context } : null,
        repositories: config.repos.map(({ key, slug, dir }) => ({ key, slug, dir })) }, null, 2));
      fs.rmSync(path.join(folder, 'last-message.txt'), { force: true });
      await post('Investigating your question. I will post findings and wait for your reply before changing code.', threadTs);
      const result = await runWithEngine(record.engine, { readOnly: true, effort: 'medium', prompt: discussionPrompt(contextFile),
        imagePath: images[0], cwd: config.projects, folder, jobId: `discussion-${record.id}-${msg.ts}` }, threadTs);
      checkStopped();
      if (result.status !== 'ok') throw Object.assign(new Error(`Discussion engine stopped: ${result.status} (log: ${result.logPath})\n${result.recovery || ''}`), { engine: result.engine, recovery: Boolean(result.recovery) });
      const findings = parseFindings(result.finalMessage);
      if (ambiguous) findings.proposal = null;
      if (findings.proposal?.pr) {
        const pr = prContexts.find((p) => p.repo === findings.proposal.pr.repo && p.number === findings.proposal.pr.number);
        if (!pr) throw new Error('The proposed PR was not identified in this discussion. Reply with its explicit PR link.');
        findings.proposal.pr = pr;
        if (pr.state !== 'OPEN') findings.proposal.kind = 'task';
      }
      record.analysis = { turnId: msg.ts, ...findings, engine: result.engine };
      record.turns.push({ role: 'assistant', text: findings.reply + (findings.proposal ? `\nProposed change: ${findings.proposal.summary}` : '') });
      state.save();
    }
    const { reply, proposal, engine, command } = record.analysis;
    const target = proposal?.pr;
    // Evidence needs a saved task; without one the command would only be refused.
    const runnable = command && (parseCommand(command, false).type !== 'evidence' || state.tasks.some(t => t.id === record.relatedTaskId && t.context));
    const hint = runnable ? `\n\nTo do this, reply here with:\n${command}` : '';
    const next = proposal ? `\n\nProposed ${proposal.kind === 'fix' ? 'update to the existing PR' : 'new draft PR'}${target ? ` for ${target.repo} #${target.number} (${target.state})` : ''}:\n${proposal.summary}\n\nReply with questions or corrections, or send exactly \`implement\` to approve this scope. Send \`cancel\` to close the discussion.` : '\n\nReply here to continue with the same selected model, or send `cancel` to close the discussion. No implementation has been approved.';
    const text = reply + hint + next;
    for (let i = 0; i < text.length; i += 3000) {
      checkStopped();
      await client.chat.postMessage({ channel, thread_ts: threadTs, text: text.slice(i, i + 3000), mrkdwn: false, parse: 'none', unfurl_links: false, unfurl_media: false });
    }
    return { status: 'waiting_reply', proposal, engine };
  }

  // The engine is chosen before the job is queued (see runner.js), so a button nobody has
  // clicked yet never blocks other jobs.
  async function runTask(msg, engine) {
    const instructionCount = msg.followups?.length || 0;
    const threadTs = msg.thread_ts || msg.ts;
    const startedAt = new Date(msg.startedAt || Date.now());
    const existing = state.tasks.find((t) => t.id === msg.ts);
    if (existing?.startedAt && !existing.activity) recordWork(existing, 'legacy', existing.summary || existing.title, existing.startedAt);
    const folder = existing?.folder || path.join(config.evidenceRoot, `pending-${ymd(startedAt)}-${msg.ts.replace('.', '')}`);
    fs.mkdirSync(folder, { recursive: true });
    begin('new task', folder);
    // Delivery failures must not spend another model run for the same completed request.
    let res = msg.resumed && existing?.engineRequestId === msg.ts && (existing.instructionCount || 0) === instructionCount ? existing : null;
    if (!res) {
      for (const f of ['progress.txt', 'result.json', ...(msg.resumed ? [] : ['tests.txt'])]) fs.rmSync(path.join(folder, f), { force: true });
      const images = await downloadImages(msg.files, folder);
      const instructions = await instructionNotes(msg, folder);
      if (!images.length && !msg.text?.trim()) return post('I need a task description or screenshot before starting.', threadTs);

      const result = await runWithEngine(engine, {
        effort: 'medium', allowedBranch: context?.branch,
        prompt: newTaskPrompt({ context, folder, imagePath: images[0], note: [msg.text, msg.resumed ? 'This run was interrupted. Inspect existing notes, worktrees and PRs first; continue that work without creating duplicate PRs.' : '', instructions].filter(Boolean).join('\n') }),
        imagePath: images[0],
        cwd: config.projects,
        folder,
        jobId: `task-${msg.ts}`,
      }, threadTs);
      engine = result.engine;
      checkStopped();
      await alertIfMerged(startedAt.toISOString(), threadTs);
      checkStopped();

      res = readResult(folder);
      if (result.status !== 'ok' || !res || res.status !== 'done') {
        const reason = resultFailure(result, res);
        await post(`Stopped: ${reason}\nWork so far is in ${folder}`, threadTs);
        return { status: 'blocked', reason, recovery: result.recovery, engine: result.engine };
      }
    }
    const finalFolder = path.join(config.evidenceRoot, evidenceFolderName(res.prs));
    let usedFolder = folder;
    if (folder !== finalFolder && !fs.existsSync(finalFolder)) {
      fs.renameSync(folder, finalFolder);
      usedFolder = finalFolder;
    }

    const task = {
      id: msg.ts, weekLabel: weekRange(startedAt).label, title: res.title, folder: usedFolder, prs: res.prs,
      startedAt: startedAt.toISOString(), threadTs, status: 'draft', summary: res.summary, context, engineRequestId: msg.ts, instructionCount, engine,
    };
    if (existing) Object.assign(existing, task); else state.tasks.push(task);
    recordWork(existing || task, `task:${msg.ts}:${instructionCount}`, res.summary || res.title);
    state.save();
    await post(`*${res.title}*\nDraft PRs: ${prList(res.prs)}\n${res.summary || ''}`, threadTs);
    await postMedia(prMedia.attachTaskMedia(res.prs, usedFolder, { signal: signal() }), threadTs);
    const checks = await postTestResults(res.prs, usedFolder, threadTs);
    const late = isAfterWeeklyReport(startedAt, state.lastReportAt) ? '\nNote: this week\'s report was generated before this work. Run `report` again to include it.' : '';
    await post(`Evidence: ${usedFolder}${late}`, threadTs);
    await emailTask(existing || task, `task:${msg.ts}`, checks, threadTs);
  }

  // When a number exists in both repos, ask which one.
  async function pickPr(number, threadTs, { repo: targetRepo, includeClosed = false } = {}) {
    const all = (await prsApi.findPr(number)).filter((p) => !targetRepo || p.repo === targetRepo);
    const found = all.filter((p) => includeClosed || p.state === 'OPEN');
    if (!found.length) {
      // Say why when the PR exists but is merged or closed, and how to change it anyway.
      const closed = all.length === 1 ? all[0] : null;
      await post(closed ? `${closed.repo} #${number} is ${closed.state}. ${followUpHint(closed)}`
        : `I could not find ${includeClosed ? 'an accessible' : 'an open'} PR #${number} in the selected repos.`, threadTs);
      return null;
    }
    if (found.length === 1) return found[0];
    const repo = await choices.ask(threadTs, `#${number} exists in both repos. Which one?`,
      found.map((p) => ({ label: `${p.repo} #${p.number}`, value: p.repo })));
    return found.find((p) => p.repo === repo);
  }

  const findTask = (pr) => state.tasks.find((t) => t.prs.some((p) => p.repo === pr.repo && p.number === pr.number));

  async function runFix(msg, pr, notes, engine) {
    const conflictsOnly = /^(?:resolve|fix)\s+(?:merge\s+)?conflicts\s+only\b/i.test(notes || '') && !msg.followups?.length;
    const instructionCount = msg.followups?.length || 0;
    const threadTs = msg.thread_ts || msg.ts;
    const startedAt = new Date(msg.startedAt || Date.now());
    let task = findTask(pr);
    if (task?.startedAt && !task.activity) recordWork(task, 'legacy', task.summary || task.title, task.startedAt);
    const folder = task?.folder || path.join(config.evidenceRoot, evidenceFolderName([pr]));
    fs.mkdirSync(folder, { recursive: true });
    begin(`fix ${pr.repo} #${pr.number}`, folder);
    let res = msg.resumed && task?.engineRequestId === msg.ts && (task.instructionCount || 0) === instructionCount ? task : null;
    if (!res) {
      const current = (await prsApi.findPr(pr.number, { signal: signal() })).find(p => p.repo === pr.repo);
      checkStopped();
      if (!current) throw new Error(`Could not verify the current state of ${pr.repo} #${pr.number}; no fix was started.`);
      if (current.state !== 'OPEN') {
        const reason = `${pr.repo} #${pr.number} is ${current.state}; skipped without changing its branch. ${followUpHint(pr)}`;
        await post(reason, threadTs);
        return { status: 'skipped', reason };
      }
      pr = { ...pr, ...current };
      for (const f of ['progress.txt', 'result.json', ...(msg.resumed ? [] : ['tests.txt'])]) fs.rmSync(path.join(folder, f), { force: true });
      const images = await downloadImages(msg.files, folder, `fix-${msg.ts}`);
      const instructions = await instructionNotes(msg, folder);

      await post(`Reading ${conflictsOnly ? 'merge-conflict context' : 'PR context'} on ${prLink(pr.repo, pr.number)}.`, threadTs);
      const prContext = await prsApi.prContext(pr.repo, pr.number, { signal: signal(), conflictsOnly });
      const fullNotes = [notes, msg.resumed ? 'Resume existing work. Read notes.md and inspect existing worktrees and PRs before making changes; do not duplicate PRs.' : '', ...images.map((f) => `Screenshot from the owner: ${f}`), instructions].filter(Boolean).join('\n');
      const result = await runWithEngine(engine, {
        effort: 'medium', allowedBranch: pr.branch, maintenance: true,
        prompt: fixPrPrompt({ runContext: context, folder, pr, context: prContext, notes: fullNotes }),
        imagePath: images[0],
        cwd: config.projects,
        folder,
        jobId: `fix-${pr.repo}-${pr.number}-${msg.ts}`,
      }, threadTs);
      engine = result.engine;
      checkStopped();
      await alertIfMerged(startedAt.toISOString(), threadTs);
      checkStopped();

      res = readResult(folder);
      if (result.status !== 'ok' || !res || res.status !== 'done' || !res.prs.some((p) => p.repo === pr.repo && p.number === pr.number)) {
        const reason = resultFailure(result, res);
        await post(`Stopped: ${reason}`, threadTs);
        return { status: 'blocked', reason, recovery: result.recovery, engine: result.engine };
      }
    }
    if (!task) {
      task = { id: msg.ts, weekLabel: weekRange(startedAt).label, title: res.title, folder, prs: [pr],
        startedAt: startedAt.toISOString(), threadTs, context };
      state.tasks.push(task);
    }
    Object.assign(task, { status: pr.isDraft ? 'draft' : 'ready', summary: res.summary, engineRequestId: msg.ts, instructionCount, engine,
      threadIds: [...new Set([...(task.threadIds || []), task.threadTs, threadTs].filter(Boolean))] });
    recordWork(task, `fix:${msg.ts}:${instructionCount}`, res.summary || res.title);
    state.save();
    await post(`Pushed fixes to ${prLink(pr.repo, pr.number)}\n${res.summary || ''}`, threadTs);
    // Posted screenshots are remembered by content hash, saved only after the comment succeeds,
    // so retries and follow-ups never repost an unchanged image and a failed upload is retried.
    await postMedia(prMedia.commentFixShots(pr, folder, startedAt.getTime(), 'Screenshots from the latest update:', task.postedShots || [], { signal: signal() })
      .then(({ text, hashes }) => {
        if (hashes.length) { task.postedShots = [...(task.postedShots || []), ...hashes]; state.save(); }
        return text;
      }), threadTs);
    const checks = await postTestResults([pr], folder, threadTs, { waitForCi: false });
    await emailTask(task, `fix:${msg.ts}`, checks, threadTs);
    return { status: 'done', summary: res.summary, checks };
  }

  async function runEvidence(record) {
    const task = state.tasks.find(t => t.id === record.taskId);
    if (!task?.context || !task.prs?.length) throw new Error('The saved task workspace and PRs are required for evidence capture.');
    if (task.startedAt && !task.activity) recordWork(task, 'legacy', task.summary || task.title, task.startedAt);
    const msg = record.message;
    const threadTs = msg.thread_ts || msg.ts;
    const instructionCount = msg.followups?.length || 0;
    const resultName = `evidence-result-${record.id.replace(/[^a-zA-Z0-9_-]/g, '')}.json`;
    begin('capturing evidence', task.folder);
    if (task.evidenceRequestId !== record.id || task.evidenceInstructionCount !== instructionCount) {
      fs.rmSync(path.join(task.folder, resultName), { force: true });
      fs.rmSync(path.join(task.folder, 'progress.txt'), { force: true });
      const instructions = await instructionNotes(msg, task.folder);
      const result = await runWithEngine(record.engine, {
        effort: 'medium', prompt: evidencePrompt({ task, notes: [msg.text, instructions].filter(Boolean).join('\n'), resultFile: path.join(task.folder, resultName) }),
        cwd: config.projects, folder: task.folder, jobId: `evidence-${record.id}`,
      }, threadTs);
      checkStopped();
      const res = readResult(task.folder, resultName);
      const samePrs = res?.prs?.length === task.prs.length && res.prs.every(p => task.prs.some(saved => saved.repo === p.repo && saved.number === p.number));
      if (result.status !== 'ok' || res?.status !== 'done' || !samePrs) {
        const reason = [res?.blockedReason || `Evidence capture did not produce a valid ${resultName} for the saved PRs (engine: ${result.status}; log: ${result.logPath})`, result.recovery].filter(Boolean).join('\n');
        await post(`Evidence capture stopped: ${reason}\nExisting PRs and saved work are kept: ${prList(task.prs)}`, threadTs);
        return { status: 'blocked', reason, recovery: result.recovery, engine: result.engine };
      }
      Object.assign(task, { evidenceRequestId: record.id, evidenceInstructionCount: instructionCount, evidenceSummary: res.summary, engine: result.engine });
      recordWork(task, `evidence:${record.id}:${instructionCount}`, res.summary || 'Captured evidence for the existing change.');
      state.save();
    }
    checkStopped();
    await post(`Evidence saved for ${prList(task.prs)}\n${task.evidenceSummary || ''}\nFiles: ${task.folder}`, threadTs);
    await postMedia(prMedia.attachTaskMedia(task.prs, task.folder, { signal: signal() }), threadTs);
  }

  async function runReady(msg) {
    await post('Marking PRs ready is disabled by AGENTS.md. You mark PRs ready on GitHub yourself.', msg.thread_ts || msg.ts);
  }

  // Read-only and quick, so it runs immediately instead of waiting in the queue.
  async function runCheck(threadTs) {
    // GitHub takes about a minute for a full list; answer first so a silent wait never looks broken.
    await post('Checking your open PRs on GitHub. The summary follows in this thread in about a minute.', threadTs);
    const summary = await runCheckPrs();
    await post(summary, threadTs);
    await ping(config.healthchecks.check);
  }

  async function runResolveAll(record) {
    begin('checking authored PRs for fixes');
    if (!record.fixPlan) {
      const prs = await prsApi.listMyOpenPrs({ authorOnly: true, signal: signal() });
      checkStopped();
      record.fixPlan = prs.filter(needsFix);
      state.save();
    }
    return record.fixPlan;
  }

  async function runReport({ threadTs, auto = false, engine: preferredEngine, resumed = false, request } = {}) {
    const now = new Date();
    const week = weekRange(now);
    const tasks = weekTasks(state.tasks, now);
    begin('weekly report');
    const top = threadTs || (await post(`*Weekly report* for ${week.label}`)).ts;
    if (!tasks.length) {
      await post('No tasks this week, so there is no report.', top);
      await ping(config.healthchecks.report);
      return;
    }
    const folder = path.join(config.evidenceRoot, 'reports', week.label);
    fs.mkdirSync(folder, { recursive: true });
    active.folder = folder;
    const outFile = path.join(folder, 'report.txt');
    let text = resumed && request?.generatedReport?.weekLabel === week.label ? request.generatedReport.text : '';
    if (!text) {
      fs.rmSync(outFile, { force: true });
      const fallback = state.lastEngine || 'claude';
      const engine = preferredEngine || await chooseEngine(top, `Weekly report for ${tasks.length} task(s). Which engine? If nobody picks within 30 minutes I will use ${ENGINE_LABEL[fallback]}.`,
        REPORT_ENGINE_WAIT_MS, signal()).then((e) => e || fallback);
      checkStopped();
      const input = tasks.map((t) => ({ title: t.title, notes: t.activity
        ? workThisWeek(t, now).map(entry => `${entry.at}: ${entry.summary}`).join('\n')
        : read(path.join(t.folder, 'notes.md')) || t.summary || '' }));
      const result = await runWithEngine(engine, {
        effort: 'medium', prompt: reportPrompt({ weekLabel: week.label, tasks: input, outFile }), cwd: folder, folder, jobId: `report-${ymd(now)}`,
      }, top);
      checkStopped();
      text = result.status === 'ok' ? read(outFile).trim() : '';
      if (!text) {
        const reason = `The report was not written (log: ${result.logPath || 'see runner logs'}).\n${result.recovery || ''}`;
        await post(reason, top);
        return { status: 'blocked', reason, recovery: result.recovery, engine: result.engine };
      }
      if (request) {
        request.generatedReport = { weekLabel: week.label, text };
        state.save();
      }
    } else fs.writeFileSync(outFile, text);
    checkStopped();
    await post(text, top);
    state.lastReportAt = new Date().toISOString();
    state.save();
    await ping(config.healthchecks.report);
    await emailReport({ key: `report:${week.label}:${createHash('sha256').update(text).digest('hex')}`,
      subject: `One Community weekly report: ${week.label}`, text: `${text}\n\nLocal copy: ${outFile}` }, top);
  }

  async function ping(url) {
    if (url) await fetch(url, { signal: AbortSignal.timeout(10000) }).catch(() => {});
  }

  function status() {
    const t = state.lastReportAt ? new Date(state.lastReportAt).toLocaleString() : 'never';
    return `Running: ${active ? active.name : 'nothing'}${active?.folder ? ` | ${read(path.join(active.folder, 'progress.txt')).trim().split(/\r?\n/).at(-1) || 'Starting'}` : ''} · last weekly report: ${t} · last engine: ${state.lastEngine || 'none yet'}`;
  }

  function stop() {
    if (!active || signal().aborted) return false;
    active.controller.abort();
    return true;
  }

  const progressSoFar = () => (active?.folder ? read(path.join(active.folder, 'progress.txt')).trim() : '');
  const done = () => { active = null; };

  return { runTask, runFix, runDiscussion, runEvidence, runReady, runCheck, runResolveAll, runReport, chooseEngine, pickPr, status, stop, checkStopped, progressSoFar, done, post };
}

module.exports = { createJobs, ENGINE_LABEL };
