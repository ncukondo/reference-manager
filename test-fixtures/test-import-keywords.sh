#!/usr/bin/env bash
set -euo pipefail

# Manual verification for importing keywords from BibTeX, RIS and NBIB (#127).
# Usage: ./test-fixtures/test-import-keywords.sh
#
# Run `npm run build` first: this exercises the built CLI, not the sources.
# Everything runs in a temporary directory; no real config, cache or library is touched.

PROJECT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$WORK/tmp"
export XDG_CONFIG_HOME="$WORK/config" XDG_CACHE_HOME="$WORK/cache"
export XDG_DATA_HOME="$WORK/data" XDG_STATE_HOME="$WORK/state" TMPDIR="$WORK/tmp"
export REFERENCE_MANAGER_LOCK_DIR="$WORK/locks"
export REFERENCE_MANAGER_NO_OPEN=1 # open nothing with the system's apps
unset REFERENCE_MANAGER_LIBRARY REFERENCE_MANAGER_CONFIG

printf '[server]\nauto_start = false\n' > "$WORK/config.toml"
cd "$WORK"

cat > refs.bib <<'E1'
@article{bib1,
  title = {Comma separated}, author = {Smith, John}, year = {2024},
  keywords = {alpha,{Diabetes Mellitus, Type 2}, gamma}
}
@article{bib2,
  title = {Semicolon separated}, author = {Jones, Ann}, year = {2023},
  keywords = {alpha; Diabetes Mellitus, Type 2; gamma}
}
E1
printf '%s\n' 'TY  - JOUR' 'TI  - From RIS' 'AU  - Brown, Bo' 'PY  - 2022' \
  'KW  - alpha' 'KW  - Diabetes Mellitus, Type 2' 'KW  - gamma' 'ER  - ' > refs.ris
printf '%s\n' 'PMID- 12345678' 'TI  - From NBIB' 'FAU - Green, Gil' 'DP  - 2021 Jan' \
  'MH  - alpha' 'MH  - Diabetes Mellitus, Type 2' 'OT  - gamma' > refs.nbib

EXPECTED="alpha; Diabetes Mellitus, Type 2; gamma"
FAIL=0

for file in refs.bib refs.ris refs.nbib; do
  lib="$WORK/$file.json"
  echo '[]' > "$lib"
  if ! out=$(node "$PROJECT_DIR/bin/cli.js" --config "$WORK/config.toml" --library "$lib" add "$file" 2>&1); then
    echo "  FAIL: add $file"; echo "        $out"; FAIL=1
    continue
  fi
  if node -e '
    const items = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf-8"));
    if (items.length === 0 || items.some((i) => i.keyword !== process.argv[2])) {
      console.error(items.map((i) => i.keyword));
      process.exit(1);
    }' "$lib" "$EXPECTED"; then
    echo "  PASS: add $file"
  else
    echo "  FAIL: keywords from $file"; FAIL=1
  fi
done

exit "$FAIL"
