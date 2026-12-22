#!/usr/bin/env bash
# Manual verification of library backups (issue #122).
# Config, cache and temp directories are all isolated from the user's own.
#
# Prerequisites: npm run build
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
source "$SCRIPT_DIR/lib/isolation.sh"

LIBRARY="$TEST_DIR/library.json"
BACKUPS="$TEST_DIR/backups"
cat > "$CONFIG" <<EOF
library = "$(native_path "$LIBRARY")"
[backup]
directory = "$(native_path "$BACKUPS")"
EOF

ref() { node "$PROJECT_DIR/bin/cli.js" --no-update-check --config "$CONFIG" --library "$LIBRARY" "$@"; }
count() { find "$1" -name '*.json.gz' 2>/dev/null | wc -l | tr -d ' '; }

PASS=0; FAIL=0
check() { # description expected actual
  if [ "$2" = "$3" ]; then PASS=$((PASS + 1)); echo "  PASS: $1"
  else FAIL=$((FAIL + 1)); echo "  FAIL: $1"; echo "        expected '$2', got '$3'"; fi
}

echo '[{"id":"a","type":"book","title":"Original"}]' > "$LIBRARY"
cp "$LIBRARY" "$TEST_DIR/original.json"

echo "=== CLI ==="
ref update a --set title=First >/dev/null
check "update creates one backup" 1 "$(count "$BACKUPS")"

echo "=== Restore as documented ==="
gunzip -c "$BACKUPS"/library-*/*.json.gz > "$TEST_DIR/restored.json"
check "backup restores the previous content" "" "$(diff "$TEST_DIR/original.json" "$TEST_DIR/restored.json")"

echo "=== Flags ==="
ref --no-backup update a --set title=Second >/dev/null
check "--no-backup creates none" 1 "$(count "$BACKUPS")"
ref --backup-dir "$TEST_DIR/other" update a --set title=Third >/dev/null
check "--backup-dir writes there" 1 "$(count "$TEST_DIR/other")"
check "--backup-dir leaves the default alone" 1 "$(count "$BACKUPS")"

echo "=== Unwritable backup directory ==="
touch "$TEST_DIR/blocked"
WARNING=$(ref --backup-dir "$TEST_DIR/blocked" update a --set title=Sixth 2>&1 >/dev/null)
check "warns" 1 "$(echo "$WARNING" | grep -c 'Failed to back up')"
check "still saves" 1 "$(grep -c 'Sixth' "$LIBRARY")"

echo "=== Unreadable library ==="
echo '[{"id": "broken' > "$LIBRARY"
cp "$LIBRARY" "$TEST_DIR/broken.json"
STATUS=0
ref update a --set title=Seventh >/dev/null 2>&1 || STATUS=$?
check "the change is refused" 4 "$STATUS"
check "the file is unchanged" "" "$(diff "$TEST_DIR/broken.json" "$LIBRARY")"

echo "=== Isolation ==="
check "nothing in the default cache" 0 "$(count "$XDG_CACHE_HOME")"

echo ""; echo "Results: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
