#!/usr/bin/env bash
# spawn-agent.sh: prompt assembly, model resolution, upstream, refusals.

CLAUDE_SEL='{"instanceId":"claudeAgent","model":"claude-x","options":[{"id":"effort","value":"high"}]}'

spawn() { bash "$T3WT_SCRIPTS/spawn-agent.sh" "$@" 2>&1; }

test_prompt_setup_auto_npm() {
  new_env prompt_setup_auto_npm
  out=$(T3_WORKTREE_PROVIDER=claudeAgent T3_WORKTREE_MODEL=m spawn feat/a --create --dry-run -- "do the task")
  assert_contains "$out" "SETUP: npm ci" "auto detects package-lock.json"
  assert_contains "$out" "first message (standby" "starts on standby when there is a setup"
  assert_contains "$out" '`npm ci` は起動スクリプトが実行済み' "task notes that setup already ran"
  assert_not_contains "$out" "を実行する" "setup is not left to the agent"
  assert_contains "$out" "do the task" "user prompt"
  assert_contains "$out" 'PR <URL>, head <SHA>, checks <状態>' "pr ending by default"
  assert_contains "$out" "マージはしない" "no merge"
  assert_not_contains "$out" ".agent-role" "no role without --role"
  end_env
}

test_prompt_setup_auto_pnpm_and_none() {
  new_env prompt_setup_auto_pnpm_and_none
  git rm -q package-lock.json && echo 'x' >pnpm-lock.yaml && git add pnpm-lock.yaml && git commit -qm pnpm
  git push -q origin main 2>/dev/null
  out=$(T3_WORKTREE_PROVIDER=p T3_WORKTREE_MODEL=m spawn feat/a --create --dry-run)
  assert_contains "$out" "SETUP: pnpm install --frozen-lockfile" "pnpm lockfile"
  git rm -q pnpm-lock.yaml && git commit -qm nolock
  git push -q origin main 2>/dev/null
  out=$(T3_WORKTREE_PROVIDER=p T3_WORKTREE_MODEL=m spawn feat/a --create --dry-run)
  assert_contains "$out" "WARNING: setup=auto" "warns when no lockfile"
  assert_contains "$out" "SETUP: (none)" "nothing to set up"
  assert_not_contains "$out" "standby" "task is the first message without setup"
  end_env
}

test_prompt_setup_config_modes() {
  new_env prompt_setup_config_modes
  mkdir -p .agents
  printf 'setup = "project"  # T3 runs it\n' >.agents/t3-worktree.toml
  out=$(T3_WORKTREE_PROVIDER=p T3_WORKTREE_MODEL=m spawn feat/a --create --dry-run); rc=$?
  assert_rc "$rc" 1 "project mode is refused"
  assert_contains "$out" "runOnWorktreeCreate" "explains why"
  printf 'setup = "cargo xtask wt-init"\n' >.agents/t3-worktree.toml
  out=$(T3_WORKTREE_PROVIDER=p T3_WORKTREE_MODEL=m spawn feat/a --create --dry-run)
  assert_contains "$out" "SETUP: cargo xtask wt-init" "custom command"
  out=$(T3_WORKTREE_PROVIDER=p T3_WORKTREE_MODEL=m spawn feat/a --create --setup none --dry-run)
  assert_contains "$out" "SETUP: (none)" "--setup none overrides config"
  # note, role, user prompt, ending - in that order
  out=$(T3_WORKTREE_PROVIDER=p T3_WORKTREE_MODEL=m spawn feat/a --create --role implement --role-file roles/implement.md --dry-run -- "TASK-BODY")
  prompt=$(sed -n '/^--- prompt ---$/,$p' <<<"$out")
  first_setup=$(grep -n '実行済み' <<<"$prompt" | cut -d: -f1)
  first_role=$(grep -n '.agent-role' <<<"$prompt" | head -1 | cut -d: -f1)
  first_task=$(grep -n 'TASK-BODY' <<<"$prompt" | cut -d: -f1)
  first_end=$(grep -n '終わり方' <<<"$prompt" | cut -d: -f1)
  assert_true "(( $first_setup < $first_role && $first_role < $first_task && $first_task < $first_end ))" "order note<role<task<ending"
  assert_contains "$prompt" '`.agent-role` に `implement` と書き' "role instruction"
  assert_contains "$prompt" 'roles/implement.md' "role file named"
  end_env
}

test_setup_runs_before_task_is_sent() {
  new_env setup_runs_before_task_is_sent
  mkdir -p .agents
  # && and quotes must survive (search-hub writes JSON this way)
  cat >.agents/t3-worktree.toml <<'TOML'
setup = "echo setup-ran >> \"$FAKE_STATE/calls.log\" && mkdir -p .claude && printf '{\"enabledMcpjsonServers\":[\"serena\"]}' > .claude/settings.local.json"
TOML
  out=$(FAKE_T3_START_STATUS=completed T3_WORKTREE_PROVIDER=p T3_WORKTREE_MODEL=m spawn feat/a --create -- "THE-TASK"); rc=$?
  assert_rc "$rc" 0 "spawn with setup"
  wt=$(field "$out" WORKTREE)
  log=$(cat "$FAKE_STATE/calls.log")
  n_start=$(grep -n 't3 thread start' <<<"$log" | cut -d: -f1)
  n_setup=$(grep -n '^setup-ran' <<<"$log" | cut -d: -f1)
  n_send=$(grep -n 't3 thread send' <<<"$log" | cut -d: -f1)
  assert_true "[[ -n '$n_setup' && -n '$n_send' ]] && (( $n_start < $n_setup && $n_setup < $n_send ))" "start < setup < send ($n_start/$n_setup/$n_send)"
  assert_contains "$(cat "$FAKE_STATE/start-prompt")" "待機" "first message is the standby"
  assert_not_contains "$(cat "$FAKE_STATE/start-prompt")" "THE-TASK" "task not in the first message"
  assert_contains "$(cat "$FAKE_STATE/sent-thread-1")" "THE-TASK" "task sent after setup"
  assert_eq "$(cat "$wt/.claude/settings.local.json")" '{"enabledMcpjsonServers":["serena"]}' "quoted JSON written by setup"
  gd=$(git -C "$wt" rev-parse --path-format=absolute --git-dir)
  assert_true "[[ -f '$gd/t3-worktree-setup-done' ]]" "marker in the worktree's git dir"
  assert_contains "$out" "SETUP: done (log: $gd/t3-worktree-setup.log)" "SETUP line"
  assert_contains "$out" "TASK: sent to thread-1" "TASK line"
  assert_eq "$(git -C "$wt" status --porcelain -- . ':!.claude')" "" "marker and log never show in git status"
  end_env
}

test_setup_auto_runs_npm_ci_in_worktree() {
  new_env setup_auto_runs_npm_ci_in_worktree
  out=$(FAKE_T3_START_STATUS=completed T3_WORKTREE_PROVIDER=p T3_WORKTREE_MODEL=m spawn feat/a --create -- x)
  wt=$(field "$out" WORKTREE)
  assert_contains "$(cat "$FAKE_STATE/calls.log")" "npm ci (in $wt)" "npm ci ran in the worktree"
  end_env
}

test_setup_failure_stops_before_send() {
  new_env setup_failure_stops_before_send
  out=$(FAKE_SETUP_FAIL=1 FAKE_T3_START_STATUS=completed T3_WORKTREE_PROVIDER=p T3_WORKTREE_MODEL=m spawn feat/a --create -- "THE-TASK"); rc=$?
  assert_rc "$rc" 3 "setup failure exits 3"
  wt=$(field "$out" WORKTREE)
  gd=$(git -C "$wt" rev-parse --path-format=absolute --git-dir)
  assert_not_contains "$(cat "$FAKE_STATE/calls.log")" "t3 thread send" "task not sent"
  assert_true "[[ ! -f '$gd/t3-worktree-setup-done' ]]" "no marker"
  assert_contains "$(cat "$gd/t3-worktree-setup.log")" "install failed" "log has the output"
  assert_contains "$out" "SETUP: failed (log: $gd/t3-worktree-setup.log)" "SETUP line"
  assert_contains "$out" "THREAD: thread-1" "thread id reported for cleanup"
  end_env
}

test_standby_wait_times_out_then_sends() {
  new_env standby_wait_times_out_then_sends
  out=$(T3_WORKTREE_STANDBY_TIMEOUT=1 T3_WORKTREE_PROVIDER=p T3_WORKTREE_MODEL=m spawn feat/a --create -- "THE-TASK"); rc=$?
  assert_rc "$rc" 0 "still succeeds"
  assert_contains "$out" "次のターンとして入ります" "warns"
  assert_contains "$(cat "$FAKE_STATE/sent-thread-1")" "THE-TASK" "task queued anyway"
  end_env
}

test_prompt_endings() {
  new_env prompt_endings
  out=$(T3_WORKTREE_PROVIDER=p T3_WORKTREE_MODEL=m spawn feat/a --create --ending report --dry-run -- x)
  assert_contains "$out" "結果を要約して報告し" "report ending"
  assert_not_contains "$out" "PR <URL>" "no PR line for report"
  out=$(T3_WORKTREE_PROVIDER=p T3_WORKTREE_MODEL=m spawn feat/a --create --ending none --dry-run -- x)
  assert_not_contains "$out" "終わり方" "none ending"
  end_env
}

test_model_resolution_order() {
  new_env model_resolution_order
  # 1. caller thread via t3ctl caller-model
  out=$(T3CODE_THREAD_ID=self FAKE_CALLER_MODEL="$CLAUDE_SEL" T3_WORKTREE_PROVIDER=envp T3_WORKTREE_MODEL=envm \
    spawn feat/a --create --dry-run)
  assert_contains "$out" "MODEL: claudeAgent/claude-x effort=high (from caller thread self)" "caller wins over env"
  # 2. explicit flags win over the caller
  out=$(T3CODE_THREAD_ID=self FAKE_CALLER_MODEL="$CLAUDE_SEL" spawn feat/a --create --provider codex --model gpt-y --dry-run)
  assert_contains "$out" "MODEL: codex/gpt-y (from --model)" "flags win"
  # --model alone takes the caller's provider
  out=$(T3CODE_THREAD_ID=self FAKE_CALLER_MODEL="$CLAUDE_SEL" spawn feat/a --create --model claude-z --dry-run)
  assert_contains "$out" "MODEL: claudeAgent/claude-z (from --model)" "provider from caller"
  # 3. env when there is no caller (no t3ctl)
  out=$(T3_WORKTREE_T3CTL=none T3CODE_THREAD_ID=self T3_WORKTREE_PROVIDER=envp T3_WORKTREE_MODEL=envm spawn feat/a --create --dry-run)
  assert_contains "$out" "MODEL: envp/envm (from T3_WORKTREE_PROVIDER/T3_WORKTREE_MODEL)" "env fallback"
  # 4. nothing -> clear failure
  out=$(T3_WORKTREE_T3CTL=none spawn feat/a --create --dry-run); rc=$?
  assert_rc "$rc" 1 "fails without a model"
  assert_contains "$out" "モデルが決まりません" "explains"
  # --effort maps to reasoningEffort for codex and replaces effort for claude
  out=$(spawn feat/a --create --provider codex --model gpt-y --effort low --dry-run)
  assert_contains "$out" "reasoningEffort=low" "codex effort key"
  assert_contains "$out" "--option reasoningEffort=low" "passed to t3"
  out=$(T3CODE_THREAD_ID=self FAKE_CALLER_MODEL="$CLAUDE_SEL" spawn feat/a --create --effort low --dry-run)
  assert_contains "$out" "claudeAgent/claude-x effort=low" "claude effort replaced"
  assert_not_contains "$out" "effort=high" "old effort dropped"
  end_env
}

test_create_starts_thread_and_reports() {
  new_env create_starts_thread_and_reports
  out=$(T3_WORKTREE_PROVIDER=claudeAgent T3_WORKTREE_MODEL=m spawn feat/new-thing --create --role implement -- "go"); rc=$?
  assert_rc "$rc" 0 "spawn succeeds"
  wt=$(field "$out" WORKTREE)
  assert_eq "$(field "$out" THREAD)" "thread-1" "THREAD line"
  assert_eq "$(field "$out" BRANCH)" "feat/new-thing" "BRANCH line"
  assert_true "[[ '$wt' =~ /\.t3/worktrees/myrepo/feat-new-thing-[0-9a-f]{16}$ ]]" "worktree path has the 16-hex suffix ($wt)"
  assert_eq "$(field "$out" TITLE)" "myrepo-implement-feat-new-thing" "default title"
  assert_contains "$out" "MODEL: claudeAgent/m (from T3_WORKTREE_PROVIDER/T3_WORKTREE_MODEL)" "MODEL line"
  args=$(cat "$FAKE_STATE/start-args")
  assert_contains "$args" $'--worktree\norigin/main\n--branch\nfeat/new-thing' "base is origin/<default branch>"
  assert_eq "$(cat "$wt/.agent-role")" "implement" ".agent-role written"
  assert_eq "$(git -C "$wt" status --porcelain)" "" ".agent-role is ignored"
  assert_eq "$(grep -c '^\.agent-role$' "$(git rev-parse --git-common-dir)/info/exclude")" "1" "exclude entry"
  assert_eq "$(git diff --name-only HEAD -- .gitignore)" "" ".gitignore untouched"
  # a second spawn with a role does not duplicate the exclude entry
  T3_WORKTREE_PROVIDER=p T3_WORKTREE_MODEL=m spawn feat/other --create --role review >/dev/null
  assert_eq "$(grep -c '^\.agent-role$' "$(git rev-parse --git-common-dir)/info/exclude")" "1" "exclude stays idempotent"
  assert_contains "$(cat "$FAKE_STATE/sent-thread-1")" "go" "task sent after setup"
  end_env
}

test_create_drops_tracking_of_base() {
  new_env create_drops_tracking_of_base
  out=$(FAKE_T3_TRACK=1 T3_WORKTREE_PROVIDER=p T3_WORKTREE_MODEL=m spawn feat/a --create)
  wt=$(field "$out" WORKTREE)
  up=$(git -C "$wt" rev-parse --abbrev-ref '@{upstream}' 2>/dev/null || echo none)
  assert_eq "$up" "none" "new branch does not track origin/main"
  end_env
}

test_existing_sets_upstream() {
  new_env existing_sets_upstream
  out=$(T3_WORKTREE_PROVIDER=p T3_WORKTREE_MODEL=m spawn feat/existing --existing); rc=$?
  assert_rc "$rc" 0 "spawn --existing"
  wt=$(field "$out" WORKTREE)
  assert_eq "$(git -C "$wt" rev-parse --abbrev-ref '@{upstream}')" "origin/feat/existing" "upstream set"
  assert_eq "$(git -C "$wt" rev-parse HEAD)" "$(git rev-parse origin/feat/existing)" "HEAD at the remote branch"
  args=$(cat "$FAKE_STATE/start-args")
  assert_contains "$args" $'--worktree\norigin/feat/existing' "base is origin/<branch>"
  end_env
}

test_pr_resolves_branch_and_sets_upstream() {
  new_env pr_resolves_branch_and_sets_upstream
  out=$(FAKE_GH_PR_BRANCH=feat/existing T3_WORKTREE_PROVIDER=p T3_WORKTREE_MODEL=m spawn --pr 7 --role review --ending report); rc=$?
  assert_rc "$rc" 0 "spawn --pr"
  wt=$(field "$out" WORKTREE)
  assert_eq "$(field "$out" BRANCH)" "feat/existing" "branch from gh"
  assert_eq "$(git -C "$wt" rev-parse --abbrev-ref '@{upstream}')" "origin/feat/existing" "upstream set"
  out=$(FAKE_GH_PR_BRANCH=feat/existing T3_WORKTREE_PROVIDER=p T3_WORKTREE_MODEL=m spawn feat/other --pr 7); rc=$?
  assert_rc "$rc" 1 "branch mismatch with PR is refused"
  end_env
}

test_refuses_when_worktree_exists() {
  new_env refuses_when_worktree_exists
  T3_WORKTREE_PROVIDER=p T3_WORKTREE_MODEL=m spawn feat/existing --existing >/dev/null
  out=$(T3_WORKTREE_PROVIDER=p T3_WORKTREE_MODEL=m spawn feat/existing --existing); rc=$?
  assert_rc "$rc" 1 "second spawn refused"
  assert_contains "$out" "existing_worktree" "points to MCP existing_worktree"
  assert_eq "$(ls "$FAKE_STATE/threads" | wc -l | tr -d ' ')" "1" "no second thread started"
  # --create refuses a branch that already exists on origin
  out=$(T3_WORKTREE_PROVIDER=p T3_WORKTREE_MODEL=m spawn feat/existing --create --dry-run); rc=$?
  assert_rc "$rc" 1 "--create on an existing remote branch"
  # a mode is required
  out=$(T3_WORKTREE_PROVIDER=p T3_WORKTREE_MODEL=m spawn feat/x); rc=$?
  assert_rc "$rc" 1 "mode required"
  end_env
}

test_attach_second_thread() {
  new_env attach_second_thread
  T3_WORKTREE_PROVIDER=p T3_WORKTREE_MODEL=m spawn feat/existing --existing --role implement >/dev/null
  wt=$(source "$T3WT_SCRIPTS/t3wt-lib.sh"; t3wt_worktree_for_branch feat/existing)
  # without t3ctl support: points to MCP, starts nothing
  out=$(T3_WORKTREE_PROVIDER=p T3_WORKTREE_MODEL=m spawn feat/existing --attach); rc=$?
  assert_rc "$rc" 1 "--attach needs t3ctl spawn --existing-worktree"
  assert_contains "$out" "existing_worktree" "MCP fallback shown"
  # the refusal of a second worktree now points to --attach
  out=$(FAKE_T3CTL_ATTACH=1 T3_WORKTREE_PROVIDER=p T3_WORKTREE_MODEL=m spawn feat/existing --existing); rc=$?
  assert_rc "$rc" 1 "second worktree still refused"
  assert_contains "$out" "--attach" "suggests --attach"
  # refused while the first thread runs
  out=$(FAKE_T3CTL_ATTACH=1 T3_WORKTREE_PROVIDER=p T3_WORKTREE_MODEL=m spawn feat/existing --attach); rc=$?
  assert_rc "$rc" 1 "refused while a thread runs there"
  assert_contains "$out" "thread-1 (running)" "names the running thread"
  assert_true "[[ ! -f '$FAKE_STATE/t3ctl-spawn-args' ]]" "nothing started"
  jq '.status = "completed"' "$FAKE_STATE/threads/thread-1.json" >"$T/x" && mv "$T/x" "$FAKE_STATE/threads/thread-1.json"
  out=$(FAKE_T3CTL_ATTACH=1 T3_WORKTREE_PROVIDER=p T3_WORKTREE_MODEL=m spawn feat/existing --attach --role review --role-file roles/review.md --ending report -- "REVIEW-IT"); rc=$?
  assert_rc "$rc" 0 "--attach"
  assert_eq "$(field "$out" THREAD)" "thread-2" "thread id from t3ctl"
  assert_eq "$(field "$out" WORKTREE)" "$wt" "same worktree"
  assert_eq "$(field "$out" BRANCH)" "feat/existing" "branch"
  assert_eq "$(field "$out" TITLE)" "myrepo-review-feat-existing_host" "title from t3ctl"
  assert_eq "$(field "$out" SETUP)" "reused" "no setup"
  args=$(cat "$FAKE_STATE/t3ctl-spawn-args")
  assert_eq "$(sed -n 1,2p <<<"$args" | paste -sd' ')" "$wt --existing-worktree" "t3ctl spawn <wt> --existing-worktree"
  assert_contains "$args" $'--provider\np\n--model\nm' "env model passed"
  assert_contains "$args" "REVIEW-IT" "task passed"
  assert_contains "$args" "このスレッドの役割は \`review\`" "role in the prompt"
  assert_contains "$args" "書き換えない" ".agent-role left alone"
  assert_contains "$args" "結果を要約して報告" "ending"
  assert_eq "$(cat "$wt/.agent-role")" "implement" ".agent-role of the first thread kept"
  assert_eq "$(git worktree list | wc -l | tr -d ' ')" "2" "no new worktree"
  # from a T3 thread: t3ctl picks the caller's model itself
  jq '.status = "completed"' "$FAKE_STATE/threads/thread-2.json" >"$T/x" && mv "$T/x" "$FAKE_STATE/threads/thread-2.json"
  out=$(FAKE_T3CTL_ATTACH=1 T3CODE_THREAD_ID=self FAKE_CALLER_MODEL="$CLAUDE_SEL" spawn feat/existing --attach --effort low --dry-run); rc=$?
  assert_rc "$rc" 0 "dry-run"
  assert_contains "$out" "--existing-worktree" "dry-run shows the t3ctl command"
  assert_not_contains "$(head -1 <<<"$out")" "--model" "caller model left to t3ctl"
  assert_contains "$(head -1 <<<"$out")" "--effort low" "effort passed"
  # no worktree for the branch
  out=$(FAKE_T3CTL_ATTACH=1 T3_WORKTREE_PROVIDER=p T3_WORKTREE_MODEL=m spawn feat/none --attach); rc=$?
  assert_rc "$rc" 1 "--attach without a worktree"
  end_env
}

test_branch_never_from_folder_name() {
  new_env branch_never_from_folder_name
  root="$HOME/.t3/worktrees/myrepo"
  mkdir -p "$root"
  # folder name says feat-zzz, the checkout is feat/real
  git worktree add -q -b feat/real "$root/feat-zzz-0123456789abcdef" origin/main
  # shellcheck source=../scripts/t3wt-lib.sh
  got=$(source "$T3WT_SCRIPTS/t3wt-lib.sh"; t3wt_worktree_for_branch feat/real)
  assert_eq "$got" "$root/feat-zzz-0123456789abcdef" "found by branch"
  got=$(source "$T3WT_SCRIPTS/t3wt-lib.sh"; t3wt_worktree_for_branch feat/zzz)
  assert_eq "$got" "" "folder name is not a branch"
  out=$(T3_WORKTREE_PROVIDER=p T3_WORKTREE_MODEL=m spawn feat/zzz --create); rc=$?
  assert_rc "$rc" 0 "feat/zzz is free even though a folder is called feat-zzz-..."
  mon=$(bash "$T3WT_SCRIPTS/monitor-agents.sh" --json)
  assert_eq "$(jq -r --arg w "$root/feat-zzz-0123456789abcdef" '.[] | select(.worktree == $w) | .branch' <<<"$mon")" "feat/real" "monitor reads the branch from git"
  # works from inside a worktree too (main checkout via --git-common-dir)
  got=$(cd "$root/feat-zzz-0123456789abcdef" && source "$T3WT_SCRIPTS/t3wt-lib.sh" && echo "$MAIN_ROOT|$REPO_NAME")
  assert_eq "$got" "$REPO|myrepo" "MAIN_ROOT from inside a worktree"
  end_env
}
