# Development Process

Complete workflow from feature request to implementation.

## Process Overview

**1. Specification → 2. Technical Selection → 3. Roadmap → 4. TDD Implementation**

## 1. Specification Phase

### Create/Update Spec Files

**What**: Define requirements, behavior, constraints

**Where**:
- `spec/features/` for new features
- `spec/core/` for core functionality changes
- `spec/architecture/` for architectural changes

### Questions to Answer

- What problem does this solve?
- What are the inputs and outputs?
- What are the edge cases?
- What should NOT be included? (non-goals)

## 2. Technical Selection Phase

### When to Create an ADR

- Choosing a major library or framework
- Architectural pattern selection
- Data model changes
- Breaking changes to public APIs

### Record Decision

**Where**: `spec/decisions/ADR-NNN-title.md`

See `spec/decisions/README.md` for ADR template.

## 3. Roadmap Phase

### Update spec/tasks/ROADMAP.md

After spec and technical decisions are clear:

1. Add new task with clear acceptance criteria
2. Structure tasks for TDD workflow
3. Organize by priority/dependency
4. Mark current phase

### Task Structure

```markdown
- [ ] **N.M.1**: Task description
  - File: `src/path/module.ts`
  - Acceptance: What "done" means
  - Dependencies: What must be completed first
```

## Git Worktree for Task Implementation

Tasks from `spec/tasks/` are implemented in dedicated git worktrees, one per branch, so that several
agents can work in parallel and the main checkout stays clean.

Worktrees are created by **T3 Code**, not by hand: the shared skills `t3-worktree` and `worktree-flow`
(installed in `.agents/skills/` from `ncukondo/agent-skills`) start one T3 thread per branch with
`t3 thread start --worktree`. See `.claude/skills/t3-worktree/SKILL.md` and
`.claude/skills/worktree-flow/SKILL.md`.

### Worktree Location

- T3 places worktrees at `~/.t3/worktrees/reference-manager/<branch-with-dashes>-<16 hex>`.
  Because of the random suffix, **never derive a branch from a folder name or a path from a branch**;
  use `git branch --show-current`, `git worktree list --porcelain`, or the thread's `worktreePath`.
- Manual worktree creation is only allowed under that base (and, during the herdr transition,
  `~/.herdr/worktrees/reference-manager/`), enforced by the t3-worktree `validate-worktree-path.sh` hook.
- Worktree setup (`npm ci`) is configured in `.agents/t3-worktree.toml` (`setup`). The spawn
  script runs it before sending the task; the `ensure-setup.sh` SessionStart hook is the safety net for threads
  started from the T3 UI. (T3's project setup script does not run for agent-created worktrees.)

### Parallel Work Rules

To avoid conflicts when multiple worktrees are active:

- **In worktree**: Implementation, tests, and PR creation only
- **On main branch (after merge)**: ROADMAP.md updates and moving task files to `completed/`

This separation ensures that shared files (`ROADMAP.md`, `spec/tasks/`) are only modified on main, preventing merge conflicts between parallel branches.

## Parallel Agent Orchestration (T3 Code)

Workers and reviewers are top-level T3 Code threads (visible in the T3 sidebar; the user can talk to them
directly). A small orchestrator thread on main starts them, waits for completions, reports to the user and
merges after approval. Details: `.claude/skills/worktree-flow/references/implement.md`.

### Prerequisites

- T3 Code server running, the repository registered as a T3 project
- `t3ctl` from `~/src/github.com/ncukondo/agent-manager/bin/` (model inheritance, interrupt, wait)
- `gh`, `jq`

### Commands

```bash
F=.claude/skills/worktree-flow/scripts
S=.claude/skills/t3-worktree/scripts

bash "$F/spawn-worker.sh" feat/<name> <task-keyword> [--scope "Steps 1 and 2 only"]   # implement worker
bash "$F/spawn-reviewer.sh" <pr-number>             # reviewer in a new worktree (PR has no worktree yet)
bash "$S/monitor-agents.sh"                         # threads, branches, worktrees (no-thread = leftovers)
bash "$S/wait-agents.sh" <thread>... --timeout 7200 # run in background; or MCP t3_thread_wait
bash "$S/send-to-agent.sh" <thread> "<instruction>"
bash "$S/kill-agent.sh" <thread>                    # interrupt + archive
bash "$F/check-task-completion.sh" <branch> pr-creation | <branch> review <pr>
bash "$F/merge-pr.sh" <pr-number>                   # after user approval: merge + cleanup
bash "$S/remove-worktree.sh" <branch> --delete-branch   # cleanup without merge
```

Settings: `.agents/worktree-flow.toml` (spec entry, check command, merge method, `max_workers = 4`).

### Roles and Completion

- The spawn scripts write the role name to `.agent-role` in the worktree (excluded via `.git/info/exclude`);
  agents follow `spec/roles/<role>.md` (see AGENTS.md "Agent Role").
- A worker ends its turn with one line `PR <URL>, head <SHA>, checks <state>` and stops (no `/exit`);
  a reviewer posts the review and reports all findings. Completion is the thread's run ending, verified on
  GitHub with `check-task-completion.sh`.

### Parallel Task Analysis

When splitting a task into parallel workers:

1. **Check file conflicts**: If two steps modify the same source/test files, assign them to the same worker
2. **Use step scope**: `spawn-worker.sh ... --scope "<steps>"`
3. **Review after implementation**: start a reviewer (see `references/review.md`)

### Legacy herdr scripts (transition period)

The herdr-based scripts in `scripts/` (`launch-agent`, `spawn-*`, `send-to-agent`, `check-agent-state`,
`kill-agent`, `monitor-agents`, `orchestrate`, `merge-pr`, `herdr-lib`) are the former implementation.
They are kept only until the T3 flow has run successfully in reference-manager and search-hub, then removed.
Do not use them for new work.

## 4. TDD Implementation Phase

**Must follow** `spec/guidelines/testing.md` strictly.

### Red-Green-Refactor Cycle

1. **Write Tests (Red)**: Create comprehensive tests
2. **Empty Implementation**: `throw new Error("Not implemented")`
3. **Verify Failure**: Run tests, confirm they fail
4. **Implement (Green)**: Write code to pass tests
5. **Refactor**: Clean up while keeping tests green

### Quality Checks

**All checks must pass** before task completion:

```bash
npm run typecheck  # No TypeScript errors
npm run lint       # No lint issues
npm run format     # Apply formatting
npm test           # All tests pass
```

### Commit and Update

After each task:

1. Update `spec/tasks/ROADMAP.md` - Mark task complete
2. Update specs if behavior changed
3. Commit with descriptive message
4. Push to remote

### Pull Request and Issue Linking

When a task has an associated GitHub issue, include `Closes #XX` in the PR description so the issue is automatically closed on merge.

```markdown
## Summary

- Implemented feature X

Closes #42
```

If a PR addresses multiple issues, list each one (`Closes #42, Closes #43`).

## Release

### CHANGELOG During Development

Every PR adds its user-visible changes to `## [Unreleased]` in `CHANGELOG.md` (Keep a Changelog sections:
Added, Changed, Deprecated, Removed, Fixed, Security). Changes that only developers see (tests, CI,
verification scripts) are not listed. A breaking change starts with `**BREAKING: ...**` and comes first in its
section. Every breaking change, also one described as a detail of a fix, is named in the list at the top of
`[Unreleased]`, so that nobody upgrades past one without seeing it. Breaking is any change that can make a
script or program that worked before fail or behave differently: commands, options, output, exit codes,
config keys and environment variables, the library file, and the library API (`dist/index.js`).

### Cutting a Release

Pushing the tag `v<version>` starts `publish.yml` (npm), `release.yml` (GitHub Release) and
`release-binary.yml` (binaries). `publish.yml` and `release.yml` stop if the tagged commit is not on
`origin/main`. `release-binary.yml` does not check this itself; it builds the binaries but uploads them only to
the GitHub Release that `release.yml` creates, and fails after 5 minutes without one. So the tagged commit
must be on `origin/main` before the tag is pushed: push main first, never a tag alone from a branch.

1. Choose the version: before 1.0, a breaking change or a new feature raises the minor version (0.38.0 →
   0.39.0), fixes only the patch version (0.37.0 → 0.37.1)
2. Turn `[Unreleased]` into the version:
   - Rename `## [Unreleased]` to `## [<version>] - <YYYY-MM-DD>` (the day of the tag) and put a new, empty
     `## [Unreleased]` above it
   - Update the links at the end of the file: `[Unreleased]` compares `v<version>...HEAD`, and a new
     `[<version>]` compares the previous tag with `v<version>`
   - Read the section once more: an entry that a later PR of the same release changed describes the
     released behaviour, and the list of breaking changes is complete
3. `npm version <version> --no-git-tag-version` (changes `package.json` and `package-lock.json` only)
4. Commit the three files with the message `<version>` (an agent adds its `Co-Authored-By` trailer)
5. `git push origin main`, and check that the commit is on `origin/main`
6. `git tag -a v<version> <commit> -m "<version>"`, then `git push origin v<version>`

**A fix release on top of an older version** (0.37.1 was made this way, while main already held changes for
0.38.0):

1. Make a branch from the tag of the version to fix (`git switch -c fix/<name> v0.37.0`), fix it there, and
   do steps 2-4 above on that branch: its CHANGELOG gets the `[<version>]` section
2. Open a PR to main and merge it with a merge commit (not squash or rebase), so that the commit of step 4
   stays the same and comes onto main. Resolve the CHANGELOG so that main has the `[<version>]` section
   below `[Unreleased]`, and the version in `package.json` of main stays the higher one if main is ahead
3. After the merge, tag the commit of step 4 (the branch's version commit, now on `origin/main`) as in step 6,
   and push the tag

A section of a released version is not changed afterwards, except to correct it. Versions 0.2.0 to 0.36.1
were released without headings; they are listed together under `0.36.1 and earlier`.

## Quality Gates

Every implementation must pass:

- All tests pass
- No TypeScript errors
- No lint errors
- Code formatted
- spec/tasks/ROADMAP.md updated
- Specs updated (if needed)

## Common Patterns

### Adding a New Feature

1. Read `spec/_index.md` → identify relevant specs
2. Create `spec/features/new-feature.md`
3. If new tech needed → create ADR
4. Update `spec/tasks/ROADMAP.md` with tasks
5. Follow TDD process
6. Run quality checks
7. Update docs and commit

### Fixing a Bug

1. Read relevant spec
2. Write failing test that reproduces the bug
3. Fix the implementation
4. Verify test passes
5. Run quality checks
6. Commit

### Refactoring

1. Ensure full test coverage exists
2. Refactor code
3. Verify all tests still pass
4. Run quality checks
5. Update specs if behavior changed
6. Commit

## Pre-release Notes

**Current phase: Pre-release (Alpha)**

- Breaking changes are acceptable
- Focus on clean, simple design
- No backward compatibility required
- Refactor aggressively for clarity

**Post-release** (future):
- Follow semantic versioning
- Maintain backward compatibility
- Provide migration guides
