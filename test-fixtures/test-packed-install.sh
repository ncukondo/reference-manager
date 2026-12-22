#!/usr/bin/env bash
set -euo pipefail

# Installs the package as npm installs it for a user (`npm pack`, then `npm install` of the file,
# without devDependencies) and runs `ref` from there (#161). It fails if the build loads a package
# that is only in devDependencies, or if Node.js prints a warning, such as the deprecation of
# `punycode` (DEP0040), with the packages that npm installs.
#
# npm downloads the packages from its registry, so the script runs only in CI. Elsewhere, pass
# --offline: npm then takes them from its cache (filled by `npm ci`) and asks the registry nothing.
#
# Usage: npm run build && ./test-fixtures/test-packed-install.sh [--offline]

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
OFFLINE=()
if [[ "${1:-}" == "--offline" ]]; then
  OFFLINE=(--offline)
elif [[ "${CI:-}" != "true" ]]; then
  echo "This script installs from the npm registry and runs only in CI; pass --offline to use npm's cache" >&2
  exit 2
fi
# npm's own cache, before lib/isolation.sh moves HOME
NPM_CACHE="$(npm config get cache)"
PASS=0
FAIL=0
source "$SCRIPT_DIR/lib/isolation.sh"
LIBRARY="$TEST_DIR/library.json"
echo "[]" > "$LIBRARY"

check() {
  local desc="$1"
  shift
  if "$@"; then
    echo "  PASS: $desc"
    PASS=$((PASS + 1))
  else
    echo "  FAIL: $desc"
    FAIL=$((FAIL + 1))
  fi
}

echo "=== Packing and installing ==="
# --ignore-scripts: the build is already there, and `prepare` is for the repository only
npm pack "$PROJECT_DIR" --ignore-scripts --pack-destination "$TEST_DIR" --silent >/dev/null
TARBALL="$(ls "$TEST_DIR"/*.tgz)"
mkdir "$TEST_DIR/app"
cd "$TEST_DIR/app"
echo '{ "private": true }' > package.json
npm install "$TARBALL" --omit=dev --no-audit --no-fund --cache "$NPM_CACHE" "${OFFLINE[@]}" \
  > "$TEST_DIR/npm-install.log" 2>&1 || { cat "$TEST_DIR/npm-install.log"; exit 1; }
INSTALLED="$TEST_DIR/app/node_modules/.bin/ref"
echo "  Installed $(basename "$TARBALL") with $(node --version)"

ref() { "$INSTALLED" --config "$CONFIG" --library "$LIBRARY" "$@"; }

# Runs `ref`, keeping stdout in $OUT and stderr in $ERR
run() {
  ref "$@" > "$TEST_DIR/out" 2> "$TEST_DIR/err" || { cat "$TEST_DIR/err"; return 1; }
  OUT="$(cat "$TEST_DIR/out")"
  ERR="$(cat "$TEST_DIR/err")"
}
prints() { [[ "$OUT" == *"$1"* ]] || { echo "    stdout: $OUT"; return 1; }; }
says() { [[ "$ERR" == *"$1"* ]] || { echo "    stderr: $ERR"; return 1; }; }
quiet() { [[ -z "$ERR" ]] || { echo "    stderr: $ERR"; return 1; }; }

cat > "$TEST_DIR/reference.json" <<'EOF'
[{ "id": "smith2020", "type": "article-journal", "title": "Packed install check",
   "author": [{ "family": "Smith", "given": "Jane" }], "issued": { "date-parts": [[2020]] },
   "container-title": "Journal of Checks" }]
EOF

echo ""
echo "=== Non-TTY Tests (automated) ==="
VERSION="$(node -p "require('$PROJECT_DIR/package.json').version")"
run --version
check "--version prints the version of package.json" prints "$VERSION"
check "--version prints no warning" quiet

# add (import with citation-js), cite (citation-js with the CSL plugin), list, search
run add "$TEST_DIR/reference.json"
check "add of a CSL-JSON file works" says "Added 1 reference(s):"
run cite smith2020
check "cite formats the reference" prints "Smith"
check "cite prints no warning" quiet
run list
check "list shows the added reference" prints "smith2020"
check "list prints no warning" quiet
run search "packed install"
check "search finds the reference" prints "smith2020"
check "search prints no warning" quiet

echo ""
echo "=== Results ==="
echo "  Passed: $PASS"
echo "  Failed: $FAIL"

if [[ $FAIL -gt 0 ]]; then
  exit 1
fi
