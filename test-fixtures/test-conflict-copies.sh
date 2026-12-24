#!/usr/bin/env bash
set -euo pipefail

# Manual verification for conflict copies made by sync clients (#136, ADR-019).
# Two computers are simulated in temporary folders: a sync conflict is a file renamed beside the
# library. No cloud drive is used.
# Usage: ./test-fixtures/test-conflict-copies.sh
#
# Run `npm run build` first — this exercises the built CLI, not the sources.

# CLI: the command line to test, with absolute paths (default: node <repository>/bin/cli.js)
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
PASS=0
FAIL=0
source "$SCRIPT_DIR/lib/isolation.sh"

mkdir -p "$TEST_DIR/cloud" "$TEST_DIR/pc-b"
LIB="$TEST_DIR/cloud/library.json"
LIB_B="$TEST_DIR/pc-b/library.json"
# shellcheck disable=SC2086 # CLI may be a command line
cli() { ${CLI:-node "$PROJECT_DIR/bin/cli.js"} --config "$CONFIG" --library "$LIB" "$@"; }
# The other computer, with its own backups
# shellcheck disable=SC2086
cli_b() {
  ${CLI:-node "$PROJECT_DIR/bin/cli.js"} --config "$CONFIG" --library "$LIB_B" \
    --backup-dir "$TEST_DIR/backups-b" "$@"
}

cat > "$LIB" <<'JSON'
[
  {"id":"Smith2020","type":"article-journal","title":"Original title",
   "custom":{"uuid":"11111111-1111-4111-8111-111111111111",
             "created_at":"2026-01-01T00:00:00.000Z","timestamp":"2026-01-01T00:00:00.000Z"}}
]
JSON

expect_contains() {
  local desc="$1" haystack="$2" needle="$3"
  if [[ "$haystack" == *"$needle"* ]]; then
    echo "  PASS: $desc"
    PASS=$((PASS + 1))
  else
    echo "  FAIL: $desc"
    echo "        expected to contain: $needle"
    echo "        got: $haystack"
    FAIL=$((FAIL + 1))
  fi
}

expect_not_contains() {
  local desc="$1" haystack="$2" needle="$3"
  if [[ "$haystack" != *"$needle"* ]]; then
    echo "  PASS: $desc"
    PASS=$((PASS + 1))
  else
    echo "  FAIL: $desc"
    echo "        expected not to contain: $needle"
    FAIL=$((FAIL + 1))
  fi
}

expect_exit() {
  local desc="$1" expected="$2"
  shift 2
  local code=0
  "$@" >/dev/null 2>&1 || code=$?
  if [[ "$code" -eq "$expected" ]]; then
    echo "  PASS: $desc"
    PASS=$((PASS + 1))
  else
    echo "  FAIL: $desc (exit $code, expected $expected)"
    FAIL=$((FAIL + 1))
  fi
}

expect_file() {
  local desc="$1" file="$2"
  if [[ -f "$file" ]]; then
    echo "  PASS: $desc"
    PASS=$((PASS + 1))
  else
    echo "  FAIL: $desc (no $file)"
    FAIL=$((FAIL + 1))
  fi
}

expect_no_file() {
  local desc="$1" file="$2"
  if [[ ! -e "$file" ]]; then
    echo "  PASS: $desc"
    PASS=$((PASS + 1))
  else
    echo "  FAIL: $desc ($file is there)"
    FAIL=$((FAIL + 1))
  fi
}

NOTICE="may be a sync conflict copy"

echo "Two computers change the library before it is synced"
cp "$LIB" "$LIB_B"
cli update Smith2020 --set "title=Changed on A" >/dev/null 2>&1
cli_b update Smith2020 --set "note=Added on B" >/dev/null 2>&1
BEFORE="$(cli list -o json 2>/dev/null)"
# The sync client keeps B's version as a copy beside the library
cp "$LIB_B" "$TEST_DIR/cloud/library-PC-B.json"

ERR="$(cli list -o json 2>&1 >/dev/null)"
OUT="$(cli list -o json 2>/dev/null)"
expect_contains "list names the copy on stderr" "$ERR" "library-PC-B.json beside the library $NOTICE"
if [[ "$OUT" == "$BEFORE" ]]; then
  echo "  PASS: stdout is unchanged"
  PASS=$((PASS + 1))
else
  echo "  FAIL: stdout changed"
  FAIL=$((FAIL + 1))
fi

echo "ref conflicts"
OUT="$(cli conflicts 2>&1)"
expect_contains "lists the copy with changes" "$OUT" "library-PC-B.json"
expect_contains "says it has changes" "$OUT" "has changes"
OUT="$(cli conflicts -o json 2>/dev/null)"
expect_contains "json gives the verdict" "$OUT" '"verdict": "has-changes"'

echo "ref conflicts ignore"
cli conflicts ignore library-PC-B.json >/dev/null
ERR="$(cli show Smith2020 2>&1 >/dev/null)"
expect_not_contains "an ignored copy is not named" "$ERR" "$NOTICE"
cli conflicts ignore --undo library-PC-B.json >/dev/null
ERR="$(cli show Smith2020 2>&1 >/dev/null)"
expect_contains "after --undo it is named again" "$ERR" "$NOTICE"

echo "ref conflicts set-aside"
expect_exit "refuses a copy with changes without --force" 1 cli conflicts set-aside library-PC-B.json
[[ -f "$TEST_DIR/cloud/library-PC-B.json" ]] && { echo "  PASS: copy kept"; PASS=$((PASS + 1)); } \
  || { echo "  FAIL: copy removed"; FAIL=$((FAIL + 1)); }
OUT="$(cli conflicts set-aside --force library-PC-B.json 2>&1)"
expect_contains "sets it aside with --force" "$OUT" "Set aside library-PC-B.json: $TEST_DIR/backups/"
ERR="$(cli show Smith2020 2>&1 >/dev/null)"
expect_not_contains "nothing is named afterwards" "$ERR" "$NOTICE"
OUT="$(cli conflicts 2>&1)"
expect_contains "the list is empty" "$OUT" "No conflict copies beside"

echo "Another library kept beside it, ignored by name"
THESIS="$TEST_DIR/cloud/library-thesis.json"
# Made from the library's only reference: it looks like a copy
sed -E 's/"title": ?"[^"]*"/"title": "Thesis title"/' "$LIB" > "$THESIS"
ERR="$(cli show Smith2020 2>&1 >/dev/null)"
expect_contains "it is named at first" "$ERR" "library-thesis.json beside the library $NOTICE"
OUT="$(cli conflicts 2>&1)"
expect_contains "the list tells how to ignore it by name" "$OUT" "ref conflicts ignore --by-name"
cli conflicts ignore --by-name library-thesis.json >/dev/null
sed -E 's/"title": ?"[^"]*"/"title": "Thesis title, changed"/' "$LIB" > "$THESIS"
ERR="$(cli show Smith2020 2>&1 >/dev/null)"
expect_not_contains "it is not named after it changes" "$ERR" "$NOTICE"
OUT="$(cli conflicts 2>&1)"
expect_contains "the list shows it as ignored by name" "$OUT" "ignored by name"
cli conflicts set-aside --force library-thesis.json >/dev/null
# A sync client reuses the name for a new copy
sed -E 's/"title": ?"[^"]*"/"title": "A new copy"/' "$LIB" > "$THESIS"
ERR="$(cli show Smith2020 2>&1 >/dev/null)"
expect_contains "after set-aside a new file of that name is named" "$ERR" "library-thesis.json beside the library $NOTICE"

echo "ref conflicts merge"
cli conflicts set-aside --force library-thesis.json >/dev/null
COPY="$TEST_DIR/cloud/library-PC-B.json"
rm -rf "$TEST_DIR/backups-b"
cp "$LIB" "$LIB_B"
cli_b update Smith2020 --set "volume=12" >/dev/null 2>&1
cli update Smith2020 --set "note=Merged on A" >/dev/null 2>&1
cp "$LIB_B" "$COPY"
OUT="$(cli conflicts merge --dry-run 2>&1)"
expect_contains "the plan names the common ancestor" "$OUT" "Common ancestor: backup of"
expect_contains "the plan names the changed field" "$OUT" "Smith2020 volume: \"12\" (copy)"
expect_not_contains "--dry-run changes nothing" "$(cat "$LIB")" '"volume"'
expect_exit "writes without a terminal, as nothing is dropped" 0 cli conflicts merge --keep
OUT="$(cat "$LIB")"
expect_contains "the change of B is in the library" "$OUT" '"volume": "12"'
expect_contains "the change of A stays" "$OUT" "Merged on A"
ERR="$(cli show Smith2020 2>&1 >/dev/null)"
expect_not_contains "a merged copy is not named again" "$ERR" "$NOTICE"
expect_file "--keep leaves the copy" "$COPY"
expect_exit "a merged copy is set aside without --force" 0 cli conflicts set-aside library-PC-B.json

echo "ref conflicts merge with a conflict"
cp "$LIB" "$LIB_B"
cli_b update Smith2020 --set "title=Title of B" >/dev/null 2>&1
cli update Smith2020 --set "title=Title of A" >/dev/null 2>&1
cp "$LIB_B" "$COPY"
expect_exit "exits with 2 without a decision" 2 cli conflicts merge
OUT="$(cli conflicts merge -o json 2>/dev/null || true)"
expect_contains "json gives the conflict" "$OUT" '"field": "title"'
expect_contains "nothing was written" "$(cat "$LIB")" "Title of A"
expect_exit "--prefer copy needs --yes, as a value is dropped" 2 cli conflicts merge --prefer copy
OUT="$(cli conflicts merge --prefer copy 2>/dev/null || true)"
expect_contains "the plan names the value that is taken" "$OUT" 'taken:   "Title of B" (copy)'
expect_contains "the plan names the value that is dropped" "$OUT" 'dropped: "Title of A" (library)'
expect_contains "nothing was written without --yes" "$(cat "$LIB")" "Title of A"
expect_file "the copy stays as long as nothing is written" "$COPY"
cp "$LIB" "$TEST_DIR/before.json"
cp "$COPY" "$TEST_DIR/copy.json"
OUT="$(cli conflicts merge --prefer copy --yes 2>&1)"
expect_contains "the end tells how to undo the merge" "$OUT" "To undo the merge, decompress the backup"
expect_contains "the value of the copy is taken" "$(cat "$LIB")" "Title of B"
expect_contains "the copy is set aside" "$OUT" "Set aside library-PC-B.json: $TEST_DIR/backups/"
expect_no_file "it is no longer in the synced folder" "$COPY"

echo "Undoing the merge as its output says, and merging again"
# Paths are given as arguments for a shell, with quotes if they need them
BACKUP_ARGUMENT="$(sed -n "s/^To undo the merge, .* in the README): //p" <<<"$OUT")"
eval "BACKUP=$BACKUP_ARGUMENT"
STORED="$(sed -n "s/^Set aside library-PC-B.json: //p" <<<"$OUT")"
STORED_ARGUMENT="$(sed -n "s/^  \(.*\) -> .*/\1/p" <<<"$OUT")"
eval "STORED_IN_STEPS=$STORED_ARGUMENT"
expect_contains "it names where the copy has to go" "$STORED_IN_STEPS" "$STORED"
gunzip -c "$BACKUP" > "$LIB"
gunzip -c "$STORED" > "$COPY"
expect_exit "the library is as before" 0 cmp "$LIB" "$TEST_DIR/before.json"
expect_exit "so is the copy" 0 cmp "$COPY" "$TEST_DIR/copy.json"
expect_contains "it names the command that tells of the undoing" "$OUT" "ref conflicts ignore --undo library-PC-B.json"
expect_contains "which is needed first" "$(cli conflicts merge --prefer copy --yes 2>&1)" "it was merged already"
cli conflicts ignore --undo library-PC-B.json >/dev/null
expect_exit "then it can be merged again" 0 cli conflicts merge --prefer copy --yes
expect_contains "with the same result" "$(cat "$LIB")" "Title of B"

echo "ref conflicts merge in a terminal"
if python3 -c "import pty" 2>/dev/null; then
  cp "$TEST_DIR/before.json" "$LIB"
  cp "$TEST_DIR/copy.json" "$COPY"
  cli conflicts ignore --undo library-PC-B.json >/dev/null
  terminal() {
    # shellcheck disable=SC2086
    CI=false TERM=xterm-256color python3 "$SCRIPT_DIR/pseudo-terminal.py" "$1" \
      ${CLI:-node "$PROJECT_DIR/bin/cli.js"} --config "$CONFIG" --library "$LIB" conflicts merge
  }
  ASK='{"wait":"Conflict 1/1"},{"wait":"Esc: cancel"},{"sleep":0.8}'
  OUT="$(terminal "[$ASK,{\"send\":\"\u0003\"}]")"
  expect_contains "Ctrl+C at the question cancels" "$OUT" 'Cancelled.'
  expect_contains "with exit code 2" "$OUT" '"code": 2'
  expect_contains "and nothing is written" "$(cat "$LIB")" "Title of A"
  OUT="$(terminal "[$ASK,{\"send\":\"\u001b[B\"},{\"sleep\":0.2},{\"send\":\"\r\"},{\"wait\":\"(y/N)\"},{\"send\":\"y\r\"}]")"
  expect_contains "the answer is in the plan that is confirmed" "$OUT" "decided by your answer"
  expect_contains "it is merged" "$OUT" '"code": 0'
  expect_contains "with the value chosen" "$(cat "$LIB")" "Title of B"
  expect_no_file "and the copy is set aside" "$COPY"
else
  echo "  SKIP: no Python 3 for a pseudo terminal"
fi

echo
echo "PASS: $PASS  FAIL: $FAIL"
[[ "$FAIL" -eq 0 ]]
