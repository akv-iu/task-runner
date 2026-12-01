// Turns a job into a Claude or Codex CLI run, streams progress, and classifies how it ended.
const fs = require('node:fs');
const path = require('node:path');
const { spawn, execFile } = require('node:child_process');
const { config } = require('./config');
const { findReal } = require('./guard');
const { StringDecoder } = require('node:string_decoder');
const { redact, logEvent, timestamp } = require('./log');

const SETTINGS = path.join(config.root, 'config', 'claude-settings.json');
const INSTRUCTIONS = path.join(config.root, 'AGENTS.md');

function buildEngineCommand({ engine, effort, prompt, imagePath, cwd, lastMessageFile, readOnly = false }) {
  if (engine === 'claude') {
    return {
      cmd: 'claude',
      args: [
        '-p',
        '--model', config.models.claude,
        '--effort', effort,
        '--permission-mode', readOnly ? 'plan' : 'auto',
        ...(readOnly ? ['--safe-mode', '--tools', 'Read,Glob,Grep', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}', '--disable-slash-commands'] : []),
        '--settings', SETTINGS,
        '--append-system-prompt-file', INSTRUCTIONS,
        '--add-dir', config.projects,
        '--output-format', 'text',
      ],
      input: prompt || '',
    };
  }
  if (engine === 'codex') {
    const args = [
      'exec',
      '-m', config.models.codex,
      '-c', `model_reasoning_effort=${effort}`,
      '-c', 'sandbox_workspace_write.network_access=true',
      ...(readOnly ? ['--ignore-user-config', '--sandbox', 'read-only', '-c', 'approval_policy="never"', '-c', 'windows.sandbox="elevated"'] : ['--approve-for-me']),
      '--skip-git-repo-check',
      '-C', cwd,
      '-o', lastMessageFile,
    ];
    if (imagePath) args.push('-i', imagePath);
    // End the variadic image option before the positional prompt.
    args.push('--', '-');
    return { cmd: 'codex', args, input: `Read and follow ${INSTRUCTIONS} before anything else.\n\n${prompt || ''}` };
  }
  throw new Error(`unknown engine ${engine}`);
}

const LIMIT = /you(?:'ve| have)? (?:hit|reached) (?:your |the )?(?:usage |rate )?limit|(?:usage[_ ]limit|rate[_ ]limit)[_ ](?:reached|exceeded|error)|quota[_ ]exceeded|hit your limit/i;
const AUTH = /\/login|not logged in|invalid api key|unauthori[sz]ed|authentication|codex login/i;

function classifyExit(code, output) {
  if (LIMIT.test(output)) return 'limit';
  if (code !== 0 && AUTH.test(output)) return 'auth';
  return code === 0 ? 'ok' : 'failed';
}

// Codex is an npm shim; launch its JS entry without a shell to preserve arguments.
function resolveExecutable(name) {
  if (name === 'codex') {
    const shim = findReal('codex', config.binDir);
    const js = path.join(path.dirname(shim), 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
    if (fs.existsSync(js)) return { file: process.execPath, pre: [js] };
    return { file: shim, pre: [] };
  }
  return { file: findReal(name, config.binDir), pre: [] };
}

function buildEngineEnvironment(env, allowedBranch, context) {
  const clean = Object.fromEntries(Object.entries(env).filter(([key]) =>
    !/^(SLACK_|HC_|GMAIL_|ALLOWED_SLACK_USER_ID$|TASK_RUNNER_|PATH$)/i.test(key)));
  clean.PATH = `${config.binDir}${path.delimiter}${env.PATH || env.Path || ''}`;
  clean.TASK_RUNNER_REPO_DIRS = JSON.stringify((config.repos || []).map(repo => repo.dir));
  if (allowedBranch) clean.TASK_RUNNER_PR_BRANCH = allowedBranch;
  if (context) Object.assign(clean, {
    TASK_RUNNER_JOB_ID: context.id, TASK_RUNNER_WORKTREE_ROOT: context.worktreeRoot,
    TASK_RUNNER_FRONTEND_PORT: String(context.frontendPort), TASK_RUNNER_BACKEND_PORT: String(context.backendPort),
    REACT_APP_API_URL: `http://localhost:${context.frontendPort}/api`,
    REACT_APP_APIENDPOINT: `http://localhost:${context.frontendPort}/api`,
  });
  return clean;
}

// Keep cancellation on the process tree: Codex's npm launcher has a child executable.
function terminate(child, onError) {
  if (!child?.pid || child.exitCode !== null || child.signalCode) return;
  if (process.platform === 'win32') {
    execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, (err) => {
      if (err && child.exitCode === null) onError(`Could not stop process ${child.pid}: ${err.message}`);
    });
  } else child.kill('SIGTERM');
}

async function runEngine(job, { onProgress = () => {}, onSpawn = () => {} } = {}) {
  const { engine, effort, prompt, imagePath, cwd, folder, jobId, signal, allowedBranch, context, readOnly } = job;
  signal?.throwIfAborted();
  fs.mkdirSync(config.logsDir, { recursive: true });
  const lastMessageFile = path.join(folder, 'last-message.txt');
  const { cmd, args, input } = buildEngineCommand({ engine, effort, prompt, imagePath, cwd, lastMessageFile, readOnly });
  const { file, pre } = resolveExecutable(cmd);
  const logPath = path.join(config.logsDir, `${jobId}-${Date.now()}.log`);
  const env = buildEngineEnvironment(process.env, allowedBranch, context);

  return new Promise((resolve, reject) => {
    let child, poll, timeout, settled = false, output = '', stdout = '', fatal;
    const log = fs.createWriteStream(logPath, { flags: 'a' });
    const decoders = { stdout: new StringDecoder('utf8'), stderr: new StringDecoder('utf8') };
    const buffers = { stdout: '', stderr: '' };
    const writeLine = (source, line) => log.write(`[${timestamp()}] [${source}] ${redact(line)}\n`);
    const keep = (source, data) => {
      const text = decoders[source].write(data);
      output = (output + text).slice(-20000);
      if (source === 'stdout') stdout = (stdout + text).slice(readOnly ? -128000 : -20000);
      buffers[source] += text;
      const lines = buffers[source].split(/\r?\n/);
      buffers[source] = lines.pop();
      lines.forEach((line) => writeLine(source, line));
    };
    logEvent('engine_start', { jobId, engine, logPath });
    writeLine('runner', `Starting ${engine}; job ${jobId}`);
    const stop = () => terminate(child, onProgress);
    const finish = (code, error) => {
      if (settled) return;
      settled = true;
      clearInterval(poll);
      clearTimeout(timeout);
      signal?.removeEventListener('abort', stop);
      for (const source of ['stdout', 'stderr']) {
        const tail = buffers[source] + decoders[source].end();
        if (tail) writeLine(source, tail);
      }
      writeLine('runner', `Finished: exit=${code ?? 'none'}; ${error?.message || fatal?.message || (signal?.aborted ? 'cancelled' : classifyExit(code ?? 1, output))}`);
      log.end();
      logEvent('engine_finish', { jobId, engine, code, cancelled: !!signal?.aborted, error: error?.message || fatal?.message });
      if (error || fatal) reject(error || fatal);
      else {
        let finalMessage = stdout.trim();
        if (readOnly && engine === 'codex' && fs.existsSync(lastMessageFile)) {
          try { finalMessage = fs.readFileSync(lastMessageFile, 'utf8'); } catch (error) { reject(error); return; }
        }
        resolve({ status: signal?.aborted ? 'cancelled' : classifyExit(code ?? 1, output), output, logPath, finalMessage });
      }
    };
    log.on('error', (error) => {
      fatal = error;
      if (child?.pid) stop(); else finish(1, error);
    });
    try {
      child = spawn(file, [...pre, ...args], { cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (error) { finish(1, error); return; }
    child.once('error', (error) => finish(1, error));
    child.once('close', (code) => finish(code));
    child.stdout.on('data', (data) => keep('stdout', data));
    child.stderr.on('data', (data) => keep('stderr', data));
    // PR discussions can exceed Windows' command-line limit; stdin preserves the whole prompt.
    child.stdin.on('error', (error) => {
      // An early CLI exit can close stdin; its exit status/output explains the actual failure.
      if (error.code !== 'EPIPE' && error.code !== 'ERR_STREAM_DESTROYED') { fatal = error; stop(); }
    });
    child.stdin.end(input);
    signal?.addEventListener('abort', stop, { once: true });
    onSpawn(child);
    if (signal?.aborted) stop();
    if (settled) return;
    const progressFile = path.join(folder, 'progress.txt');
    const startedAt = Date.now();
    let seen = 0, lastUpdateAt = startedAt, lastMilestone = '';
    poll = setInterval(() => {
      try {
        const lines = fs.existsSync(progressFile) ? fs.readFileSync(progressFile, 'utf8').split(/\r?\n/).filter(Boolean) : [];
        for (const line of lines.slice(seen)) {
          lastMilestone = line;
          lastUpdateAt = Date.now();
          onProgress(line);
        }
        seen = lines.length;
        if (!signal?.aborted && Date.now() - lastUpdateAt >= 120000) {
          onProgress(`Engine process still running (${Math.floor((Date.now() - startedAt) / 60000)} min elapsed). No new milestone reported.${lastMilestone ? ` Last update: ${lastMilestone}` : ''}`);
          lastUpdateAt = Date.now();
        }
      } catch (error) { fatal = error; stop(); }
    }, 3000);
    timeout = setTimeout(() => {
      fatal = new Error('Engine exceeded the two-hour run limit');
      stop();
    }, 2 * 60 * 60 * 1000);
  });
}

module.exports = { buildEngineCommand, buildEngineEnvironment, classifyExit, runEngine };
