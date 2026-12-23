# Task: Merge conflict copies without questions (#136, ADR-019 step 2)

## Purpose

Step 1 finds conflict copies. This step merges them where no question is needed: the merge engine, the choice of the
common ancestor, `ref conflicts merge` with `--dry-run`, `--prefer`, `--base` and `--no-base`, and exit code 2 for conflicts
without a decision. Questions in a terminal come in step 3.

## Decisions

- ADR-019 (sections 3 to 6) is accepted. If something in it cannot work, do not change it: report it in the PR.
  After the review of #202, section 3 was amended (common ancestor, times, removals, confirmation). A record of the
  changes, so that nothing has to be inferred, is issue #206
- `threeWayMerge()` is replaced (ADR-019, section 5). It is exported as `Merge` by `src/index.ts`, so this is a breaking
  change of the library API: say so in CHANGELOG
- A copy that was merged completely must not be noticed or merged again. Section 6 puts setting aside after the merge
  in step 3; until then it is recorded as merged, as section 4 says for `--keep`
- In a terminal, conflicts without `--prefer` behave as in a script until step 3 (exit code 2, nothing written)
- Also from the last review of #191: `spec/features/conflict-copies.md` says that numbered duplicates of marked names are not
  marked, but `library (... conflicted copy ...) (1).json` is. The code stays, the spec is corrected. Rewrap the short line
  in ADR-019 section 1 ("Users rarely name files so, ...")

## References

- ADR: `spec/decisions/ADR-019-conflict-copies.md`, `ADR-018-lock-and-reload-on-every-write.md`
- Spec: `spec/features/conflict-copies.md`, `spec/features/write-safety.md`, `spec/architecture/cli.md`
- Code: `src/features/merge/`, `src/features/conflict-copies/`, `src/cli/commands/conflicts.ts`, `src/utils/backup.ts`

## Steps (TDD: failing test first, see `spec/guidelines/testing.md`)

- [x] Merge engine: table test of every rule in section 3, two-way merge
- [x] Property test with random histories of two sides: no change is lost without being reported
- [x] Choice of the base: the split, not a later state; an older one if it is gone; none
- [x] Merge inside `Library.write()`: a concurrent write is kept or stops the merge
- [x] CLI: plan as text and JSON, `--dry-run`, `--prefer`, `--base`, `--no-base`, exit codes, completion
- [x] Review of #202: the copy as this computer's own version, missing backups, `--allow-removals`
- [x] Second review of #202: conflicts after a merge (search until both agree, older backups), several PCs and copies
- [x] Third review of #202: an older backup with any other value makes a conflict; the plan shows all that is dropped, and
  the merge asks or needs `--yes`
- [x] Fourth review of #202: records of `ref check`, tags in another order, and values that are long or look the same in the plan
- [x] With 0.40.0: findings and notices of `ref check` that the later record lacks, also if that check failed, was run with
  `--no-metadata`, or was of another DOI or PMID
- [x] Two simulated PCs as e2e test and in `test-fixtures/test-conflict-copies.sh`

## Completion Checklist

- [x] Unit tests, lint, typecheck and build pass; the e2e files concerned pass locally, all e2e in CI
- [x] Specs, README (en/ja) where concerned, and CHANGELOG.md updated
- [x] PR created
