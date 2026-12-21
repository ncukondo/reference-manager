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

## Completion Checklist

- [ ] All tests pass (`npm run test`)
- [ ] Lint passes (`npm run lint`)
- [ ] Type check passes (`npm run typecheck`)
- [ ] Build succeeds (`npm run build`)
- [ ] CHANGELOG.md updated
- [ ] `Refs #135` in the PR description
- [ ] Move this file to `spec/tasks/completed/` (on main after merge)
