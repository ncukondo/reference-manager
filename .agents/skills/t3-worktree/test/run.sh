#!/usr/bin/env bash
# Run the t3-worktree tests:  bash skills/t3-worktree/test/run.sh [name-filter]
# Uses fake t3 / t3ctl / gh and a throwaway git repo; never touches the real T3.
set -uo pipefail

ORIG_PATH="$PATH"
TEST_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=helpers.sh
source "$TEST_ROOT/helpers.sh"

for f in "$TEST_ROOT"/test_*.sh; do
  # shellcheck disable=SC1090
  source "$f"
done

filter="${1:-}"
for t in $(declare -F | awk '{print $3}' | grep '^test_' | sort); do
  [[ -z "$filter" || "$t" == *"$filter"* ]] || continue
  echo "- $t"
  "$t"
done
summary
