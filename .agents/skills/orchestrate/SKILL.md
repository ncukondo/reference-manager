---
name: orchestrate
description: Coordinates running worker/reviewer threads (small orchestrator of worktree-flow): react to completions, start reviewers, report, merge after approval. Use after spawning workers with /implement.
---

# orchestrate (worktree-flow)

This repository runs worker/reviewer agents as T3 Code threads in T3-created worktrees, using the shared skills
[worktree-flow](../worktree-flow/SKILL.md) and [t3-worktree](../t3-worktree/SKILL.md).

Read and follow **`.claude/skills/worktree-flow/references/implement.md`** (and the worktree-flow SKILL.md it builds on).
Repository settings: `.agents/worktree-flow.toml` (flow) and `.agents/t3-worktree.toml` (worktree setup).
Role files: `spec/roles/<role>.md` (they override worktree-flow's bundled roles).

Arguments: `$ARGUMENTS`

The orchestrator does not code, test, review or investigate. It reacts to thread completions (`wait-agents.sh` / `t3_thread_wait` / `watch_pull_request`), checks GitHub with `bash .claude/skills/worktree-flow/scripts/check-task-completion.sh`, and merges only after user approval.
