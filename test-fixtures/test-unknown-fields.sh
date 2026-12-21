#!/usr/bin/env bash
set -euo pipefail

# Manual verification that unknown nested keys survive unrelated changes (#128).
# Usage: ./test-fixtures/test-unknown-fields.sh
#
# Run `npm run build` first — this exercises the built CLI, not the sources.
# Uses only a temporary config, library and user directories.

cd "$(dirname "$0")/.."

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
export XDG_CONFIG_HOME="$WORK/config" XDG_CACHE_HOME="$WORK/cache"
export XDG_DATA_HOME="$WORK/data" XDG_STATE_HOME="$WORK/state" TMPDIR="$WORK"
export REFERENCE_MANAGER_LOCK_DIR="$WORK/locks"
export REFERENCE_MANAGER_NO_OPEN=1 # open nothing with the system's apps
export REFERENCE_MANAGER_NO_UPDATE_CHECK=1

LIB="$WORK/library.json"
CONFIG="$WORK/config.toml"
printf 'library = "%s"\n[server]\nauto_start = false\n[attachments]\ndirectory = "%s"\n' \
  "$LIB" "$WORK/attachments" > "$CONFIG"

ref() { node bin/cli.js --config "$CONFIG" --library "$LIB" "$@"; }

cat > "$LIB" <<'JSON'
[
  {"id":"rich","type":"article-journal","title":"Rich",
   "author":[{"family":"Mao","given":"Zedong","static-ordering":true}],
   "issued":{"date-parts":[[2020,3]],"season":"spring","x-date":1},
   "custom":{"uuid":"11111111-1111-4111-8111-111111111111",
     "created_at":"2026-01-01T00:00:00.000Z","timestamp":"2026-01-01T00:00:00.000Z",
     "attachments":{"directory":"rich-dir","x-container":1,
       "files":[{"filename":"notes.md","role":"notes","x-file":1}]},
     "check":{"checked_at":"2026-01-01","status":"ok","x-check":1,
       "findings":[{"type":"t","message":"m","x-finding":1}]}}},
  {"id":"other","type":"book","title":"Other",
   "custom":{"uuid":"22222222-2222-4222-8222-222222222222",
     "created_at":"2026-01-01T00:00:00.000Z","timestamp":"2026-01-01T00:00:00.000Z"}}
]
JSON
cp "$LIB" "$WORK/before.json"

FAIL=0

# Compare "rich" with the original, ignoring key order, the title and the timestamp.
expect_kept() {
  if node -e '
    const { isDeepStrictEqual } = require("node:util");
    const read = (f) => JSON.parse(require("node:fs").readFileSync(f, "utf-8")).find((i) => i.id === "rich");
    const [a, b] = [read(process.argv[1]), read(process.argv[2])];
    for (const i of [a, b]) {
      delete i.title;
      delete i.custom.timestamp;
      i.custom.attachments.files = i.custom.attachments.files.filter((f) => f.filename === "notes.md");
    }
    process.exit(isDeepStrictEqual(a, b) ? 0 : 1);
  ' "$WORK/before.json" "$LIB"; then
    echo "  PASS: $1"
  else
    echo "  FAIL: $1"
    cat "$LIB"
    FAIL=1
  fi
}

ref update other --set "title=Changed"
expect_kept "update of another reference"

ref update rich --set "title=Changed"
expect_kept "update of an unrelated field"

echo data > "$WORK/data.csv"
ref attach add rich "$WORK/data.csv" --role supplement
expect_kept "attach add"

ref attach detach rich supplement.csv
expect_kept "attach detach"

# `edit` needs a terminal
if [[ -t 0 && -t 1 ]]; then
  ref edit rich --editor "sed -i.bak s/Changed/Edited/"
  grep -q '"title": "Edited"' "$LIB" || { echo "  FAIL: edit did not apply"; FAIL=1; }
  expect_kept "edit of the title"
else
  echo "  SKIP: edit of the title (run in a terminal)"
fi

exit "$FAIL"
