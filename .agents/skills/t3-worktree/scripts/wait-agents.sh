#!/usr/bin/env bash
set -euo pipefail

# Wait until none of the given T3 threads is running any more.
#
# Usage: wait-agents.sh <thread>... [--timeout <sec>] [--interval <sec>] [--exit-status]
#   thread         thread id (with t3ctl also its title or label)
#   --timeout      give up after this many seconds (default: 7200)
#   --interval     polling interval when t3ctl is not available (default: 15)
#   --exit-status  also tell how the threads ended in the exit code (below)
#
# Prints one "<thread>  <state>" line per thread when all have stopped
# (completed / failed / interrupted / waiting / waiting-approval / ...).
# A thread waiting for an answer or an approval also ends the wait: it will
# not continue without someone, so read it (t3ctl read) and act.
#
# Exit: 0 all stopped, 2 timeout (some still running), 1 error/usage.
# With --exit-status, "all stopped" is split by how they ended:
#   0 all completed, 3 some failed / were interrupted / cancelled,
#   4 some wait for an answer or an approval (read them and act).
#   When several apply: 2 > 1 > 4 > 3 > 0. Uses `t3ctl wait --exit-status`
#   when t3ctl has it, and otherwise maps the reported state the same way.
#
# Run it in the background from an orchestrator and let the harness wake you
# when it exits. Do not hand-roll polling loops instead: inline loops in the
# orchestrator's shell break silently (zsh does not word-split "$VAR", so
# `for t in $THREADS` sees one item and reports "all done" too early).

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=t3wt-lib.sh
source "$SCRIPT_DIR/t3wt-lib.sh"

TIMEOUT=7200
EXIT_STATUS=false
INTERVAL=15
TARGETS=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --timeout) TIMEOUT="${2:?--timeout needs seconds}"; shift 2 ;;
    --interval) INTERVAL="${2:?--interval needs seconds}"; shift 2 ;;
    --exit-status) EXIT_STATUS=true; shift ;;
    -h|--help) sed -n '4,28p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    -*) echo "wait-agents: unknown option: $1" >&2; exit 1 ;;
    *) TARGETS+=("$1"); shift ;;
  esac
done
[[ ${#TARGETS[@]} -gt 0 ]] || { echo "Usage: wait-agents.sh <thread>... [--timeout <sec>]" >&2; exit 1; }

state_of() {
  local d
  d=$(t3wt_thread_detail "$1" || true)
  if [[ -z "$d" ]]; then echo "gone"; return; fi
  t3wt_thread_state "$d"
}

# Combine per-thread codes: 2 > 1 > 4 > 3 > 0.
worse() {
  local rank_a rank_b
  rank() { case "$1" in 2) echo 5 ;; 1) echo 4 ;; 4) echo 3 ;; 3) echo 2 ;; *) echo 1 ;; esac; }
  rank_a=$(rank "$1"); rank_b=$(rank "$2")
  if (( rank_b > rank_a )); then echo "$2"; else echo "$1"; fi
}

if [[ -n "$T3CTL_BIN" ]]; then
  # One `t3ctl wait` per thread, in parallel.
  wait_flags=()
  if $EXIT_STATUS; then
    # Read the help first: `help | grep -q` fails under pipefail when grep stops early.
    t3ctl_help=$("$T3CTL_BIN" help 2>/dev/null || true)
    if grep -q -- 'wait.*--exit-status' <<<"$t3ctl_help"; then wait_flags=(--exit-status); fi
  fi
  tmp=$(mktemp -d "${TMPDIR:-/tmp}/wait-agents.XXXXXX")
  trap 'rm -rf "$tmp"' EXIT
  pids=()
  for i in "${!TARGETS[@]}"; do
    ( rc=0
      "$T3CTL_BIN" wait "${TARGETS[$i]}" --timeout "$TIMEOUT" ${wait_flags[@]+"${wait_flags[@]}"} \
        >"$tmp/$i.out" 2>"$tmp/$i.err" || rc=$?
      echo "$rc" >"$tmp/$i.rc" ) &
    pids+=($!)
  done
  for p in "${pids[@]}"; do wait "$p" || true; done
  rc_all=0
  echo "[wait-agents] results:"
  for i in "${!TARGETS[@]}"; do
    rc=$(cat "$tmp/$i.rc" 2>/dev/null || echo 1)
    out=$(tail -1 "$tmp/$i.out" 2>/dev/null || true)
    [[ -n "$out" ]] || out="error: $(head -c 200 "$tmp/$i.err" 2>/dev/null)"
    echo "  ${TARGETS[$i]}  $out"
    case "$rc" in
      0)
        code=0
        # An older t3ctl without --exit-status: tell it from the reported state.
        if $EXIT_STATUS && [[ ${#wait_flags[@]} -eq 0 ]]; then code=$(t3wt_state_exit_code "$out"); fi
        ;;
      2) code=2 ;;
      3|4) if $EXIT_STATUS; then code=$rc; else code=1; fi ;;
      *) code=1 ;;
    esac
    rc_all=$(worse "$rc_all" "$code")
  done
  exit "$rc_all"
fi

# Without t3ctl: poll `t3 thread show` (thread ids only).
start=$SECONDS
while :; do
  busy=()
  for t in "${TARGETS[@]}"; do
    s=$(state_of "$t")
    t3wt_is_running_state "$s" && busy+=("$t=$s")
  done
  [[ ${#busy[@]} -eq 0 ]] && break
  if (( SECONDS - start >= TIMEOUT )); then
    echo "[wait-agents] timeout after ${TIMEOUT}s; still running: ${busy[*]}"
    exit 2
  fi
  sleep "$INTERVAL"
done
rc_all=0
echo "[wait-agents] results:"
for t in "${TARGETS[@]}"; do
  s=$(state_of "$t")
  echo "  $t  $s"
  if $EXIT_STATUS; then rc_all=$(worse "$rc_all" "$(t3wt_state_exit_code "$s")"); fi
done
exit "$rc_all"
