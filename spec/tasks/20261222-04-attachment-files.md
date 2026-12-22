# Task: Attachment Files (ADR-018, step 5)

## Purpose

Since step 4, the list of attachments is computed under the lock, but the files themselves are copied,
renamed and deleted outside it, in an order that can lose them: `detach --remove-files` can delete a file
that `attach add` has just saved under the same name, `remove --force` can delete a file that another
reference has started to use, `add --move --force` on the attached file itself deletes it, an interrupted or
refused `attach add` leaves its copy behind, and a drive that does not answer would block all writing.
Now every file operation follows the order of ADR-018, section 4: copying and checking without the lock,
only renames in the reference's folder under it (at most 5 s), and deletion after the files were set aside
under the lock.

Two changes to `add` decided before the release come with it: adding one's own export again is a duplicate,
and a reference that `add` gives a new uuid does not keep the attachments of the original.

## References

- Design: `spec/decisions/ADR-018-lock-and-reload-on-every-write.md`, section 4 and step 5
- Left from earlier steps: "Left for Later Steps" in `spec/tasks/completed/20261221-07-locked-writes.md`,
  `20261222-02-remove-server.md`, `20261222-03-changes-under-lock.md`
- Spec: `spec/features/attachments.md`, `spec/features/duplicate-detection.md`, `spec/features/add.md`
- Related: `src/core/library.ts`, `src/features/attachments/`, `src/features/operations/attachments/`,
  `src/features/operations/remove.ts`, `src/features/duplicate/duplicate-index.ts`,
  `src/core/reference-collection.ts`
- Issue: #135 (`Refs`, not `Closes`)

## Accepted when

- Remove one reference while another starts using the folder: no file in use deleted, 50 of 50 (Node and
  the Bun binary)
- A save or rename that fails, for each row of the table in section 4: no file lost
- `--move --force` on the attachment itself: file unchanged
- A folder that does not answer: others can write (renames under the lock end after 5 s)

## Steps

Each follows Red-Green-Refactor (see `spec/guidelines/testing.md`).

### Step 1: File steps under the lock of a write

- [x] `Library.write(change, steps)`: `beforeSave`, `afterSave`, `undo` run under the lock around the save
- [x] The draft tells the version of the content it starts from
- [x] `InMemoryLibrary` runs the steps in the same order

### Step 2: Helpers for files in a reference's folder

- [x] Temporary and set-aside names; those older than a day are deleted
- [x] A time limit of 5 s for the steps under the lock; after it, the result is unknown and the command ends
- [x] Copy into the folder, creating it again if a parallel `remove` deletes it

### Step 3: `attach add` (and `fulltext attach`, which uses it)

- [x] Add: copy to a temporary name; under the lock check the list, rename, save; a failed save removes the
      new file; an unrecorded file of that name is refused without `--force`
- [x] Replace (`--force`): save, then rename over the old file; if that fails, the new file is kept beside
      it and its path printed
- [x] `--move`: the source is deleted last; on the destination itself nothing is deleted
- [x] A refused or interrupted write leaves no copy behind

### Step 4: Deleting files (`detach --remove-files`, `remove --force`)

- [x] Checks of #137 on the current file; then the lock again: set the files aside if the library is
      unchanged, otherwise check again (up to 3 times), then keep and report them
- [x] A file that `attach add` saved again under the same name after the detach is kept

### Step 5: `attach sync`

- [x] Renames: the new name as a link or copy, only if it is free; save; remove the old name. Only the case
      differs: rename and save
- [x] Temporary and set-aside names are ignored; those older than a day are deleted

### Step 6: `add`

- [x] A reference with the uuid of one in the library is a duplicate (by its identifiers) unless `--force`
- [x] When `add` gives a new uuid, `custom.attachments` is dropped

### Step 7: Acceptance tests with processes (Node and the Bun binary)

- [x] Remove while another reference starts using the folder: 50 of 50
- [x] A folder that does not answer: another process writes meanwhile
- [x] `--move --force` on the attachment itself

### Step 8: Documents

- [x] Specs, READMEs (English and Japanese), CHANGELOG; shell completion has nothing new (no new options)

### Step 9: Review of PR #151

- [x] `attach sync` checks under the lock that its files did not change meanwhile (no removal of a file
  that `attach add --force` recorded; no record of a file that `detach --remove-files` deleted); real
  processes, 20 of 20
- [x] Ctrl+C or SIGTERM after the save of `remove` / `detach`: says the check was interrupted, exit 130/143
- [x] `--move`: a source that cannot be deleted is a warning
- [x] An unrecorded file of the same name: its own message, pointing to `attach sync` (also `fulltext attach`)
- [x] Set-aside files that are not deleted are renamed back, or reported under their new names
- [x] Documents: the limit of 5 s, `--remove-files` in examples, notes in ADR-018

## Left for Later Steps

- `fulltext detach --remove-files` does not pass the paths of the library and its backups to the checks of
  #137 (only `fulltext.pdf` and `fulltext.md` can be deleted there)
- Re-adding an export after the original was removed keeps its uuid and `custom.attachments`, although the
  folder is gone, so the record has no file (the same as `main`; caused by the user's own import)

## Manual Verification

Isolated `HOME`, `XDG_*`, `TMPDIR` and `REFERENCE_MANAGER_LOCK_DIR`, with `--config` and `--library` in a
temporary directory, `server.auto_start = false`:

- [ ] `attach add`, `--force`, `--move`, `detach --remove-files`, `sync --yes`, `remove --force`
- [ ] The single binary built with Bun 1.3.10: the acceptance tests

## Completion Checklist

- [ ] All tests pass (`npm run test`)
- [ ] Lint passes (`npm run lint`)
- [ ] Type check passes (`npm run typecheck`)
- [ ] Build succeeds (`npm run build`)
- [ ] CHANGELOG.md updated
- [ ] `Refs #135` in the PR description
- [ ] Move this file to `spec/tasks/completed/` (on main after merge)
