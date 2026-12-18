#!/usr/bin/env bash
set -euo pipefail

# Stop a T3 thread: interrupt its run, then archive it.
#
# Usage: kill-agent.sh <thread> [--keep]
#   --keep   interrupt only; do not archive
#
# Interrupt needs t3ctl (the t3 CLI has no interrupt). Archiving uses
# `t3ctl archive` when t3ctl offers it; otherwise the script prints the MCP
# call (t3_thread_organize archive) to make by hand.
# The worktree is left alone: remove it with remove-worktree.sh.

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=t3wt-lib.sh
source "$SCRIPT_DIR/t3wt-lib.sh"

THREAD=""
KEEP=false
while [[ $# -gt 0 ]]; do
  case "$1" in
    --keep) KEEP=true; shift ;;
    -h|--help) sed -n '4,12p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    -*) t3wt_die "unknown option: $1" ;;
    *) [[ -z "$THREAD" ]] || t3wt_die "unexpected argument: $1"; THREAD="$1"; shift ;;
  esac
done
[[ -n "$THREAD" ]] || t3wt_die "Usage: kill-agent.sh <thread> [--keep]"

rc=0
if [[ -n "$T3CTL_BIN" ]]; then
  "$T3CTL_BIN" interrupt "$THREAD" || rc=1
else
  {
    echo "[t3-worktree] t3ctl が無いので中断できません。T3 のスレッドの中なら MCP:"
    echo "    t3_thread_interrupt { \"threadId\": \"$THREAD\" }"
  } >&2
  rc=1
fi

if [[ "$KEEP" != true ]]; then
  if t3wt_t3ctl_has archive; then
    "$T3CTL_BIN" archive "$THREAD" || rc=1
  else
    t3wt_archive_hint "$THREAD"
  fi
fi
exit "$rc"
