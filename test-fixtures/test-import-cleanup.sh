#!/usr/bin/env bash
set -euo pipefail

# Manual verification of the import clean-up of BibTeX, RIS and NBIB (#159): keyword entities and
# duplicates, wrapped RIS keywords, BibTeX spacing commands and escapes, and generated ids.
# Usage: ./test-fixtures/test-import-cleanup.sh
#
# Run `npm run build` first: this exercises the built CLI, not the sources.
# Everything runs in a temporary directory; no real config, cache or library is touched.

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
source "$SCRIPT_DIR/lib/isolation.sh"
WORK="$TEST_DIR" # also the working directory

cat > refs.bib <<'E1'
@article{bib1,
  title = {Dosing 10\,mg {{DNA}}}, author = {Smith, John}, year = {2024},
  doi = {10.1000/a\_b}, url = {https://example.com/a\_b\%20c},
  keywords = {Health &amp; safety, Risk, risk, 5\,mg, Caf&eacute;, R&amp;amp;D, a&#123;b, c\&#125;d}
}
E1
printf '%s\n' 'TY  - JOUR' 'TI  - From RIS' 'AU  - Brown, Bo' 'PY  - 2022' \
  'KW  - R&amp;D' 'KW  - Health&nbsp;care' 'KW  - AT&T;Verizon' 'KW  - 医療　安全' 'KW  - A very long keyword that' '      continues here' 'KW  - r&amp;d' \
  'KW  - *Diabetes Mellitus, Type 2/drug therapy' 'ER  - ' > refs.ris
printf '%s\n' 'PMID- 12345678' 'TI  - From NBIB' 'FAU - Green, Gil' 'AU  - Green G' 'DP  - 2021 Jan' \
  'MH  - Humans' 'OT  - humans' 'OT  - A &lt; B' > refs.nbib

FAIL=0

# check <file> <node expression on the first item `i`, true when it is right>
check() {
  local file="$1" expression="$2" lib="$WORK/$1.json" out
  echo '[]' > "$lib"
  if ! out=$(node "$PROJECT_DIR/bin/cli.js" --config "$CONFIG" --library "$lib" add "$file" 2>&1); then
    echo "  FAIL: add $file"; echo "        $out"; FAIL=1
    return
  fi
  if node -e '
    const [i] = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf-8"));
    if (!eval(process.argv[2])) {
      console.error(JSON.stringify(i, null, 2));
      process.exit(1);
    }' "$lib" "$expression"; then
    echo "  PASS: $file"
  else
    echo "  FAIL: $file"; FAIL=1
  fi
}

check refs.bib 'i.id === "bib1" && i.title === "Dosing 10 mg DNA" && i.DOI === "10.1000/a_b"
  && i.URL === "https://example.com/a_b%20c"
  && i.keyword === "Health & safety; Risk; 5 mg; Café; R&D; a{b; c}d"'
check refs.ris 'i.id === "brown-2022" && i.keyword ===
  "R&D; Health\u00a0care; AT&T; Verizon; 医療\u3000安全; A very long keyword that continues here; *Diabetes Mellitus, Type 2/drug therapy"'
check refs.nbib 'i.id === "green-2021" && i.PMID === "12345678" && i.keyword === "Humans; A < B"'

exit "$FAIL"
