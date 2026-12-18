---
name: fix-reviews
description: Detects PRs with changes requested and has worker threads fix them (worktree-flow). Use when addressing review feedback.
---

# fix-reviews (worktree-flow)

This repository runs worker/reviewer agents as T3 Code threads in T3-created worktrees, using the shared skills
[worktree-flow](../worktree-flow/SKILL.md) and [t3-worktree](../t3-worktree/SKILL.md).

Read and follow **`.claude/skills/worktree-flow/references/fix-reviews.md`** (and the worktree-flow SKILL.md it builds on).
Repository settings: `.agents/worktree-flow.toml` (flow) and `.agents/t3-worktree.toml` (worktree setup).
Role files: `spec/roles/<role>.md` (they override worktree-flow's bundled roles).

Arguments: `$ARGUMENTS`

