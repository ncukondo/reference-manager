# Task: Quote the undo steps of `ref conflicts merge`, and heed Ctrl+C before its first question (#136)

## Purpose

Two small faults found while the README was written and #213 was merged:

1. The steps that `merge` prints to undo it have paths and names without quotes. `library (1).json`, `library 2.json` and
   `library (Taro's conflicted copy 2026-12-22).json` fail when they are pasted into a shell
2. A SIGINT that arrives just before the first question about a conflict is shown does not cancel: the question appears and
   waits. Seen in Node and Bun 1.3.10, 3 of 3 times

## Decisions

- **Quotes**: every path and name in the undo steps, and in the commands that `merge` prints with a real file name, can be
  pasted as it is into bash, zsh and PowerShell of the platform `ref` runs on. Use a helper that the project has already, if
  there is one. Otherwise: double quotes, and where the text has a character that a shell expands in them (`$`, a backtick, `"`,
  `\` on POSIX, `!`), the literal quotes of that shell. Control characters stay visible as now (`toVisibleLine`)
- The JSON output stays as it is: raw paths
- Look at the other hints of `ref conflicts` that name a real file, and treat them alike. Placeholders (`<file>`) stay
- **Ctrl+C**: find the cause first. Expected: `Cancelled.`, exit 2, nothing written, as with Ctrl+C at the question, wherever
  the signal comes between the start of the plan and the question. SIGTERM: as before
- The same way of asking is used by the confirmation, `ref attach sync`, `ref check --fix` and others. Fix it at the common place if that is as simple. If others have the fault and need more, report it and leave them
- README (both): the example of the undo steps and "Put the paths and names in double quotes" follow the new output

## Reference Files

- `src/cli/commands/conflicts-merge.ts` ("To undo the merge"), `conflicts-merge-questions.ts`, `src/cli/interruption.ts`
- `src/features/interactive/select-prompt.ts`, `spec/features/conflict-copies.md`

## Manual Verification

- [x] The printed undo steps, pasted as they are, undo a merge of each of the three names above, in bash and zsh
- [x] SIGINT before, at and after the first question, 20 times each, in Node and in a binary of Bun 1.3.10

## Completion Checklist

- [x] Tests for both faults fail before the change
- [x] Lint, typecheck and unit tests pass; `CHANGELOG.md` and the spec follow
- [ ] CI passes
