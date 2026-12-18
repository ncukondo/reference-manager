---
name: code-with-task
description: Implements a task from spec/tasks in a git worktree following TDD. Use when working on a specific task by keyword.
---

# Task Implementation: $ARGUMENTS

CLAUDE.md, spec/_index.mdを起点として必要事項を確認後、spec/tasks内の `[prefix]-*$ARGUMENTS*.md` に一致するタスクファイルの実装に取り組みます（ファイルは該当のブランチ内, worktree内にしか無いことがあります）。

## Prerequisites

まず以下を確認:
- CLAUDE.md
- spec/_index.md

## Worktree Setup

Normally you are already running inside a T3 worktree started by
`bash .claude/skills/worktree-flow/scripts/spawn-worker.sh` (setup such as `npm ci` has been done).
Check with `git rev-parse --git-common-dir` / `git branch --show-current`.
If you are in the main checkout, do not create a worktree by hand: ask the orchestrator/user to start a worker with
`spawn-worker.sh <branch> <task-keyword>`, or use the `code-with-task-local` skill on an existing branch.

## Implementation Flow

### TDD Cycle
1. **Red**: 失敗するテストを書く
2. **Green**: テストを通す最小限の実装
3. **Refactor**: リファクタリング
4. 各ステップ完了後にcommit

### Progress Tracking
- ステップ完了毎にcommit
- 次の作業前にcontext残量を確認
- compact が必要になりそうなら作業を中断して報告

## Completion Checks

```bash
npm run test:all
npm run lint
npm run typecheck
```

## PR Creation

全テスト通過後（初回 push は `git push -u origin <branch>`）:
```bash
gh pr create --title "feat: ..." --body "..."
```

## Work Boundaries

並列作業時のconflict回避のため:

- **worktree内での作業**: 実装 → テスト → PR作成まで
- **マージ後にmainブランチで**: ROADMAP.md更新とタスクファイル移動
