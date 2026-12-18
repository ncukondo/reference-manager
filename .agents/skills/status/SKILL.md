---
name: status
description: Shows project status: T3 threads, leftover worktrees, PRs, ROADMAP, tests (worktree-flow). Use when checking project health.
---

# status (worktree-flow)

This repository runs worker/reviewer agents as T3 Code threads in T3-created worktrees, using the shared skills
[worktree-flow](../worktree-flow/SKILL.md) and [t3-worktree](../t3-worktree/SKILL.md).

Read and follow **`.claude/skills/worktree-flow/references/status.md`** (and the worktree-flow SKILL.md it builds on).
Repository settings: `.agents/worktree-flow.toml` (flow) and `.agents/t3-worktree.toml` (worktree setup).
Role files: `spec/roles/<role>.md` (they override worktree-flow's bundled roles).

Arguments: `$ARGUMENTS`

## Current state
!`bash .claude/skills/t3-worktree/scripts/monitor-agents.sh 2>/dev/null`
!`git worktree list`
!`grep -E 'Planned|Pending|In Progress' spec/tasks/ROADMAP.md`
