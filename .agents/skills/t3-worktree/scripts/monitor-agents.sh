#!/usr/bin/env bash
set -euo pipefail

# List this repository's T3 threads with their state, branch and worktree.
#
# Usage: monitor-agents.sh [--json] [--all]
#
#   (default)  threads that run in one of this repo's worktrees, plus
#              worktrees under the T3 worktree roots that no thread points to
#              (STATE "no-thread": leftovers to clean up with remove-worktree.sh)
#   --all      also threads on the main checkout (e.g. the orchestrator itself)
#   --json     JSON array of {threadId, title, state, branch, worktree}
#
# STATE: running | pending | waiting (question) | waiting-approval |
#        completed | failed | interrupted | ... | no-thread
# Archived threads are not listed by T3 and do not appear here.

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=t3wt-lib.sh
source "$SCRIPT_DIR/t3wt-lib.sh"

JSON=false
ALL=false
while [[ $# -gt 0 ]]; do
  case "$1" in
    --json|-j) JSON=true; shift ;;
    --all|-a) ALL=true; shift ;;
    -h|--help) sed -n '4,16p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) t3wt_die "unknown option: $1" ;;
  esac
done

rows="[]"
seen_wt=""
while IFS=$'\t' read -r id title list_waiting; do
  [[ -n "$id" ]] || continue
  detail=$(t3wt_thread_detail "$id" || true)
  [[ -n "$detail" ]] || continue
  wt=$(jq -r '.worktreePath // empty' <<<"$detail")
  if [[ -z "$wt" && "$ALL" != true ]]; then
    continue
  fi
  state=$(t3wt_thread_state "$(jq -c --argjson w "${list_waiting:-false}" '. + {waitingForInput: $w}' <<<"$detail")")
  branch=""
  if [[ -n "$wt" && -d "$wt" ]]; then
    branch=$(t3wt_branch_for_worktree "$wt")
    seen_wt+="$(cd "$wt" && pwd -P)"$'\n'
  elif [[ -z "$wt" ]]; then
    branch=$(jq -r '.branch // empty' <<<"$detail")
  fi
  rows=$(jq -c --arg id "$id" --arg t "$title" --arg s "$state" --arg b "$branch" --arg w "${wt:-$MAIN_ROOT}" \
    '. + [{threadId: $id, title: $t, state: $s, branch: $b, worktree: $w}]' <<<"$rows")
done < <(t3wt_project_threads | jq -r '.[] | [.threadId, (.title // ""), (.waitingForInput // false | tostring)] | @tsv')

# Worktrees under the allowed roots with no thread pointing at them.
roots=$(t3wt_allowed_roots)
while IFS=$'\t' read -r path branch; do
  [[ -n "$path" ]] || continue
  under=false
  while IFS= read -r r; do
    [[ -n "$r" && "$path" == "$r"/* ]] && under=true
  done <<<"$roots"
  [[ "$under" == true ]] || continue
  grep -qxF -- "$path" <<<"$seen_wt" && continue
  rows=$(jq -c --arg b "$branch" --arg w "$path" \
    '. + [{threadId: null, title: null, state: "no-thread", branch: $b, worktree: $w}]' <<<"$rows")
done < <(t3wt_list_worktrees)

if [[ "$JSON" == true ]]; then
  jq '.' <<<"$rows"
  exit 0
fi
if [[ "$rows" == "[]" ]]; then
  echo "No threads or worktrees found for $REPO_NAME."
  exit 0
fi
{
  printf 'THREAD\tSTATE\tBRANCH\tWORKTREE\tTITLE\n'
  jq -r '.[] | [(.threadId // "-"), .state, (if .branch == "" then "-" else .branch end), .worktree, (.title // "-")] | @tsv' <<<"$rows"
} | column -t -s $'\t'
