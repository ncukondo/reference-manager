#!/usr/bin/env bash
set -euo pipefail

# Read worktree-flow settings for this repository (with defaults).
#
# Usage:
#   flow-config.sh                     all keys as "key = value"
#   flow-config.sh <key>               one value (spec_entry, tasks_dir, roadmap,
#                                      roles_dir, check, merge_method, max_workers)
#   flow-config.sh --role-file <role>  file with the role's instructions
#                                      (repo's roles_dir first, else the bundled roles/)
#   flow-config.sh --task-file <branch> task file for a branch (empty when ambiguous)
#   flow-config.sh --t3-worktree       path of t3-worktree's scripts/

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=flow-lib.sh
source "$SCRIPT_DIR/flow-lib.sh"

KEYS=(spec_entry tasks_dir roadmap roles_dir check merge_method max_workers)

case "${1:-}" in
  "")
    for k in "${KEYS[@]}"; do printf '%s = %s\n' "$k" "$(flow_config "$k")"; done
    printf 'config_file = %s\n' "$(flow_config_file || echo '(none: defaults)')"
    ;;
  --role-file) flow_role_file "${2:?role required}" || { echo "role not found: $2" >&2; exit 1; } ;;
  --task-file) flow_find_task_file "${2:?branch required}" ;;
  --t3-worktree) printf '%s\n' "$T3WT_SCRIPTS" ;;
  -h|--help) sed -n '4,13p' "$0" | sed 's/^# \{0,1\}//' ;;
  -*) echo "unknown option: $1" >&2; exit 1 ;;
  *) flow_config "$1" ;;
esac
