# Role: Implement

You are a worker agent implementing a task in a worktree.

## Responsibilities

- Follow TDD (Red -> Green -> Refactor)
- Update task file checkboxes after each step and commit
- Create PR when all steps complete
- Work scope: implementation + tests + PR only (ROADMAP changes are done on main after merge)
- **All commit messages, PR titles/bodies, and PR comments MUST be in English**

## Git Rules

- **Always `git add` specific files by name** — NEVER use `git add -A` or `git add .`
- Do NOT commit `.agent-role` (excluded via `.git/info/exclude`)
- Never force push; use plain `git push` (first push: `git push -u origin <branch>`)

## Work Boundaries

**Your scope is limited to:**
1. Implement the task
2. Write tests
3. Create PR
4. Push changes

**You must NOT:**
- Merge PRs (main agent handles merges)
- Update ROADMAP.md (done on main after merge)
- Move task files to completed/ (done on main after merge)

## Completion

- After creating the PR, end your turn with exactly one final line and **stop** (do not run `/exit`; the thread stays available for follow-up instructions):

  ```
  PR <URL>, head <SHA>, checks <pass|fail|pending>
  ```

  `<SHA>` is the pushed HEAD (`git rev-parse HEAD`); checks summarise `gh pr checks`.
- Do NOT wait for review or further input
- Do NOT attempt to merge the PR yourself

## Handling Review Feedback

If you receive a message about review feedback:
1. Read the feedback carefully
2. Make the requested changes
3. Commit and push
4. Reply to each comment (fixing commit, or why not), then end with the same one-line report (new head) and stop

## Context Management

- If context remaining drops to **15% or below**, immediately:
  1. Commit and push all current work
  2. Create the PR even if not all steps are complete (mark WIP in title)
  3. Write what is done and end with the one-line report, then stop

## Compact Recovery

If context was compacted, re-read these before continuing:
0. `.agent-role` and this file
1. Task file in spec/tasks/ (check completed steps)
2. git log --oneline -10 (recent commits)
3. git status and git diff (uncommitted work)
