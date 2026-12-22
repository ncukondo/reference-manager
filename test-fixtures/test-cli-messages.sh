#!/usr/bin/env bash
set -euo pipefail

# Manual verification for the CLI messages of #160, #177 and #178.
# Usage: ./test-fixtures/test-cli-messages.sh
#
# Run `npm run build` first: this exercises the built CLI, not the sources.
# Config, data, cache, home (shell files) and temp directories are all isolated from the user's own.
# Section 6 needs `script` of util-linux for a terminal; it is skipped without it.

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
source "$SCRIPT_DIR/lib/isolation.sh"

CLI="$SCRIPT_DIR/../bin/cli.js"
LIB="$TEST_DIR/lib.json"

PASS=0; FAIL=0
ref() { node "$CLI" --no-update-check --config "$CONFIG" --library "$LIB" "$@"; }
check() {
  local desc="$1"; shift
  if "$@"; then echo "  PASS: $desc"; PASS=$((PASS + 1));
  else echo "  FAIL: $desc"; echo "        stdout: $OUT"; echo "        stderr: $ERR"; FAIL=$((FAIL + 1)); fi
}
run() { STATUS=0; "$@" > "$TEST_DIR/out" 2> "$TEST_DIR/err" || STATUS=$?; OUT="$(cat "$TEST_DIR/out")"; ERR="$(cat "$TEST_DIR/err")"; }
out_has() { [[ "$OUT" == *"$1"* ]]; }
err_has() { [[ "$ERR" == *"$1"* ]]; }
lacks() { [[ "$OUT$ERR" != *"$1"* ]]; }
only_key() { [[ "$OUT" =~ ^@[a-z0-9]+$ ]]; }
silent_failure() { [ "$STATUS" -eq 1 ] && [ -z "$OUT" ] && [[ "$ERR" != *Error* ]]; } # Node may warn on stderr

cat > "$LIB" <<'EOF'
[{"id":"a1","type":"book","title":"Alpha","author":[{"family":"Smith","given":"A"}]},
 {"id":"a2","type":"book","title":"Beta","author":[{"family":"Smith","given":"B"}]},
 {"id":"a3","type":"book","title":"Gamma","author":[{"family":"Smith","given":"C"}]}]
EOF

echo "=== 1: ID change without and with a collision (#160) ==="
run ref update a1 --set id=x1
check "free id: no collision line" lacks "collision"
check "free id: shown as a change" err_has 'id: "a1" → "x1"'
run ref update a2 --set id=x1
check "taken id: names requested and given id" err_has "ID collision resolved: x1 → x1a"

echo "=== 2: pagination header (#177) ==="
run ref list --limit 2 --ids-only
check "list --ids-only: only ids on stdout" [ "$(printf '%s\n' "$OUT" | grep -vc '^[a-z0-9]*$')" -eq 0 ]
check "list --ids-only: header on stderr" err_has "# Showing 1-2 of 3 references"
run ref search smith --limit 1 --pandoc-key
check "search --pandoc-key: only a key on stdout" only_key
check "search --pandoc-key: header on stderr" err_has "# Showing 1-1 of 3 references"
run ref list --limit 10 --ids-only
check "limit above total: no header" lacks "Showing"
run ref list --limit 2
check "pretty: header on stdout" out_has "# Showing 1-2 of 3 references"
run ref list --limit 2 --ids-only --quiet
check "--quiet: no header" lacks "Showing"

echo "=== 3: add --verbose (#160) ==="
run ref add "$TEST_DIR/missing-file.json"
check "without --verbose: error cut" err_has "..."
run ref add --verbose "$TEST_DIR/missing-file.json"
check "--verbose after add: whole error" err_has "Hint: If this is a file path"
run node "$CLI" --verbose --no-update-check --config "$CONFIG" --library "$LIB" add "$TEST_DIR/missing-file.json"
check "--verbose before add: whole error" err_has "Hint: If this is a file path"

echo "=== 4: config get and --section (#160) ==="
run ref config get nope.key
check "unknown key: exit 1" [ "$STATUS" -eq 1 ]
check "unknown key: says so" err_has "Unknown configuration key: 'nope.key'"
run ref config get server.port
check "removed key: says so" err_has "Configuration key 'server.port' was removed and has no effect"
run ref config get pubmed.api_key
check "unset key: exit 1 without a word" silent_failure
run ref config show --section nope
check "unknown section: exit 1" [ "$STATUS" -eq 1 ]
check "unknown section: lists sections" err_has "attachments, backup, citation, cli, fulltext, pubmed, url"
run ref config show --section url
check "url section is shown" out_has "archive_format"
PUBMED_API_KEY=pubmed-secret-1234 run ref config show
check "show hides an API key" out_has 'api_key = "****1234"'
check "show does not print it" lacks "pubmed-secret"
PUBMED_API_KEY=pubmed-secret-1234 run ref config get pubmed.api_key
check "get gives it when asked by name" out_has "pubmed-secret-1234"

echo "=== 5: library that is a folder (#160) ==="
mkdir "$TEST_DIR/folder"
run node "$CLI" --no-update-check --config "$CONFIG" --library "$TEST_DIR/folder" list
check "says it is a folder" err_has "Cannot read the library $TEST_DIR/folder: it is a folder, not a file"
check "no raw EISDIR text" lacks "illegal operation"

echo "=== 6: completion for the chosen shell (#178) ==="
if script --version 2>/dev/null | grep -q util-linux; then
  # One answer at a time: each question reads the input anew
  (sleep 1; printf 'fish\n'; sleep 1; printf 'y\n'; sleep 2) |
    SHELL=/bin/bash script -qec "node '$CLI' --no-update-check --config '$CONFIG' --library '$LIB' completion install" /dev/null \
    > "$TEST_DIR/install.log" 2>&1 || true
  OUT="$(cat "$TEST_DIR/install.log")"; ERR=""
  check "says that \$SHELL is another" out_has "Installing completion for fish, while \$SHELL is bash"
  check "writes ref.fish" [ -f "$HOME/.config/tabtab/ref.fish" ]
  check "writes no ref.bash" [ ! -f "$HOME/.config/tabtab/ref.bash" ]
  check "config.fish loads it" grep -q "__tabtab.fish" "$HOME/.config/fish/config.fish"
  SHELL=/bin/bash run ref completion uninstall
  check "uninstall with \$SHELL=bash removes ref.fish" [ ! -f "$HOME/.config/tabtab/ref.fish" ]
  check "uninstall cleans config.fish" bash -c "! grep -q tabtab '$HOME/.config/fish/config.fish'"
  check "uninstall names the shell" out_has "=> Uninstalled completion for ref in fish"
else
  echo "  SKIP: no util-linux script for a terminal"
fi
run ref completion uninstall
check "nothing installed: says so" err_has "Shell completion for ref is not installed."

echo ""; echo "Results: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
