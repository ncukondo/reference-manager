---
name: spawn-agent
description: Spawns a generic agent as a T3 thread in a worktree (t3-worktree spawn-agent.sh) for research, PR comments, or custom tasks. Use when you need a worker for non-standard tasks.
---

# spawn-agent (t3-worktree)

Use the shared skill [t3-worktree](../t3-worktree/SKILL.md). Read its SKILL.md first.

```bash
S=.claude/skills/t3-worktree/scripts
bash "$S/spawn-agent.sh" feat/my-feature --create -- "<task>"            # new branch + worktree
bash "$S/spawn-agent.sh" --pr 123 --ending report -- "/pr-comments 123"  # PR head branch
bash "$S/spawn-agent.sh" feat/x --existing --ending report -- "<research>" # existing remote branch
bash "$S/spawn-agent.sh" feat/x --create --dry-run -- "<task>"           # show what would run
```

- Worktree setup (`npm ci`, serena) runs before the task is sent (`.agents/t3-worktree.toml`).
- Ending: `--ending pr` (default; one-line `PR <URL>, head <SHA>, checks <state>`), `report`, or `none`.
- Research in the main checkout (no worktree): start a T3 thread with MCP `t3_thread_launch` (workspaceStrategy `root`) or `delegate_task`.

Arguments: `$ARGUMENTS`
