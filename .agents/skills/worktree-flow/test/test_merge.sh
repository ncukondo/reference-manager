#!/usr/bin/env bash
# merge-pr.sh and the spawn wrappers, with fake gh / t3 / t3ctl.

# A pushed feature branch with a T3-style worktree and a task file on main.
setup_feature() { # <branch>
  local b="$1"
  mkdir -p spec/tasks
  echo "# Task" >spec/tasks/20261016-01-provider-omits-block.md
  echo "| Done |" >spec/tasks/ROADMAP.md
  git add spec && git commit -qm tasks && git push -q origin main 2>/dev/null
  out=$(FAKE_T3_START_STATUS=completed T3_WORKTREE_PROVIDER=p T3_WORKTREE_MODEL=m \
    bash "$T3WT_SCRIPTS/spawn-agent.sh" "$b" --create --setup none -- work 2>&1)
  WT=$(field "$out" WORKTREE)
  echo feature >"$WT/feature.txt"
  git -C "$WT" add feature.txt && git -C "$WT" commit -qm feature
  git -C "$WT" push -q -u origin "$b" 2>/dev/null
  HEAD_OID=$(git -C "$WT" rev-parse HEAD)
}

pr_json() { jq -nc --arg b "$1" --arg s "$2" --arg o "$3" '{headRefName: $b, state: $s, headRefOid: $o, baseRefName: "main"}'; }

test_merge_open_pr_full_cleanup() {
  new_env merge_open_pr_full_cleanup
  setup_feature feat/provider-omits-block
  out=$(FAKE_GH_PR_JSON="$(pr_json feat/provider-omits-block OPEN "$HEAD_OID")" \
        FAKE_GH_CHECKS='[{"name":"ci","bucket":"pass"}]' bash "$FLOW_SCRIPTS/merge-pr.sh" 5 2>&1); rc=$?
  assert_rc "$rc" 0 "merge-pr succeeds ($out)"
  assert_contains "$(cat "$FAKE_STATE/calls.log")" "gh pr merge 5 --squash" "merged with the default method"
  assert_true "[[ ! -d '$WT' ]]" "worktree removed"
  assert_true "! git show-ref --verify --quiet refs/heads/feat/provider-omits-block" "local branch deleted"
  assert_true "! git ls-remote --exit-code --heads origin feat/provider-omits-block >/dev/null" "remote branch deleted"
  assert_true "[[ -f spec/tasks/completed/20261016-01-provider-omits-block.md ]]" "task file moved"
  assert_contains "$(git status --porcelain)" "R  spec/tasks/20261016-01-provider-omits-block.md -> spec/tasks/completed/" "moved with git mv, not committed"
  assert_contains "$out" "spec/tasks/ROADMAP.md" "roadmap reminder"
  end_env
}

test_merge_method_from_config_and_flag() {
  new_env merge_method_from_config_and_flag
  setup_feature feat/x
  mkdir -p .agents && printf 'merge_method = "rebase"\n' >.agents/worktree-flow.toml
  FAKE_GH_PR_JSON="$(pr_json feat/x OPEN "$HEAD_OID")" bash "$FLOW_SCRIPTS/merge-pr.sh" 6 --no-task >/dev/null 2>&1
  assert_contains "$(cat "$FAKE_STATE/calls.log")" "gh pr merge 6 --rebase" "config method (no checks = pass)"
  end_env
}

test_merge_stops_on_ci_failure_and_closed() {
  new_env merge_stops_on_ci_failure_and_closed
  setup_feature feat/x
  out=$(FAKE_GH_PR_JSON="$(pr_json feat/x OPEN "$HEAD_OID")" \
        FAKE_GH_CHECKS='[{"name":"ci","bucket":"fail"}]' bash "$FLOW_SCRIPTS/merge-pr.sh" 7 2>&1); rc=$?
  assert_rc "$rc" 1 "CI failure stops"
  assert_not_contains "$(cat "$FAKE_STATE/calls.log")" "gh pr merge" "not merged"
  assert_true "[[ -d '$WT' ]]" "worktree kept"
  out=$(FAKE_GH_PR_JSON="$(pr_json feat/x OPEN "$HEAD_OID")" FLOW_CI_INTERVAL=0 \
        FAKE_GH_CHECKS='[{"name":"ci","bucket":"pending"}]' bash "$FLOW_SCRIPTS/merge-pr.sh" 7 --ci-timeout 1 2>&1); rc=$?
  assert_rc "$rc" 1 "pending CI times out"
  out=$(FAKE_GH_PR_JSON="$(pr_json feat/x CLOSED "$HEAD_OID")" bash "$FLOW_SCRIPTS/merge-pr.sh" 7 2>&1); rc=$?
  assert_rc "$rc" 1 "closed PR stops"
  assert_true "[[ -d '$WT' ]]" "worktree kept"
  end_env
}

test_merge_already_merged_remote_gone() {
  new_env merge_already_merged_remote_gone
  setup_feature feat/provider-omits-block
  # GitHub already merged (squash) and deleted the branch; local tip is the PR head.
  git push -q origin --delete feat/provider-omits-block 2>/dev/null
  git fetch -q --prune origin
  out=$(FAKE_GH_PR_JSON="$(pr_json feat/provider-omits-block MERGED "$HEAD_OID")" bash "$FLOW_SCRIPTS/merge-pr.sh" 8 2>&1); rc=$?
  assert_rc "$rc" 0 "cleanup succeeds ($out)"
  assert_not_contains "$(cat "$FAKE_STATE/calls.log")" "gh pr merge" "no second merge"
  assert_true "! git show-ref --verify --quiet refs/heads/feat/provider-omits-block" "local branch deleted (tip == merged head)"
  end_env
}

test_merge_keeps_dirty_worktree() {
  new_env merge_keeps_dirty_worktree
  setup_feature feat/x
  echo wip >"$WT/wip.txt"
  out=$(FAKE_GH_PR_JSON="$(pr_json feat/x OPEN "$HEAD_OID")" bash "$FLOW_SCRIPTS/merge-pr.sh" 9 --no-task 2>&1); rc=$?
  assert_rc "$rc" 1 "reports incomplete cleanup"
  assert_contains "$(cat "$FAKE_STATE/calls.log")" "gh pr merge 9" "merge itself happened"
  assert_true "[[ -f '$WT/wip.txt' ]]" "uncommitted work kept"
  out=$(FAKE_GH_PR_JSON="$(pr_json feat/x MERGED "$HEAD_OID")" bash "$FLOW_SCRIPTS/merge-pr.sh" 9 --no-task --force-worktree 2>&1); rc=$?
  assert_rc "$rc" 0 "--force-worktree cleans up"
  assert_true "[[ ! -d '$WT' ]]" "worktree removed"
  end_env
}

test_merge_dry_run_changes_nothing() {
  new_env merge_dry_run_changes_nothing
  setup_feature feat/provider-omits-block
  out=$(FAKE_GH_PR_JSON="$(pr_json feat/provider-omits-block OPEN "$HEAD_OID")" bash "$FLOW_SCRIPTS/merge-pr.sh" 10 --dry-run 2>&1); rc=$?
  assert_rc "$rc" 0 "dry run"
  assert_contains "$out" "[dry-run] gh pr merge 10 --squash" "shows the merge"
  assert_not_contains "$(cat "$FAKE_STATE/calls.log")" "gh pr merge" "no merge"
  assert_true "[[ -d '$WT' ]]" "worktree kept"
  assert_true "[[ -f spec/tasks/20261016-01-provider-omits-block.md ]]" "task file kept"
  end_env
}

test_spawn_worker_and_reviewer() {
  new_env spawn_worker_and_reviewer
  mkdir -p spec && touch spec/README.md
  out=$(T3_WORKTREE_PROVIDER=p T3_WORKTREE_MODEL=m bash "$FLOW_SCRIPTS/spawn-worker.sh" feat/foo foo-kw --scope "Steps 1 and 2 only" --dry-run 2>&1); rc=$?
  assert_rc "$rc" 0 "spawn-worker dry run"
  assert_contains "$out" "--branch feat/foo" "branch"
  assert_contains "$out" '`*foo-kw*.md`' "task keyword"
  assert_contains "$out" "spec/README.md" "spec entry"
  assert_contains "$out" "担当範囲: Steps 1 and 2 only" "scope"
  assert_contains "$out" "worktree-flow/roles/implement.md" "bundled role file"
  assert_contains "$out" "PR <URL>, head <SHA>, checks <状態>" "worker ending"
  out=$(FAKE_GH_PR_BRANCH=feat/existing T3_WORKTREE_PROVIDER=p T3_WORKTREE_MODEL=m bash "$FLOW_SCRIPTS/spawn-reviewer.sh" 12 --dry-run 2>&1); rc=$?
  assert_rc "$rc" 0 "spawn-reviewer dry run"
  assert_contains "$out" "--worktree origin/feat/existing" "reviews the PR branch"
  assert_contains "$out" "--title myrepo-review-12" "title"
  assert_contains "$out" "結果を要約して報告し" "report ending"
  assert_not_contains "$out" "PR <URL>" "no PR ending for reviewers"
  end_env
}

test_spawn_worker_respects_max_workers() {
  new_env spawn_worker_respects_max_workers
  mkdir -p .agents && printf 'max_workers = 1\nsetup = "none"\n' >.agents/worktree-flow.toml
  printf 'setup = "none"\n' >.agents/t3-worktree.toml
  T3_WORKTREE_PROVIDER=p T3_WORKTREE_MODEL=m bash "$FLOW_SCRIPTS/spawn-worker.sh" feat/one one >/dev/null 2>&1
  out=$(T3_WORKTREE_PROVIDER=p T3_WORKTREE_MODEL=m bash "$FLOW_SCRIPTS/spawn-worker.sh" feat/two two 2>&1); rc=$?
  assert_rc "$rc" 4 "second worker refused at the limit"
  assert_contains "$out" "max_workers = 1" "explains"
  for f in "$FAKE_STATE"/threads/*.json; do jq '.status = "completed"' "$f" >"$f.tmp" && mv "$f.tmp" "$f"; done
  out=$(T3_WORKTREE_PROVIDER=p T3_WORKTREE_MODEL=m bash "$FLOW_SCRIPTS/spawn-worker.sh" feat/two two 2>&1); rc=$?
  assert_rc "$rc" 0 "starts once the first one has finished"
  end_env
}
