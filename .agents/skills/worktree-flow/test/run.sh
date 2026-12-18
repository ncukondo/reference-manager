#!/usr/bin/env bash
# Run the worktree-flow tests:  bash skills/worktree-flow/test/run.sh [name-filter]
# Reuses t3-worktree's test helpers and fakes (fake t3 / t3ctl / gh / npm, a
# throwaway repo with a bare remote). Never touches the real T3 or GitHub.
set -uo pipefail

ORIG_PATH="$PATH"
TEST_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=../../t3-worktree/test/helpers.sh
source "$TEST_ROOT/../../t3-worktree/test/helpers.sh"
FLOW_SCRIPTS="$(cd "$TEST_ROOT/../scripts" && pwd)"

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
