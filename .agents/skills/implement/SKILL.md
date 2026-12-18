---
name: implement
description: Analyzes ROADMAP and implements tasks in parallel with T3 worker threads (worktree-flow). Use when starting implementation work.
---

# implement (worktree-flow)

This repository runs worker/reviewer agents as T3 Code threads in T3-created worktrees, using the shared skills
[worktree-flow](../worktree-flow/SKILL.md) and [t3-worktree](../t3-worktree/SKILL.md).

Read and follow **`.claude/skills/worktree-flow/references/implement.md`** (and the worktree-flow SKILL.md it builds on).
Repository settings: `.agents/worktree-flow.toml` (flow) and `.agents/t3-worktree.toml` (worktree setup).
Role files: `spec/roles/<role>.md` (they override worktree-flow's bundled roles).

Arguments: `$ARGUMENTS`

Scripts: `bash .claude/skills/worktree-flow/scripts/spawn-worker.sh <branch> <task-keyword> [--scope "<steps>"]`; wait with `bash .claude/skills/t3-worktree/scripts/wait-agents.sh` in the background or MCP `t3_thread_wait`. No polling daemon (the former `scripts/orchestrate.sh` is not used).
