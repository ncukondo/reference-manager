#!/usr/bin/env bash
# PreToolUse hook (matcher: Bash): allow `git worktree add` only under this
# repository's T3 worktree root (and extra_allowed_worktree_roots).
# Exit code 2 = block the tool call (stderr is shown to the agent).
#
# The repository name comes from `git rev-parse --git-common-dir` (the main
# checkout), NOT from the basename of $CLAUDE_PROJECT_DIR: inside a worktree
# that basename is the worktree folder (e.g. feat-x-1263aac45c441b46).
#
# Claude Code only. Codex and other providers do not run Claude hooks.

set -euo pipefail

input=$(cat)
command=$(jq -r '.tool_input.command // ""' <<<"$input")

# Fast path: not a worktree add.
if ! grep -qE 'git([[:space:]]+-C[[:space:]]+[^[:space:]]+)?[[:space:]]+worktree[[:space:]]+add\b' <<<"$command"; then
  exit 0
fi

cwd=$(jq -r '.cwd // empty' <<<"$input")
cwd="${cwd:-${CLAUDE_PROJECT_DIR:-$PWD}}"
cd "$cwd" 2>/dev/null || cd "${CLAUDE_PROJECT_DIR:-$PWD}"

HOOK_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=../scripts/t3wt-lib.sh
source "$HOOK_DIR/../scripts/t3wt-lib.sh" 2>/dev/null || exit 0

# Tokenize without glob expansion; split shell separators into their own tokens.
read -r -a words <<<"$(sed -E 's/(&&|\|\||;|\|)/ \1 /g' <<<"$command")"

target=""
found=false
i=0
n=${#words[@]}
while (( i < n )); do
  if [[ "$found" == false ]]; then
    if [[ "${words[$i]}" == "worktree" && $((i + 1)) -lt $n && "${words[$((i + 1))]}" == "add" ]]; then
      found=true
      i=$((i + 2))
      continue
    fi
    i=$((i + 1))
    continue
  fi
  w="${words[$i]}"
  case "$w" in
    "&&"|"||"|";"|"|") break ;;
    -b|-B|--reason|--orphan) i=$((i + 2)); continue ;;
    -*) i=$((i + 1)); continue ;;
    *) target="$w"; break ;;
  esac
done

if [[ -z "$target" ]]; then
  echo "Error: could not determine the worktree path from: $command" >&2
  exit 2
fi

target="${target%\"}"; target="${target#\"}"
target="${target%\'}"; target="${target#\'}"
target=$(t3wt_expand_home "$target")
[[ "$target" == /* ]] || target="$PWD/$target"
target=$(realpath -m "$target")

roots=$(t3wt_allowed_roots)
while IFS= read -r r; do
  [[ -n "$r" ]] || continue
  r=$(realpath -m "$r")
  [[ "$target" == "$r"/* ]] && exit 0
done <<<"$roots"

{
  echo "Error: worktrees of $REPO_NAME must be created under one of:"
  sed 's/^/  /' <<<"$roots"
  echo "Requested path: $target"
  echo "Use the t3-worktree skill (scripts/spawn-agent.sh) instead of git worktree add."
} >&2
exit 2
