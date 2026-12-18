#!/usr/bin/env bash
# PreToolUse hook (matcher: Bash): block force pushes.
# Blocks git push with --force, -f, --force-with-lease, --force-if-includes,
# and "+<refspec>". Exit code 2 = block the tool call.
#
# Claude Code only. Codex and other providers do not run Claude hooks, so
# also protect the branch on GitHub and add a git pre-push hook (husky).

set -euo pipefail

input=$(cat)
command=$(jq -r '.tool_input.command // ""' <<<"$input")

if ! grep -qE 'git([[:space:]]+-C[[:space:]]+[^[:space:]]+)?[[:space:]]+push\b' <<<"$command"; then
  exit 0
fi

if grep -qE '(^|[[:space:]])(--force|-f|--force-with-lease(=[^[:space:]]*)?|--force-if-includes)([[:space:]]|$)' <<<"$command" ||
   grep -qE 'push([[:space:]]+[^[:space:]]+)*[[:space:]]+\+[^[:space:]]+' <<<"$command"; then
  echo "Error: force push is not allowed. Use a normal git push (rebase locally and resolve instead)." >&2
  exit 2
fi
exit 0
