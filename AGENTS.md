# Agent Instructions

Shared instructions for every coding agent (Claude Code, Codex, agy, ...). Claude Code reads this file through `CLAUDE.md`.

## Project Overview

reference-manager: CLI tool for managing academic references in CSL-JSON format.

## Work Guidelines

1. **Starting Point**: Always begin work from `spec/_index.md` to understand current tasks and priorities.

2. **Commit Frequently**: Make commits at small, logical units of work. Do not accumulate large changes.

3. **Context Management**: If compact (context summarization) appears likely before completing the current task, report this to the user and pause work to avoid losing important context.

## Agent Role

When working in a worktree, the role is written in `.agent-role` at the worktree root (git-ignored via
`.git/info/exclude`). If `.agent-role` exists, read `spec/roles/<role>.md` and follow it. Re-read both after
context compaction.

Available roles:
- `implement` — TDD implementation worker (`spec/roles/implement.md`)
- `review` — PR reviewer (`spec/roles/review.md`)

## Agent Orchestration (T3 Code)

Worker/reviewer agents run as T3 Code threads, one per branch, in worktrees created by T3 under
`~/.t3/worktrees/reference-manager/<branch>-<random>`. The flow uses the shared skills `worktree-flow`
(task → PR → review → merge) and `t3-worktree` (spawn, monitor, wait, send, stop, clean up), installed in
`.agents/skills/` (`.claude/skills` is a symlink). Settings: `.agents/worktree-flow.toml`,
`.agents/t3-worktree.toml`. Details: `spec/meta/development-process.md`.

```bash
F=.claude/skills/worktree-flow/scripts; S=.claude/skills/t3-worktree/scripts
bash "$F/spawn-worker.sh" <branch> <task-keyword>   # worktree + setup + implement thread
bash "$F/spawn-reviewer.sh" <pr>                    # reviewer thread (new worktree)
bash "$S/monitor-agents.sh"                         # this repo's threads and worktrees
bash "$S/wait-agents.sh" <thread>...                # wait (run in background) — or MCP t3_thread_wait
bash "$S/send-to-agent.sh" <thread> "<prompt>"      # message a thread
bash "$S/kill-agent.sh" <thread>                    # interrupt + archive
bash "$F/merge-pr.sh" <pr>                          # merge (after user approval) + cleanup
```

Notes:
- Always run the skill scripts and hooks with `bash "<path>"`: `gh skill install` drops their exec bit.
- Never derive a branch name from a worktree folder name (T3 appends a random suffix).
- Workers finish with one line `PR <URL>, head <SHA>, checks <state>` and stop; verify on GitHub
  (`check-task-completion.sh`), not from thread state alone.
- Do not write polling loops; use `wait-agents.sh` in the background or T3's wait/notify tools.
- The herdr scripts in `scripts/` are legacy (transition period only) — do not use them for new work.

## Quick Reference

| Task | Reference |
|------|-----------|
| Development workflow | `spec/meta/development-process.md` |
| TDD process | `spec/guidelines/testing.md` |
| Spec directory guide | `spec/_index.md` |
| Current tasks | `spec/tasks/ROADMAP.md` |

## Notes

- Pre-release phase: breaking changes acceptable
- All specs written in English to minimize token usage
- Refer to relevant spec files when in doubt
- Read `package.json` as needed to check test commands, build scripts, CLI entry points, etc.
