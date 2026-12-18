---
name: merge-pr
description: Merges an approved PR and cleans up its threads, worktree, branch and task file (worktree-flow merge-pr.sh). Use when merging approved PRs.
---

# merge-pr (worktree-flow)

This repository runs worker/reviewer agents as T3 Code threads in T3-created worktrees, using the shared skills
[worktree-flow](../worktree-flow/SKILL.md) and [t3-worktree](../t3-worktree/SKILL.md).

Read and follow **`.claude/skills/worktree-flow/references/merge.md`** (and the worktree-flow SKILL.md it builds on).
Repository settings: `.agents/worktree-flow.toml` (flow) and `.agents/t3-worktree.toml` (worktree setup).
Role files: `spec/roles/<role>.md` (they override worktree-flow's bundled roles).

Arguments: `$ARGUMENTS`

Run: `bash .claude/skills/worktree-flow/scripts/merge-pr.sh $ARGUMENTS` (options: --squash|--merge|--rebase, --no-task, --dry-run). Merge only after the user approved.
