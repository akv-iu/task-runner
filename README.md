# Task Runner

Send a screenshot of a task to a private Slack channel. Claude Code or Codex investigates it, fixes it, tests it, records screenshots and a video, and opens a **draft** pull request under your name. It also fixes review comments and merge conflicts on your open PRs, checks your PRs every Thursday, and writes a weekly report on Fridays. It never merges anything.

It was built for volunteer work on [One Community](https://www.onecommunityglobal.org/)'s HighestGoodNetworkApp (frontend) and HGNRest (backend) repositories. Contributors to those repositories can run it with their own name and accounts. For other projects, see [Using it on another project](#using-it-on-another-project).

Day to day, you only need the guide the runner pins in your Slack channel. The same guide is below: [Which command do I use?](#which-command-do-i-use)

## Before you decide to run it

- **Windows only.** The push guards, the scheduler and the login script use Windows features. Mac and Linux are not supported yet.
- **It runs AI agents unattended on your computer.** Task runs use Claude Code's auto permission mode or Codex's automatic approvals, inside a separate copy (git worktree) of each repository per task. Guards block merging, approving, force pushes and pushes to `development` or `main`, but they are not a security boundary. Run it on a computer and account you are comfortable giving an agent.
- **It acts as you.** Commits and draft PRs go out under your GitHub account and your first name. You still review each draft, reply to reviewers and mark PRs ready yourself.
- **It uses your AI plan.** A typical task is one 20 to 30 minute Claude Code or Codex session.
- **Your own Claude Code or Codex setup applies.** Task runs load your personal skills, plugins and settings. The runner does not need any of them: everything it relies on is in `AGENTS.md`.

## Quick start

1. Install Node.js 24 or newer, Git, GitHub CLI, Google Chrome, and Claude Code or Codex (or both). Sign in to each: `gh auth login`, then `gh auth setup-git`, then open `claude` or run `codex login`.
2. Set the name and email your commits will carry, since the runner commits as you: `git config --global user.name "Your Name"` and `git config --global user.email you@example.com`.
3. Clone this runner and the two One Community repositories, then install the runner. The examples use `D:\Projects`; use any folder on a drive you have. Keep the two repositories in a `One-Community` folder next to the runner, or set `PROJECTS_DIR` in `.env` later.

   ```powershell
   git clone https://github.com/akv-iu/task-runner.git D:\Projects\task-runner
   git clone https://github.com/OneCommunityGlobal/HighestGoodNetworkApp.git D:\Projects\One-Community\HighestGoodNetworkApp
   git clone https://github.com/OneCommunityGlobal/HGNRest.git D:\Projects\One-Community\HGNRest
   cd D:\Projects\task-runner
   npm ci
   npx playwright-core install ffmpeg
   ```

   The last command installs the video encoder that evidence recordings need; screenshots work without it.
4. Check that you can push to both repositories. Each command should print `WRITE`, `MAINTAIN` or `ADMIN`:

   ```powershell
   gh repo view OneCommunityGlobal/HighestGoodNetworkApp --json viewerPermission --jq .viewerPermission
   gh repo view OneCommunityGlobal/HGNRest --json viewerPermission --jq .viewerPermission
   ```

5. Create a Slack app from `slack-manifest.yml`, install it, and invite it to a private channel ([step 4](#4-create-your-slack-app)).
6. Run `copy .env.example .env`, then fill in the four Slack values. Add your name as `OWNER_NAME` if your GitHub profile has no name. Everything else is optional.
7. Run `npm test`, then `npm start`. The runner pins its command guide in your channel.
8. Send `status` in the channel. When it replies, send a task screenshot.
9. To keep it running in the background, run `powershell -ExecutionPolicy Bypass -File scripts\install-tasks.ps1` ([step 8](#8-run-automatically-with-windows-task-scheduler)).

The numbered sections below explain each step in detail.

## What you need

- Windows with PowerShell and a user account that stays logged in.
- Node.js **24 or newer**, npm, Git, GitHub CLI (`gh`), and Google Chrome.
- Claude Code or Codex CLI (or both), installed and signed in under the same Windows account that runs the scheduler, with a plan that includes the models in your `.env`.
- GitHub access to the target repositories, with permission to push branches and open draft PRs. The runner pushes to each clone's `origin`; fork-only access needs changes.
- Permission to install a Slack app in a workspace. Healthchecks.io and Gmail are optional.

Keep your credentials, local state and task evidence private. Share the Git repository, not your working folder with its tokens and logs.

## 1. Download and install

This is an independent Git repository. The frontend and backend stay in their own repositories; this project contains the runner, its instructions, evidence helpers, and tests.

To install from GitHub in PowerShell:

```powershell
New-Item -ItemType Directory -Force D:\Projects | Out-Null
Set-Location D:\Projects
git clone https://github.com/akv-iu/task-runner.git
Set-Location task-runner
npm ci
npx playwright-core install ffmpeg
```

If you already have this repository, use that folder instead of cloning it again. The commands below assume `D:\Projects\task-runner`. Run all runner commands from that folder.

`.env` files, `.secrets/`, logs, runtime state, and `node_modules/` are excluded from Git. If you move the runner, rerun `scripts\install-tasks.ps1` from the new folder. The runner tells each task where the repositories and the evidence kit are, so no paths need editing.

## 2. Check your tools and accounts

```powershell
node --version
npm --version
git --version
gh --version
gh auth status
gh api user --jq .login
claude --version
claude --help
codex --version
codex login status
codex exec --help
```

If GitHub is not connected, run `gh auth login`, then `gh auth setup-git`. Open each engine interactively to finish its login if needed. Check that `git config user.name` and `git config user.email` identify you; configure them before allowing the runner to commit.

The runner invokes the flags in `src/engine.js`. Your Codex CLI must support `exec --approve-for-me` and the read-only discussion flags, including `--ignore-user-config`. Claude must support the permission/settings flags there, including `--permission-mode`, `--safe-mode`, and `--strict-mcp-config`. If a flag is missing, install a compatible CLI version before starting tasks. Do not replace the sandbox settings with an unrestricted mode to get past a version mismatch.

## 3. Prepare the repositories and your identity

Clone the target repositories if you do not already have them. Put them in one folder; by default the runner looks for `One-Community` next to its own folder. Set `PROJECTS_DIR` in `.env` to use another folder.

```powershell
New-Item -ItemType Directory -Force D:\Projects\One-Community | Out-Null
git clone https://github.com/OneCommunityGlobal/HighestGoodNetworkApp.git D:\Projects\One-Community\HighestGoodNetworkApp
git clone https://github.com/OneCommunityGlobal/HGNRest.git D:\Projects\One-Community\HGNRest
```

Skip each clone command if that repository already exists. Check access without changing its working files:

```powershell
git -C D:\Projects\One-Community\HighestGoodNetworkApp remote -v
git -C D:\Projects\One-Community\HGNRest remote -v
gh repo view OneCommunityGlobal/HighestGoodNetworkApp
gh repo view OneCommunityGlobal/HGNRest
```

Your identity comes from settings, not source files:

| Setting | Used for | Default |
|---|---|---|
| `OWNER_NAME` | Your first name starts every branch (`Alex_task_...`) and PR title (`Alex Fix ...`) | The name on your GitHub profile |
| `OWNER_PRONOUNS` | The weekly report, written in the third person | `they/them` |
| `GITHUB_LOGIN` | Finding your PRs | The account `gh` is signed in to |
| `CLAUDE_MODEL`, `CODEX_MODEL` | The models each engine runs | `claude-opus-5-5`, `gpt-6.1-sol` |

If your name has no Latin letters, set `OWNER_NAME` to the spelling you use in branch names. You can also change the app's name in `slack-manifest.yml` before creating it.

## 4. Create your Slack app

1. Create a private channel, for example `#tasks`.
2. Open [Slack apps](https://api.slack.com/apps), choose **Create New App**, then **From an app manifest**, and select your workspace.
3. Paste the contents of `slack-manifest.yml` and create the app. The manifest enables Socket Mode and the required events/scopes; no public webhook server is needed.
4. In **Basic Information**, create an app-level token with `connections:write`. Save the `xapp-...` token privately.
5. Install the app to your workspace and save its Bot User OAuth Token (`xoxb-...`). Obtain workspace-admin approval if your workspace requires it.
6. Invite the bot to the private channel with `/invite @Task Runner` (use your app name if changed).
7. Copy your Slack member ID from your profile and the channel ID from the channel details. Only that member in that channel can trigger runner commands.
8. On startup the runner pins a command menu in the channel and edits that same message whenever the menu changes. If your app was created before `pins:write` was added to the manifest, add that scope under **OAuth & Permissions** (or paste the updated manifest), choose **Reinstall to Workspace**, and restart the runner.

## 5. Optional: create health checks

Skip this step if you do not want an alert when a scheduled job does not run. In [Healthchecks.io](https://healthchecks.io/), create these two checks. Set their timezone to match Windows, since the scheduled tasks use your computer's local time.

| Check | Cron | Grace period |
|---|---|---|
| Thursday PR check | `0 15 * * 4` | 30 minutes |
| Friday weekly report | `0 20 * * 5` | 3 hours |

Put each check's ping URL in `.env` as `HC_CHECK_URL` and `HC_REPORT_URL`. Connect Healthchecks.io's Slack integration if you want missed-run alerts in your channel.

## 6. Create your private configuration

From the runner folder, copy the example and open it:

```powershell
copy .env.example .env
notepad .env
```

Fill in the four Slack values. The file explains every other setting; all of them are optional. Save it as `.env`, not `.env.txt`.

Do not use the original author's tokens. `.env` and `.secrets/` are ignored by Git. Restart the runner while idle after changing configuration.

## 7. Test the setup before scheduling it

```powershell
npm test
npm start
```

Keep this terminal open. In another PowerShell window, check the local endpoint:

```powershell
Invoke-RestMethod http://127.0.0.1:47800/health
```

It should show `ready : True` and the runner's process ID. In the configured Slack channel:

1. Send `status` and confirm the bot replies.
2. Send `check prs` and confirm it can read the configured repositories. This checks PR status without starting a coding engine.
3. Send a plain-text question such as `ask Where are the frontend and backend repositories configured?`, select an engine, and confirm a discussion reply arrives. Do not send `implement` for this setup check.
4. When you are ready for a real write test, submit one small, concrete task and select an engine. Verify its branch, draft PR, checks, and local evidence folder. This step can commit, push, open a draft PR, and consume model allowance.

Unit tests mock external services. Passing them and receiving `status` do not establish that model access, pushes, or browser evidence work; the first real task checks those integrations.

## 8. Run automatically with Windows Task Scheduler

Stop the foreground `npm start` with **Ctrl+C** first. Run the following from the runner folder in **Windows PowerShell** (`powershell.exe`):

```powershell
powershell -ExecutionPolicy Bypass -File scripts\install-tasks.ps1
Start-ScheduledTask -TaskName TaskRunner
Get-ScheduledTask -TaskName 'TaskRunner*' | Select-Object TaskName, State
```

The installer registers or replaces three tasks for your current Windows user:

| Task | When it runs |
|---|---|
| `TaskRunner` | At login; stays running and restarts after failure |
| `TaskRunner-ThursdayCheck` | Thursday at 3:00 PM local time |
| `TaskRunner-FridayReport` | Friday at 8:00 PM local time |

Send `status` again after starting the scheduled task. Review `logs/runner.log` if it does not reply. Change the two weekly triggers in Task Scheduler if you need different times, and update the Healthchecks.io schedules to match. Rerunning the installer restores the times in the script.

Keep Windows logged in and the machine connected to the internet. Locking the screen is fine; signing out is not. Configure sleep while plugged in to suit the hours you need the runner online. Run only one copy of the runner at a time. Before a restart, use Slack `status` and wait for active work to finish, or use `stop` and wait for cancellation to complete. Scheduled actions run Node directly, with console logging preloaded in the same process, so stopping the action stops the runner. Rerun `scripts/install-tasks.ps1` to replace older PowerShell pipeline actions; an already orphaned old runner must be stopped before starting the replacement.

`GET /health` returns JSON with `ready`, `pid` and `root`, and HTTP 503 until Slack startup and recovery finish. Verify the process ID changes after a reload; an older process answering the port does not prove the new code started.

## Setup troubleshooting

| Symptom | What to check |
|---|---|
| `Set these ... .env first` | The four Slack values from step 6 are saved in the runner's `.env`, without the `.txt` extension. |
| `Set GITHUB_LOGIN and OWNER_NAME in .env` | `gh` is not signed in. Run `gh auth login`, or set both values in `.env`. |
| Bot connects but ignores messages | Correct member/channel IDs, bot invited to the private channel, app installed with manifest scopes/events, and Socket Mode enabled. |
| CLI not found or unsupported flag/model | Tool is on the scheduled user's PATH, CLI version supports `src/engine.js`, account is logged in, and `CLAUDE_MODEL` / `CODEX_MODEL` in `.env` name models your plan includes. Restart after installing tools. |
| `EADDRINUSE` on port 47800 | Another runner or program is already listening. Stop your duplicate runner; do not start a second copy. |
| Google client JSON missing or login script not found | Run from `D:\Projects\task-runner`; put the Desktop client JSON at `.secrets\google-client.json`. |
| Gmail access expires | Reauthorize with `node scripts/google-login.js --gmail` and check the project's API/consent configuration. |
| Chrome cannot launch | Install Chrome or set `CHROME_PATH` to its actual executable. `playwright-core` does not install a browser for you. |
| Screenshots work but video recording fails | Run `npx playwright-core install ffmpeg` in the runner folder. |
| `running scripts is disabled on this system` | The runner already starts its own scripts with `-ExecutionPolicy Bypass`. For scripts you run by hand, use `powershell -ExecutionPolicy Bypass -File <script>`. |
| Scheduler works only while logged in | Expected: tasks use interactive login so account credentials remain accessible. Check the task's Last Run Result and `logs/`. |
| `BLOCKED by task-runner` | Read the reason. Fix the command or branch to follow the rules; do not bypass the guards. |

## Which command do I use?

Find your situation below and send the message in the Task Runner channel. Commands that change code ask you to pick Claude or Codex first and post progress in a Slack thread. New work opens as draft PRs; a fix pushes to the PR you name and leaves its draft or ready state as it is. The same guide is pinned in the Slack channel, so most people never need this page.

### Starting work

| Situation | Send | Changes code? |
|---|---|---|
| You have a new task (a screenshot from the task list) | The screenshot, with an optional note in the same message | Yes. It opens draft PRs |
| You have a question or owner feedback, or you are not sure a change is needed | `ask For FE #123, <your question>`, or any plain message | No. It answers and may propose a change; reply `implement` in its thread to approve it |

### An existing PR needs work

| What the PR has | Send | What happens |
|---|---|---|
| Merge conflicts only | `resolve conflicts pr 123` | Merges development into the PR and resolves only the conflicts. It does not read review comments |
| Requested changes or review comments, no conflicts | `fix pr 123 <what the reviewer asked>` | Makes exactly that change. This is the most predictable option |
| Same, but you want it to read the review itself | `fix pr 123` | Fixes every review comment that is not yet addressed, starting with feedback newer than your last push |
| Some review comments, but not all | `fix pr 123 only the rename comment; leave the chart as it is` | Makes only the part you name |
| Conflicts and review comments | `fix pr 123` | Handles both |
| Failing CI checks or quality gate | `fix pr 123 fix the failing quality gate` (name the check if you know it) | Fixes them in this PR, even when the cause is outside its diff. Plain `fix pr 123` fixes only failures this PR causes and reports the rest |
| The reviewer asked a question, not for a change | `ask For FE #123, the reviewer asks <question>. What should I answer?` | No code changes. You get findings and a draft reply |
| Several PRs need attention | `check prs` to see them, then `resolve all prs` | Starts one fix per PR that has conflicts, review comments or failing CI, each in its own thread |

If the same PR number exists in both repositories, it asks which one you mean. After a fix, the thread summary lists which review comments were handled and which were not, with the reason, so you can answer the reviewer.

### While a task runs, or after it finishes

Send these as a reply in that task's thread.

| Situation | Send |
|---|---|
| Change direction or add an instruction | Any reply, for example `Create the PR now. I will capture evidence myself.` |
| Approve a discussion's proposed change | `implement` |
| Get screenshots and video of a finished task | `capture evidence` |
| Continue a paused task (usage limit or interruption) | `resume`, or `resume claude` / `resume codex` to switch engine |
| Stop the task | `stop` (sent at the top of the channel, it stops every running task). A stopped task cannot be resumed; send it again to restart |
| Close a discussion | `cancel` |

### Anytime

`status` shows what is running, queued or paused. `check prs` shows your PRs' GitHub status. `media` lists the local paths of screenshots and videos saved since Sunday. `report` writes this week's report (it also runs on Fridays). `cleanup` removes old files (it also runs daily).

### What the runner never does

It never merges, approves or marks a PR ready for review, never comments or replies on GitHub, and never pushes to `development` or `main`. Those steps are yours: review the draft, reply to reviewers, resolve their conversations and mark the PR ready when you are happy with it.

## Slack commands

| Message | What happens |
|---|---|
| Task screenshot (optional note) | Asks Claude or Codex, then fixes, tests, opens draft PRs, posts checks and test screenshots, saves evidence in its local folder |
| `hi` / `hello` / `help` / `menu` | Shows the same grouped command menu that is pinned in the channel. Picking an option privately shows what it does, what to send, where to send it and whether it changes code. Picking never starts work |
| `resolve conflicts pr <n>` | Resolves only merge conflicts, runs focused checks and pushes the existing PR branch. It does not read review comments; no unrelated CI repairs, full suite or UI evidence |
| `fix pr <n> [notes]` | `<n>` can also be a pasted PR link, with or without `pr`. Fixes the exact scope in your notes, in the same PR. Without notes it fixes current blockers: merge conflicts, review comments not yet addressed (newest first) and failing checks this PR causes. Lists which review comments it handled. Uses focused validation and preserves the existing PR |
| `ready pr <n>` | Disabled by AGENTS.md; you mark PRs ready on GitHub yourself |
| `check prs` | Runs the PR check now |
| `media` (or `photos and videos`, `media this week`) | Lists the local path of every screenshot and video in the evidence `Images` and `Video` folders saved since Sunday 00:00, grouped by PR, newest first. Read-only |
| `report` | Writes this week's recorded work report now, including dated fixes/evidence on older tasks |
| `cleanup` | Runs the daily housekeeping now: deletes logs and `tmp` files older than 30 days, screenshots and videos older than 30 days in runner evidence folders (notes stay), and worktrees of saved tasks idle for 14 days. Rotates `runner.log` past 10 MB. Worktrees with any uncommitted change (lockfiles included), unpushed commits or extra files are kept and listed, as are job folders no saved task owns. Links and junctions are never followed. The daily pass repeats the kept list only when it changes |
| `resolve all prs` / `resolve all prs under my name` / `fix all my prs` | Choose an engine once; queue fixes for your authored open FE/BE PRs with conflicts, changes requested, new human feedback or failing checks |
| `status` / `stop` | Shows all active tasks; `stop` in a thread cancels that task, or at channel level cancels all active tasks |
| `resume [codex\|claude]` | Reply in a paused task thread to continue its saved work, optionally switching engine |
| Reply in a task/fix thread, e.g. `Create PR. I will capture evidence.` | Saves the instruction and resumes the same work with it; an active worker stops before the replacement starts |
| `capture evidence` in a completed task thread, or `Can you get the screenshots and video now?` | Reuses that task's PR, workspace, saved checks and ports for an evidence-only run; no source changes or duplicate PR |
| Plain text / PR link | Choose a model, inspect the question, post findings, then wait for your reply |
| `ask <question>` with a screenshot | Investigate the image and question before making changes |
| `implement` | In a discussion thread, approve its current concrete code-change proposal |
| `cancel` | Close an idle discussion; saved files remain available |

Use `check prs` whenever you are free during the week; it is the same read-only check as Thursday. `status` shows runner jobs, while `check prs` shows GitHub PR status.

Send `hi` to open the action menu. Selecting an option only shows its template; fill it in and send it to start that action. For example, `resolve conflicts pr 5846` limits work to conflicts, while `fix pr 5846 Fix the failing permissions test` authorizes that specific test fix. Choose Claude or Codex when asked. Explicit scope takes precedence over unrelated PR comments and failures. Maintenance skips full suites and UI evidence unless requested or directly required to validate the resolution; skipped checks are reported.

PR maintenance reports the current CI status after pushing without waiting for completion. Pending or not-yet-registered checks remain explicitly pending; use `check prs` later for their final status. New tasks retain their existing CI wait. Conflict-only requests fetch only PR title, branch and mergeability, skipping unrelated reviews and failed-job logs. Other PR requests download each failed workflow's logs once, even when several checks failed in that run. Saved greetings from older runner versions recover into the menu instead of asking for a model.

`resolve all prs` is an explicit instruction to fix and push your authored PR branches. It scans the configured FE/BE repositories for PRs authored by your GitHub account (`GITHUB_LOGIN`); matching another person's title or branch is not enough to authorize a batch fix. Each PR gets its own work thread and saved workspace, under the existing two-worker limit and PR locks. Existing pending fixes are linked instead of duplicated. New child fixes post completion, check results, blockers and usage pauses back to the batch thread. Give per-PR instructions or `resume` in its work thread. Reply `stop` in the batch thread to stop its active new fixes and cancel its queued new fixes; previously existing work remains in its own thread. PRs are rechecked before each fix; closed/merged PRs are skipped. Unknown mergeability or pending/missing checks alone do not trigger a write. Nothing is merged or automatically marked ready.

`report` regenerates the Sunday-Saturday report from completed work recorded by this runner, including new tasks, fixes and evidence captures. Dated activity keeps this week's work on older PRs in the report and leaves earlier work out. Legacy records use their original date/notes until new activity is recorded; unrecorded work outside the runner and ordinary discussions are not automatically included. A manual report does not prevent another `report` later that week from including newly completed work.

## Business-owner questions and discussions

Paste the owner's message into the private task channel, preferably with a full GitHub PR link or `FE #123` / `BE #123`. For example: `Are these test cases necessary for FE #5639?` Choose Claude or Codex as usual. The runner fetches the linked PR discussion and diff, inspects relevant source, posts its findings and any questions, and waits. The repositories must be the configured One Community frontend/backend; an ambiguous PR number requires clarification.

When a question asks for something a runner command does (for example screenshots of PR work), the reply ends with the exact command to send in that thread. A discussion that names a PR the runner worked on can run `capture evidence` right there. Reply in that same Slack thread to clarify, ask another question, or add a screenshot. Follow-up discussion turns use the same selected model and saved conversation context. They do not authorize code changes, including replies such as "yes". Send exactly `implement` to approve the displayed proposal, or `cancel` to close the discussion. Include `ask` before a top-level screenshot to use this flow; the existing screenshot task and explicit `fix pr` commands otherwise keep their direct task behavior.

Implementation updates an existing open PR or creates a new draft PR for a new task. A merged/closed PR gets a new follow-up draft from current development, linked to the original. The runner refreshes the PR state before starting; if an open PR has since merged/closed, it asks for fresh approval of that follow-up scope. Sending `implement` again after a proposal has been consumed does not start a duplicate task.

Investigation uses Codex's read-only sandbox with approvals disabled, or Claude's plan mode with only Read/Glob/Grep tools, customizations disabled and external MCP tools excluded. GitHub context is fetched by the runner beforehand. Findings and code proposals are saved before Slack delivery so a delivery retry reuses them. No model process or worker slot stays active while waiting for your reply. Each new discussion turn starts a CLI invocation with saved thread context; it retains the selected model, not its exact in-memory session. A follow-up during investigation is saved and replaces that investigation after its worker stops; it still cannot authorize code changes. `implement` requires a current completed proposal. Usage pauses and restart recovery use the existing queue; offline thread replies still need to be resent after reconnection.

Questions in a completed task's thread include its saved task/PR context. Fixes retain the original thread and each later fix thread for these follow-ups; when several tasks share a thread, the latest task supplies the context. Capture requests use an evidence-only worker instead of the read-only discussion worker. Completed tasks retain their selected engine for these follow-ups. The Windows discussion launch explicitly selects the elevated sandbox implementation even while ignoring user customizations; filesystem permissions remain read-only and approvals disabled.

## Hard rules and how they are enforced

- **Never merge, never approve, never push to `development`/`main`/`master`, never force push, no AI attribution lines in commits.** Engines run with `bin/` first on `PATH`, so `gh` and `git` go through `bin/guard-gh.js` and `bin/guard-git.js`. Claude runs also get deny rules from `config/claude-settings.json`. After each job, the runner checks that none of your PRs became merged and alerts in Slack if one did.
- On Windows, startup builds native `git.exe` and `gh.exe` launchers from `scripts/guard-launcher.cs` using the Windows .NET Framework compiler. These forward arguments without a shell, preserving Git regexes and PR text. Run `powershell -NoProfile -File scripts/build-guards.ps1` when invoking guards directly before the first runner start. Compilation failures stop startup rather than running without guards.
- Git receives command-local ownership trust for the configured source clones and that job's existing FE/BE worktrees. No global Git configuration, wildcard trust, ownership changes or other job directories are required when sandbox and desktop users differ.
- Only your Slack member ID, in the one channel, can trigger anything.

## Recovery and limits

- Up to two unrelated tasks run concurrently. Each has a separate cancellation controller, branch/worktree root, evidence directory, and persisted frontend/backend ports. Jobs touching the same PR/branch wait. Weekly reports wait for all active tasks and run alone. Two tasks use more CPU, RAM, and model allowance.
- Unanswered questions and queued jobs survive restarts. An interrupted running job asks before resuming; check that its old engine and local servers have stopped first. Resuming a task tells the engine to inspect existing work and PRs before continuing.
- Failures include a plain explanation and recovery steps in the task thread. Recognized login, missing CLI/file, permission, disk, network and CLI-version/model errors say what to fix on the runner computer and when to reply `resume`; engine problems may also offer `resume codex` or `resume claude` if the other engine is installed and signed in. Unknown failures ask you to inspect the error and saved logs instead of guessing. Large prompts are sent through stdin so PR context does not exceed Windows' command-line limit.
- `stop` in a task thread cancels its active engine, fallback question, or CI polling. At channel level it stops all active tasks; queued tasks remain queued. Slack says "Stopping" first and confirms when the job ends. It cannot undo a push that already completed.
- Plain replies and attached screenshots in an existing task/fix thread update that task instead of starting a discussion or being discarded. Instructions are persisted before acknowledgement and included in subsequent engine prompts in order. An active CLI is stopped, then the same task resumes from saved files/PRs with its original engine, branch and ports. Queued tasks include the updates when they start. A blocked task resumes on the new instruction; a usage-paused task saves it until an explicit `resume`. Use `status` for a status-only query. New top-level questions retain the discussion/approval flow.
- Task threads receive a model-provided rough estimate, stage changes, test results, and PR/evidence updates. After two quiet minutes during an engine run, a heartbeat confirms that its process is still running; this does not prove forward progress. Estimates may change.
- Tasks, PR fixes, and weekly summaries use medium reasoning effort. Blocked task/fix results remain saved for explicit `resume`. Completed task/fix engines and generated weekly summaries are checkpointed per request before result delivery, so resuming after a delivery failure skips the model and retries the remaining checks and Slack posts.
- Capture screenshots and video during final manual UI verification with the same running app stack and recording browser context. Do not repeat a successful walkthrough or restart apps solely for evidence. Test-gate images use the saved test summary and GitHub checks without another model run.
- Local `Images/` and `Video/` folders contain only reviewed final evidence. Attach screenshots from `Images/` and only `Video/video.webm` to the PR; input images, failed attempts and raw recordings stay out of them. Delete rejected and superseded captures after review, keeping recovery notes/scripts outside these folders.
- A failing code or test step gets up to three fixes while each one shows a new error; the engine stops when the same error comes back. If it stops at that retry limit, the thread says a plain `resume` will likely stop the same way, so reply with a corrected instruction instead.
- When code checks pass, screenshots/recording failing after one fix do not prevent a draft PR. Record missing evidence and unverified UI behavior honestly. If the owner takes over UI testing or capture, follow that instruction and publish the requested draft. Actual application assertions, lint and test failures remain blockers unless the owner explicitly requests a draft with those checks pending.
- Engine runs have a two-hour limit. New-task CI polling is bounded to 45 queries, 20 seconds apart (15 minutes); PR maintenance takes one status snapshot. Individual GitHub commands time out after one minute. Missing, pending, and unavailable checks are reported explicitly.
- Fixes to PRs created outside this runner are tracked too.
- A failed check name matching `development` is flagged for comparison. Matching names alone do not prove the same failure.
- Reconnection scans the latest 50 top-level channel messages. Offline thread replies and older messages are not recovered by that scan; resend those commands when the runner is online.
- Scheduled tasks use your interactive Windows login. The laptop may be locked, but signing out stops this workflow.

The guards are checks on supported `gh` and `git` commands, not an operating-system security boundary. Full-path executables, other clients, or direct network calls can bypass PATH wrappers. Stronger enforcement requires repository permissions/branch protection or an isolated account. Runner Slack and heartbeat secrets are removed from engine environments.

Engine pushes must explicitly name `origin` and the assigned task/PR branch, for example `git push -u origin HEAD:Alex_task_1795000000000000`. A run can push only the one branch assigned to it; evidence, report and discussion runs have none and cannot push, even to a branch that starts with your name. A detached PR fix can push only `HEAD` to its explicitly assigned branch from its own assigned FE/BE worktree, verified using real filesystem paths. Missing assignment, another job's folder, symlink escapes, bulk, implicit, force, protected and unrelated branch pushes are rejected. Named-branch restrictions and attribution checks remain in place. Engine `gh api` calls are restricted to read-only REST requests. Neither engines nor Slack commands can mark PRs ready, comment or review.

Fix requests reuse the latest saved interrupted workspace for that PR when no completed task workspace exists. A resumed job keeps its own assigned workspace even if an older task record points elsewhere. New tasks start from development; PR maintenance starts from its assigned PR head. Never move another checkout just because its branch is already in use.

## Tests

`npm test`

Tests cover guards, CLI arguments and spawn failures, durable queue recovery, cancellation, CI error reporting, result validation, tracking existing PRs, and stale reports. External services and engines are mocked in these tests.


## Usage limits and logs

A usage limit pauses the request persistently and releases its worker slot. Slack offers **Resume**, **Use the other engine**, or **Cancel task**. You can also reply in the task thread with `resume`, `resume codex`, or `resume claude`. The saved worktrees and notes are inspected before continuing; this is checkpoint recovery, not restoration of the model's exact in-memory session.

When the CLI reports an explicit epoch/ISO reset timestamp or a reset/retry duration, the runner saves it and posts a reminder in the same Slack thread once it is due. The runner must be running; after downtime it checks overdue reminders at startup. The reminder means the provider-reported time has arrived, not that allowance has been verified. Ambiguous time strings remain visible in the provider message, but are not guessed into a schedule. If no usable reset time is reported, use manual resume. No allowance is spent automatically at reset.

`logs/runner.log` records timestamped job start, finish, pause, cancellation, and error events with task IDs. Each engine attempt gets a separate timestamped log with stdout/stderr labels and exit status. Recognized Slack/OpenAI token and heartbeat URL patterns are redacted; logs may still contain task/code details and should be kept private. `status` in Slack includes the latest model milestone.

## Optional Gmail notifications and self-addressed reports

Gmail supports **GitHub email alerts to Slack** and **completed task/weekly reports to the connected Gmail account itself**. Both are disabled by default. Reports contain text summaries and links, without attaching screenshots, videos, or raw logs. It uses a separate Gmail token; connecting Gmail inside this chat does not authorize the standalone Windows runner.

1. In [Google Cloud Console](https://console.cloud.google.com/), create or choose your own project and enable **Gmail API**. Create an OAuth **Desktop app** client and save its downloaded JSON at `.secrets/google-client.json` (create the `.secrets` folder first; it is ignored by Git).
2. Configure the OAuth consent screen for your account, including yourself as a test user if the app is in Testing. The monitor requests `gmail.readonly`. Adding `--send` during authorization also requests `gmail.send` for reports. The runner does not archive, delete, or mark mail read, and it always addresses reports to the authenticated Gmail account returned by Google. Testing-mode refresh tokens may expire, requiring reconnecting.
3. For both features, run `node scripts/google-login.js --gmail --send`, then approve read and send access in your browser. Gmail's token is saved separately at `.secrets/gmail-token.json`.
4. Set `GMAIL_ENABLED=true` and `GMAIL_SEND_REPORTS=true` in `task-runner/.env`, then restart the runner when idle. Optional `GMAIL_QUERY` overrides the default search for GitHub notifications about HighestGoodNetworkApp/HGNRest from the last seven days.
5. The first poll establishes a baseline. Later matching messages generate a short subject and Gmail link in the task channel. Polling runs once per minute without a model call. Email is treated as data and never starts tasks or approves changes.

Completed new tasks and PR fixes email their summary, PR links, honest CI status (including failures/unavailable checks), local test summary, and evidence path. Weekly report generation emails the summary and the local report path. Sending failure does not lose completed code or evidence; Slack reports the issue.

Delivery records persist in state to prevent repeat sends for the same task event or unchanged weekly report. A timeout/crash can leave delivery uncertain; these submissions are not retried automatically because Gmail may already have delivered them. Check Sent mail before attempting a resend. Explicit API rejections are recorded as failed. No email is sent merely by enabling the feature or connecting the account; reports are triggered by later task/report completions. If you previously authorized read-only access, rerun the login command with `--send`.

Gmail has not been connected or tested against a live mailbox yet. Scope details: https://developers.google.com/workspace/gmail/api/auth/scopes

## Using it on another project

The runner is general, but its instructions and evidence kit are written for One Community. To point it at your own repositories:

1. In `src/config.js`, change `repos` to your frontend (`FE`) and backend (`BE`) repositories. Keep the `FE` and `BE` keys. Running with a single repository has not been tested yet.
2. In `AGENTS.md`, replace the Repos section, the commit rules and the PR template with your project's conventions.
3. In `evidence/`, `stack.js` and `frontend.js` start One Community's apps. Replace them with your own startup, or tell the engine in `AGENTS.md` to skip screenshots. `browser.js` and `frames.js` work for any web app.

Making this a settings file instead of code edits is planned.

## License

MIT. See [LICENSE](LICENSE).
