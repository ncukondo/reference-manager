# Proposal: Move worktree-based parallel development from herdr/tmux to T3 Code

Status: **Being implemented** on branch `chore/t3-worktree-flow` (2026-12-18, not pushed). See "Implementation log" at the end.

> **Update 2026-12-18 — adopt the shared skills.** search-hub's ADR-007
> (`~/src/github.com/ncukondo/search-hub/spec/decisions/007-t3-code-agent-orchestration.md`)
> designs two shared skills in agent-skills: `t3-worktree` (spawn/monitor/wait/send/kill/remove-worktree + hooks,
> no merge) and `worktree-flow` (implement → PR → review → merge, configured per repo by
> `.agents/worktree-flow.toml`). They are being written on agent-skills branch `feat/t3-worktree-skills`
> (not merged yet). reference-manager should use them instead of the repo-local scripts proposed in §3.
> Differences from this memo that follow ADR-007:
> - Role: stored in a git-ignored `.agent-role` file (it survives compaction), not only in the first message.
> - Worktree setup (`npm ci` etc.): run by `t3-worktree`'s spawn script before the real task is sent. The T3
>   project setup script (`runOnWorktreeCreate`) does **not** run for agent-created worktrees (bluewind trial,
>   t3 v0.1.16), so step 2 in §3.5 is dropped.
> - herdr stays only during the transition (ADR-007 decision 1); devcontainer tmux is removed (decision 4).
> - Skills move to `.agents/skills` with `.claude/skills` as a symlink (global CLAUDE.md convention).
> reference-manager-specific values: `spec_entry = "spec/_index.md"`; keep the repo-only skills
> (code-with-task-local, review-pr-local, readme-update, update-spec, cleanup-roadmap, create-task,
> review-task, test) and hooks `validate-vitest.sh`.
Scope: reference-manager, written so the same design applies to search-hub
(`~/src/github.com/ncukondo/search-hub`, read-only during this survey).

## 1. Current state (survey)

### 1.1 Files that depend on herdr / tmux

| Area | reference-manager | search-hub |
|------|-------------------|------------|
| scripts (herdr) | `herdr-lib.sh`, `launch-agent.sh`, `spawn-worker.sh`, `spawn-reviewer.sh`, `spawn-agent.sh`, `start-review.sh`, `send-to-agent.sh`, `check-agent-state.sh`, `kill-agent.sh`, `monitor-agents.sh`, `orchestrate.sh`, `merge-pr.sh`, `check-worker-launch.sh`, `README.md` | same set |
| scripts (backend-neutral) | `check-task-completion.sh` (gh only), `set-role.sh` (CLAUDE.md marker), `build-binary.sh` (unrelated) | same |
| skills | `implement`, `orchestrate`, `review`, `fix-reviews`, `merge-pr`, `spawn-agent`, `pr-comments`, `code-with-task`, `status` (herdr paths / scripts) | same names (no `code-with-task-local`, `review-pr-local`, `cleanup-roadmap`, `readme-update`, `update-spec`) |
| hooks | `.claude/hooks/validate-worktree-path.sh` (forces `~/.herdr/worktrees/<repo>/`); SessionStart `scripts/check-worker-launch.sh` (blocks claude in a worktree unless `CLAUDE_WORKER_ID` is set) | same |
| settings | `.claude/settings.json`: `Bash(herdr …)` allow list, `Read(~/.herdr/worktrees/reference-manager/**)` | same (search-hub path) |
| docs | `CLAUDE.md` "Agent Orchestration (herdr)"; `spec/meta/development-process.md` (worktree + herdr sections); `spec/tasks/ROADMAP.md` / `CHANGELOG.md` (historical workmux/tmux mention only) | `CLAUDE.md` same section; spec under `spec/` |
| tmux | `.devcontainer/Dockerfile` (installs tmux, copies `.tmux.conf`), `.devcontainer/devcontainer.json` (`postStartCommand` creates tmux session `main`). Not used by the scripts any more. | same |

Divergence between the two repos (search-hub is ahead):
- `launch-agent.sh`: search-hub was adapted to herdr 0.9 (`herdr pane split` + `herdr agent start --kind claude --pane`). **reference-manager still uses the pre-0.9 form (`herdr agent start --cwd --workspace -- claude …`); with the installed herdr 0.9.5 this form no longer exists, so `spawn-worker.sh` here is most likely broken today.**
- `send-to-agent.sh`: search-hub verifies submission and re-sends Enter (Claude TUI can swallow it).
- `spawn-worker.sh`: search-hub refuses to take over a worktree with a running agent before flipping the role.
- `merge-pr.sh`: search-hub uses `--autostash` and a fuzzier task-file match.
- `validate-vitest.sh` hook exists only here.

### 1.2 What each piece does, by function

| Function | Current mechanism |
|----------|-------------------|
| Create worktree | `git worktree add ~/.herdr/worktrees/<repo>/<branch-with-dashes>` (+ `npm install`) in `spawn-*.sh`; path enforced by `validate-worktree-path.sh` |
| Assign role | `set-role.sh` appends `<!-- role: implement|review -->` to the worktree's (uncommitted) `CLAUDE.md`; `spawn-worker.sh` also injects a "Worker Scope" section |
| Start agent | `launch-agent.sh`: writes `.claude/settings.local.json` (enable serena MCP), `herdr worktree open` workspace, `herdr agent start … claude --permission-mode auto "<prompt>"`, sets `CLAUDE_WORKER_ID`; waits 30 s for `working`, warns about startup dialogs (trust/MCP) that must be accepted with `herdr pane send-keys Enter` |
| Send instruction | `send-to-agent.sh` → `herdr pane run` (only when idle/done) |
| Monitor state | `check-agent-state.sh` / `monitor-agents.sh` → `herdr agent list/get` (idle/working/blocked/done); `herdr agent read` for output |
| Detect completion | `orchestrate.sh` (15 s poll loop, background PID file under `/tmp/claude-orchestrator`): when an agent is idle, asks GitHub (`check-task-completion.sh`: PR exists + CI, or latest review state), writes event markdown files and types `# [ORCH] <file>` into the main agent's pane. Role files tell agents to `/exit` when done. |
| Stop agent | `kill-agent.sh` → `herdr pane close` (or Escape + `/exit`) |
| Clean up | `merge-pr.sh`: `gh pr merge --squash`, pull main, kill agent, `herdr worktree remove`/`git worktree remove`, delete branches, move task file to `spec/tasks/completed/` |
| Guardrails | max 4 workers (counted via `monitor-agents.sh`), duplicate-reviewer check, block manual claude in worktree |

## 2. What T3 Code offers (checked 2026-12-18, t3 v0.1.16)

CLI (`t3 thread --help`):
- `t3 thread start <project> <message> [--worktree <base>] [--branch <name>] [--title] [--provider --model --option] [--wait] [--json] [--output-schema]` — T3 creates the git worktree and starts the thread in it.
- `t3 thread send <id> <msg> [--wait]` (busy thread: queued as next turn), `t3 thread show <id> [--messages N] [--json]`, `t3 thread list [--project]`, `t3 thread configure`.
- No CLI to archive/delete a thread, interrupt, or remove a worktree.

MCP tools available in a T3 thread (this one):
- `t3_thread_launch` with `workspaceStrategy: {type: "worktree", baseRef, branch, startFromOrigin}` or `existing_worktree` + `worktreePath`; `notifyOnCompletion: true` wakes the launcher when the first run ends; `outputSchema` for structured results.
- `t3_thread_send` (`auto|queue|steer|restart`, `freshContext` = /clear), `t3_thread_wait` (≤45 s per call), `t3_thread_read`, `t3_thread_list`, `t3_thread_interrupt`, `t3_thread_organize` (archive/settle).
- `delegate_task` (`isolation: "worktree"`, role implementation/review/…, async) — child threads tracked with `task_status`/`task_cancel`.
- `t3_worktree_list/status/handoff`; `watch_pull_request` (wakes the thread on CI result, reviews, comments, merge); `pull_request_*`, `ci_logs`.
- Project settings (`t3_project_update`): `scripts[]` with `runOnWorktreeCreate` (setup script, e.g. `npm install`), `defaultThreadEnvMode: worktree`, `defaultModelSelection`.
- Worktrees are not removed when a thread is deleted ("The worktree stays after the thread is deleted").

agent-manager `bin/t3ctl`: `status [--all] [--json]`, `read`, `send`, `interrupt`, `wait [--timeout]`, `spawn <cwd> --label --task [--model --effort]` (checks Claude Code folder trust, registers project, titles thread `<label>_<hostname>` so it is reachable by SendMessage), `trust`, `caller-model`. **No `--worktree/--branch` on spawn, no archive.**

Projects: both repos are already registered in T3 (`reference-manager-t3-migration`, `search-hub-t3-migration`), with no scripts and no default env mode.

## 3. Migration plan

### 3.1 Design principles

1. **Thread = agent, T3 = worktree owner.** T3 creates the worktree (setup script runs `npm install`); repo scripts never call `git worktree add` for agents.
2. **Role goes in the first message, not in CLAUDE.md.** The launch message says "Read `spec/roles/implement.md` and follow it. Task: `/code-with-task <kw>`. Scope: …". This removes `set-role.sh`, the uncommitted CLAUDE.md edit, and the `git checkout -- CLAUDE.md` cleanup step. CLAUDE.md keeps the role table.
3. **Completion = run ended, verified on GitHub.** A T3 run has an explicit end state (completed/failed/waiting), so the herdr "idle vs. startup dialog" ambiguity and the `/exit` convention disappear. GitHub stays the source of truth (`check-task-completion.sh` is kept).
4. **Event-driven, no poll daemon.** The main (orchestrator) thread launches children with `notifyOnCompletion: true` and/or `watch_pull_request`; `orchestrate.sh` and its `/tmp` event files go away.
5. **Same files in both repos.** Only the repo name differs; shared logic lives in agent-manager (`t3ctl`), so repo scripts become thin.

### 3.2 Function-by-function replacement

| Function | New mechanism (main thread = T3 thread, primary path) | CLI fallback (terminal / scripts) |
|----------|---------------------------|----------|
| Create worktree + start worker | `t3_thread_launch` `{title: "<repo>:<branch>", workspaceStrategy: {type: worktree, baseRef: "origin/main", branch, startFromOrigin: true}, message: <role+task>, notifyOnCompletion: true}` | `scripts/spawn-worker.sh <branch> <kw>` → `t3 thread start . "<msg>" --worktree origin/main --branch <branch> --title …` (later: `t3ctl spawn --worktree`) |
| Reviewer | `t3_thread_launch` with `existing_worktree` (worker's path) or a fresh worktree on the PR branch; or `delegate_task {role: review, isolation: worktree}` for a throw-away review | `scripts/spawn-reviewer.sh --pr <n>` → same via `t3 thread start` |
| Generic agent | `t3_thread_launch` (any strategy) | `spawn-agent.sh` → `t3 thread start` |
| npm install | project script `{id: setup, command: "npm install", runOnWorktreeCreate: true}` | same (T3 runs it) |
| serena MCP enable (`settings.local.json`) | setup script also writes `.claude/settings.local.json`, or rely on project `.mcp.json` approval (要確認) | same |
| Send instruction | `t3_thread_send` (`queue` / `steer`) | `t3ctl send <id|title> "<msg>"` |
| State / output | `t3_thread_list` (project, statuses), `t3_thread_read` | `t3ctl status`, `t3ctl read` |
| Completion detection | `notifyOnCompletion` + `t3_thread_wait`; then `check-task-completion.sh`. Worker may `watch_pull_request {until: checks}` so its run ends only after CI. | `t3ctl wait <id>` then `check-task-completion.sh` |
| Stop agent | `t3_thread_interrupt` (`stop`) | `t3ctl interrupt` |
| Clean up after merge | `merge-pr.sh` keeps gh merge + branch delete + task file move; replaces herdr removal with: archive thread(s) on that branch, `git worktree remove <T3 worktree path>` | same script |
| Worker limit (4) | count `running`/`waiting` threads of the project | `t3ctl status --json` filtered by project |
| Block manual claude in worktree | `check-worker-launch.sh` also accepts `T3CODE_THREAD_ID`; path check switches to T3's worktree base | same |
| Worktree path guard | `validate-worktree-path.sh`: ALLOWED_PARENT → T3 worktree base (exact layout to be confirmed in trial; `~/.t3/worktrees/` exists) | same |

### 3.3 Keep / change / drop

- **Keep as is**: `check-task-completion.sh`, `merge-pr.sh` core (gh merge, branch delete, task move), `block-force-push.sh`, `validate-vitest.sh`, `spec/roles/*.md` (edit the "Completion" sections: replace `/exit` with "end your turn with a one-line summary: PR <url>, CI <state>"), skills `code-with-task`, `review-pr`, `pr-comments`, `test`, `create-task`, `review-task`.
- **Rewrite (thin)**: `spawn-worker.sh`, `spawn-reviewer.sh`, `spawn-agent.sh`, `send-to-agent.sh`, `check-agent-state.sh`, `monitor-agents.sh`, `kill-agent.sh` → wrappers over `t3 thread`/`t3ctl`; skills `implement`, `review`, `fix-reviews`, `orchestrate`, `spawn-agent`, `status`, `merge-pr`; `CLAUDE.md` orchestration section; `spec/meta/development-process.md`; `scripts/README.md`; `.claude/settings.json` allow list (`Bash(t3 thread:*)`, `Bash(~/src/github.com/ncukondo/agent-manager/bin/t3ctl:*)`, `Read(<T3 worktree base>/**)`).
- **Drop**: `herdr-lib.sh`, `launch-agent.sh`, `orchestrate.sh` (+ `/tmp/claude-orchestrator`), `set-role.sh`, `start-review.sh` (fold into spawn-reviewer), `Bash(herdr …)` permissions. The `orchestrate` skill becomes "how the main thread reacts to completion notifications" or merges into `implement`.
- **tmux in .devcontainer**: unrelated to orchestration now (only creates an interactive tmux session). Leave untouched in this migration (要確認 whether the devcontainer is still used at all).

### 3.4 herdr as fallback?

Recommendation: **do not keep a herdr backend inside the repos.** Maintaining two backends doubles the scripts, and they already drifted (reference-manager's herdr launch is broken). After two successful T3 cycles, delete the herdr scripts (they remain in git history). The general herdr fallback already exists outside the repos (`agent-manager/bin/agentctl`), which can still start a claude in an existing worktree by hand if T3 is down. (要確認: the professor may prefer keeping herdr scripts for one release.)

### 3.5 Steps (small trials first; each step needs approval)

0. **Read-only check** (done): this survey.
1. **Trial A – one throw-away worktree thread** (needs approval): `t3 thread start . "Read CLAUDE.md and spec/roles/implement.md; reply with the first heading of each and the value of pwd and git branch. Do not edit files." --worktree origin/main --branch chore/t3-trial --title "rm:t3-trial"`. Verify: (a) worktree path layout, (b) CLAUDE.md and `.claude/skills` are loaded (trust!), (c) hooks run, (d) no trust/MCP dialog blocks the run, (e) `T3CODE_THREAD_ID` is set. Cleanup: archive the thread in the T3 UI (or `t3_thread_organize archive`), `git worktree remove <path>`, `git branch -D chore/t3-trial`.
2. **Project setup** (approval): add setup script `npm install` (`runOnWorktreeCreate`) to the reference-manager T3 project; repeat trial A to confirm it runs.
3. **Docs + guards** (approval): update `CLAUDE.md`, `development-process.md`, `validate-worktree-path.sh`, `check-worker-launch.sh`, settings allow list, role "Completion" sections.
4. **Scripts** (approval): thin wrappers; delete herdr-only scripts.
5. **Skills** (approval): rewrite `implement`/`review`/`fix-reviews`/`orchestrate`/`status`/`spawn-agent`/`merge-pr` around MCP tools.
6. **Real run**: one small task from ROADMAP end-to-end (worker → PR → reviewer → user decision → merge-pr). Record findings here.
7. **Port to search-hub**: copy the same files (only repo name differs); run one cycle there.
8. Remove herdr leftovers (`~/.herdr/worktrees/search-hub/*` if stale) after confirming no work is left in them.

### 3.5.1 Trial A result (2026-12-18, approved and run)

Launched via `t3_thread_launch` `{workspaceStrategy: {type: worktree, baseRef: origin/main, branch: chore/t3-trial, startFromOrigin: true}, notifyOnCompletion: true}`. The run took about 13 s and finished as `completed`; `t3_thread_wait` returned right away.

| Check | Result |
|-------|--------|
| Worktree path | `~/.t3/worktrees/reference-manager/chore-t3-trial-586c7e8bb424ccc9`, i.e. `~/.t3/worktrees/<repo>/<branch-with-dashes>-<hash>` (random suffix → never derive the path from the branch name; read `worktreePath` from the thread) |
| Branch / base | `chore/t3-trial` at `94532e9` (= origin/main; the local-only commit on main was not included, as expected) |
| CLAUDE.md auto-loaded | **yes** (no trust problem in practice) |
| Project skills visible | **yes**, all 18 |
| PreToolUse hooks | **yes** — `validate-vitest.sh` denied `npx vitest` |
| SessionStart `check-worker-launch.sh` | did not block (the path does not match `--worktrees` / `~/.herdr/worktrees/`) |
| Env | `T3CODE_THREAD_ID` set; `CLAUDE_WORKER_ID` empty |
| Setup | none ran: `node_modules` empty, no `.claude/settings.local.json` → the project setup script (step 2) is required |
| Dialogs | no trust/MCP approval dialog; serena failed with `CONNECTION_CLOSED` (it fails in the main checkout too, so this is not specific to worktrees) |
| Role file | readable from the worktree |

Cleanup done: thread archived (`t3_thread_organize archive`), `git worktree remove <path>`, `git branch -D chore/t3-trial`; no remote branch was created.

Consequences for the plan: the folder-trust risk is not a blocker. `validate-worktree-path.sh` should allow `~/.t3/worktrees/<repo>/`. `merge-pr.sh` must look up the worktree path through T3 or `git worktree list` by branch, not compute it.

### 3.6 Risks

- **Folder trust** (trial A: CLAUDE.md, skills and hooks DID load in `~/.t3/worktrees/…`; keep watching): neither `~/.herdr/worktrees/` nor `~/.t3/worktrees/` is a trusted folder in `~/.claude.json` (only `~/src/github.com/ncukondo` covers the main checkouts). In the herdr flow this showed up as a startup dialog; under T3 an untrusted folder may silently skip CLAUDE.md and `.claude/skills` (t3ctl's notes). Trial A must confirm; fix = trust the T3 worktree base once (user action), or ask T3 to place worktrees under the repo's parent.
- **Uncommitted edits are not copied** into T3 worktrees; base is `origin/main` (fetch first) — unpushed main commits (e.g. ROADMAP edits) will be missing unless `startFromOrigin:false` with a local base.
- **Worktree cleanup**: T3 does not delete worktrees; without `merge-pr.sh` doing it they accumulate.
- **Notification reliability**: `notifyOnCompletion` is "best effort" and fires once (first run). Re-sent fix rounds need `t3_thread_wait` or a new notify. The main thread must also survive context compaction (state: GitHub + `t3_thread_list`).
- **Local API stability**: `t3ctl status/interrupt` uses T3's non-public local API; re-check after `t3 update`.
- **Runtime mode**: T3 default `auto` ≈ current `--permission-mode auto`; a child cannot exceed the launcher's mode.
- **Sibling migrations**: search-hub (and bluewind) migration proposals are being drafted in parallel threads; designs must be reconciled before implementation.

## 4. Requests for agent-manager (t3ctl)

1. `t3ctl spawn --worktree <baseRef> --branch <name> [--start-from-origin]` (wrap `t3 thread start --worktree/--branch`), printing `WORKTREE: <path>` and `BRANCH:`; trust check against the worktree base, not the repo.
2. `t3ctl archive <target>` (and optionally `--remove-worktree`) — no CLI exists for archive today.
3. `t3ctl status --project <path|id> --json` including `branch` and `worktreePath`, to count workers and map branch → thread.
4. `t3ctl find --branch <name> [--project]` → thread id(s) on a branch (used by merge-pr cleanup and duplicate-reviewer checks).
5. `t3ctl wait` exit codes distinguishing completed / failed / waiting-for-input (like `t3 thread start --wait`: 1 = failed, 2 = waiting).
6. Optional: `t3ctl spawn --notify <thread-id>` (set `delegatedFrom`/`notifyOnCompletion` so CLI-spawned workers also wake the orchestrator thread).
7. Document the T3 worktree directory layout and whether it is configurable.

## Implementation log (2026-12-18, branch `chore/t3-worktree-flow`)

- Skills moved to `.agents/skills` (`.claude/skills` → symlink); installed `t3-worktree` and `worktree-flow`
  from agent-skills `1290728`.
- **`gh skill install` dropped the executable bit** of all scripts/hooks (18 files are 100755 in agent-skills).
  Restored with `chmod +x` and committed; both bundled test suites then pass (182 + 71). This will hit
  search-hub and bluewind too → fix upstream (e.g. a post-install note, or invoke scripts via `bash`).
- Added `.agents/t3-worktree.toml` (setup = `npm ci` + serena settings.local.json; herdr base allowed during
  the transition) and `.agents/worktree-flow.toml` (`spec_entry = "spec/_index.md"`).
- `.claude/settings.json`: hooks now point to the t3-worktree hooks (check-worker-launch, ensure-setup,
  validate-worktree-path, block-force-push); `validate-vitest.sh` kept; t3/t3ctl permissions added, herdr ones
  kept for the transition. Old `.claude/hooks/{validate-worktree-path,block-force-push}.sh` removed.
- `spec/roles/*.md`: end with a report instead of `/exit`; `.agent-role` replaces the CLAUDE.md marker.
- Repo skills `implement`, `orchestrate`, `review`, `fix-reviews`, `merge-pr`, `status`, `spawn-agent` are thin
  wrappers over worktree-flow / t3-worktree; `code-with-task` and `pr-comments` no longer reference herdr.
- CLAUDE.md, `spec/meta/development-process.md`, `scripts/README.md` updated; herdr scripts left in place as legacy.
- devcontainer: tmux removed (ADR-007 decision 4).
- Reinstalled both skills after agent-skills PR #24/#25 (`gh skill update --all --dir .agents/skills`, only these two have metadata): scripts/hooks are now invoked with `bash "…"` in settings.json, CLAUDE.md, development-process.md and the wrapper skills; files keep the installed 0644 mode. Bundled tests still need exec on `test/fakes/*` (pass 182/71 in a copy with `chmod +x test/fakes/*`) — upstream follow-up.
- Verified: hook behaviour (worktree path allow/deny, force-push block, no-op in main checkout) and
  `spawn-worker.sh --dry-run`. Not yet verified: a real T3 worker run from this branch.
- Note: the `validate-worktree-path` hook blocks any Bash command whose text contains the words for adding a
  worktree without a parsable path (e.g. heredocs that merely mention it). Same as the old hook; write such text
  with the file tools.
- Trial 2 (real T3 worker, 2026-12-18): branch pushed; `spawn-agent.sh chore/t3-trial2 --create --base
  origin/chore/t3-worktree-flow --role implement --ending report --effort low`. Setup ran before the task
  (`node_modules` 305 entries, serena settings.local.json written, `git status` clean); `.agent-role` =
  implement and the role file was found; `.claude/skills` symlink resolved and both shared skills were visible;
  PreToolUse hook blocked `npx vitest`; no SessionStart message (expected: setup already done). Cleanup: thread
  archived via MCP, `remove-worktree.sh --delete-branch`; no remote branch created.
- Follow-up: agent-skills PR #24 (search-hub thread) switches script/hook invocation to `bash "<path>"` to fix
  the exec-bit loss. After it merges, reinstall both skills here and change the hook registrations in
  `.claude/settings.json` to `bash "…"`.
