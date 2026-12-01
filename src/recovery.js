// Give recovery steps only for failures we recognize; never guess a fix for an unknown error.
function recoveryAdvice(error, engine) {
  const message = String(error.message || '');
  const code = error.code || '';
  const other = engine === 'claude' ? 'codex' : engine === 'codex' ? 'claude' : null;
  const switchEngine = other ? ` If ${other} is installed and signed in, reply \`resume ${other}\` to use it instead.` : '';
  const login = engine === 'claude' ? 'open `claude` on the runner computer and run `/login`' : engine === 'codex' ? 'run `codex login` on the runner computer' : 'sign in to the selected engine on the runner computer';
  let why, next;
  if (/BLOCKED by task-runner/i.test(message)) {
    why = 'A runner safety rule rejected the operation.';
    next = 'Do not bypass the guard. Reply here with an instruction that follows the allowed task scope.';
  } else if (code === 'ENAMETOOLONG' || /ENAMETOOLONG/.test(message)) {
    why = 'The operating system rejected a launch command or path that was too long.';
    next = 'Update the runner to the stdin-prompt fix, then restart it when idle and reply `resume`. Repeating `resume` on the old version will fail again. If that fix is already installed, check the saved log for an overlong path before retrying.';
  } else if (/gh auth login|GitHub.*(?:authentication|unauthorized|401)/i.test(message)) {
    why = 'GitHub authentication is missing or expired.';
    next = 'Run `gh auth login` on the runner computer as the Windows user running TaskRunner, then reply `resume` here.';
  } else if (code === 'ENGINE_AUTH' || /not logged in|invalid api key|authentication failed|\/login/i.test(message)) {
    why = 'The engine could not authenticate.';
    next = `${login}, then reply \`resume\` in this thread.${switchEngine}`;
  } else if (/not found on PATH/i.test(message) || ((code === 'ENOENT' || /ENOENT/.test(message)) && /spawn/.test(error.syscall || message))) {
    why = 'The runner could not find the CLI executable or its working folder.';
    next = 'Check that the saved workspace exists. If the CLI is missing, install it or fix PATH for the Windows user running TaskRunner. Restart the runner when idle, then reply `resume`.' + switchEngine;
  } else if (code === 'ENOSPC' || /ENOSPC|no space left on device/i.test(message)) {
    why = 'The runner ran out of disk space.';
    next = 'Free space on the affected drive without deleting this task\'s saved work, then reply `resume`.';
  } else if (['EACCES', 'EPERM'].includes(code) || /EACCES|EPERM/.test(message)) {
    why = 'Windows denied access to a file, folder or executable.';
    next = 'Check the path in the error, close anything locking it and correct access for the Windows user running TaskRunner. Then reply `resume`.';
  } else if (code === 'ENOENT' || /ENOENT/.test(message)) {
    why = 'A required file or folder is missing.';
    next = 'Check the path in the error and restore the missing file or repository, then reply `resume`.';
  } else if (['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN'].includes(code) || /fetch failed|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN/i.test(message)) {
    why = 'A network connection or service request failed.';
    next = 'Check the runner computer\'s connection and service availability, then reply `resume` once it is working. If it repeats, check the saved log before retrying again.';
  } else if (/unknown (?:option|argument)|unrecognized (?:option|argument)|unexpected argument/i.test(message)) {
    why = 'The installed CLI rejected a runner option.';
    next = 'Check the installed CLI version against the runner README and update to a compatible version. Restart the runner when idle, then reply `resume`.' + switchEngine;
  } else if (/model[^\n]*(?:not found|does not exist|not available|not supported)|(?:no|not have) access to[^\n]*model/i.test(message)) {
    why = 'The selected model is unavailable to this account.';
    next = 'Set a model your account supports in the runner configuration and restart when idle, then reply `resume`.' + switchEngine;
  } else if (/retry limit|one[- ]fix limit/i.test(message)) {
    // Resume restarts with the same retry budget and no new information, so it tends to stop again.
    why = 'The engine stopped at its retry limit: its fixes for a failing step did not work.';
    next = 'A plain `resume` gets the same limit and no new information, so it will likely stop the same way. Read the last error in the saved notes and reply here with a corrected instruction (for example, how to fix the failing check); the task resumes on it.';
  } else {
    why = 'The cause could not be identified automatically.';
    next = 'Review the error and saved log/notes before retrying. Reply here with missing information or a corrected instruction; use `resume` after the cause is addressed.';
  }
  return `Why: ${why}\nNext: ${next}`;
}

module.exports = { recoveryAdvice };
