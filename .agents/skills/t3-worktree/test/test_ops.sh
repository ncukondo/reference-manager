#!/usr/bin/env bash
# remove-worktree / monitor / wait / send / kill.

spawn_ok() { T3_WORKTREE_PROVIDER=p T3_WORKTREE_MODEL=m bash "$T3WT_SCRIPTS/spawn-agent.sh" "$@" 2>/dev/null; }

test_remove_refuses_dirty_worktree() {
  new_env remove_refuses_dirty_worktree
  wt=$(field "$(spawn_ok feat/existing --existing --role implement)" WORKTREE)
  echo junk >"$wt/untracked.txt"
  out=$(bash "$T3WT_SCRIPTS/remove-worktree.sh" feat/existing --delete-branch 2>&1); rc=$?
  assert_rc "$rc" 1 "dirty worktree refused"
  assert_contains "$out" "untracked.txt" "lists the change"
  assert_true "[[ -d '$wt' ]]" "worktree kept"
  assert_true "git show-ref --verify --quiet refs/heads/feat/existing" "branch kept"
  out=$(bash "$T3WT_SCRIPTS/remove-worktree.sh" feat/existing --force --delete-branch 2>&1); rc=$?
  assert_rc "$rc" 0 "--force removes"
  assert_true "[[ ! -d '$wt' ]]" "worktree gone"
  assert_true "! git show-ref --verify --quiet refs/heads/feat/existing" "local branch deleted"
  assert_true "git show-ref --verify --quiet refs/remotes/origin/feat/existing" "remote branch untouched"
  end_env
}

test_remove_ignores_agent_role_and_interrupts_threads() {
  new_env remove_ignores_agent_role_and_interrupts_threads
  out=$(spawn_ok feat/existing --existing --role implement)
  wt=$(field "$out" WORKTREE); th=$(field "$out" THREAD)
  assert_true "[[ -f '$wt/.agent-role' ]]" ".agent-role present"
  out=$(bash "$T3WT_SCRIPTS/remove-worktree.sh" feat/existing 2>&1); rc=$?
  assert_rc "$rc" 0 ".agent-role does not make it dirty"
  assert_contains "$(cat "$FAKE_STATE/calls.log")" "t3ctl interrupt $th" "running thread interrupted"
  assert_contains "$out" "t3_thread_organize" "archive hint without t3ctl archive"
  assert_true "git show-ref --verify --quiet refs/heads/feat/existing" "branch kept without --delete-branch"
  end_env
}

test_remove_uses_t3ctl_archive_when_available() {
  new_env remove_uses_t3ctl_archive_when_available
  th=$(field "$(spawn_ok feat/existing --existing)" THREAD)
  out=$(FAKE_T3CTL_ARCHIVE=1 bash "$T3WT_SCRIPTS/remove-worktree.sh" feat/existing 2>&1)
  assert_contains "$(cat "$FAKE_STATE/calls.log")" "t3ctl archive $th" "t3ctl archive used"
  assert_not_contains "$out" "t3_thread_organize" "no MCP hint"
  end_env
}

test_remove_keeps_unpushed_branch() {
  new_env remove_keeps_unpushed_branch
  wt=$(field "$(spawn_ok feat/local --create)" WORKTREE)
  echo y >"$wt/y.txt"; git -C "$wt" add y.txt; git -C "$wt" commit -qm y
  out=$(bash "$T3WT_SCRIPTS/remove-worktree.sh" feat/local --delete-branch 2>&1); rc=$?
  assert_rc "$rc" 1 "unpushed branch kept"
  assert_true "git show-ref --verify --quiet refs/heads/feat/local" "branch still there"
  assert_true "[[ ! -d '$wt' ]]" "clean worktree removed anyway"
  bash "$T3WT_SCRIPTS/remove-worktree.sh" feat/local --delete-branch --force >/dev/null 2>&1
  assert_true "! git show-ref --verify --quiet refs/heads/feat/local" "--force deletes it"
  end_env
}

test_remove_refuses_from_inside() {
  new_env remove_refuses_from_inside
  wt=$(field "$(spawn_ok feat/existing --existing)" WORKTREE)
  out=$(cd "$wt" && bash "$T3WT_SCRIPTS/remove-worktree.sh" feat/existing 2>&1); rc=$?
  assert_rc "$rc" 1 "refused from inside"
  assert_true "[[ -d '$wt' ]]" "kept"
  end_env
}

test_monitor_lists_threads_and_orphans() {
  new_env monitor_lists_threads_and_orphans
  out=$(spawn_ok feat/existing --existing); th=$(field "$out" THREAD)
  root="$HOME/.t3/worktrees/myrepo"
  git worktree add -q -b feat/orphan "$root/feat-orphan-00000000000000aa" origin/main
  git worktree add -q -b feat/elsewhere "$T/elsewhere" origin/main
  json=$(bash "$T3WT_SCRIPTS/monitor-agents.sh" --json)
  assert_eq "$(jq -r --arg t "$th" '.[] | select(.threadId == $t) | "\(.state) \(.branch)"' <<<"$json")" "running feat/existing" "thread row"
  assert_eq "$(jq -r '.[] | select(.state == "no-thread") | .branch' <<<"$json")" "feat/orphan" "orphan under the T3 root only"
  jq '.status = "completed" | .pendingRequestCount = 1' "$FAKE_STATE/threads/$th.json" >"$T/x" && mv "$T/x" "$FAKE_STATE/threads/$th.json"
  json=$(bash "$T3WT_SCRIPTS/monitor-agents.sh" --json)
  assert_eq "$(jq -r --arg t "$th" '.[] | select(.threadId == $t) | .state' <<<"$json")" "waiting-approval" "pending request shows as waiting-approval"
  table=$(bash "$T3WT_SCRIPTS/monitor-agents.sh")
  assert_contains "$table" "THREAD" "table header"
  # extra roots count too
  mkdir -p .agents; printf 'extra_allowed_worktree_roots = "%s"\n' "$T" >.agents/t3-worktree.toml
  json=$(bash "$T3WT_SCRIPTS/monitor-agents.sh" --json)
  assert_contains "$(jq -r '[.[] | select(.state == "no-thread") | .branch] | join(",")' <<<"$json")" "feat/elsewhere" "extra root"
  end_env
}

test_wait_agents_states_and_timeout() {
  new_env wait_agents_states_and_timeout
  th=$(field "$(spawn_ok feat/existing --existing)" THREAD)
  out=$(bash "$T3WT_SCRIPTS/wait-agents.sh" "$th" --timeout 1); rc=$?
  assert_rc "$rc" 2 "running thread -> timeout exit 2 (t3ctl)"
  out=$(T3_WORKTREE_T3CTL=none bash "$T3WT_SCRIPTS/wait-agents.sh" "$th" --timeout 1 --interval 1); rc=$?
  assert_rc "$rc" 2 "running thread -> timeout exit 2 (t3 CLI)"
  jq '.status = "completed"' "$FAKE_STATE/threads/$th.json" >"$T/x" && mv "$T/x" "$FAKE_STATE/threads/$th.json"
  out=$(bash "$T3WT_SCRIPTS/wait-agents.sh" "$th"); rc=$?
  assert_rc "$rc" 0 "completed -> 0 (t3ctl)"
  assert_contains "$out" "$th  completed" "state reported"
  out=$(T3_WORKTREE_T3CTL=none bash "$T3WT_SCRIPTS/wait-agents.sh" "$th"); rc=$?
  assert_rc "$rc" 0 "completed -> 0 (t3 CLI)"
  assert_contains "$out" "$th  completed" "state reported (t3 CLI)"
  out=$(bash "$T3WT_SCRIPTS/wait-agents.sh" 2>&1); rc=$?
  assert_rc "$rc" 1 "usage error"
  end_env
}

test_wait_agents_exit_status() {
  new_env wait_agents_exit_status
  a=$(field "$(spawn_ok feat/existing --existing)" THREAD)
  b=$(field "$(spawn_ok feat/other --create)" THREAD)
  set_status() { jq --arg s "$2" '.status = $s' "$FAKE_STATE/threads/$1.json" >"$T/x" && mv "$T/x" "$FAKE_STATE/threads/$1.json"; }
  for mode in new-t3ctl old-t3ctl no-t3ctl; do
    run() {
      case "$mode" in
        new-t3ctl) FAKE_T3CTL_EXIT_STATUS=1 bash "$T3WT_SCRIPTS/wait-agents.sh" "$@" --interval 1 ;;
        old-t3ctl) bash "$T3WT_SCRIPTS/wait-agents.sh" "$@" --interval 1 ;;
        no-t3ctl) T3_WORKTREE_T3CTL=none bash "$T3WT_SCRIPTS/wait-agents.sh" "$@" --interval 1 ;;
      esac
    }
    set_status "$a" completed; set_status "$b" completed
    run "$a" "$b" --exit-status >/dev/null; assert_rc $? 0 "all completed -> 0 ($mode)"
    set_status "$b" failed
    run "$a" "$b" --exit-status >/dev/null; assert_rc $? 3 "one failed -> 3 ($mode)"
    run "$a" "$b" >/dev/null; assert_rc $? 0 "without --exit-status, failed is still 0 ($mode)"
    set_status "$b" interrupted
    run "$a" "$b" --exit-status >/dev/null; assert_rc $? 3 "interrupted -> 3 ($mode)"
    set_status "$a" waiting
    out=$(run "$a" "$b" --exit-status); assert_rc $? 4 "waiting beats failed -> 4 ($mode)"
    assert_contains "$out" "$a  waiting" "state line ($mode)"
    set_status "$a" running
    run "$a" "$b" --exit-status --timeout 1 >/dev/null; assert_rc $? 2 "timeout still 2 ($mode)"
  done
  calls=$(grep -c -- 'wait .*--exit-status' "$FAKE_STATE/calls.log" || true)
  assert_true "[[ $calls -gt 0 ]]" "passes --exit-status to a t3ctl that has it"
  end_env
}

test_send_and_fresh() {
  new_env send_and_fresh
  th=$(field "$(spawn_ok feat/existing --existing)" THREAD)
  out=$(bash "$T3WT_SCRIPTS/send-to-agent.sh" "$th" "hello there" 2>&1); rc=$?
  assert_rc "$rc" 0 "send via t3ctl"
  assert_eq "$(cat "$FAKE_STATE/sent-$th")" "hello there" "text delivered"
  rm -f "$FAKE_STATE/sent-$th"
  out=$(T3_WORKTREE_T3CTL=none bash "$T3WT_SCRIPTS/send-to-agent.sh" "$th" "via cli" 2>&1); rc=$?
  assert_rc "$rc" 0 "send via t3 CLI"
  assert_eq "$(cat "$FAKE_STATE/sent-$th")" "via cli" "text delivered (t3)"
  rm -f "$FAKE_STATE/sent-$th"
  out=$(bash "$T3WT_SCRIPTS/send-to-agent.sh" "$th" "start over" --fresh 2>&1); rc=$?
  assert_rc "$rc" 2 "--fresh not possible via CLI"
  assert_contains "$out" '"freshContext":true' "MCP call printed"
  assert_true "[[ ! -f '$FAKE_STATE/sent-$th' ]]" "nothing sent"
  end_env
}

test_kill_agent() {
  new_env kill_agent
  th=$(field "$(spawn_ok feat/existing --existing)" THREAD)
  out=$(bash "$T3WT_SCRIPTS/kill-agent.sh" "$th" 2>&1); rc=$?
  assert_rc "$rc" 0 "interrupt ok"
  assert_eq "$(jq -r .status "$FAKE_STATE/threads/$th.json")" "interrupted" "interrupted"
  assert_contains "$out" "t3_thread_organize" "archive hint"
  out=$(T3_WORKTREE_T3CTL=none bash "$T3WT_SCRIPTS/kill-agent.sh" "$th" 2>&1); rc=$?
  assert_rc "$rc" 1 "no t3ctl -> cannot interrupt"
  assert_contains "$out" "t3_thread_interrupt" "MCP interrupt hint"
  end_env
}
