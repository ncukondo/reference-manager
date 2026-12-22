#!/usr/bin/env bash
# Manual testing script for metadata comparison feature
#
# Prerequisites:
#   npm run build
#
# Usage:
#   bash test-fixtures/test-check-metadata.sh
#
# NETWORK: `ref check` asks Crossref for the metadata of a public DOI. The config and the
# environment are the temporary ones of lib/isolation.sh, so no e-mail address goes with it.
#
# This script tests non-TTY scenarios. For TTY-required tests (--fix),
# run manually in a terminal, with a temporary config and library:
#   ref --config <temp config> --library <temp library> check --fix <DOI-with-metadata-drift>

set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
source "$SCRIPT_DIR/lib/isolation.sh"
TMP_LIB="$TEST_DIR/library.json"
ref() { node "$PROJECT_DIR/bin/cli.js" --config "$CONFIG" --library "$TMP_LIB" "$@"; }

echo "=== Metadata Comparison Manual Test ==="
echo ""

# Create a minimal library with a real DOI (this paper has known metadata on Crossref)
cat > "$TMP_LIB" <<'JSON'
[
  {
    "id": "test-doi-ref",
    "type": "article-journal",
    "title": "Slightly Modified Title for Testing",
    "DOI": "10.1371/journal.pmed.0020124",
    "author": [{"family": "Ioannidis", "given": "John P. A."}]
  }
]
JSON

echo "--- Test 1: ref check with metadata comparison (default) ---"
echo "Expect: metadata findings (mismatch or outdated) for modified title"
ref check --all --no-save 2>&1 || true
echo ""

sleep 3

echo "--- Test 2: ref check --no-metadata ---"
echo "Expect: no metadata findings (comparison skipped)"
ref check --all --no-metadata --no-save 2>&1 || true
echo ""

sleep 3

echo "--- Test 3: ref check -o json ---"
echo "Expect: JSON output with fieldDiffs in finding details"
ref check --all --no-save -o json 2>&1 || true
echo ""

echo "=== Done ==="
