#!/usr/bin/env bash
set -euo pipefail

# Manual verification for removing references that have attachments (#134).
# Usage: ./test-fixtures/test-remove-attachments.sh
#
# Run `npm run build` first: this exercises the built CLI, not the sources.
# THIS DELETES FILES: library, attachments, config, data, cache and temp directories (the portfile
# lives in TMPDIR) are all inside one temp directory, never the user's own.

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT_DIR="$(cd "$(mktemp -d)" && pwd -P)"
trap 'rm -rf "$ROOT_DIR"' EXIT

# Each phase runs in a subshell with its own directories, so that they can run at the same time
isolate() {
  TEST_DIR="$ROOT_DIR/$1"
  export HOME="$TEST_DIR/home" TMPDIR="$TEST_DIR/tmp" # HOME: macOS ignores the XDG variables
  export XDG_CONFIG_HOME="$TEST_DIR/xdg-config" XDG_DATA_HOME="$TEST_DIR/xdg-data"
  export XDG_CACHE_HOME="$TEST_DIR/xdg-cache" XDG_STATE_HOME="$TEST_DIR/xdg-state"
  export REFERENCE_MANAGER_LOCK_DIR="$TEST_DIR/locks"
  unset REFERENCE_MANAGER_LIBRARY REFERENCE_MANAGER_CONFIG REFERENCE_MANAGER_ATTACHMENTS_DIR
  mkdir -p "$HOME" "$TMPDIR"
  LIB="$TEST_DIR/lib.json"
  CONFIG="$TEST_DIR/config.toml"
  FILES="$TEST_DIR/attachments"
  OUTSIDE="$TEST_DIR/outside"
  printf '[backup]\ndirectory = "%s"\n[attachments]\ndirectory = "%s"\n[server]\nauto_start = false\n' \
    "$TEST_DIR/backups" "$FILES" > "$CONFIG"
}

SERVER_PID=""
stop_server() {
  [ -n "$SERVER_PID" ] || return 0
  kill "$SERVER_PID" 2>/dev/null || true
  wait "$SERVER_PID" 2>/dev/null || true
  SERVER_PID=""
}

ref() { node "$SCRIPT_DIR/../bin/cli.js" --no-update-check --config "$CONFIG" --library "$LIB" "$@"; }
check() {
  local desc="$1"; shift
  if "$@"; then echo "  PASS: $desc";
  else echo "  FAIL: $desc"; echo "        output: $OUT"; fi
}
run() { STATUS=0; OUT="$("$@" 2>&1 < /dev/null)" || STATUS=$?; }
has() { [[ "$OUT" == *"$1"* ]]; }
ids() { node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1])).map(i=>i.id).join())' "$LIB"; }
ids_are() { [ "$(ids)" = "$1" ]; }
absent() { [ ! -e "$1" ]; }

# a: full text + supplement, b: supplement only, c: folder outside, d: shares the folder of e
setup() {
  rm -rf "$FILES" "$OUTSIDE"
  mkdir -p "$FILES"/{a-1,b-1,d-1} "$OUTSIDE"
  echo pdf > "$FILES/a-1/fulltext.pdf"; echo csv > "$FILES/a-1/supplement-data.csv"
  echo csv > "$FILES/b-1/supplement-data.csv"
  echo x > "$OUTSIDE/x.pdf"; echo x > "$FILES/d-1/x.pdf"
  cat > "$LIB" <<JSON
[{"id":"a","type":"book","title":"A","custom":{"attachments":{"directory":"a-1","files":[
   {"filename":"fulltext.pdf","role":"fulltext"},{"filename":"supplement-data.csv","role":"supplement"}]}}},
 {"id":"b","type":"book","title":"B","custom":{"attachments":{"directory":"b-1","files":[
   {"filename":"supplement-data.csv","role":"supplement"}]}}},
 {"id":"c","type":"book","title":"C","custom":{"attachments":{"directory":"../outside","files":[
   {"filename":"x.pdf","role":"supplement"}]}}},
 {"id":"d","type":"book","title":"D","custom":{"attachments":{"directory":"d-1","files":[
   {"filename":"x.pdf","role":"supplement"}]}}},
 {"id":"e","type":"book","title":"E","custom":{"attachments":{"directory":"d-1","files":[
   {"filename":"x.pdf","role":"supplement"}]}}}]
JSON
}

start_server() {
  rm -f "$TMPDIR/reference-manager/server.port"
  # exec: $! must be node itself, or stop_server would leave the server running
  (exec node "$SCRIPT_DIR/../bin/cli.js" --no-update-check --config "$CONFIG" --library "$LIB" \
    server start > "$TEST_DIR/server.log" 2>&1) &
  SERVER_PID=$!
  for _ in $(seq 100); do [ -e "$TMPDIR/reference-manager/server.port" ] && break; sleep 0.1; done
}

phase_cli() { # local|server
  isolate "$1"
  echo "=== CLI: $1 ==="
  setup
  if [ "$1" = server ]; then
    trap stop_server EXIT
    start_server
    run ref server status; check "own server is running" has "$LIB"
  fi

  run ref remove a
  check "without --force: refused outside a terminal" [ "$STATUS" -eq 1 ]
  check "  names all files" has "fulltext.pdf, supplement-data.csv"
  check "  keeps the reference" ids_are "a,b,c,d,e"

  echo note > "$FILES/a-1/my-notes.txt"
  run ref remove a --force
  echo "$OUT" | sed 's/^/    | /'
  check "--force: succeeds" [ "$STATUS" -eq 0 ]
  check "  removes the reference" ids_are "b,c,d,e"
  check "  deletes the full text" absent "$FILES/a-1/fulltext.pdf"
  check "  deletes the supplement" absent "$FILES/a-1/supplement-data.csv"
  check "  keeps the file that is not recorded" [ -e "$FILES/a-1/my-notes.txt" ]
  check "  reports it" has "my-notes.txt (not recorded as an attachment)"
  echo "${OUT//$TEST_DIR/}" > "$ROOT_DIR/output-$1"

  run ref remove b
  check "supplement only, without --force: removed" ids_are "c,d,e"
  check "  file kept" [ -e "$FILES/b-1/supplement-data.csv" ]
  check "  location reported" has "Files left in $FILES/b-1:"

  run ref remove c --force -o json
  echo "$OUT" | sed 's/^/    | /'
  check "folder outside: file kept" [ -e "$OUTSIDE/x.pdf" ]
  check "  reported in JSON" has '"kept":[{"filename":"x.pdf"'

  run ref remove d --force
  check "shared folder: file kept" [ -e "$FILES/d-1/x.pdf" ]
  check "  reported" has "x.pdf (the folder is also used by [e])"
  run ref remove e --force
  check "last user of the folder: folder deleted" absent "$FILES/d-1"

  stop_server
  echo '[{"id":"t","type":"book","title":"T1"},{"id":"t","type":"book","title":"T2"},
    {"id":"u","type":"book","title":"U","custom":{"attachments":{"directory":"u-1","files":[
     {"filename":"x.pdf","role":"supplement"}]}}}]' > "$LIB"
  [ "$1" = local ] || start_server
  run ref remove t --force
  check "two references with the same id: refused" [ "$STATUS" -eq 1 ]
  check "  nothing removed" ids_are "t,t,u"
  check "  suggests the selection screen" has 'run `ref remove` without an identifier'
  mv "$FILES" "$FILES-unplugged"
  run ref remove u --force
  check "attachments directory unavailable: reported" \
    has "could not be confirmed in $FILES/u-1:"
  check "  names the file" has "x.pdf (the attachments directory cannot be reached)"
  stop_server
}

mcp_remove() { # arguments of the tool call, as JSON
  : > "$TEST_DIR/mcp.log"
  { printf '%s\n' \
      '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"t","version":"1"}}}' \
      '{"jsonrpc":"2.0","method":"notifications/initialized"}' \
      "{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"tools/call\",\"params\":{\"name\":\"remove\",\"arguments\":$1}}"
    for _ in $(seq 100); do grep -q '"id":2' "$TEST_DIR/mcp.log" && break; sleep 0.1; done
  } | ref mcp 2>/dev/null > "$TEST_DIR/mcp.log"
  grep '"id":2' "$TEST_DIR/mcp.log"
}

phase_mcp() {
  isolate mcp
  echo "=== MCP ==="
  setup
  OUT="$(mcp_remove '{"id":"a","force":true}')"
  echo "$OUT" | sed 's/^/    | /'
  check "force: reference removed" ids_are "b,c,d,e"
  check "  files kept" [ -e "$FILES/a-1/fulltext.pdf" ]
  check "  location reported" has "Files left in $FILES/a-1"
  OUT="$(mcp_remove '{"id":"b","force":true,"deleteAttachments":true}')"
  check "deleteAttachments: files deleted" absent "$FILES/b-1"
  check "  reported" has "Deleted attachments in $FILES/b-1"
}

(phase_cli local) > "$ROOT_DIR/1.log" 2>&1 &
(phase_cli server) > "$ROOT_DIR/2.log" 2>&1 &
(phase_mcp) > "$ROOT_DIR/3.log" 2>&1 &
STOPPED=0
for JOB in $(jobs -p); do wait "$JOB" || STOPPED=$((STOPPED + 1)); done
{
  echo "=== local and server compared ==="
  OUT="$(diff "$ROOT_DIR/output-local" "$ROOT_DIR/output-server" 2>&1 || true)"
  check "same output with and without a server" [ -z "$OUT" ]
} > "$ROOT_DIR/4.log"

cat "$ROOT_DIR"/[1-4].log
PASS="$(cat "$ROOT_DIR"/[1-4].log | grep -c '^  PASS: ' || true)"
FAIL="$(cat "$ROOT_DIR"/[1-4].log | grep -c '^  FAIL: ' || true)"
echo ""; echo "Results: $PASS passed, $FAIL failed, $STOPPED phases stopped early"
[ "$FAIL" -eq 0 ] && [ "$STOPPED" -eq 0 ]
