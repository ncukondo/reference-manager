# Task: Ask about conflicts in a terminal, and set the copy aside after its merge (#136, ADR-019 step 3)

## Purpose

`ref conflicts merge` (step 2) needs `--prefer` for every conflict and leaves the merged copy beside the library. This step
adds the full flow for people: one question per conflict, the plan with the answers, the confirmation, and the copy moved
out of the synced folder.

## Decisions

- ADR-019, sections 3 ("Conflicts and asking the user", "Before writing", "Within the lock") and 4, is accepted. If something
  in it cannot work, do not change it: report it in the PR
- Order in a terminal without `--prefer`: plan (as now) → one question per open conflict → the plan **with the answers**, so
  that all that they drop is seen → the confirmation of step 2 → write. No question is asked if the merge would be refused
  anyway (`--allow-removals` missing): exit 2 first
- Answers: the library's value, the copy's value, or leave this whole reference as it is in the library. The last one also
  leaves out the copy's other changes of that reference; the plan lists them as dropped. It settles the reference's other
  conflicts, which are not asked
- Two more answers, as a copy can have many conflicts: the library's, or the copy's, for this one and all that follow. The
  plan and the confirmation still come after them
- Each question tells which one it is (`3/12`), the copy, the reference (id and title), the field, both values, the side with
  the later timestamp, and "not certain which side changed it" as the plan does. Values that look the same or are long are
  shown as in the plan. Everything from a library or a copy goes through `toVisibleLine` or its like
- Use `src/features/interactive/select-prompt.ts` with its guard against a held Enter. The question after the last one is the
  y/N confirmation: check that keys typed ahead cannot answer it
- Ctrl+C, Esc or no answer at any question: `Cancelled.`, exit 2, nothing written for any copy
- Several copies: a later plan depends on the answers about the earlier ones, so plan and ask copy by copy, confirm once,
  then write
- No questions with `--dry-run`, `-o json` or without a terminal: as in step 2. `--yes` skips only the confirmation: in a
  terminal conflicts are still asked
- After its merge is saved, each copy is set aside as `ref conflicts set-aside` does it, also without a terminal and with
  `-o json`, and the path is printed (JSON: a new key). Only if its hash is still the one merged; otherwise it stays, and
  this is said. `--keep` leaves it, recorded as merged as now. Record it as merged first, so that a failure in between asks
  nothing twice. If it cannot be moved, the merge still counts: a warning, exit 0
- The text about undoing a merge has to fit: the copy is then in the backup directory, and has to be decompressed back into
  the folder of the library to be merged again. The text and the spec must agree with what really works: test it
- A write by others while the questions are open stops the merge, as in step 2, and what they wrote stays

## References

- ADR: `spec/decisions/ADR-019-conflict-copies.md`, `ADR-018-lock-and-reload-on-every-write.md`
- Spec: `spec/features/conflict-copies.md`, `spec/features/write-safety.md`, `spec/architecture/cli.md`
- Code: `src/cli/commands/conflicts-merge.ts`, `src/cli/commands/conflicts.ts`, `src/features/conflict-copies/`,
  `src/features/merge/`, `src/features/interactive/select-prompt.ts`, `src/features/check/fix-interaction.ts`
- Not in this task: the README for researchers (step 4)

## Steps (TDD: failing test first, see `spec/guidelines/testing.md`)

- [x] Merge engine: a decision per conflict, and "leave the reference as it is", with all it drops in the result. Extend the
  property test with random decisions: nothing is lost without being listed
- [x] Questions in a terminal, the plan with the answers, cancelling at each point
- [x] Several copies with answers that change the later plans
- [x] Setting aside after the merge, `--keep`, a copy that changed meanwhile or cannot be moved, JSON, undo text
- [x] Concurrent `ref update` in other processes during a merge: kept, or the merge refused, 20 of 20
- [x] The real screen in a pseudo terminal: arrow keys, Ctrl+C, held Enter, the confirmation after the last question
- [x] `test-fixtures/test-conflict-copies.sh`, shell completion, specs

## Completion Checklist

- [x] Unit tests, lint, typecheck and build pass; the e2e files concerned pass locally, all e2e in CI
- [x] Specs, README (en/ja) where concerned, and CHANGELOG.md updated
- [x] PR created (#211)
