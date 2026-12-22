# Task: Tell references with the same id apart (#156)

## Purpose

A hand-edited or merged library can have two references with the same id, or even the same id and
the same uuid. Today `find()` returns the last one with the id, so `show`, `cite`, `edit`, `update`
and the other commands silently act on one of them, which may not be the one the user meant.
`ref search -t` stops with exit code 4 when it removes a reference whose id and uuid another one has.
One `ref add` does not compare its own items with each other, so a file with the same DOI twice adds
two references.

This task makes every lookup by id or uuid refuse a value that several references have, names them
and tells how to choose one (`--uuid`) or correct the file; treats duplicates within one `add` like
duplicates of the library; and lets `ref check` report references with the same id or uuid.
ADR-018 stays as it is: changes are still computed under the lock, on the current file.

## References

- Issue: #156
- Spec: `spec/features/duplicate-detection.md`, `spec/features/add.md`, `spec/features/check.md`,
  `spec/core/data-model.md`
- ADR: `spec/decisions/ADR-018-lock-and-reload-on-every-write.md` (section 3)
- Related: `src/core/reference-collection.ts`, `src/features/operations/remove.ts`,
  `src/features/operations/add.ts`, `src/features/duplicate/duplicate-index.ts`,
  `src/cli/commands/search.ts`

## Steps

### Step 1: Lookups by id or uuid refuse a value that several references have

- [x] Write test: `src/core/reference-collection.test.ts` (find/update/remove by id and by uuid throw
      `AmbiguousReferenceError`, which names the references and how to choose; a generated uuid
      is not offered)
- [x] Create stub: `src/core/ambiguous-reference-error.ts`
- [x] Verify Red
- [x] Implement
- [x] Verify Green
- [x] Lint/Type check

### Step 2: Commands report it with exit code 1

- [x] Write test: show, cite, update, edit, remove and the `search -t` actions (unit or e2e)
- [x] Verify Red
- [x] Implement: `remove` uses the same error; `search -t` removes and edits by uuid, reports an
      ambiguous reference and goes on; catch blocks give exit code 1
- [x] Verify Green
- [x] Lint/Type check

### Step 3: Duplicates within one `ref add`

- [x] Write test: `src/features/duplicate/duplicate-index.test.ts`, `src/features/operations/add.test.ts`
- [x] Verify Red
- [x] Implement: items added in the same write join the index
- [x] Verify Green
- [x] Lint/Type check

### Step 4: `ref check` reports references with the same id or uuid

- [x] Write test
- [x] Verify Red
- [x] Implement
- [x] Verify Green
- [x] Lint/Type check

### Step 5: Specs, READMEs (English and Japanese), CHANGELOG

Done: `spec/core/data-model.md`, `spec/features/{add,duplicate-detection,check}.md`, `README.md`,
`README_ja.md`, `CHANGELOG.md`.

### Step 6: Review of PR #183

- [x] `check -o json --full` gives each result the item of its own reference (by uuid)
- [x] `ref attach <subcommand> --uuid` (the `--uuid` of `attach` is passed on to the subcommand)
- [x] Selection screens of show, edit, update, url, cite, attach, fulltext and check give the uuid
- [x] An id or uuid stays in the index while another reference has it (collision of a later change)
- [x] DOIs compared without regard to case (library, items of one `add`, `ref duplicates`)
- [x] `check` reports repeated ids without "so nothing was done"; JSON `repeated[].references`;
      `add` says when a duplicate came from the same input; README and data-model wording

### Step 7: Second review of PR #183

- [x] Selection screens give ids, and uuids only when another reference has one of the ids
- [x] Suggested commands take `--uuid` for a reference given by its uuid (`attach sync` preview,
      `fulltext convert` hints, `check`'s `ref update` for a repeated id)
- [x] DOI lookups ignore case (`check --fix` published version); DOI, PMID and ISBN stay in their
      indices while another reference has the value

## Manual Verification

**Script**: `test-fixtures/test-duplicate-ids.sh`

Non-TTY tests (automated):
- [x] `show`, `cite`, `update` of a repeated id: exit code 1, the message names both references and
      their uuids; nothing changed
- [x] `--uuid` chooses one of them
- [x] `add` of a file with the same DOI twice: one added, one skipped
- [x] `check` names the repeated id and uuid (with `--no-metadata` and no network: a reference
      without DOI or PMID is skipped)

TTY-required tests (run manually in a terminal; the action itself is covered by
`src/cli/commands/search.duplicate-ids.test.ts`):
- [x] `ref search -t`, select a reference whose id and uuid another has, action "Remove": the message
      names both and says how to correct the file; the other selected references are removed; exit code 1
      (checked in a pty in the review of PR #183)

## Completion Checklist

- [x] All tests pass (`npm run test`)
- [x] Lint passes (`npm run lint`)
- [x] Type check passes (`npm run typecheck`)
- [x] Build succeeds (`npm run build`)
- [x] Manual verification: `./test-fixtures/test-duplicate-ids.sh`
- [x] CHANGELOG.md updated
- [ ] Close linked issue (include `Closes #156` in PR description)
- [ ] Move this file to `spec/tasks/completed/`
