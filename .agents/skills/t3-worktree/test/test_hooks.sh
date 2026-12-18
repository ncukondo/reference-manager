#!/usr/bin/env bash
# hooks: validate-worktree-path, check-worker-launch, block-force-push.

hook_input() { jq -nc --arg c "$1" --arg d "$2" '{tool_input: {command: $c}, cwd: $d}'; }

validate() { # <command> <cwd> [project-dir]
  hook_input "$1" "$2" | CLAUDE_PROJECT_DIR="${3:-$2}" bash "$T3WT_HOOKS/validate-worktree-path.sh" 2>&1
}

test_validate_worktree_path_from_inside_worktree() {
  new_env validate_worktree_path_from_inside_worktree
  root="$HOME/.t3/worktrees/myrepo"
  mkdir -p "$root"
  git worktree add -q -b feat/x "$root/feat-x-1263aac45c441b46" origin/main
  wt="$root/feat-x-1263aac45c441b46"
  out=$(validate "git worktree add $root/feat-y-0000000000000001 -b feat/y" "$wt"); rc=$?
  assert_rc "$rc" 0 "allowed under ~/.t3/worktrees/<main repo name> from inside a worktree ($out)"
  out=$(validate "git worktree add ~/.t3/worktrees/myrepo/z -b z" "$wt"); rc=$?
  assert_rc "$rc" 0 "tilde path allowed"
  out=$(validate "git worktree add $HOME/.t3/worktrees/feat-x-1263aac45c441b46/y -b y" "$wt"); rc=$?
  assert_rc "$rc" 2 "worktree folder name is not the repo name"
  out=$(validate "git worktree add ../../sibling -b s" "$wt"); rc=$?
  assert_rc "$rc" 2 "relative path outside blocked"
  assert_contains "$out" "$root" "message names the allowed root"
  out=$(validate "cd /tmp && git -C $REPO worktree add -b q /tmp/q origin/main" "$REPO"); rc=$?
  assert_rc "$rc" 2 "-b before the path, git -C form"
  out=$(validate "git add . && git commit -m 'worktree add docs'" "$REPO"); rc=$?
  assert_rc "$rc" 0 "unrelated git add is not treated as worktree add"
  out=$(validate "ls" "$REPO"); rc=$?
  assert_rc "$rc" 0 "other commands pass"
  # extra roots from the config (read from the main checkout)
  mkdir -p .agents; printf 'extra_allowed_worktree_roots = "~/.herdr/worktrees/myrepo"\n' >.agents/t3-worktree.toml
  out=$(validate "git worktree add $HOME/.herdr/worktrees/myrepo/a -b a" "$wt"); rc=$?
  assert_rc "$rc" 0 "extra root allowed"
  end_env
}

test_check_worker_launch() {
  new_env check_worker_launch
  root="$HOME/.t3/worktrees/myrepo"
  mkdir -p "$root"
  git worktree add -q -b feat/x "$root/feat-x-1263aac45c441b46" origin/main
  wt="$root/feat-x-1263aac45c441b46"
  out=$(CLAUDE_PROJECT_DIR="$wt" bash "$T3WT_HOOKS/check-worker-launch.sh")
  assert_eq "$(jq -r .continue <<<"$out" 2>/dev/null)" "false" "manual launch in a T3 worktree is stopped"
  assert_contains "$out" "spawn-agent.sh" "guidance"
  out=$(CLAUDE_PROJECT_DIR="$wt" T3CODE_THREAD_ID=t1 bash "$T3WT_HOOKS/check-worker-launch.sh")
  assert_eq "$out" "" "T3 thread passes"
  out=$(CLAUDE_PROJECT_DIR="$wt" CLAUDE_WORKER_ID=w bash "$T3WT_HOOKS/check-worker-launch.sh")
  assert_eq "$out" "" "herdr worker passes"
  out=$(CLAUDE_PROJECT_DIR="$REPO" bash "$T3WT_HOOKS/check-worker-launch.sh")
  assert_eq "$out" "" "main checkout passes"
  git worktree add -q -b feat/o "$T/other-place" origin/main
  out=$(CLAUDE_PROJECT_DIR="$T/other-place" bash "$T3WT_HOOKS/check-worker-launch.sh")
  assert_eq "$out" "" "worktree outside the T3 roots passes"
  end_env
}

test_block_force_push() {
  new_env block_force_push
  for c in "git push --force" "git push -f origin x" "git push --force-with-lease" "git push --force-with-lease=main:abc origin main" \
           "git push --force-if-includes origin x" "git push origin +feat/x" "git -C /r push --force"; do
    hook_input "$c" "$REPO" | bash "$T3WT_HOOKS/block-force-push.sh" 2>/dev/null; rc=$?
    assert_rc "$rc" 2 "blocked: $c"
  done
  for c in "git push" "git push -u origin feat/x" "git status" "git push origin feat/x-f"; do
    hook_input "$c" "$REPO" | bash "$T3WT_HOOKS/block-force-push.sh" 2>/dev/null; rc=$?
    assert_rc "$rc" 0 "allowed: $c"
  done
  end_env
}

test_config_parsing() {
  new_env config_parsing
  mkdir -p .agents
  cat >.agents/t3-worktree.toml <<'TOML'
# comment
setup = "npm ci && npm run build"   # trailing comment
worktree_root = "~/wt/myrepo"
  spaced   =   plain-value  # x
TOML
  got=$(source "$T3WT_SCRIPTS/t3wt-lib.sh"; t3wt_config_get setup)
  assert_eq "$got" "npm ci && npm run build" "quoted value with &&"
  got=$(source "$T3WT_SCRIPTS/t3wt-lib.sh"; t3wt_config_get spaced)
  assert_eq "$got" "plain-value" "unquoted value"
  got=$(source "$T3WT_SCRIPTS/t3wt-lib.sh"; t3wt_config_get missing dflt)
  assert_eq "$got" "dflt" "default"
  got=$(source "$T3WT_SCRIPTS/t3wt-lib.sh"; t3wt_worktree_root)
  assert_eq "$got" "$HOME/wt/myrepo" "worktree_root with ~"
  rm .agents/t3-worktree.toml
  mkdir -p .claude; printf 'setup = "project"\n' >.claude/t3-worktree.toml
  got=$(source "$T3WT_SCRIPTS/t3wt-lib.sh"; t3wt_config_get setup)
  assert_eq "$got" "project" ".claude/ fallback"
  end_env
}
