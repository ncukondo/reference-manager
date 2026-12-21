#!/usr/bin/env bash
set -euo pipefail

# Manual verification for unquoted dates in `ref edit` (#142).
# Usage: ./test-fixtures/test-edit-unquoted-date.sh
#
# Run `npm run build` first: this exercises the built CLI, not the sources.
# `edit` needs a terminal: `script` (util-linux or BSD) gives it one, and the editor is a script.
# Config, data, cache (backups) and temp directories are all isolated from the user's own.

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
CLI="$SCRIPT_DIR/../bin/cli.js"
TEST_DIR="$(mktemp -d)"
trap 'rm -rf "$TEST_DIR"' EXIT
export HOME="$TEST_DIR/home" TMPDIR="$TEST_DIR/tmp" # HOME: macOS ignores the XDG variables
export XDG_CONFIG_HOME="$TEST_DIR/xdg-config" XDG_DATA_HOME="$TEST_DIR/xdg-data"
export XDG_CACHE_HOME="$TEST_DIR/xdg-cache"
export REFERENCE_MANAGER_LOCK_DIR="$TEST_DIR/locks" # the lock of newer versions, kept apart too
export REFERENCE_MANAGER_NO_OPEN=1 # open nothing with the system's apps
unset REFERENCE_MANAGER_LIBRARY REFERENCE_MANAGER_CONFIG VISUAL EDITOR
mkdir -p "$HOME" "$TMPDIR"

LIB="$TEST_DIR/lib.json"
CONFIG="$TEST_DIR/config.toml"
EDITOR_SCRIPT="$TEST_DIR/editor.mjs"
printf '[backup]\ndirectory = "%s"\n[server]\nauto_start = false\n' "$TEST_DIR/backups" > "$CONFIG"

# The editor puts $ADD after the line that matches $AFTER, as someone would type it
cat > "$EDITOR_SCRIPT" <<'EOF'
import { readFileSync, writeFileSync } from "node:fs";
const file = process.argv[2];
const lines = readFileSync(file, "utf-8").split("\n");
const at = lines.findIndex((line) => line.includes(process.env.AFTER));
if (at < 0) process.exit(1);
lines.splice(at + 1, 0, ...process.env.ADD.split("\\n"));
writeFileSync(file, lines.join("\n"));
EOF

if ! command -v script >/dev/null; then
  echo "SKIP: needs \`script\` to give \`ref edit\` a terminal"
  exit 0
fi

PASS=0; FAIL=0
ref() { node "$CLI" --no-update-check --config "$CONFIG" --library "$LIB" "$@"; }
# edit_in_terminal <after> <add> <edit args>...: runs `ref edit` in a terminal, with an editor
# that adds <add> after the line containing <after>
edit_in_terminal() {
  export AFTER="$1" ADD="$2"; shift 2
  local cmd
  cmd="node '$CLI' --no-update-check --config '$CONFIG' --library '$LIB' edit $* --editor 'node $EDITOR_SCRIPT'"
  if script -qec true /dev/null >/dev/null 2>&1; then
    script -qec "$cmd" /dev/null # util-linux
  else
    script -q /dev/null sh -c "$cmd" # BSD (macOS)
  fi
}
check() {
  local desc="$1"; shift
  if "$@"; then echo "  PASS: $desc"; PASS=$((PASS + 1));
  else echo "  FAIL: $desc"; echo "        output: $OUT"; FAIL=$((FAIL + 1)); fi
}
run() { STATUS=0; OUT="$("$@" 2>&1)" || STATUS=$?; }
date_is() { # <field> <expected date-parts as JSON>
  node -e '
    const [lib, field, expected] = process.argv.slice(1);
    const item = JSON.parse(require("fs").readFileSync(lib, "utf-8"))[0];
    process.exit(JSON.stringify(item[field]) === JSON.stringify({ "date-parts": JSON.parse(expected) }) ? 0 : 1);
  ' "$LIB" "$1" "$2"
}
list_works() { run ref list; [[ $STATUS -eq 0 && "$OUT" == *"A"* ]]; }
reset_library() { echo '[{"id":"a","type":"book","title":"A"}]' > "$LIB"; }

for date in 2021-01-02 2021-01 2021; do
  echo "=== YAML: unquoted $date ==="
  reset_library
  parts="[[${date//-0/,}]]"; parts="${parts//-/,}"
  run edit_in_terminal "title: A" "  issued: $date\n  accessed: $date" a
  check "edit reports the update" [ "$STATUS" -eq 0 ]
  check "issued is saved as $parts" date_is issued "$parts"
  check "accessed is saved as $parts" date_is accessed "$parts"
  check "the library can still be read" list_works
done

echo "=== JSON: editing is unchanged ==="
reset_library
run edit_in_terminal '"title": "A"' '  ,"issued": "2021-01-02"' a --format json
check "edit reports the update" [ "$STATUS" -eq 0 ]
check "issued is saved as [[2021,1,2]]" date_is issued "[[2021,1,2]]"
check "the library can still be read" list_works

echo
echo "Passed: $PASS, Failed: $FAIL"
[ "$FAIL" -eq 0 ]
