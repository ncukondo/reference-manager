#!/usr/bin/env bash
# Manual testing script for sync interactive role assignment (Step 33.7), one fulltext of each
# format (#154), the report of what was recorded (#169), notes for unknown .md/.txt (#179) and
# a fulltext Markdown on a list with two fulltext PDFs (#180)
#
# Non-TTY tests (automated). TTY tests require a real terminal — see task file.
#
# Prerequisites:
#   npm run build
#
# Usage:
#   bash test-fixtures/test-sync-role-assignment.sh

set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
# Also unsets REF_SKIP_TTY_CHECK: these are the checks without a terminal
source "$SCRIPT_DIR/lib/isolation.sh"
LIBRARY_FILE="$TEST_DIR/library.json"
ATTACHMENTS_DIR="$TEST_DIR/attachments" # the attachments directory of $CONFIG
ref() { node "$PROJECT_DIR/bin/cli.js" --config "$CONFIG" --library "$LIBRARY_FILE" "$@"; }

PASS=0; FAIL=0
pass() { PASS=$((PASS + 1)); echo "  PASS: $1"; }
fail() { FAIL=$((FAIL + 1)); echo "  FAIL: $1"; echo "        $2"; }

# --- Setup ---
echo "=== Sync Role Assignment Tests ==="
echo "Test dir: $TEST_DIR"
echo ""

# Create a library with one reference
cat > "$LIBRARY_FILE" <<'JSONEOF'
[
  {
    "id": "Smith-2024",
    "type": "article-journal",
    "title": "Test Article",
    "author": [{"family": "Smith", "given": "John"}],
    "issued": {"date-parts": [[2024]]},
    "custom": {
      "uuid": "123e4567-e89b-12d3-a456-426614174000",
      "created_at": "2024-01-01T00:00:00.000Z",
      "timestamp": "2024-01-01T00:00:00.000Z"
    }
  },
  {
    "id": "Jones-2025",
    "type": "article-journal",
    "title": "Another Article",
    "author": [{"family": "Jones", "given": "Jane"}],
    "issued": {"date-parts": [[2025]]},
    "custom": {
      "uuid": "987e6543-e21b-42d3-a456-426614174000",
      "created_at": "2024-01-01T00:00:00.000Z",
      "timestamp": "2024-01-01T00:00:00.000Z"
    }
  },
  {
    "id": "Lee-2023",
    "type": "article-journal",
    "title": "Third Article",
    "author": [{"family": "Lee", "given": "Kim"}],
    "issued": {"date-parts": [[2023]]},
    "custom": {
      "uuid": "5f2b8c1e-3d4a-4b6c-9e8f-0a1b2c3d4e5f",
      "created_at": "2024-01-01T00:00:00.000Z",
      "timestamp": "2024-01-01T00:00:00.000Z"
    }
  }
]
JSONEOF

mkdir -p "$ATTACHMENTS_DIR"

# --- Test 1: --yes with non-standard files (role suggestion + rename) ---
echo "=== Test 1: --yes with non-standard PDF (suggestion + rename) ==="

# Create attachment directory
REF_DIR=$(ref attach open Smith-2024 --print --no-sync 2>/dev/null)

# Add a non-standard PDF
echo "pdf content" > "$REF_DIR/mmc1.pdf"

# Sync with --yes
OUTPUT=$(ref attach sync Smith-2024 --yes 2>&1 || true)
if echo "$OUTPUT" | grep -q "Added"; then
  pass "sync --yes applied changes"
else
  fail "sync --yes should report Added" "$OUTPUT"
fi

# Verify file was renamed
if [ -f "$REF_DIR/fulltext-mmc1.pdf" ]; then
  pass "mmc1.pdf renamed to fulltext-mmc1.pdf"
else
  fail "mmc1.pdf should be renamed to fulltext-mmc1.pdf" "$(ls "$REF_DIR")"
fi

# Verify renamed file accessible via get
OUTPUT=$(ref attach get Smith-2024 --role fulltext 2>&1 || true)
if echo "$OUTPUT" | grep -q "fulltext-mmc1.pdf"; then
  pass "renamed file accessible via get --role fulltext"
else
  fail "renamed file should be accessible via get" "$OUTPUT"
fi
echo ""

# --- Test 2: --yes --no-rename keeps original filenames ---
echo "=== Test 2: --yes --no-rename keeps original filenames ==="

# Reset: detach all and re-create directory
ref attach detach Smith-2024 fulltext-mmc1.pdf --remove-files > /dev/null 2>&1 || true
REF_DIR=$(ref attach open Smith-2024 --print --no-sync 2>/dev/null)

# Add another non-standard file
echo "supplement content" > "$REF_DIR/PIIS0092867424000011.pdf"

OUTPUT=$(ref attach sync Smith-2024 --yes --no-rename 2>&1 || true)
if echo "$OUTPUT" | grep -q "Added"; then
  pass "sync --yes --no-rename applied changes"
else
  fail "sync --yes --no-rename should report Added" "$OUTPUT"
fi

# Verify original filename kept on disk
if [ -f "$REF_DIR/PIIS0092867424000011.pdf" ]; then
  pass "original filename preserved with --no-rename"
else
  fail "original filename should be preserved" "$(ls "$REF_DIR")"
fi
echo ""

# --- Test 3: dry-run shows suggestion preview ---
echo "=== Test 3: dry-run shows suggestion preview ==="

# Reset: detach and re-create directory
ref attach detach Smith-2024 PIIS0092867424000011.pdf --remove-files > /dev/null 2>&1 || true
REF_DIR=$(ref attach open Smith-2024 --print --no-sync 2>/dev/null)

# Add non-standard file
echo "data" > "$REF_DIR/mmc2.pdf"

OUTPUT=$(ref attach sync Smith-2024 2>&1 || true)
if echo "$OUTPUT" | grep -q "suggested"; then
  pass "dry-run shows suggested role"
else
  fail "dry-run should show suggested role" "$OUTPUT"
fi

if echo "$OUTPUT" | grep -q "rename"; then
  pass "dry-run shows rename preview"
else
  fail "dry-run should show rename preview" "$OUTPUT"
fi

if echo "$OUTPUT" | grep -q "\-\-yes"; then
  pass "dry-run shows apply instruction"
else
  fail "dry-run should show --yes instruction" "$OUTPUT"
fi
echo ""

# --- Test 4: context-aware suggestion with existing fulltext ---
echo "=== Test 4: non-standard PDF suggested as supplement when standard fulltext coexists ==="

# Apply previous file
ref attach sync Smith-2024 --yes > /dev/null 2>&1 || true

# Add one standard fulltext and one non-standard PDF simultaneously
echo "fulltext content" > "$REF_DIR/fulltext.pdf"
echo "supplement content" > "$REF_DIR/mmc3.pdf"

OUTPUT=$(ref attach sync Smith-2024 2>&1 || true)
# fulltext.pdf should be detected as "fulltext" (standard name)
if echo "$OUTPUT" | grep -q "fulltext.pdf"; then
  pass "standard fulltext.pdf detected"
else
  fail "fulltext.pdf should be detected" "$OUTPUT"
fi

# mmc3.pdf should be suggested as supplement (since fulltext.pdf coexists as fulltext in newFiles)
if echo "$OUTPUT" | grep -qi "mmc3.pdf" && echo "$OUTPUT" | grep -q "supplement"; then
  pass "mmc3.pdf suggested as supplement (fulltext coexists)"
else
  fail "mmc3.pdf should be suggested as supplement when fulltext coexists" "$OUTPUT"
fi
echo ""

# --- Test 5: data-like extensions suggest supplement ---
echo "=== Test 5: data-like extension suggests supplement ==="

ref attach sync Smith-2024 --yes > /dev/null 2>&1 || true

echo "data" > "$REF_DIR/results.xlsx"

OUTPUT=$(ref attach sync Smith-2024 2>&1 || true)
if echo "$OUTPUT" | grep -q "supplement"; then
  pass ".xlsx suggested as supplement"
else
  fail ".xlsx should be suggested as supplement" "$OUTPUT"
fi
echo ""

# --- Test 6: two new PDFs with unknown names: only one becomes fulltext (#154) ---
echo "=== Test 6: two unknown PDFs, one fulltext ==="

JONES_DIR=$(ref attach open Jones-2025 --print --no-sync 2>/dev/null)
echo "a" > "$JONES_DIR/a.pdf"
echo "b" > "$JONES_DIR/b.pdf"

OUTPUT=$(ref attach sync Jones-2025 --yes 2>&1 || true)
if echo "$OUTPUT" | grep -qF "fulltext-a.pdf (renamed from a.pdf) → role: fulltext" &&
  echo "$OUTPUT" | grep -qF "supplement-b.pdf (renamed from b.pdf) → role: supplement"; then
  pass "a.pdf recorded as fulltext, b.pdf as supplement, under their new names"
else
  fail "only the first PDF should become fulltext" "$OUTPUT"
fi
echo ""

# --- Test 7: a fulltext PDF is recorded: no second one, and the report says what was recorded ---
echo "=== Test 7: recorded fulltext PDF, new mmc1.pdf and fulltext-v2.pdf (#154, #169) ==="

echo "mmc1" > "$JONES_DIR/mmc1.pdf"
echo "v2" > "$JONES_DIR/fulltext-v2.pdf"

OUTPUT=$(ref attach sync Jones-2025 2>&1 || true)
if echo "$OUTPUT" | grep -qF "role: supplement (suggested, inferred: fulltext)"; then
  pass "dry-run suggests supplement for fulltext-v2.pdf"
else
  fail "dry-run should suggest supplement for fulltext-v2.pdf" "$OUTPUT"
fi

OUTPUT=$(ref attach sync Jones-2025 --yes 2>&1 || true)
echo "$OUTPUT" | sed 's/^/    /'
if echo "$OUTPUT" | grep -qF "supplement-mmc1.pdf (renamed from mmc1.pdf) → role: supplement" &&
  echo "$OUTPUT" | grep -qF 'supplement-v2.pdf (renamed from fulltext-v2.pdf) → role: supplement, label: "v2"' &&
  ! echo "$OUTPUT" | grep -q "role: other"; then
  pass "report shows the recorded names and roles"
else
  fail "report should show the recorded names and roles" "$OUTPUT"
fi

OUTPUT=$(ref attach list Jones-2025 --role fulltext 2>&1 || true)
if [ "$(echo "$OUTPUT" | grep -c '\.pdf')" = "1" ] && echo "$OUTPUT" | grep -q "fulltext-a.pdf"; then
  pass "one fulltext PDF recorded"
else
  fail "only fulltext-a.pdf should be the fulltext" "$OUTPUT"
fi
echo ""

# --- Test 8: --no-rename reports the kept name with the role applied (#169) ---
echo "=== Test 8: --yes --no-rename report ==="

echo "c" > "$JONES_DIR/c.pdf"
OUTPUT=$(ref attach sync Jones-2025 --yes --no-rename 2>&1 || true)
if echo "$OUTPUT" | grep -qF "  c.pdf → role: supplement"; then
  pass "c.pdf → role: supplement"
else
  fail "report should show c.pdf with role supplement" "$OUTPUT"
fi
echo ""

# --- Test 9: fulltext.pdf and fulltext-v2.pdf both new: fulltext.pdf stays the fulltext (#154) ---
echo "=== Test 9: fulltext.pdf wins over fulltext-v2.pdf ==="

SMITH_DIR=$(ref attach open Smith-2024 --print --no-sync 2>/dev/null)
ref attach detach Smith-2024 --role fulltext --all --remove-files > /dev/null 2>&1 || true
echo "v2" > "$SMITH_DIR/fulltext-v2.pdf"
echo "main" > "$SMITH_DIR/fulltext.pdf"
OUTPUT=$(ref attach sync Smith-2024 --yes 2>&1 || true)
if echo "$OUTPUT" | grep -qF "  fulltext.pdf → role: fulltext" &&
  echo "$OUTPUT" | grep -qF "supplement-v2.pdf (renamed from fulltext-v2.pdf)"; then
  pass "fulltext.pdf recorded as fulltext, fulltext-v2.pdf as supplement-v2.pdf"
else
  fail "fulltext.pdf should stay the fulltext" "$OUTPUT"
fi
echo ""

# --- Test 10: a recorded fulltext Markdown leaves fulltext free for a PDF (#154) ---
echo "=== Test 10: fulltext.md recorded, new paper.pdf ==="

PAPER_DIR=$(ref attach open Jones-2025 --print --no-sync 2>/dev/null)
ref attach detach Jones-2025 --role fulltext --all > /dev/null 2>&1 || true
rm -f "$PAPER_DIR"/fulltext*
echo "# md" > "$TEST_DIR/paper.md"
ref attach add Jones-2025 "$TEST_DIR/paper.md" --role fulltext > /dev/null 2>&1
echo "pdf" > "$PAPER_DIR/paper.pdf"
OUTPUT=$(ref attach sync Jones-2025 --yes 2>&1 || true)
if echo "$OUTPUT" | grep -qF "fulltext-paper.pdf (renamed from paper.pdf) → role: fulltext"; then
  pass "paper.pdf recorded as the fulltext PDF"
else
  fail "paper.pdf should become the fulltext PDF" "$OUTPUT"
fi
echo ""

# --- Test 11: unknown .md / .txt get notes; fulltext.md keeps its role (#179) ---
echo "=== Test 11: readme.md, memo.txt and fulltext.md ==="

LEE_DIR=$(ref attach open Lee-2023 --print --no-sync 2>/dev/null)
echo "# readme" > "$LEE_DIR/readme.md"
echo "memo" > "$LEE_DIR/memo.txt"
echo "# paper" > "$LEE_DIR/fulltext.md"
OUTPUT=$(ref attach sync Lee-2023 2>&1 || true)
if echo "$OUTPUT" | grep -qF "role: notes (suggested, inferred: other)" &&
  echo "$OUTPUT" | grep -qF "rename: notes-readme.md" &&
  echo "$OUTPUT" | grep -qF "rename: notes-memo.txt"; then
  pass "dry-run suggests notes for readme.md and memo.txt"
else
  fail "dry-run should suggest notes for readme.md and memo.txt" "$OUTPUT"
fi
OUTPUT=$(ref attach sync Lee-2023 --yes 2>&1 || true)
if echo "$OUTPUT" | grep -qF "notes-readme.md (renamed from readme.md) → role: notes" &&
  echo "$OUTPUT" | grep -qF "notes-memo.txt (renamed from memo.txt) → role: notes" &&
  echo "$OUTPUT" | grep -qF "  fulltext.md → role: fulltext"; then
  pass "readme.md and memo.txt recorded as notes, fulltext.md as fulltext"
else
  fail "readme.md and memo.txt should become notes" "$OUTPUT"
fi
echo ""

# --- Test 12: --yes with only missing files prints no two blank lines in a row (#180) ---
echo "=== Test 12: --yes with only missing files ==="

rm -f "$LEE_DIR/notes-memo.txt"
OUTPUT=$(ref attach sync Lee-2023 --yes 2>&1 || true)
# Two empty lines in a row
twoBlank() { awk 'NR > 1 && $0 == "" && prev == "" { found = 1 } { prev = $0 } END { exit !found }'; }
if echo "$OUTPUT" | grep -qF "notes-memo.txt" && ! echo "$OUTPUT" | twoBlank; then
  pass "no two blank lines in a row"
else
  fail "the report should have no two blank lines in a row" "$OUTPUT"
fi
if echo "$OUTPUT" | grep -qF "No changes made." && ! echo "$OUTPUT" | grep -qF "dry-run"; then
  pass "--yes that changed nothing says No changes made."
else
  fail "--yes that changed nothing should say No changes made., not dry-run" "$OUTPUT"
fi
ref attach sync Lee-2023 --fix > /dev/null 2>&1 || true
echo ""

# --- Test 13: fulltext attach of Markdown on a list with two fulltext PDFs (#180) ---
echo "=== Test 13: fulltext.md on a list of an earlier version with two fulltext PDFs ==="

ref attach detach Lee-2023 --role fulltext --all --remove-files > /dev/null 2>&1 || true
echo "pdf" > "$LEE_DIR/fulltext.pdf"
echo "pdf alt" > "$LEE_DIR/fulltext-alt.pdf"
# As attach sync of earlier versions recorded them
node -e '
  const fs = require("node:fs");
  const [file, dir] = process.argv.slice(1);
  const items = JSON.parse(fs.readFileSync(file, "utf-8"));
  const item = items.find((i) => i.id === "Lee-2023");
  const kept = item.custom.attachments.files.filter((f) => f.role !== "fulltext");
  item.custom.attachments.files = [
    ...kept,
    { filename: "fulltext.pdf", role: "fulltext" },
    { filename: "fulltext-alt.pdf", role: "fulltext" },
  ];
  fs.writeFileSync(file, JSON.stringify(items, null, 2));
' "$LIBRARY_FILE"
echo "# paper" > "$TEST_DIR/paper2.md"
OUTPUT=$(ref fulltext attach Lee-2023 "$TEST_DIR/paper2.md" 2>&1) && STATUS=0 || STATUS=$?
if [ "$STATUS" -eq 0 ] && ref fulltext get Lee-2023 2>&1 | grep -q "fulltext.md"; then
  pass "fulltext attach records fulltext.md beside two fulltext PDFs"
else
  fail "fulltext attach should record fulltext.md (exit $STATUS)" "$OUTPUT"
fi
echo ""

# --- Summary (lib/isolation.sh removes TEST_DIR) ---
echo ""
echo "Results: $PASS passed, $FAIL failed"
[ "$FAIL" -gt 0 ] && exit 1 || exit 0
