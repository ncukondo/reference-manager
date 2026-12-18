#!/usr/bin/env bash
set -euo pipefail

# Send an instruction to a T3 thread.
#
# Usage: send-to-agent.sh <thread> "<text>" [--fresh]
#        send-to-agent.sh <thread> - [--fresh]      (text from stdin)
#
# A running thread gets the text as its next turn (nothing is interrupted).
# A thread waiting on a question gets it as the answer - check with
# `t3ctl read` first, so you do not answer its question by accident.
#
#   --fresh   clear the thread's context first (like /clear). The t3 CLI cannot
#             do this; when t3ctl has no `send --fresh`, the script sends
#             nothing and prints how to do it with the MCP tool instead (exit 2).

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=t3wt-lib.sh
source "$SCRIPT_DIR/t3wt-lib.sh"

FRESH=false
POS=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --fresh) FRESH=true; shift ;;
    -h|--help) sed -n '4,15p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    -) POS+=("-"); shift ;;
    -*) t3wt_die "unknown option: $1" ;;
    *) POS+=("$1"); shift ;;
  esac
done
[[ ${#POS[@]} -eq 2 ]] || t3wt_die 'Usage: send-to-agent.sh <thread> "<text>" [--fresh]'
THREAD="${POS[0]}"
TEXT="${POS[1]}"
[[ "$TEXT" == "-" ]] && TEXT="$(cat)"
[[ -n "$TEXT" ]] || t3wt_die "text is empty"

if [[ "$FRESH" == true ]]; then
  # Read the help first: `help | grep -q` fails under pipefail when grep stops early.
  t3ctl_help=""
  [[ -z "$T3CTL_BIN" ]] || t3ctl_help=$("$T3CTL_BIN" help 2>/dev/null || true)
  if [[ -n "$T3CTL_BIN" ]] && grep -q -- 'send.*--fresh' <<<"$t3ctl_help"; then
    exec "$T3CTL_BIN" send "$THREAD" --fresh "$TEXT"
  fi
  msg=$(jq -nc --arg t "$THREAD" --arg m "$TEXT" '{threadId: $t, message: $m, freshContext: true}')
  {
    echo "[t3-worktree] --fresh（文脈を消して送る）は CLI ではできません。何も送っていません。"
    echo "  T3 のスレッドの中から MCP で送ってください:"
    echo "    t3_thread_send $msg"
    echo "  文脈を消さずに送るなら --fresh を外してください。"
  } >&2
  exit 2
fi

if [[ -n "$T3CTL_BIN" ]]; then
  exec "$T3CTL_BIN" send "$THREAD" "$TEXT"
fi
printf '%s' "$TEXT" | "$T3_BIN" thread send "$THREAD" - >/dev/null
echo "sent to $THREAD"
