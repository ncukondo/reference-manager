#!/usr/bin/env bash
# hooks/ensure-setup.sh: the SessionStart safety net.

ensure() { CLAUDE_PROJECT_DIR="$1" bash "$T3WT_HOOKS/ensure-setup.sh" 2>&1; }

make_wt() { # <branch> -> path of a linked worktree under the T3 root
  local root="$HOME/.t3/worktrees/myrepo"
  mkdir -p "$root"
  git worktree add -q -b "$1" "$root/${1//\//-}-00000000000000ab" origin/main
  printf '%s\n' "$root/${1//\//-}-00000000000000ab"
}

test_ensure_setup_runs_once_in_linked_worktree() {
  new_env ensure_setup_runs_once_in_linked_worktree
  mkdir -p .agents; printf 'setup = "echo hi > made.txt"\n' >.agents/t3-worktree.toml
  wt=$(make_wt feat/ui)
  gd=$(git -C "$wt" rev-parse --path-format=absolute --git-dir)
  out=$(ensure "$wt"); rc=$?
  assert_rc "$rc" 0 "hook exits 0"
  assert_true "[[ -f '$wt/made.txt' ]]" "setup ran in the worktree"
  assert_true "[[ -f '$gd/t3-worktree-setup-done' ]]" "marker written"
  assert_contains "$out" "準備（echo hi > made.txt）を実行しました" "note for the agent"
  rm "$wt/made.txt"
  out=$(ensure "$wt")
  assert_true "[[ ! -f '$wt/made.txt' ]]" "second session does not rerun"
  assert_eq "$out" "" "silent when already prepared"
  end_env
}

test_ensure_setup_skips_main_checkout() {
  new_env ensure_setup_skips_main_checkout
  mkdir -p .agents; printf 'setup = "echo hi > made.txt"\n' >.agents/t3-worktree.toml
  out=$(ensure "$REPO")
  assert_true "[[ ! -f '$REPO/made.txt' ]]" "not run in the main checkout"
  assert_true "[[ ! -f '$REPO/.git/t3-worktree-setup-done' ]]" "no marker in the main git dir"
  end_env
}

test_ensure_setup_skips_after_spawn() {
  new_env ensure_setup_skips_after_spawn
  mkdir -p .agents; printf 'setup = "echo run >> count.txt"\n' >.agents/t3-worktree.toml
  out=$(FAKE_T3_START_STATUS=completed T3_WORKTREE_PROVIDER=p T3_WORKTREE_MODEL=m bash "$T3WT_SCRIPTS/spawn-agent.sh" feat/a --create 2>&1)
  wt=$(field "$out" WORKTREE)
  ensure "$wt" >/dev/null
  assert_eq "$(wc -l <"$wt/count.txt" | tr -d ' ')" "1" "setup ran exactly once (spawn), hook skipped"
  end_env
}

test_ensure_setup_failure_does_not_block() {
  new_env ensure_setup_failure_does_not_block
  mkdir -p .agents; printf 'setup = "echo broken >&2; exit 5"\n' >.agents/t3-worktree.toml
  wt=$(make_wt feat/bad)
  gd=$(git -C "$wt" rev-parse --path-format=absolute --git-dir)
  out=$(ensure "$wt"); rc=$?
  assert_rc "$rc" 0 "never blocks"
  assert_not_contains "$out" '"continue"' "no stop JSON"
  assert_contains "$out" "$gd/t3-worktree-setup.log" "points to the log"
  assert_true "[[ ! -f '$gd/t3-worktree-setup-done' ]]" "no marker after failure"
  assert_contains "$(cat "$gd/t3-worktree-setup.log")" "broken" "output logged"
  end_env
}

test_ensure_setup_waits_for_lock() {
  new_env ensure_setup_waits_for_lock
  mkdir -p .agents; printf 'setup = "echo hi > made.txt"\n' >.agents/t3-worktree.toml
  wt=$(make_wt feat/lock)
  gd=$(git -C "$wt" rev-parse --path-format=absolute --git-dir)
  sleep 30 & holder=$!
  mkdir "$gd/t3-worktree-setup.lock"; echo "$holder" >"$gd/t3-worktree-setup.lock/pid"
  out=$(T3_WORKTREE_SETUP_LOCK_TIMEOUT=1 ensure "$wt"); rc=$?
  assert_rc "$rc" 0 "never blocks"
  assert_contains "$out" "準備中のまま" "reports the busy lock"
  assert_true "[[ ! -f '$wt/made.txt' ]]" "did not run concurrently"
  kill "$holder" 2>/dev/null; wait "$holder" 2>/dev/null
  out=$(ensure "$wt")
  assert_true "[[ -f '$wt/made.txt' ]]" "stale lock of a dead process is taken over"
  end_env
}

test_ensure_setup_none_and_no_lockfile() {
  new_env ensure_setup_none_and_no_lockfile
  mkdir -p .agents; printf 'setup = "none"\n' >.agents/t3-worktree.toml
  wt=$(make_wt feat/none)
  out=$(ensure "$wt"); rc=$?
  assert_rc "$rc" 0 "ok"
  assert_eq "$out" "" "nothing to say"
  printf 'setup = "project"\n' >.agents/t3-worktree.toml
  wt2=$(make_wt feat/proj)
  out=$(ensure "$wt2"); rc=$?
  assert_rc "$rc" 0 "project mode does not block"
  assert_contains "$out" "setup の設定が使えません" "reports the bad config"
  end_env
}
