#!/usr/bin/env bash
# SessionStart hook: stop a Claude session that was started by hand inside a
# T3 worktree of this repository. Sessions started by T3 carry
# T3CODE_THREAD_ID (herdr workers: CLAUDE_WORKER_ID) and pass.
#
# Prints {"continue": false, "stopReason": ...} to stop the session.
# Claude Code only. Codex and other providers do not run Claude hooks.

set -uo pipefail

if [[ -n "${T3CODE_THREAD_ID:-}" || -n "${CLAUDE_WORKER_ID:-}" ]]; then
  exit 0
fi

cd "${CLAUDE_PROJECT_DIR:-$PWD}" 2>/dev/null || exit 0
HOOK_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=../scripts/t3wt-lib.sh
source "$HOOK_DIR/../scripts/t3wt-lib.sh" 2>/dev/null || exit 0

top=$(git rev-parse --show-toplevel 2>/dev/null) || exit 0
top=$(cd "$top" && pwd -P)
[[ "$top" != "$MAIN_ROOT" ]] || exit 0   # main checkout: always fine

inside=false
while IFS= read -r r; do
  [[ -n "$r" ]] || continue
  r=$(realpath -m "$r")
  [[ "$top" == "$r"/* ]] && inside=true
done < <(t3wt_allowed_roots)
[[ "$inside" == true ]] || exit 0

reason="この worktree（$top）で Claude を手で起動しています。worktree の agent は T3 のスレッドとして起動してください:
  .claude/skills/t3-worktree/scripts/spawn-agent.sh <branch> --existing ... （新しい worktree）
  同じ worktree に 2 本目を付けるときは spawn-agent.sh <branch> --attach ...
  （t3ctl が古ければ MCP の t3_thread_launch（workspaceStrategy: existing_worktree））
意図して手で使うときは T3CODE_THREAD_ID か CLAUDE_WORKER_ID を設定して起動してください。"
jq -n --arg r "$reason" '{continue: false, stopReason: $r}'
exit 0
