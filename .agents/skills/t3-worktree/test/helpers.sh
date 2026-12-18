#!/usr/bin/env bash
# Test helpers: a throwaway repo with a bare remote, fake t3/t3ctl/gh on PATH.
# Everything lives in a fresh temp dir; HOME points into it, so the real
# ~/.t3 and ~/.claude are never touched.

T3WT_TEST_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
T3WT_SCRIPTS="$(cd "$T3WT_TEST_DIR/../scripts" && pwd)"
T3WT_HOOKS="$(cd "$T3WT_TEST_DIR/../hooks" && pwd)"
T3WT_FAKES="$T3WT_TEST_DIR/fakes"

PASS=0
FAIL=0
CURRENT_TEST=""

ok() { PASS=$((PASS + 1)); }
ng() { FAIL=$((FAIL + 1)); echo "  FAIL [$CURRENT_TEST] $*"; }

assert_eq() { [[ "$1" == "$2" ]] && ok || ng "${3:-}: expected [$2], got [$1]"; }
assert_contains() { [[ "$1" == *"$2"* ]] && ok || ng "${3:-}: [$2] not found in: ${1:0:600}"; }
assert_not_contains() { [[ "$1" != *"$2"* ]] && ok || ng "${3:-}: [$2] unexpectedly found in: ${1:0:600}"; }
assert_rc() { [[ "$1" == "$2" ]] && ok || ng "${3:-}: exit code $1, expected $2"; }
assert_true() { if eval "$1"; then ok; else ng "${2:-$1}"; fi; }

# new_env: fresh scratch dir, repo "myrepo" with origin, PATH with fakes.
# Sets: T (scratch), REPO (main checkout), REMOTE, FAKE_STATE, HOME
new_env() {
  CURRENT_TEST="$1"
  T="$(mktemp -d "${TMPDIR:-/tmp}/t3wt-test.XXXXXX")"
  export HOME="$T/home"
  export FAKE_STATE="$T/state"
  mkdir -p "$HOME" "$FAKE_STATE"
  export PATH="$T3WT_FAKES:$ORIG_PATH"
  export GIT_CONFIG_GLOBAL="$T/gitconfig"
  git config --file "$GIT_CONFIG_GLOBAL" user.name tester
  git config --file "$GIT_CONFIG_GLOBAL" user.email tester@example.com
  git config --file "$GIT_CONFIG_GLOBAL" init.defaultBranch main
  unset T3CODE_THREAD_ID CLAUDE_WORKER_ID T3_WORKTREE_PROVIDER T3_WORKTREE_MODEL T3_WORKTREE_T3CTL \
    FAKE_CALLER_MODEL FAKE_T3CTL_ARCHIVE FAKE_T3CTL_ATTACH FAKE_T3_TRACK FAKE_GH_PR_BRANCH FAKE_GH_PR_JSON FAKE_GH_CHECKS \
    FAKE_GH_MERGE_FAIL CLAUDE_PROJECT_DIR FAKE_T3_START_STATUS FAKE_SETUP_FAIL
  export T3_WORKTREE_POLL=5 T3_WORKTREE_POLL_INTERVAL=0 T3_WORKTREE_STANDBY_TIMEOUT=1

  REMOTE="$T/remote.git"
  REPO="$HOME/src/myrepo"
  git init -q --bare "$REMOTE"
  mkdir -p "$REPO"
  git -C "$REPO" init -q
  echo '{}' >"$REPO/package-lock.json"
  echo "# myrepo" >"$REPO/README.md"
  git -C "$REPO" add -A
  git -C "$REPO" commit -qm init
  git -C "$REPO" remote add origin "$REMOTE"
  git -C "$REPO" push -q -u origin main 2>/dev/null
  git -C "$REPO" remote set-head origin main
  # an existing remote branch
  git -C "$REPO" checkout -qb feat/existing
  echo x >"$REPO/x.txt"; git -C "$REPO" add x.txt; git -C "$REPO" commit -qm x
  git -C "$REPO" push -q origin feat/existing 2>/dev/null
  git -C "$REPO" checkout -q main
  git -C "$REPO" branch -qD feat/existing
  REPO="$(cd "$REPO" && pwd -P)"
  cd "$REPO"
}

end_env() {
  cd /
  rm -rf "$T"
}

# field <output> <KEY>  -> value of the "KEY: value" line
field() { sed -n "s/^$2: //p" <<<"$1" | head -1; }

summary() {
  echo "passed: $PASS, failed: $FAIL"
  [[ $FAIL -eq 0 ]]
}
