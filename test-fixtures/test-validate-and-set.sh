#!/usr/bin/env bash
set -euo pipefail

# Manual verification for values checked before saving (#157) and several --set on one field (#176).
# Usage: ./test-fixtures/test-validate-and-set.sh
#
# Run `npm run build` first: this exercises the built CLI, not the sources.
# `edit` needs a terminal: `script` (util-linux or BSD) gives it one, and the editor is a script.
# Config, data, cache (backups), temp and lock directories are all isolated from the user's own.
# Not covered here (needs a person at a terminal): the prompt that `ref edit` shows after a
# validation error. See src/cli/commands/edit.validate-and-remove.test.ts.

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
CLI="$SCRIPT_DIR/../bin/cli.js"
source "$SCRIPT_DIR/lib/isolation.sh"
unset VISUAL EDITOR

LIB="$TEST_DIR/lib.json"
PATCH="$TEST_DIR/patch.json"
EDITOR_SCRIPT="$TEST_DIR/editor.mjs"

# The editor deletes the lines that contain $DELETE, as someone would
cat > "$EDITOR_SCRIPT" <<'EOF'
import { readFileSync, writeFileSync } from "node:fs";
const file = process.argv[2];
const lines = readFileSync(file, "utf-8").split("\n");
const kept = lines.filter((line) => !line.includes(process.env.DELETE));
if (kept.length === lines.length) process.exit(1);
writeFileSync(file, kept.join("\n"));
EOF

PASS=0; FAIL=0
ref() { node "$CLI" --no-update-check --config "$CONFIG" --library "$LIB" "$@"; }
check() {
  local desc="$1"; shift
  if "$@"; then echo "  PASS: $desc"; PASS=$((PASS + 1));
  else echo "  FAIL: $desc"; echo "        output: $OUT"; FAIL=$((FAIL + 1)); fi
}
run() { STATUS=0; OUT="$("$@" 2>&1)" || STATUS=$?; }
has() { [[ "$OUT" == *"$1"* ]]; }
# field_is <JS expression on the first item> <expected JSON>
field_is() {
  node -e '
    const [lib, expr, expected] = process.argv.slice(1);
    const item = JSON.parse(require("fs").readFileSync(lib, "utf-8"))[0];
    const actual = JSON.stringify(new Function("item", `return ${expr}`)(item));
    process.exit(actual === expected ? 0 : 1);
  ' "$LIB" "$1" "$2"
}
reset_library() {
  echo '[{"id":"a","type":"article-journal","title":"A","volume":"3","keyword":"k1; k2",
    "author":[{"family":"Smith","given":"J"}],
    "custom":{"uuid":"11111111-1111-4111-8111-111111111111","tags":["a","b"]}}]' > "$LIB"
}

echo "=== 1: several --set on one field (#176) ==="
reset_library
run ref update a --set "custom.tags-=a" --set "custom.tags+=z"
check "exits 0" [ "$STATUS" -eq 0 ]
check "tags are [b, z]" field_is "item.custom.tags" '["b","z"]'
run ref update a --set "keyword=x; y" --set "keyword+=w" --set "keyword-=x"
check "keyword is \"y; w\"" field_is "item.keyword" '"y; w"'

echo "=== 2: an empty value removes the field (#157) ==="
reset_library
run ref update a --set "custom.tags=" --set "author=" --set "keyword="
check "exits 0" [ "$STATUS" -eq 0 ]
check "tags removed" field_is '"tags" in item.custom' 'false'
check "author removed" field_is '"author" in item' 'false'
check "keyword removed" field_is '"keyword" in item' 'false'
run ref update a --set "custom.tags+="
check "nothing to add: exits 1" [ "$STATUS" -eq 1 ]
check "nothing to add: says so" has "Nothing to add"
run ref update a --set "title+=x"
check "+= on a title: exits 1" [ "$STATUS" -eq 1 ]
run ref update a --set "custom.tags+= x, y "
check "tags+= splits on commas and trims" field_is "item.custom.tags" '["x","y"]'
run ref update a --set "custom.tags-=x,y"
check "no tag left removes the field" field_is '"tags" in item.custom' 'false'

echo "=== 3: invalid values are refused and change nothing (#157) ==="
reset_library
cp "$LIB" "$TEST_DIR/before.json"
for set in "type=nonsense" "issued.raw=2021-13-45" "id="; do
  run ref update a --set "$set"
  check "--set $set: exits 1" [ "$STATUS" -eq 1 ]
  check "--set $set: file unchanged" cmp -s "$LIB" "$TEST_DIR/before.json"
done
run ref update a --set "issued.raw=2021-21"
check "a season month without a day is accepted" [ "$STATUS" -eq 0 ]
cp "$LIB" "$TEST_DIR/before.json"
echo '{"issued": {"date-parts": [[2021, 2, 29]]}}' > "$PATCH"
run ref update a "$PATCH"
check "JSON 2021-02-29: names the reason" has "day 29 is not in 2021-02"
echo '[{"id":"b","type":"nonsense","title":"B"}]' > "$TEST_DIR/new.json"
run ref add "$TEST_DIR/new.json"
check "add: refuses an unknown type" has '"nonsense" is not a CSL type'
check "add: file unchanged" cmp -s "$LIB" "$TEST_DIR/before.json"

echo "=== 4: a library with such values stays readable and editable ==="
echo '[{"id":"old","type":"journal-article","issued":{"date-parts":[[2021,13]]}}]' > "$LIB"
run ref list
check "list exits 0" [ "$STATUS" -eq 0 ]
run ref update old --set "title=T"
check "an update of another field exits 0" [ "$STATUS" -eq 0 ]

echo "=== 5: ref edit removes a field whose line is deleted (#157) ==="
if ! command -v script >/dev/null; then
  echo "  SKIP: needs \`script\` to give \`ref edit\` a terminal"
else
  reset_library
  export DELETE='volume:'
  cmd="node '$CLI' --no-update-check --config '$CONFIG' --library '$LIB' edit a --editor 'node $EDITOR_SCRIPT'"
  if script -qec true /dev/null >/dev/null 2>&1; then
    run script -qec "$cmd" /dev/null # util-linux
  else
    run script -q /dev/null sh -c "$cmd" # BSD (macOS)
  fi
  check "edit reports the removal" has 'volume: "3" → (removed)'
  check "volume removed" field_is '"volume" in item' 'false'
  check "title kept" field_is "item.title" '"A"'
fi

echo ""; echo "Results: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
