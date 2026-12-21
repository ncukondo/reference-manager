#!/usr/bin/env bash
# Manual verification of library backups (issue #122).
# Config, cache and temp directories are all isolated from the user's own.
#
# Prerequisites: npm run build
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
TEST_DIR=$(mktemp -d)
export XDG_CONFIG_HOME="$TEST_DIR/xdg-config" XDG_DATA_HOME="$TEST_DIR/xdg-data"
export XDG_CACHE_HOME="$TEST_DIR/xdg-cache" TMPDIR="$TEST_DIR/tmp"
export REFERENCE_MANAGER_LOCK_DIR="$TEST_DIR/locks"
unset REFERENCE_MANAGER_LIBRARY REFERENCE_MANAGER_CONFIG
export HOME="$TEST_DIR/home"
mkdir -p "$TMPDIR" "$HOME"

LIBRARY="$TEST_DIR/library.json"
CONFIG="$TEST_DIR/config.toml"
BACKUPS="$TEST_DIR/backups"
cat > "$CONFIG" <<EOF
library = "$LIBRARY"
[backup]
directory = "$BACKUPS"
[server]
auto_start = false
EOF

ref() { node "$PROJECT_DIR/bin/cli.js" --no-update-check --config "$CONFIG" --library "$LIBRARY" "$@"; }
count() { find "$1" -name '*.json.gz' 2>/dev/null | wc -l | tr -d ' '; }

cleanup() {
  ref server stop >/dev/null 2>&1 || true
  rm -rf "$TEST_DIR"
}
trap cleanup EXIT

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

echo "=== MCP ==="
{
  echo '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"t","version":"0"}}}'
  echo '{"jsonrpc":"2.0","method":"notifications/initialized"}'
  echo '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"add","arguments":{"input":["@book{mcp,title={Via MCP},author={Doe, J},year={2020}}"]}}}'
  sleep 3
} | ref mcp > "$TEST_DIR/mcp.log"
check "MCP write is saved" 1 "$(grep -c 'Via MCP' "$LIBRARY")"
check "MCP write creates a backup" 2 "$(count "$BACKUPS")"

echo "=== HTTP server ==="
ref server start > "$TEST_DIR/server.log" 2>&1 &
for _ in $(seq 50); do [ -f "$TMPDIR/reference-manager/server.port" ] && break; sleep 0.1; done
ref update a --set title=Fourth >/dev/null
check "write through the server is saved" 1 "$(grep -c 'Fourth' "$LIBRARY")"
check "write through the server creates a backup" 3 "$(count "$BACKUPS")"
WARNING=$(ref --no-backup update a --set title=Fifth 2>&1 >/dev/null)
check "--no-backup warns that the server decides" 1 "$(echo "$WARNING" | grep -c 'Warning: --no-backup')"
WARNING=$(ref --no-backup list 2>&1 >/dev/null)
check "--no-backup does not warn when only reading" "" "$WARNING"

echo "=== Unwritable backup directory ==="
ref server stop >/dev/null 2>&1
touch "$TEST_DIR/blocked"
WARNING=$(ref --backup-dir "$TEST_DIR/blocked" update a --set title=Sixth 2>&1 >/dev/null)
check "warns" 1 "$(echo "$WARNING" | grep -c 'Failed to back up')"
check "still saves" 1 "$(grep -c 'Sixth' "$LIBRARY")"

echo "=== Unwritable backup directory, auto-started server ==="
sed -e "s|$BACKUPS|$TEST_DIR/blocked|" -e 's/auto_start = false/auto_start = true/' "$CONFIG" > "$TEST_DIR/auto.toml"
CONFIG="$TEST_DIR/auto.toml"
for title in Seventh Eighth; do
  ref update a --set title=$title -o json > "$TEST_DIR/out.json" 2> "$TEST_DIR/err.txt"
  check "a server is running" 1 "$(ref server status | grep -c 'Server is running')"
  check "warns the user ($title)" 1 "$(grep -c 'Failed to back up' "$TEST_DIR/err.txt")"
  check "stdout is only JSON" ok "$(node -e 'JSON.parse(require("fs").readFileSync(process.argv[1]))' "$TEST_DIR/out.json" && echo ok)"
done
ref server stop >/dev/null 2>&1
sed "s|$TEST_DIR/blocked|$BACKUPS|" "$CONFIG" > "$TEST_DIR/auto-ok.toml"
CONFIG="$TEST_DIR/auto-ok.toml"
ref list >/dev/null
echo '[{"id": "broken' > "$LIBRARY"
WARNING=$(ref update a --set title=Ninth 2>&1 >/dev/null)
check "says where unreadable content was kept" 1 "$(echo "$WARNING" | grep -c 'last-invalid.json')"
ref server stop >/dev/null 2>&1

echo "=== Isolation ==="
check "nothing in the default cache" 0 "$(count "$XDG_CACHE_HOME")"

echo ""; echo "Results: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
