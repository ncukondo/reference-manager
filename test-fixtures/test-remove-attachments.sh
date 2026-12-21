#!/usr/bin/env bash
set -euo pipefail

# Manual verification for removing references that have attachments (#134).
# Usage: ./test-fixtures/test-remove-attachments.sh
#
# Run `npm run build` first: this exercises the built CLI, not the sources.
# THIS DELETES FILES: library, attachments, config, data, cache and temp directories are all inside
# one temp directory, never the user's own.

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT_DIR="$(cd "$(mktemp -d)" && pwd -P)"
trap 'rm -rf "$ROOT_DIR"' EXIT

TEST_DIR="$ROOT_DIR"
export HOME="$TEST_DIR/home" TMPDIR="$TEST_DIR/tmp" # HOME: macOS ignores the XDG variables
export XDG_CONFIG_HOME="$TEST_DIR/xdg-config" XDG_DATA_HOME="$TEST_DIR/xdg-data"
export XDG_CACHE_HOME="$TEST_DIR/xdg-cache" XDG_STATE_HOME="$TEST_DIR/xdg-state"
export REFERENCE_MANAGER_LOCK_DIR="$TEST_DIR/locks"
export REFERENCE_MANAGER_NO_OPEN=1 # open nothing with the system's apps
unset REFERENCE_MANAGER_LIBRARY REFERENCE_MANAGER_CONFIG REFERENCE_MANAGER_ATTACHMENTS_DIR
mkdir -p "$HOME" "$TMPDIR"
LIB="$TEST_DIR/lib.json"
CONFIG="$TEST_DIR/config.toml"
FILES="$TEST_DIR/attachments"
OUTSIDE="$TEST_DIR/outside"
printf '[backup]\ndirectory = "%s"\n[attachments]\ndirectory = "%s"\n' \
  "$TEST_DIR/backups" "$FILES" > "$CONFIG"

ref() { node "$SCRIPT_DIR/../bin/cli.js" --no-update-check --config "$CONFIG" --library "$LIB" "$@"; }
PASS=0; FAIL=0
check() {
  local desc="$1"; shift
  if "$@"; then PASS=$((PASS + 1)); echo "  PASS: $desc";
  else FAIL=$((FAIL + 1)); echo "  FAIL: $desc"; echo "        output: $OUT"; fi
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

setup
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

echo '[{"id":"t","type":"book","title":"T1"},{"id":"t","type":"book","title":"T2"},
  {"id":"u","type":"book","title":"U","custom":{"attachments":{"directory":"u-1","files":[
   {"filename":"x.pdf","role":"supplement"}]}}}]' > "$LIB"
run ref remove t --force
check "two references with the same id: refused" [ "$STATUS" -eq 1 ]
check "  nothing removed" ids_are "t,t,u"
check "  suggests the selection screen" has 'run `ref remove` without an identifier'
mv "$FILES" "$FILES-unplugged"
run ref remove u --force
check "attachments directory unavailable: reported" \
  has "could not be confirmed in $FILES/u-1:"
check "  names the file" has "x.pdf (the attachments directory cannot be reached)"

echo ""; echo "Results: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
