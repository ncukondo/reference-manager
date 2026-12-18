#!/usr/bin/env bash
set -euo pipefail

# Merge a PR and clean up after it (run from the main checkout, one at a time).
#
# Usage: merge-pr.sh <pr-number> [--squash|--merge|--rebase] [--no-task]
#                    [--ci-timeout <sec>] [--force-worktree] [--dry-run]
#
# Steps:
#   1. gh pr view; a CLOSED (unmerged) PR stops here; a MERGED one skips to cleanup
#   2. wait for CI (gh pr checks; failing checks stop here; no checks = pass)
#   3. gh pr merge with the method (default: merge_method of .agents/worktree-flow.toml)
#   4. update the base branch in the main checkout (pull --ff-only, else --rebase; --autostash)
#   5. t3-worktree's remove-worktree.sh <branch> --delete-branch
#      (stops the branch's threads, removes the worktree, deletes the LOCAL branch).
#      A dirty worktree is kept unless --force-worktree.
#   6. delete the remote branch if it is still there
#   7. move the task file to <tasks_dir>/completed/ (git mv; not committed) and
#      remind to update the roadmap
#
# Exit: 0 done, 1 error (nothing merged, or cleanup incomplete - see the log).

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=flow-lib.sh
source "$SCRIPT_DIR/flow-lib.sh"

PR_NUM=""
METHOD=""
SKIP_TASK=false
DRY_RUN=false
FORCE_WT=false
CI_TIMEOUT=600
while [[ $# -gt 0 ]]; do
  case "$1" in
    --squash|--merge|--rebase) METHOD="${1#--}"; shift ;;
    --no-task) SKIP_TASK=true; shift ;;
    --dry-run) DRY_RUN=true; shift ;;
    --force-worktree) FORCE_WT=true; shift ;;
    --ci-timeout) CI_TIMEOUT="${2:?--ci-timeout needs seconds}"; shift 2 ;;
    -h|--help) sed -n '4,22p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    -*) echo "Unknown option: $1" >&2; exit 1 ;;
    *) [[ -z "$PR_NUM" ]] || { echo "Unexpected argument: $1" >&2; exit 1; }; PR_NUM="$1"; shift ;;
  esac
done
[[ "$PR_NUM" =~ ^[0-9]+$ ]] || { echo "Usage: merge-pr.sh <pr-number> [options]" >&2; exit 1; }
[[ -n "$METHOD" ]] || METHOD=$(flow_config merge_method)
case "$METHOD" in squash|merge|rebase) ;; *) echo "[merge-pr] ERROR: merge_method must be squash/merge/rebase (got $METHOD)" >&2; exit 1 ;; esac

log() { echo "[merge-pr] $*"; }
err() { echo "[merge-pr] ERROR: $*" >&2; }
run() { if [[ "$DRY_RUN" == true ]]; then echo "[dry-run] $*"; else "$@"; fi; }

cd "$MAIN_ROOT"
status=0

log "Fetching PR #$PR_NUM..."
PR_JSON=$(gh pr view "$PR_NUM" --json headRefName,state,headRefOid,baseRefName) || { err "gh pr view failed"; exit 1; }
BRANCH=$(jq -r '.headRefName' <<<"$PR_JSON")
STATE=$(jq -r '.state' <<<"$PR_JSON")
HEAD_OID=$(jq -r '.headRefOid // empty' <<<"$PR_JSON")
BASE=$(jq -r '.baseRefName // "main"' <<<"$PR_JSON")
log "Branch: $BRANCH -> $BASE  State: $STATE"

ci_state() {
  # pass | fail | pending
  local out rc=0
  out=$(gh pr checks "$PR_NUM" --json name,bucket 2>&1) || rc=$?
  if [[ $rc -ne 0 ]]; then
    if grep -qi 'no checks' <<<"$out"; then echo pass; return; fi
    # gh exits non-zero while checks fail or are pending; read the JSON if any
    jq -e . <<<"$out" >/dev/null 2>&1 || { echo pending; return; }
  fi
  if jq -e 'any(.[]; .bucket == "fail" or .bucket == "cancel")' <<<"$out" >/dev/null; then echo fail
  elif jq -e 'any(.[]; .bucket == "pending")' <<<"$out" >/dev/null; then echo pending
  else echo pass
  fi
}

case "$STATE" in
  MERGED) log "Already merged. Cleaning up." ;;
  CLOSED) err "PR #$PR_NUM is closed without merging."; exit 1 ;;
  OPEN)
    start=$SECONDS
    while :; do
      ci=$(ci_state)
      case "$ci" in
        pass) log "CI passed."; break ;;
        fail) err "CI failed: gh pr checks $PR_NUM"; exit 1 ;;
      esac
      if (( SECONDS - start >= CI_TIMEOUT )); then err "CI still pending after ${CI_TIMEOUT}s"; exit 1; fi
      log "Waiting for CI... ($((SECONDS - start))s)"
      sleep "${FLOW_CI_INTERVAL:-10}"
    done
    log "Merging PR #$PR_NUM (--$METHOD)..."
    run gh pr merge "$PR_NUM" "--$METHOD" || { err "gh pr merge failed (approval? conflicts?)"; exit 1; }
    ;;
  *) err "unknown PR state: $STATE"; exit 1 ;;
esac

# --- update the base branch in the main checkout ---
run git fetch --quiet origin || true
current=$(git branch --show-current)
if [[ "$current" != "$BASE" ]]; then
  if [[ -z "$(git status --porcelain)" ]]; then
    log "Switching the main checkout from $current to $BASE..."
    run git checkout "$BASE" || { err "could not check out $BASE"; status=1; }
  else
    log "WARNING: main checkout is on $current with changes; not switching to $BASE"
    status=1
  fi
fi
if [[ "$(git branch --show-current)" == "$BASE" || "$DRY_RUN" == true ]]; then
  log "Updating $BASE..."
  run git pull --ff-only --autostash origin "$BASE" || run git pull --rebase --autostash origin "$BASE" || {
    err "could not update $BASE"; status=1; }
fi

# --- worktree, threads and local branch (t3-worktree) ---
rm_args=("$BRANCH" --delete-branch)
[[ "$FORCE_WT" == true ]] && rm_args+=(--force)
if [[ "$DRY_RUN" == true ]]; then
  echo "[dry-run] $T3WT_SCRIPTS/remove-worktree.sh ${rm_args[*]}"
else
  rm_status=0
  bash "$T3WT_SCRIPTS/remove-worktree.sh" "${rm_args[@]}" || rm_status=1
  # After a squash merge with the remote branch already gone, the local tip is on
  # no remote ref. It is still safe to drop it when it is exactly the merged head.
  if git show-ref --verify --quiet "refs/heads/$BRANCH" && [[ -z "$(t3wt_worktree_for_branch "$BRANCH")" ]] &&
     [[ -n "$HEAD_OID" && "$(git rev-parse "refs/heads/$BRANCH")" == "$HEAD_OID" ]]; then
    git branch -D "$BRANCH" >/dev/null && log "Deleted local branch $BRANCH (tip is the merged PR head)." && rm_status=0
  fi
  if [[ $rm_status -ne 0 ]]; then
    log "remove-worktree.sh did not finish (see above)."
    status=1
  fi
fi

# --- remote branch ---
if git ls-remote --exit-code --heads origin "$BRANCH" >/dev/null 2>&1; then
  log "Deleting remote branch $BRANCH..."
  run git push origin --delete "$BRANCH" || log "WARNING: could not delete the remote branch"
fi

# --- task file ---
if [[ "$SKIP_TASK" != true ]]; then
  tasks_dir=$(flow_config tasks_dir)
  task=$(flow_find_task_file "$BRANCH")
  if [[ -n "$task" ]]; then
    dest="$tasks_dir/completed/$(basename "$task")"
    log "Moving task file: $task -> $dest"
    run mkdir -p "$tasks_dir/completed"
    if git ls-files --error-unmatch "$task" >/dev/null 2>&1; then run git mv "$task" "$dest"; else run mv "$task" "$dest"; fi
    log "Update $(flow_config roadmap) (status Done), then commit both on $BASE."
  else
    log "No unambiguous task file for $BRANCH in $tasks_dir/ (move it by hand if there is one)."
  fi
fi

log "=== done: PR #$PR_NUM ($BRANCH) ==="
git worktree list
exit "$status"
