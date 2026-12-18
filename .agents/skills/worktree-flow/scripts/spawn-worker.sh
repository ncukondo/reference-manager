#!/usr/bin/env bash
set -euo pipefail

# Start an implement worker for a task (thin wrapper of t3-worktree's spawn-agent.sh).
#
# Usage: spawn-worker.sh <branch> <task-keyword> [--scope "<steps>"] [--existing] [spawn-agent options]
#
#   <task-keyword>  matches the task file "<tasks_dir>/*<keyword>*.md"
#   --scope         limit the worker to some steps ("Steps 1 and 2 only")
#   --existing      continue on an existing remote branch instead of --create
#   other options   passed to spawn-agent.sh (--model, --provider, --effort,
#                   --base, --title, --dry-run, ...)
#
# Refuses when max_workers threads of this repo are already running/waiting
# (exit 4): queue the task and start it when a worker finishes.

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=flow-lib.sh
source "$SCRIPT_DIR/flow-lib.sh"

BRANCH="${1:-}"; KEYWORD="${2:-}"
[[ -n "$BRANCH" && -n "$KEYWORD" && "$BRANCH" != -* && "$KEYWORD" != -* ]] ||
  { sed -n '4,15p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 1; }
shift 2

SCOPE=""
MODE=(--create)
PASS=()
DRY=false
while [[ $# -gt 0 ]]; do
  case "$1" in
    --scope) SCOPE="${2:?--scope needs text}"; shift 2 ;;
    --existing) MODE=(--existing); shift ;;
    --dry-run) DRY=true; PASS+=("$1"); shift ;;
    *) PASS+=("$1"); shift ;;
  esac
done

max=$(flow_config max_workers)
if [[ "$DRY" != true && "$max" =~ ^[0-9]+$ && "$max" -gt 0 ]]; then
  busy=$(bash "$T3WT_SCRIPTS/monitor-agents.sh" --json 2>/dev/null |
    jq '[.[] | select(.threadId != null and (.state | IN("running","pending","waiting","waiting-approval")))] | length' || echo 0)
  if [[ "$busy" -ge "$max" ]]; then
    echo "[worktree-flow] 動いている worker が上限（max_workers = $max）に達しています（$busy 本）。終わるのを待ってから起動してください。" >&2
    exit 4
  fi
fi

tasks_dir=$(flow_config tasks_dir)
spec_entry=$(flow_config spec_entry)
role_file=$(flow_role_file implement)

prompt="タスク: \`$tasks_dir\` の中の \`*$KEYWORD*.md\` に一致するタスクファイルを実装する（ファイルはこのブランチにしか無いこともある）。"
[[ -n "$spec_entry" ]] && prompt+=" 先に AGENTS.md / CLAUDE.md と \`$spec_entry\` を読んで、必要なことを確かめる。"
if [[ -n "$SCOPE" ]]; then
  prompt+=$'\n\n'"担当範囲: $SCOPE。これ以外のステップは実装しない（ほかの worker が担当する）。"
fi

exec bash "$T3WT_SCRIPTS/spawn-agent.sh" "$BRANCH" "${MODE[@]}" --role implement --role-file "$role_file" \
  --ending pr "${PASS[@]}" -- "$prompt"
