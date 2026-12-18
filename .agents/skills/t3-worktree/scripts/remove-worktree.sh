#!/usr/bin/env bash
set -euo pipefail

# Remove a branch's worktree and stop its threads. Has nothing to do with
# merging: call it after a merge, after abandoning work, or to clean up.
#
# Usage: remove-worktree.sh <branch> [--delete-branch] [--force]
#
# Steps:
#   1. find the worktree of <branch> (git worktree list; never the folder name)
#   2. threads on that worktree: interrupt the running ones (t3ctl), then
#      archive them (t3ctl archive if available, else print the MCP call)
#   3. git worktree remove - refused when the worktree has uncommitted or
#      untracked changes, unless --force (ignored files such as node_modules
#      do not count)
#   4. --delete-branch: delete the LOCAL branch only. Plain `git branch -d`
#      first; if that refuses (e.g. after a squash merge) the branch is still
#      deleted when its tip is on a remote-tracking branch. Otherwise it is
#      kept unless --force. The remote branch is never touched.
#   5. git worktree prune

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=t3wt-lib.sh
source "$SCRIPT_DIR/t3wt-lib.sh"

BRANCH=""
DELETE_BRANCH=false
FORCE=false
while [[ $# -gt 0 ]]; do
  case "$1" in
    --delete-branch) DELETE_BRANCH=true; shift ;;
    --force) FORCE=true; shift ;;
    -h|--help) sed -n '4,20p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    -*) t3wt_die "unknown option: $1" ;;
    *) [[ -z "$BRANCH" ]] || t3wt_die "unexpected argument: $1"; BRANCH="$1"; shift ;;
  esac
done
[[ -n "$BRANCH" ]] || t3wt_die "Usage: remove-worktree.sh <branch> [--delete-branch] [--force]"

log() { echo "[remove-worktree] $*"; }
G() { git -C "$MAIN_ROOT" "$@"; }

WT=$(t3wt_worktree_for_branch "$BRANCH")
rc=0

if [[ -n "$WT" ]]; then
  WT_REAL=$(cd "$WT" 2>/dev/null && pwd -P || printf '%s' "$WT")
  case "$(pwd -P)/" in
    "$WT_REAL"/*) t3wt_die "この worktree の中からは消せません。本体（$MAIN_ROOT）から実行してください" ;;
  esac

  # --- threads on the worktree ---
  while IFS=$'\t' read -r id state; do
    [[ -n "$id" ]] || continue
    if [[ -n "${T3CODE_THREAD_ID:-}" && "$id" == "$T3CODE_THREAD_ID" ]]; then
      t3wt_die "自分のスレッド（$id）の worktree は消せません"
    fi
    log "thread $id ($state)"
    if t3wt_is_running_state "$state"; then
      if [[ -n "$T3CTL_BIN" ]]; then
        "$T3CTL_BIN" interrupt "$id" || { log "interrupt に失敗しました: $id"; rc=1; }
      else
        log "t3ctl が無いので中断できません。MCP の t3_thread_interrupt {\"threadId\": \"$id\"} で止めてから実行し直してください"
        exit 1
      fi
    fi
    if t3wt_t3ctl_has archive; then
      "$T3CTL_BIN" archive "$id" || { log "archive に失敗しました: $id"; rc=1; }
    else
      t3wt_archive_hint "$id"
    fi
  done < <(t3wt_threads_for_worktree "$WT_REAL")

  # --- worktree ---
  dirty=$(git -C "$WT" status --porcelain 2>/dev/null || true)
  if [[ -n "$dirty" && "$FORCE" != true ]]; then
    {
      echo "[remove-worktree] ERROR: $WT に commit していない変更があります。消していません:"
      printf '%s\n' "$dirty" | head -20 | sed 's/^/    /'
      echo "  中身を確かめ、捨ててよければ --force を付けて実行し直してください。"
    } >&2
    exit 1
  fi
  log "removing worktree $WT"
  if [[ "$FORCE" == true ]]; then
    G worktree remove --force "$WT"
  else
    G worktree remove "$WT"
  fi
else
  log "ブランチ $BRANCH の worktree はありません"
fi

G worktree prune

# --- local branch ---
if [[ "$DELETE_BRANCH" == true ]]; then
  if ! G show-ref --verify --quiet "refs/heads/$BRANCH"; then
    log "ローカルブランチ $BRANCH はありません"
  elif G branch -d "$BRANCH" >/dev/null 2>&1; then
    log "deleted local branch $BRANCH"
  else
    tip=$(G rev-parse "refs/heads/$BRANCH")
    on_remote=$(G for-each-ref --contains "$tip" --format='%(refname:short)' refs/remotes | head -1)
    if [[ -n "$on_remote" || "$FORCE" == true ]]; then
      G branch -D "$BRANCH" >/dev/null
      log "deleted local branch $BRANCH (tip ${tip:0:12} ${on_remote:+is on $on_remote}${on_remote:-forced})"
    else
      log "ローカルブランチ $BRANCH（${tip:0:12}）は push されていないコミットを持つ可能性があるので残しました。不要なら --force"
      rc=1
    fi
  fi
fi

log "done"
exit "$rc"
