# Task: All Writes Through `Library.write()` (ADR-018, step 3a)

## Purpose

Several `ref` processes that write at the same time remove each other's changes (#135), and a change that
could not be saved is written later (#133). Every write now runs under the lock of the library and starts
from the current file. The CLI no longer contacts or starts a server.

## References

- Design: `spec/decisions/ADR-018-lock-and-reload-on-every-write.md`, sections 1, 3, 5, 6 and step 3a
- Spec: `spec/features/library-lock.md`, `spec/features/write-safety.md`
- Related: `src/core/library.ts`, `src/core/library-lock/`, `src/features/operations/`, `src/cli/`

**Not in this step**: deleting the server, its client, the file watcher and the old methods of `Library`
(3b); computing attachment lists and `tags+=` under the lock (4); the order of attachment file operations (5).

## Steps

Each follows Red-Green-Refactor (see `spec/guidelines/testing.md`).

### Step 1: The references in memory as a synchronous collection

- [x] Move the references, their indices and changes out of `Library` without changing behavior
- [x] A reference that was read earlier is found again by uuid, or by id if the file has no uuid for it

### Step 2: The steps of a write

- [x] `replaceLibraryFile()`: temporary file, look again, rename, with retries
- [x] `Library.write()`: lock, read, change a draft, validate, back up, replace
- [x] Unreadable and missing files; new libraries; reading never creates a file
- [x] The notice about old versions at the first write

### Step 3: `add` under the lock

- [x] `DuplicateIndex`: the same matches as `detectDuplicate()`
- [x] Duplicates and ids are determined in the change

### Step 4: Operations and commands

- [x] All operations write through `write()`; the interface they use has no other way

### Step 5: CLI without a server

- [x] Command context and shell completion load the library themselves
- [x] `ref server …` is a hidden command that only prints a notice
- [x] SIGINT and SIGTERM end the waiting for the lock
- [x] Nothing of the server or its client can be reached from the CLI

### Step 6: Acceptance tests with processes (Node and the Bun binary; Linux, Windows, macOS)

- [x] 8 of 8 simultaneous updates stay
- [x] Two simultaneous `add` of one DOI: one reference
- [x] 1,000 references added to 7,700: lock held under 1 s (0.5-0.8 s; the test allows 3 s for slow CI)
- [x] An external change just before a write survives 20 of 20
- [x] SIGKILL during writes: no change that was reported as saved is lost
- [x] Refused renames on Windows (these tests run only in CI)

### Step 7: Documents

- [x] Specs, READMEs (English and Japanese), CHANGELOG, shell completion

## Left for Later Steps

Found in the review of this step; not fixed here.

- **Step 3b**: an invalid value left in `watch.*` or `server.*` makes every command fail
- **Step 4**: of simultaneous `attach add` or `tags+=` on one reference, some are lost
- **Step 4**: if `edit` cannot save, the edited text is lost
- **Step 5**: if the waiting for the lock is interrupted or times out, the operation on the attachment file has
  already been done: `detach --remove-files` has deleted it without changing the entry, `add --move` has moved
  it without adding one

## Completion Checklist

- [x] All tests pass (`npm run test`)
- [x] Lint passes (`npm run lint`)
- [x] Type check passes (`npm run typecheck`)
- [x] Build succeeds (`npm run build`)
- [x] CHANGELOG.md updated
- [x] `Refs #135`, `Closes #133` in the PR description
