#!/usr/bin/env bash
# Manual testing script for the url command (PR #53)
#
# Prerequisites:
#   npm run build
#
# Usage:
#   bash test-fixtures/test-url-command.sh

set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
source "$SCRIPT_DIR/lib/isolation.sh"
DUMMY_LIB="$TEST_DIR/dummy-library.json"
ref() { node "$PROJECT_DIR/bin/cli.js" --config "$CONFIG" --library "$DUMMY_LIB" "$@"; }

echo "=== URL Command Manual Test ==="
echo ""

# Step 0: Generate dummy library with URL fields
echo "--- Step 0: Generate dummy library ---"
node "$SCRIPT_DIR/generate-dummy-library.mjs" "$DUMMY_LIB" 20
echo ""

# Get a valid ID from the library
FIRST_ID=$(node -e "const d=JSON.parse(require('fs').readFileSync('$DUMMY_LIB','utf8')); console.log(d[0].id)")
SECOND_ID=$(node -e "const d=JSON.parse(require('fs').readFileSync('$DUMMY_LIB','utf8')); console.log(d[1].id)")
echo "Using test IDs: $FIRST_ID, $SECOND_ID"
echo ""

# Step 1: Basic URL resolution (all URLs for single ID)
echo "--- Step 1: All URLs for single ID (no filter) ---"
ref url "$FIRST_ID" || echo "(exit code: $?)"
echo ""

# Step 2: Multiple IDs (TSV format)
echo "--- Step 2: Multiple IDs (TSV format) ---"
ref url "$FIRST_ID" "$SECOND_ID" || echo "(exit code: $?)"
echo ""

# Step 3: --default filter
echo "--- Step 3: --default filter ---"
ref url "$FIRST_ID" --default || echo "(exit code: $?)"
echo ""

# Step 4: --doi filter
echo "--- Step 4: --doi filter ---"
ref url "$FIRST_ID" --doi || echo "(exit code: $?)"
echo ""

# Step 5: --pubmed filter
echo "--- Step 5: --pubmed filter ---"
ref url "$FIRST_ID" --pubmed || echo "(exit code: $?)"
echo ""

# Step 6: --pmcid filter
echo "--- Step 6: --pmcid filter ---"
ref url "$FIRST_ID" --pmcid || echo "(exit code: $?)"
echo ""

# Step 7: Not found error
echo "--- Step 7: Reference not found error ---"
ref url nonexistent 2>&1 || echo "(exit code: $?)"
echo ""

# Step 8: Non-TTY stdin test
echo "--- Step 8: Non-TTY stdin test ---"
echo "$FIRST_ID" | ref url --default 2>&1 || echo "(exit code: $?)"
echo ""

echo "=== Non-TTY tests complete ==="
echo ""
echo "=== TTY-only tests (run manually in terminal): ==="
echo "With a temporary config and library, never your own:"
echo "   CONFIG=\$(mktemp) LIB=\$(mktemp); node test-fixtures/generate-dummy-library.mjs \"\$LIB\" 20"
echo ""
echo "1. Interactive selection:"
echo "   ref --config \"\$CONFIG\" --library \"\$LIB\" url"
echo "   (should open interactive search, select a reference, see URLs)"
echo ""
echo "2. Open in browser:"
echo "   ref --config \"\$CONFIG\" --library \"\$LIB\" url <ID> --open"
echo "   (should open the DOI/default URL in system browser)"
echo ""
echo "Done."
