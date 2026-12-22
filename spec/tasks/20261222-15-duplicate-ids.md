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

- [ ] Write test: `src/core/reference-collection.test.ts` (find/update/remove by id and by uuid throw
      `AmbiguousReferenceError`, which names the references and how to choose; a generated uuid
      is not offered)
- [ ] Create stub: `src/core/ambiguous-reference-error.ts`
- [ ] Verify Red
- [ ] Implement
- [ ] Verify Green
- [ ] Lint/Type check

### Step 2: Commands report it with exit code 1

- [ ] Write test: show, cite, update, edit, remove and the `search -t` actions (unit or e2e)
- [ ] Verify Red
- [ ] Implement: `remove` uses the same error; `search -t` removes and edits by uuid, reports an
      ambiguous reference and goes on; catch blocks give exit code 1
- [ ] Verify Green
- [ ] Lint/Type check

### Step 3: Duplicates within one `ref add`

- [ ] Write test: `src/features/duplicate/duplicate-index.test.ts`, `src/features/operations/add.test.ts`
- [ ] Verify Red
- [ ] Implement: items added in the same write join the index
- [ ] Verify Green
- [ ] Lint/Type check

### Step 4: `ref check` reports references with the same id or uuid

- [ ] Write test
- [ ] Verify Red
- [ ] Implement
- [ ] Verify Green
- [ ] Lint/Type check

### Step 5: Specs, READMEs (English and Japanese), CHANGELOG

## Manual Verification

**Script**: `test-fixtures/test-duplicate-ids.sh`

Non-TTY tests (automated):
- [ ] `show`, `cite`, `update` of a repeated id: exit code 1, the message names both references and
      their uuids; nothing changed
- [ ] `--uuid` chooses one of them
- [ ] `add` of a file with the same DOI twice: one added, one skipped
- [ ] `check` names the repeated id and uuid (with `--no-metadata` and no network: a reference
      without DOI or PMID is skipped)

## Completion Checklist

- [ ] All tests pass (`npm run test`)
- [ ] Lint passes (`npm run lint`)
- [ ] Type check passes (`npm run typecheck`)
- [ ] Build succeeds (`npm run build`)
- [ ] Manual verification: `./test-fixtures/test-duplicate-ids.sh`
- [ ] CHANGELOG.md updated
- [ ] Close linked issue (include `Closes #156` in PR description)
- [ ] Move this file to `spec/tasks/completed/`
