#!/usr/bin/env bash
set -euo pipefail

# Manual verification for DOIs registered with JaLC (#118), also of `ref check` (#192, #194).
# Usage: ./test-fixtures/test-jalc-doi.sh
#
# Run `npm run build` first: this exercises the built CLI, not the sources.
# Everything runs in a temporary directory; no real config, cache or library is touched. Nothing is
# sent over the network: test-fixtures/jalc-doi-network.mjs refuses every connection, so doi.org's
# content negotiation fails, and answers the fallback (doi.org's agency lookup, the JaLC REST API) from
# fixtures. doi.org's own record of a JaLC DOI is covered by src/features/import/fetcher.doi-records.test.ts.

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
source "$SCRIPT_DIR/lib/isolation.sh"
WORK="$TEST_DIR" # also the working directory

PRELOAD="$(node -e 'console.log(require("node:url").pathToFileURL(process.argv[1]).href)' \
  "$SCRIPT_DIR/jalc-doi-network.mjs")"
export NODE_OPTIONS="--import=$PRELOAD"

LIB="$WORK/library.json"
echo '[]' > "$LIB"
ref() { node "$PROJECT_DIR/bin/cli.js" --config "$CONFIG" --library "$LIB" "$@"; }

FAIL=0
check() { # check <label> <text> <pattern>
  if grep -qF -- "$3" <<<"$2"; then
    echo "  PASS: $1"
  else
    echo "  FAIL: $1 (expected: $3)"; echo "$2" | sed 's/^/        /'; FAIL=1
  fi
}

echo "1. A JaLC DOI is added from the JaLC REST API when doi.org fails"
out=$(ref add 10.11307/mededjapan.57.4_318 2>&1 || true)
check "added" "$out" "Added 1 reference(s):"
saved=$(cat "$LIB")
check "Japanese title" "$saved" '"title": "NEJM/JAMA 出典付きAIの到来と外来診療のパラダイム変化 : OpenEvidenceが何を変えるか"'
check "family name" "$saved" '"family": "加藤"'
check "given name" "$saved" '"given": "浩晃"'
check "journal" "$saved" '"container-title": "医学教育"'
check "type" "$saved" '"type": "article-journal"'
check "issue" "$saved" '"issue": "4"'

echo "2. A DOI of another agency gets no second request, and says why"
out=$(ref add 10.5281/zenodo.1 2>&1 || true)
check "agency named" "$out" "doi.org failed for DataCite DOI 10.5281/zenodo.1"

echo "3. An unregistered DOI is reported as not registered"
out=$(ref add 10.9999/missing 2>&1 || true)
check "not registered" "$out" "DOI 10.9999/missing is not registered (doi.org: DOI does not exist)"

echo "4. ref check says that it could not verify a DOI, and asks again only what failed"
cat > "$LIB" <<'JSON'
[
  { "id": "jalc", "type": "article-journal", "title": "T", "DOI": "10.11307/mededjapan.57.4_318" },
  { "id": "missing", "type": "article-journal", "title": "T", "DOI": "10.9999/missing" },
  { "id": "failed", "type": "article-journal", "title": "T", "DOI": "10.5555/failed" }
]
JSON
out=$(ref check --all 2>&1 || true)
check "agency named" "$out" "The DOI is registered with another agency, JaLC. The metadata was compared with its record"
check "wrong title found" "$out" "Local metadata significantly differs from the record of JaLC"
check "not registered" "$out" "DOI 10.9999/missing is not registered (doi.org: DOI does not exist)"
check "failure named" "$out" "Crossref API returned 503 Service Unavailable"
check "summary" "$out" "Summary: 3 checked, 1 mismatch, 2 unverified"
check "failure saved" "$(cat "$LIB")" '"reason": "service_failed"'
out=$(ref check --all -o json 2>&1 || true)
check "the failed one is asked again" "$out" '"unverified":1,"skipped":2'

if [ "$FAIL" -ne 0 ]; then
  echo "Some checks failed."; exit 1
fi
echo "All checks passed."
