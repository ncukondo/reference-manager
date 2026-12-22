# Task: Remaining Changes Computed Under the Lock (ADR-018, step 4)

## Purpose

Since step 3a, every write runs under the lock and starts from the current file. But some commands still
compute the new value from what they read at their start: lists of attachments, `tags+=` and `-=`, the tags
and notes of `check --fix`, and the fields of `edit`. Of simultaneous `attach add` or `tags+=` on one
reference, some are lost, and an edit silently replaces a value that another command has set meanwhile.
Now every new value is computed from the draft, and `edit` and `check --fix` refuse to write a field that
changed since it was shown.

## References

- Design: `spec/decisions/ADR-018-lock-and-reload-on-every-write.md`, section 3 and step 4
- Left from 3a: `spec/tasks/completed/20261221-07-locked-writes.md`, "Left for Later Steps"
- Spec: `spec/features/write-safety.md`, `spec/features/check.md`, `spec/features/attachments.md`
- Related: `src/core/reference-collection.ts`, `src/features/operations/`, `src/features/check/`,
  `src/features/edit/`, `src/cli/commands/edit.ts`, `src/cli/commands/update.ts`
- Issue: #135 (`Refs`, not `Closes`)

**Not in this step**: the order of operations on attachment files (step 5). Files are copied, renamed and
deleted as before; only the list in the library is computed under the lock.

## Accepted when

- Three simultaneous `attach add` or `tags+=` on one reference: all recorded, 20 of 20 (Node, the Bun
  binary, and both together)
- An `attach add` during `check --all` stays
- `check --fix` adds the published version and marks the old one as superseded in one write
- `edit` reports a conflict and keeps the edited text

## Steps

Each follows Red-Green-Refactor (see `spec/guidelines/testing.md`).

### Step 1: Finding a reference again

- [x] A uuid that several references have, now or in an earlier read, is refused; so is an id that occurs
      twice when the file has no uuid for the reference
- [x] The draft tells why a reference read earlier is not found (removed, or ambiguous)

### Step 2: `tags+=` and `-=` in the draft

- [x] `update --set field+=value` / `-=` are resolved against the current reference

### Step 3: Lists of attachments in the draft

- [x] `attach add`, `detach`, `sync`, `open` (and `fulltext`, which uses them) change entries of the current
      list

### Step 4: Changes of the user (`edit`, `check --fix`)

- [x] Only the fields that the user changed are written; tags and notes are added as with `tags+=`
- [x] A field that no longer has the value that was shown: the reference is left alone, and the command
      says so
- [x] `edit` keeps the edited text when something was not saved, and prints its path
- [x] `edit` shows the id that a reference has now
- [x] `check --fix`: tags and notes from the current reference; a failed write stops and says what was saved

### Step 5: Acceptance tests with processes (Node and the Bun binary; Linux, Windows, macOS)

- [x] Three simultaneous `attach add` and three `tags+=`: all recorded, 20 of 20
- [x] `attach add` during `check --all` stays (the check itself in the test process, its network calls replaced)
- [x] `check --fix` marks and supersedes in one write (`fix-actions.test.ts`: it needs a TTY and the network)
- [x] `edit` reports a conflict and keeps the text

### Step 6: Documents

- [x] Specs, READMEs (English and Japanese), CHANGELOG; shell completion has nothing new (no new options)

### Step 7: Review of #150

- [x] `edit` adds a note after the current one on a new line, also if that one does not end a line
- [x] A refused reference with a shared uuid or id: the message names the references and how to tell them
  apart; `check` lists the results it could not save
- [x] `add` gives a new uuid to a reference whose uuid the library has
- [x] `attach detach --remove-files` deletes files only after the list is saved
- [x] `No fix was saved.` when `--fix` stops before any fix; no re-export between imports in `update.ts`
- [x] Two edits started in the same millisecond get their own temporary files (found while testing)

## Left for Later Steps

- `attach add`: when the reference is ambiguous, the copied file stays in the attachment folder (step 5)
- `edit`: if only the order of the tags was changed and another command changes the tags meanwhile, the new
  order is dropped
- The kept text of `edit` stays in the temporary folder forever; to reuse it, the user copies it by hand
- `attach open`: the folder that is recorded can differ from the folder that is opened
- 8 scripts in `test-fixtures/` do not point HOME and XDG_* to a temporary folder
- `ID collision resolved: x → x` is printed (from main)
- `edit` saves an invalid `type` (from main)
- `--delete` in the examples of `detach` should be `--remove-files`: `spec/features/attachments.md`, and two
  places each in `README.md` and `README_ja.md`
- Before the release: duplicate detection leaves out references with the same uuid, so adding one's own export
  again is not a duplicate even with the same DOI. Proposal: treat it as a duplicate in `add`
- Before the release: an added export keeps `custom.attachments`, so the copy shares the attachment folder of the
  original, and `detach --remove-files` on the copy deletes the original's files. Proposal: drop `attachments`
  when `add` gives a new uuid
- `detach --remove-files`: if `attach add` saves a file of the same name after the list was saved and before
  the files are deleted, the new file is deleted (step 5)

## Completion Checklist

- [ ] All tests pass (`npm run test`)
- [ ] Lint passes (`npm run lint`)
- [ ] Type check passes (`npm run typecheck`)
- [ ] Build succeeds (`npm run build`)
- [ ] CHANGELOG.md updated
- [ ] `Refs #135` in the PR description
- [ ] Move this file to `spec/tasks/completed/` (on main after merge)
