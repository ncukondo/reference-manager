#!/usr/bin/env bash
# SessionStart hook (optional safety net): prepare a linked worktree that was
# never set up - e.g. a thread created from the T3 UI, which does not go
# through spawn-agent.sh, and T3's own runOnWorktreeCreate does not run for
# agent-created worktrees (t3 v0.1.16).
#
# In a linked worktree whose git dir has no t3-worktree-setup-done marker,
# it runs the configured setup (same rules and lock as spawn-agent.sh), writes
# the marker on success, and prints a short note for the agent.
# It never blocks the session: on failure it only reports the log path.
# Does nothing in the main checkout or when the setup is empty.
#
# Register with a generous "timeout" (e.g. 600): npm ci / cargo can be slow.
# Claude Code only. Codex and other providers do not run Claude hooks.

set -uo pipefail

cd "${CLAUDE_PROJECT_DIR:-$PWD}" 2>/dev/null || exit 0
HOOK_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=../scripts/t3wt-lib.sh
source "$HOOK_DIR/../scripts/t3wt-lib.sh" 2>/dev/null || exit 0

top=$(git rev-parse --show-toplevel 2>/dev/null) || exit 0
gd=$(git rev-parse --path-format=absolute --git-dir 2>/dev/null) || exit 0
[[ "$gd" != "$GIT_COMMON_DIR" ]] || exit 0          # main checkout
[[ -f "$gd/t3-worktree-setup-done" ]] && exit 0      # already prepared

cmd=$(t3wt_setup_command "$top" 2>/dev/null) || {
  echo "[t3-worktree] worktree の準備: setup の設定が使えません（.agents/t3-worktree.toml を確かめてください）。準備はしていません。"
  exit 0
}
if [[ -z "$cmd" ]]; then
  t3wt_mark_setup_done "$top" ensure-setup
  exit 0
fi

T3WT_SETUP_LOG=""
T3WT_SETUP_RAN=""
T3_WORKTREE_SETUP_LOCK_TIMEOUT="${T3_WORKTREE_SETUP_LOCK_TIMEOUT:-540}"
rc=0
t3wt_run_setup "$top" "$cmd" ensure-setup >/dev/null 2>&1 || rc=$?
case "$rc" in
  0) [[ -n "$T3WT_SETUP_RAN" ]] &&
       echo "[t3-worktree] この worktree の準備（$cmd）を実行しました（ログ: $T3WT_SETUP_LOG）。" ;;
  2) echo "[t3-worktree] 別の処理が worktree の準備中のまま終わりませんでした。作業の前に $T3WT_SETUP_LOG を確かめてください。" ;;
  *) echo "[t3-worktree] この worktree の準備（$cmd）に失敗しました。作業の前にログ $T3WT_SETUP_LOG を読み、ユーザーに報告してください。" ;;
esac
exit 0
