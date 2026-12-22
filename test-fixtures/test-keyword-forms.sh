#!/usr/bin/env bash
set -euo pipefail

# Manual verification: `keyword` has one form on every path (#153).
# Usage: ./test-fixtures/test-keyword-forms.sh
#
# Run `npm run build` first: this exercises the built CLI, not the sources.
# Everything runs in a temporary directory; no real config, cache or library is touched.

PROJECT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$WORK/tmp" "$WORK/home"
export HOME="$WORK/home" XDG_CONFIG_HOME="$WORK/config" XDG_CACHE_HOME="$WORK/cache"
export XDG_DATA_HOME="$WORK/data" XDG_STATE_HOME="$WORK/state" TMPDIR="$WORK/tmp"
export REFERENCE_MANAGER_LOCK_DIR="$WORK/locks"
export REFERENCE_MANAGER_NO_OPEN=1 # open nothing with the system's apps
unset REFERENCE_MANAGER_LIBRARY REFERENCE_MANAGER_CONFIG

printf '[server]\nauto_start = false\n' > "$WORK/config.toml"
cd "$WORK"

LIB="$WORK/library.json"
KEYWORD="alpha; Diabetes Mellitus, Type 2"
CUSTOM='"custom":{"uuid":"123e4567-e89b-12d3-a456-426614174153","created_at":"2024-01-01T00:00:00.000Z","timestamp":"2024-01-01T00:00:00.000Z"}'
FAIL=0

ref() { node "$PROJECT_DIR/bin/cli.js" --config "$WORK/config.toml" --library "$LIB" "$@"; }

# Print the keyword of every item in the library file, one JSON value per line
keywords() {
  node -e '
    const items = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf-8"));
    for (const i of items) console.log(JSON.stringify(i.keyword ?? null));' "$LIB"
}

check() { # name, actual, expected
  if [ "$2" = "$3" ]; then echo "  PASS: $1"; else echo "  FAIL: $1"; echo "        got:      $2"; echo "        expected: $3"; FAIL=1; fi
}

echo "Library file with an array keyword, then an unrelated update"
printf '[{"id":"a","type":"book","title":"T","keyword":["alpha","Diabetes Mellitus, Type 2"],%s}]' "$CUSTOM" > "$LIB"
ref update a --set "title=T2" > /dev/null 2>&1
check "array kept, stored as string" "$(keywords)" "\"$KEYWORD\""

echo "Library file with a number keyword"
printf '[{"id":"n","type":"book","keyword":5,%s}]' "$CUSTOM" > "$LIB"
before="$(cat "$LIB")"
if out=$(ref update n --set "title=T2" 2>&1); then
  check "update fails" "succeeded" "failed"
else
  check "error names the field" "$(grep -c '\[n\] keyword' <<< "$out")" "1"
fi
check "file untouched" "$(cat "$LIB")" "$before"

echo "ref add: string and array form"
echo '[]' > "$LIB"
printf '[{"id":"s","type":"book","title":"S","keyword":"%s"},{"id":"r","type":"book","title":"R","keyword":["alpha","Diabetes Mellitus, Type 2"]}]' "$KEYWORD" > input.json
ref add input.json > /dev/null 2>&1
check "both stored as the same string" "$(keywords | sort -u)" "\"$KEYWORD\""

echo "ref update: JSON and --set give the same result"
printf '[{"id":"u","type":"book","title":"U",%s}]' "$CUSTOM" > "$LIB"
printf '{"keyword":["alpha","Diabetes Mellitus, Type 2"]}' > up.json
ref update u up.json > /dev/null 2>&1
json_result="$(keywords)"
ref update u --set "keyword=" > /dev/null 2>&1
check "--set keyword= removes the field" "$(keywords)" "null"
ref update u --set "keyword=$KEYWORD" > /dev/null 2>&1
check "--set equals JSON array" "$(keywords)" "$json_result"
ref update u --set "keyword+=gamma; delta" > /dev/null 2>&1
check "keyword+= adds several" "$(keywords)" "\"$KEYWORD; gamma; delta\""

echo "Output: list -o json and export -o json"
list_kw=$(ref list -o json | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.stringify(JSON.parse(s).items[0].keyword)))')
export_kw=$(ref export u -o json | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.stringify(JSON.parse(s).keyword)))')
check "list -o json gives the string" "$list_kw" "\"$KEYWORD; gamma; delta\""
check "export -o json gives the same" "$export_kw" "$list_kw"

exit "$FAIL"
