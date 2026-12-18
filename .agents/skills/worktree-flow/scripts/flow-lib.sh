#!/usr/bin/env bash
# Shared helpers for worktree-flow. Source from the scripts in this directory.
#
# worktree-flow sits on top of the t3-worktree skill, which must be installed
# next to it (same skills directory: .claude/skills or .agents/skills).
#
# Provides (besides everything from t3-worktree's t3wt-lib.sh):
#   FLOW_DIR                     - this skill's directory
#   T3WT_SCRIPTS                 - t3-worktree's scripts directory
#   flow_config_file             - .agents/worktree-flow.toml (or .claude/...)
#   flow_config <key>            - value with the documented default
#   flow_role_file <role>        - instructions for a role (repo's roles_dir, else bundled)
#   flow_find_task_file <branch> - task file in tasks_dir for a branch (unique match only)

FLOW_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
T3WT_SCRIPTS="$(cd "$FLOW_DIR/../t3-worktree/scripts" 2>/dev/null && pwd)" || {
  echo "[worktree-flow] ERROR: t3-worktree skill が見つかりません（$FLOW_DIR/../t3-worktree）。" >&2
  echo "  gh skill install ncukondo/agent-skills t3-worktree で、worktree-flow と同じ場所に入れてください。" >&2
  return 1 2>/dev/null || exit 1
}
# shellcheck source=../../t3-worktree/scripts/t3wt-lib.sh
source "$T3WT_SCRIPTS/t3wt-lib.sh" || { return 1 2>/dev/null || exit 1; }

flow_config_file() {
  local f
  for f in "$MAIN_ROOT/.agents/worktree-flow.toml" "$MAIN_ROOT/.claude/worktree-flow.toml"; do
    [[ -f "$f" ]] && { printf '%s\n' "$f"; return 0; }
  done
  return 1
}

flow_default() {
  case "$1" in
    spec_entry)
      if [[ -f "$MAIN_ROOT/spec/README.md" ]]; then echo "spec/README.md"
      elif [[ -f "$MAIN_ROOT/spec/_index.md" ]]; then echo "spec/_index.md"
      fi ;;
    tasks_dir) echo "spec/tasks" ;;
    roadmap) echo "$(flow_config tasks_dir)/ROADMAP.md" ;;
    roles_dir) echo "spec/roles" ;;
    check) echo "" ;;
    merge_method) echo "squash" ;;
    max_workers) echo "4" ;;
    *) echo "" ;;
  esac
}

flow_config() {
  local key="$1" f val=""
  if f=$(flow_config_file); then
    val=$(toml_lite_get "$f" "$key" "")
  fi
  [[ -n "$val" ]] || val=$(flow_default "$key")
  printf '%s\n' "$val"
}

# Path of the role's instructions. Repo-relative when it lives in the repo
# (so it also resolves inside a worktree), absolute otherwise.
flow_role_file() {
  local role="$1" dir rel
  dir=$(flow_config roles_dir)
  if [[ -n "$dir" && -f "$MAIN_ROOT/$dir/$role.md" ]]; then
    printf '%s\n' "$dir/$role.md"
    return 0
  fi
  [[ -f "$FLOW_DIR/roles/$role.md" ]] || return 1
  case "$FLOW_DIR/" in
    "$MAIN_ROOT"/*) rel="${FLOW_DIR#"$MAIN_ROOT"/}"; printf '%s\n' "$rel/roles/$role.md" ;;
    *) printf '%s\n' "$FLOW_DIR/roles/$role.md" ;;
  esac
}

# Candidate task files: *.md directly in tasks_dir, minus templates and the roadmap.
flow_task_candidates() {
  local dir="$1" roadmap
  roadmap=$(basename "$(flow_config roadmap)")
  [[ -d "$dir" ]] || return 0
  find "$dir" -maxdepth 1 -type f -name '*.md' ! -name '_*' ! -name "$roadmap" | sort
}

# Task file for a branch (path as found under tasks_dir, relative to MAIN_ROOT).
# 1. file name contains the branch with / -> - (feat-foo-bar), or the branch
#    without its type prefix (foo-bar); several hits -> prefer *-<short>.md
# 2. otherwise the last token of the branch (bar), only on a unique hit
#    (branch rate-limiter-jitter vs task rate-limiter-backoff-jitter)
# Prints nothing when there is no unambiguous match.
flow_find_task_file() {
  local branch="$1" dir full short last hits n
  dir=$(flow_config tasks_dir)
  full="${branch//\//-}"
  short="${branch#*/}"; short="${short//\//-}"
  hits=$(cd "$MAIN_ROOT" && flow_task_candidates "$dir" | while IFS= read -r f; do
    b=$(basename "$f")
    if [[ "$b" == *"$full"* || "$b" == *"$short"* ]]; then printf '%s\n' "$f"; fi
  done)
  n=$(grep -c . <<<"$hits" || true)
  if [[ "$n" -eq 1 ]]; then printf '%s\n' "$hits"; return 0; fi
  if [[ "$n" -gt 1 ]]; then
    hits=$(grep -E "(^|/|-)${short//./\\.}\.md$" <<<"$hits" || true)
    if [[ $(grep -c . <<<"$hits" || true) -eq 1 ]]; then printf '%s\n' "$hits"; fi
    return 0
  fi
  last="${short##*-}"
  [[ -n "$last" ]] || return 0
  hits=$(cd "$MAIN_ROOT" && flow_task_candidates "$dir" | while IFS= read -r f; do
    if [[ "$(basename "$f")" == *"$last"* ]]; then printf '%s\n' "$f"; fi
  done)
  if [[ $(grep -c . <<<"$hits" || true) -eq 1 ]]; then printf '%s\n' "$hits"; fi
  return 0
}
