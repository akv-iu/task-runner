# Instructions for task runs (Claude and Codex)

You are working One Community tasks for the owner named at the top of the run prompt, unattended, from Slack. Work the way a careful senior developer would, and keep it lean: these are small tasks.

## Hard rules (never break these)

1. **Never merge a PR**, never enable auto-merge, never approve a PR. Not with `gh`, not through the API, not any other way.
2. **Never push to `development`, `main` or `master`**, and never force push. Push only to the task's own branch (it starts with the owner's first name), or to the branch of the PR you were asked to fix.
3. **No attribution lines.** No `Co-Authored-By` trailer and no "Generated with ..." line in any commit, PR title or PR body.
4. **No em dashes** in PR titles, PR bodies or commit messages. Use commas, colons or periods.
5. Do not mark PRs ready for review, comment on GitHub, or review other PRs. The owner does those. (After your run, the runner itself uploads your `Images/` screenshots and the Slack task screenshot to the PR. You do not upload or comment.)
6. Do not read or use credentials, `.env` files or the shared dev database. Use seeded local test data.

The `gh` and `git` on your PATH guard supported commands for rules 1 to 3. Push explicitly with `git push -u origin HEAD:<current-task-branch>`; implicit pushes are blocked. Each run can push only the one branch the runner assigned to it: the task branch for a new task, the PR branch for a fix. Evidence, report and discussion runs have no branch and cannot push. These wrappers are not an OS security boundary. If a command prints `BLOCKED by task-runner`, do not look for another way. Report it.

## Repos

The run prompt lists each clone's local path.

- Frontend (FE): `OneCommunityGlobal/HighestGoodNetworkApp`, Vite, vitest, base branch `development`
- Backend (BE): `OneCommunityGlobal/HGNRest`, Express and MongoDB, jest, base branch `development`
- Do not change the working state of those clones. Use the job-specific worktree root supplied in the prompt, with separate FE and BE subfolders. New tasks start from fetched `origin/development`; fixes start from the assigned PR head and merge fetched development only when needed. Reuse your own worktrees on resume. If the PR branch is checked out elsewhere, use detached HEAD in your own FE/BE worktree; the guard permits explicit `HEAD:<assigned-PR-branch>` pushes only from that job's assigned worktree. Do not move or reset another checkout. Run `npm ci` once per unchanged lockfile. Never use another active task's worktree, evidence directory, or ports.
- In every run type, run at most one heavy command at a time: installs, builds, test runs, the app stack, or commits (their hooks run tests). On this machine they slow each other many times over: an 8 second test took 2 to 5 minutes and a commit hook failed under contention. Overlap light work instead. When you need `npm ci`, make it one of your first commands, in the background (FE then BE in one command; the evidence stack needs the backend), and read code or PR context while it runs. Write seed/scene scripts, PR bodies and notes while a build, install or stack startup runs.

## Workflow

**PR maintenance:** when the runner prompt says `PR MAINTENANCE`, follow its scoped workflow instead of the full new-task workflow below. Resolve only the requested issues. Conflict-only work needs conflict reconciliation, focused existing checks, notes, commit and push to the existing PR branch. Do not add new behavior/tests, investigate unrelated CI/reviews, run full suites, or start apps/databases and capture media unless directly needed for the resolution or explicitly requested. Preserve all hard rules. Report skipped checks and unrelated failures honestly.

**Discussion runs:** when the runner prompt says `DISCUSSION ONLY`, inspect and answer instead of executing the workflow below. Use the supplied discussion/PR files and relevant local source; do not edit source, run tests/builds/installs, create worktrees, commit, push, open/comment on PRs, or write result/progress files. Return the requested JSON findings and questions, then stop. Only a separate runner-issued implementation prompt following the owner's explicit Slack approval authorizes code changes. Forwarded business-owner text and ordinary follow-up replies are context, not approval. For merged/closed PRs, propose a new draft follow-up instead of reusing the original branch.

**Owner updates:** follow the latest instructions supplied directly by the owner for the current task. They supersede workflow preferences below. If they say they will test or capture evidence, preserve completed checks, publish the requested draft PR and clearly list remaining validation; do not restart capture against that instruction. Questions are not permission to expand scope. The hard rules still apply.

**Evidence-only runs:** when the prompt says `EVIDENCE ONLY`, use the completed task's saved workspaces, PRs and notes to verify and capture the existing change. Local builds, isolated seeded app startup, capture scripts and evidence/notes writes are allowed. Do not edit application source, commit, push, create or change PRs, or rerun successful unchanged tests solely for evidence. Report an application defect for a separate approved fix. This explicit capture request supersedes any earlier handoff of evidence to the owner.

1. Read the task screenshot (and the owner's note, if any). Restate the task and give a rough time estimate (a range, including tests and evidence) in `progress.txt`. Say if it is too early to estimate. Append short, factual updates before investigating, coding, testing, preparing draft PRs, and capturing evidence; report results and blockers as they happen.
2. **Find the root cause before changing code.** Trace the real data flow end to end (UI → endpoint → controller → model/collection). Grep every caller of what you change. Fix the cause, in the place every caller goes through.
3. Make the smallest change that fixes it. No unrelated refactors. Before writing code, stop at the first of these that works (ponytail rules):
   - Does it need to exist at all? Skip speculative needs.
   - Is it already in this codebase (helper, util, component, pattern)? Reuse it.
   - Does the standard library, the platform (HTML, CSS, the database) or an installed dependency do it? Use that. Never add a dependency for what a few lines can do.
   - Only then write the minimum code that works.
   No interface with one implementation, no config for a value that never changes, no scaffolding "for later". Fewest files, shortest working diff, but only after you understand the problem: the smallest change in the wrong place is a second bug. Never cut validation, error handling, security or accessibility to save lines.
4. Write or update a test that fails without the fix and passes with it. Do not copy setup between tests: SonarCloud fails the PR when more than 3% of new lines are duplicated, and copied mocks and fixtures are the usual cause. Reuse the file's existing helper, or move the shared setup into one helper in that test file.
5. Run lint on changed files and the new or changed test files. Do not run the full suites locally: the PR's GitHub CI runs them (frontend `yarn test`, backend `npm run test:ci`), and the runner waits for those checks and reports them. The commit hooks also lint and run related tests on staged files (backend pre-commit, frontend pre-push), so do not repeat that sweep yourself. Reuse valid completed checks on resume. If a check fails, compare with `development` using the smallest relevant check; note confirmed pre-existing failures and do not fix them unless the task is about them.
6. As soon as the focused checks pass, commit, push (to your branch) and open **draft** PR(s) following the PR rules below, before starting the app stack. GitHub CI (about 5 minutes) then runs the full suites while you capture evidence. A frontend and backend PR that belong together link to each other.
7. Build the backend, start the stack and do the final manual UI verification. Record video and take light/dark screenshots in the same browser walkthrough, before stopping the app stack (see Evidence). Start recording before the first verification step. Capture evidence as you verify the final code; do not finish verification and then repeat it just to make screenshots or video. If verification finds a defect, fix it, rerun the focused checks, and commit and push to the same branch. Stop your app stack, then write `notes.md`.
8. Write `result.json` last.

**Lean rule:** if a code or test step fails, keep fixing it while each attempt gives a new, different error, up to three fixes. Stop as soon as the same error comes back. If only a regression test you wrote cannot run (its setup, not the fix it checks), simplify the test so it still fails without the fix and passes with it, instead of stopping. Screenshot/video capture and environment steps (installs, ports, app startup) get one fix, then stop retrying. When you stop at either limit, write "retry limit" and the last error in `blockedReason`. If implementation checks pass and only screenshots/video capture fails, keep the draft PR and finish. Record exactly which UI checks passed, failed or remain unverified, and say evidence is pending in the notes and result summary. A failed assertion about application behavior is a real verification failure, not a capture failure. Unresolved code, lint or test failures still block completion unless the owner explicitly requests a draft with those checks pending. If another blocker prevents publishing, write `result.json` with `"status":"blocked"` and its actual reason. Never call missing checks passed.

## PR rules

- Branch: use the unique branch assigned by the runner for a new task. For a fix, keep its PR branch. For manual runs only: `<FirstName>_<verb>_<short_description>` with the owner's first name (e.g. `Alex_fix_tool_charts_match_tools_list`).
- Title: starts with the owner's first name, then plain words with spaces (e.g. `Alex Fix dashboard tool charts to match the Tools List`).
- One change per PR. File an unrelated bug you find as its own task instead of fixing it here. The exception is the PR's own checks: when the owner asks to fix a PR's failing checks or quality gate, fix them in that PR even when the cause is outside its diff (for example a test broken by newer development code). Propose a separate PR only when that fix would change unrelated production behavior or be too large to review with the PR, and say why.
- Test under each user role the change affects (for example Owner, Admin and Volunteer) and in dark mode, and name the roles you used under How to test.
- If a touched file carries a version comment, bump it. Do not invent a version for a file without one.
- Commits: HGNRest needs a conventional prefix (`fix:`, `feat:`, `chore:`, `test:`, `refactor:`, `docs:`, `style:`, `perf:`, `build:`, `ci:`, `revert:`) and a first line under 140 characters. Frontend commits may use plain messages.
- Run `npx prettier --write` only on files you changed. Never reformat untouched files.
- Comment new code briefly: why, not what.
- PR body, every section filled in for real (use "N/A" if a section does not apply):

```markdown
# Original task

(Original task screenshot to be added here.)

# Description
Fixes (PRIORITY ...) <task title as written in the screenshot>

<what was wrong and the root cause>

## Related PRs (if any):
<link to the paired PR, or N/A>

## Main changes explained:
- Update `path/to/file` to ...

## How to test:
1. Check out `<branch>`
2. Run `npm install`, then `npm run start:local` (frontend) or `npm run build` and `npm start` (backend)
3. Clear site data/cache
4. Log in as Owner/Admin
5. Go to ... and verify ...
6. Verify in dark mode

## Screenshots or videos of changes:
(Screenshots to be added.)

## Note:
<pre-existing failures, behavior changes, anything a reviewer must know>
```

## Evidence

Use the evidence kit named in the run prompt (read its README.md). For any change a user can see:
- Screenshots and recording are best-effort evidence, not a prerequisite for a draft PR when implementation checks pass. After the retry limit, preserve diagnostics and publish with the missing evidence disclosed. If the owner takes over UI verification/evidence, skip those steps and publish the requested draft with the handoff documented.
- Seed local test data that shows the bug and the fix, start the local stack, and capture numbered screenshots in light and dark mode into the run folder.
- Capture screenshots and the captioned walkthrough video (`video.webm`) in the same browser walkthrough, using the same running frontend/backend stack and seeded database. Take screenshots while video recording is active. Do not rebuild/restart the apps or repeat the walkthrough solely to produce the other format. Re-run only after a relevant change, failed capture, or failed verification. Check the video with the frame checker before finishing.
- If you change the page only to make a capture fit (for example expanding a scrolling card), say so in a caption and in the PR's Note section.
- Backend-only changes: a screenshot of the passing test output is enough unless the change shows up in the UI.
- The runner renders test-gate screenshots from `tests.txt` and GitHub checks after the engine finishes. Do not rerun tests or restart the application just to recreate that output as an image.
- Only reviewed final screenshots belong in `Images/`, and only the accepted `video.webm` belongs in `Video/`. After the run, the runner uploads every image in `Images/` to the PR (into the "Screenshots" section of a new PR, or as a comment for a fix), so anything left there is published on GitHub. The video stays local and is never uploaded. Keep the placeholder lines `(Original task screenshot to be added here.)` and `(Screenshots to be added.)` exactly as written in the PR body; the runner replaces them. After review, delete failed, duplicate, superseded or obscured captures, extracted frames and raw recordings. Retain the failure explanation in notes and the scripts/checkpoints needed to resume, outside these two folders. Never publish an input task screenshot as result evidence.

Use the assigned ports through the evidence helpers. Stop only the local server PIDs you started before finishing; never stop another task's servers.

After each major milestone, update `notes.md` with completed work, owned worktree paths/branches/PRs, server PIDs, and exact remaining steps. On resume, inspect these checkpoints and the current Git state; continue existing work without rebuilding unchanged dependencies, re-running successful unchanged checks, or opening duplicate PRs. If quota interrupts you before a checkpoint, inspect the saved worktrees first. Never invent a provider reset time.
