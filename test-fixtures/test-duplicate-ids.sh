#!/usr/bin/env bash
set -euo pipefail

# Manual verification: references with the same id or uuid are told apart (#156).
# Usage: ./test-fixtures/test-duplicate-ids.sh
#
# Run `npm run build` first: this exercises the built CLI, not the sources.
# Everything runs in a temporary directory; no real config, cache or library is touched.
# Nothing is looked up on the network: the references have no DOI or PMID.
#
# TTY-required (run by hand in a terminal, with a copy of this library):
# - `ref search -t twin`, select one, action "Remove": the message names both and says how to
#   correct the file; the search ends with exit code 1, and the other selected ones are removed.

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
source "$SCRIPT_DIR/lib/isolation.sh"

LIB="$TEST_DIR/library.json"
FAIL=0

ref() { node "$PROJECT_DIR/bin/cli.js" --config "$CONFIG" --library "$LIB" "$@"; }

check() { # name, actual, expected
  if [ "$2" = "$3" ]; then echo "  PASS: $1"; else echo "  FAIL: $1"; echo "        got:      $2"; echo "        expected: $3"; FAIL=1; fi
}

# Exit code of a command, with its stderr in $err
code_of() {
  local status=0
  err="$(ref "$@" 2>&1 >/dev/null)" || status=$?
  echo "$status"
}

U1=11111111-1111-4111-8111-111111111111
U2=22222222-2222-4222-8222-222222222222
U3=33333333-3333-4333-8333-333333333333
item() { # id, title, uuid
  printf '{"id":"%s","type":"book","title":"%s","custom":{"uuid":"%s","created_at":"2024-01-01T00:00:00Z","timestamp":"2024-01-01T00:00:00Z"}}' "$1" "$2" "$3"
}
printf '[%s,%s,%s,%s]' "$(item same First $U1)" "$(item same Second $U2)" \
  "$(item twin "Twin one" $U3)" "$(item twin "Twin two" $U3)" > "$LIB"
before="$(cat "$LIB")"

echo "An id that two references have"
for cmd in show cite export; do
  check "$cmd: exit code 1" "$(code_of "$cmd" same)" "1"
done
err="$(ref show same 2>&1 >/dev/null || true)"
check "names both, with their uuids" "$(grep -c "\"First\" (uuid $U1), \"Second\" (uuid $U2)" <<< "$err")" "1"
check "offers --uuid" "$(grep -c -- "--uuid $U1" <<< "$err")" "1"
check "update: exit code 1" "$(code_of update same --set title=Changed)" "1"
check "file untouched" "$(cat "$LIB")" "$before"

echo "Choose one by its uuid"
check "show --uuid" "$(ref show --uuid "$U2" -o json | node -e 'process.stdin.on("data",d=>console.log(JSON.parse(d).title))')" "Second"

echo "Same id and same uuid"
check "remove: exit code 1" "$(code_of remove twin --force)" "1"
err="$(ref remove twin --force 2>&1 >/dev/null || true)"
check "says how to correct the file" "$(grep -c '"uuid" line' <<< "$err")" "1"
check "file untouched" "$(cat "$LIB")" "$before"

echo "ref check names them"
printf '[%s,%s,%s,%s,%s]' "$(item same First $U1)" "$(item same Second $U2)" \
  "$(item twin "Twin one" $U3)" "$(item twin "Twin two" $U3)" \
  "$(item solo Solo 44444444-4444-4444-8444-444444444444)" > "$LIB"
err="$(ref check solo --no-metadata 2>&1 >/dev/null || true)"
check "header" "$(grep -c 'Not unique, so commands refuse them: 2 ids, 1 uuid' <<< "$err")" "1"

echo "A new id by uuid tells them apart"
ref update --uuid "$U2" --set "id=same-2" > /dev/null 2>&1
check "show same" "$(ref show same -o json | node -e 'process.stdin.on("data",d=>console.log(JSON.parse(d).title))')" "First"

echo "ref add: the same DOI twice in one input"
echo '[]' > "$LIB"
printf '[{"id":"a","type":"book","title":"A","DOI":"10.1234/once"},{"id":"b","type":"book","title":"B","DOI":"https://doi.org/10.1234/once"}]' > input.json
ref add input.json -o json > out.json 2>/dev/null || true
check "one added, one skipped" "$(node -e 'const r=require(process.argv[1]);console.log(r.added.length+" "+r.skipped.length+" "+r.skipped[0].existingId)' "$TEST_DIR/out.json")" "1 1 a"

if [ "$FAIL" -ne 0 ]; then echo "FAILED"; exit 1; fi
echo "All passed"
