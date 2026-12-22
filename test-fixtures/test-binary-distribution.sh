#!/usr/bin/env bash
set -euo pipefail

# Manual verification script for single-binary distribution
# Usage: ./test-fixtures/test-binary-distribution.sh [path-to-binary]

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
BINARY="${1:-$SCRIPT_DIR/../dist/ref-linux-x64}"
# Absolute: lib/isolation.sh changes to its test directory
if [[ "$BINARY" == */* ]]; then BINARY="$(cd "$(dirname "$BINARY")" && pwd)/$(basename "$BINARY")"; fi
PASS=0
FAIL=0
source "$SCRIPT_DIR/lib/isolation.sh"
LIBRARY="$TEST_DIR/library.json"
echo "[]" > "$LIBRARY"
ref() { "$BINARY" --config "$CONFIG" --library "$LIBRARY" "$@"; }

check() {
  local desc="$1"
  shift
  if "$@" &>/dev/null; then
    echo "  PASS: $desc"
    PASS=$((PASS + 1))
  else
    echo "  FAIL: $desc"
    FAIL=$((FAIL + 1))
  fi
}

echo "Testing binary: $BINARY"
echo ""

# Basic functionality
echo "=== Non-TTY Tests (automated) ==="

check "binary exists and is executable" test -x "$BINARY"
check "--version outputs version" ref --version
check "--help shows usage" ref --help
check "add --help shows help" ref add --help

# With the empty temporary library
check "list works with empty library" ref list --quiet
check "search works with empty library" ref search test --quiet

echo ""
echo "=== Results ==="
echo "  Passed: $PASS"
echo "  Failed: $FAIL"

echo ""
echo "=== TTY-required tests (run manually in a terminal) ==="
echo "  - $BINARY --config <temp config> --library <temp library>             # TUI search mode"
echo "  - $BINARY --config <temp config> --library <temp library> search --tui # interactive search"

if [[ $FAIL -gt 0 ]]; then
  exit 1
fi
