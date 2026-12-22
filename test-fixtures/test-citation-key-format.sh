#!/usr/bin/env bash
# Manual testing script for citation key format feature (PR #52)
#
# Prerequisites:
#   npm run build
#
# Usage:
#   bash test-fixtures/test-citation-key-format.sh

set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
source "$SCRIPT_DIR/lib/isolation.sh"
DUMMY_LIB="$TEST_DIR/dummy-library.json"
ref() { node "$PROJECT_DIR/bin/cli.js" --config "$CONFIG" --library "$DUMMY_LIB" "$@"; }

echo "=== Citation Key Format Manual Test ==="
echo ""

# Step 0: Generate dummy library
echo "--- Step 0: Generate dummy library ---"
node "$SCRIPT_DIR/generate-dummy-library.mjs" "$DUMMY_LIB" 10
echo ""

# Get valid IDs
FIRST_ID=$(node -e "const d=JSON.parse(require('fs').readFileSync('$DUMMY_LIB','utf8')); console.log(d[0].id)")
SECOND_ID=$(node -e "const d=JSON.parse(require('fs').readFileSync('$DUMMY_LIB','utf8')); console.log(d[1].id)")
echo "Using test IDs: $FIRST_ID, $SECOND_ID"
echo ""

# Step 1: --key flag (default: pandoc format)
echo "--- Step 1: list --key (default pandoc format) ---"
ref list --key
echo ""

# Step 2: --pandoc-key flag
echo "--- Step 2: list --pandoc-key ---"
ref list --pandoc-key
echo ""

# Step 3: --latex-key flag
echo "--- Step 3: list --latex-key ---"
ref list --latex-key
echo ""

# Step 4: search with --key flag
echo "--- Step 4: search --key ---"
ref search "novel" --key || echo "(no results or exit code: $?)"
echo ""

# Step 5: search with --pandoc-key
echo "--- Step 5: search --pandoc-key ---"
ref search "novel" --pandoc-key || echo "(no results or exit code: $?)"
echo ""

# Step 6: search with --latex-key
echo "--- Step 6: search --latex-key ---"
ref search "novel" --latex-key || echo "(no results or exit code: $?)"
echo ""

# Step 7: Output format --output pandoc-key / latex-key
echo "--- Step 7: list --output pandoc-key ---"
ref list --output pandoc-key
echo ""

echo "--- Step 8: list --output latex-key ---"
ref list --output latex-key
echo ""

echo "=== Non-TTY tests complete ==="
echo ""
echo "=== TTY-only tests (run manually in terminal): ==="
echo "With a temporary config and library, never your own:"
echo "   CONFIG=\$(mktemp) LIB=\$(mktemp); node test-fixtures/generate-dummy-library.mjs \"\$LIB\" 10"
echo ""
echo "1. TUI search with default (pandoc) key format:"
echo "   ref --config \"\$CONFIG\" --library \"\$LIB\" search -t"
echo "   -> Select reference(s), choose 'Citation key (Pandoc)'"
echo "   -> Expected: @refid1; @refid2 format"
echo ""
echo "2. TUI search with latex key format:"
echo "   First set config: ref --config \"\$CONFIG\" config set citation.default_key_format latex"
echo "   Then: ref --config \"\$CONFIG\" --library \"\$LIB\" search -t"
echo "   -> Select reference(s), action menu should show 'Citation key (LaTeX)'"
echo "   -> Expected: \\cite{refid1,refid2} format"
echo ""
echo "Done."
