#!/usr/bin/env bash
set -euo pipefail

# Manual verification for null values in `ref update` (#121).
# Usage: ./test-fixtures/test-update-null-values.sh
#
# Run `npm run build` first: this exercises the built CLI, not the sources.
# Uses a temporary config and library only.

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
TEST_DIR="$(mktemp -d)"
trap 'rm -rf "$TEST_DIR"' EXIT
export TMPDIR="$TEST_DIR" # keeps the portfile of a running server out of the test

LIB="$TEST_DIR/lib.json"
CONFIG="$TEST_DIR/config.toml"
PATCH="$TEST_DIR/patch.json"
printf '[server]\nauto_start = false\n' > "$CONFIG"

PASS=0; FAIL=0
ref() { node "$SCRIPT_DIR/../bin/cli.js" --config "$CONFIG" --library "$LIB" "$@"; }
check() {
  local desc="$1"; shift
  if "$@"; then echo "  PASS: $desc"; PASS=$((PASS + 1));
  else echo "  FAIL: $desc"; echo "        output: $OUT"; FAIL=$((FAIL + 1)); fi
}
run() { STATUS=0; OUT="$("$@" 2>&1)" || STATUS=$?; }
has() { [[ "$OUT" == *"$1"* ]]; }
file_lacks() { ! grep -q "$1" "$LIB"; }

echo "=== 1: null removes the field ==="
echo '[{"id":"a-2026","type":"article-journal","title":"A","page":"1-2"}]' > "$LIB"
echo '{"page": null}' > "$PATCH"
run ref update a-2026 "$PATCH"
check "reports the removal" has 'page: "1-2" → (removed)'
check "removes the key" file_lacks '"page"'
run ref list
check "library stays readable" [ "$STATUS" -eq 0 ]

echo "=== 2: an invalid value is refused ==="
cp "$LIB" "$TEST_DIR/before.json"
echo '{"volume": 12}' > "$PATCH"
run ref update a-2026 "$PATCH"
check "exits 1" [ "$STATUS" -eq 1 ]
check "names id and field" has '[a-2026] volume'
check "file is unchanged" cmp -s "$LIB" "$TEST_DIR/before.json"

echo "=== 3: a library that already contains null ==="
echo '[{"id":"ok","type":"book"},{"id":"a-2026","type":"article-journal","page":null}]' > "$LIB"
cp "$LIB" "$TEST_DIR/before.json"
run ref list
check "fails" [ "$STATUS" -ne 0 ]
check "names the file" has "$LIB"
check "names id and field" has '[a-2026] page: expected string, received null'
check "says how to fix it" has 'remove it or replace it with a string'
check "file is unchanged" cmp -s "$LIB" "$TEST_DIR/before.json"
echo "$OUT" | sed 's/^/    | /'
run ref server start
check "server start gives the same reason" has '[a-2026] page: expected string, received null'

echo ""; echo "Results: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
