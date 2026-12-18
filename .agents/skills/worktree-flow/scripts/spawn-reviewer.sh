#!/usr/bin/env bash
set -euo pipefail

# Start a reviewer for a PR on a NEW worktree (batch review of PRs whose
# worktree is gone). Thin wrapper of t3-worktree's spawn-agent.sh --pr.
#
# Usage: spawn-reviewer.sh <pr-number> [spawn-agent options]
#
# When the implementer's worktree still exists, do not use this script:
# start the reviewer on that worktree from a T3 thread with MCP
# t3_thread_launch (workspaceStrategy existing_worktree) - see references/review.md.
# This script refuses in that case (spawn-agent.sh refuses an existing worktree).

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=flow-lib.sh
source "$SCRIPT_DIR/flow-lib.sh"

PR="${1:-}"
[[ "$PR" =~ ^[0-9]+$ ]] || { sed -n '4,13p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 1; }
shift

role_file=$(flow_role_file review)
prompt="PR #$PR をレビューする。役割の指示（\`$role_file\`）のチェックリストに従い、結果を GitHub に投稿する（\`gh pr review\`）。コードは直さない。"
exec bash "$T3WT_SCRIPTS/spawn-agent.sh" --pr "$PR" --role review --role-file "$role_file" \
  --ending report --title "$REPO_NAME-review-$PR" "$@" -- "$prompt"
