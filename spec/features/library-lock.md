# Library Lock

One lock per library, so that simultaneous `ref` processes do not remove each other's changes. Reasons,
limits and alternatives: `spec/decisions/ADR-018-lock-and-reload-on-every-write.md`.

`Library.write()` takes it for every change; see `write-safety.md`.

See: `src/core/library-lock/`

## How It Works

- An open `BEGIN IMMEDIATE` transaction on an empty SQLite file, through `node:sqlite`, or `bun:sqlite` in
  the single binary. The operating system releases it when the process ends for any reason
- Taking it includes a change in the transaction, which is never committed. If a lock file can only be
  read, SQLite opens it without an error, and `BEGIN IMMEDIATE` succeeds without excluding anybody
- `withLibraryLock()` is the only way to take it, so that no caller can forget to release it. It is not
  reentrant: a write must not start or wait for another write
- A lock file must never be opened in another way. On Linux and macOS, closing any handle of a file drops
  the locks that the process has on it

### Deleted Lock Files

Never delete a lock file or the lock directory: on Linux and macOS, the next process creates a new file,
which is another lock. A process that waits for the deleted file notices this and starts again with the
new one. **Not covered**: the process that already holds the lock keeps working, and another one can take
the new lock at the same time. So `REFERENCE_MANAGER_LOCK_DIR` must not be a directory that is cleaned
automatically, such as `/tmp`. Windows does not delete a file that is in use.

## Place

| | Rule |
|---|---|
| Directory | `REFERENCE_MANAGER_LOCK_DIR` if set and not empty. It must be an absolute path, on Windows with its drive. Otherwise `<account home>/.reference-manager/locks/` |
| Lock file | `library-<00-ff>.sqlite`: the first byte of the SHA-256 of the library's real path in NFC and lower case. **Never change this**: versions with different names would not protect the library from each other. That already applies to the few characters whose lower case only a newer Unicode version knows, as it comes with Node or Bun |
| Holder | `library-<00-ff>.holder.json`: PID and start time of the process that took the lock last, and a value that is new each time. Out of date if a process could not write it |

`REFERENCE_MANAGER_LOCK_DIR` set in only one of two processes silently removes the protection.

### Account Home

It must not depend on `HOME`, `USER` etc., or two processes could use different locks.

| | Source |
|---|---|
| Node | `os.userInfo()` |
| Binary, Linux and macOS | `/bin/sh`: `id -un`, then `~<name>`. Bun's `os.userInfo()` believes the environment |
| Binary, Windows | `GetUserProfileDirectoryW`, which Node uses too, through `bun:ffi` |

`HOME` is used only for a user id without an account (not on Windows). In every other case without a usable
answer, taking the lock fails. So does a shell command that takes more than 5 s.

## Waiting

- Retry every 10-30 ms
- "In use" (`SQLITE_BUSY`) from any statement, also from opening the file, means to wait. On Windows, even
  processes that only try to take the lock can cause it for each other
- After 2 s, and then every 10 s, say so on stderr, with the last known holder if that process exists
- After 30 s in which the lock did not change hands, fail with `LibraryLockTimeoutError`. The time starts
  again with each acquisition, also by the same process
- There is no limit while the lock changes hands. Others are making progress then, and giving up would lose
  a change that only had to wait. The repeated message shows that the command is not stuck
- A process pauses for up to 30 ms before it takes the same lock again, so that others get a turn

### Interrupting

`signal` is required. Once it is aborted, the action does not start any more, also if the lock is free.
The CLI aborts it on SIGINT and SIGTERM, except while `ref check` runs its checks and saves them (`check.md`,
Interrupting). An action that is running is not interrupted by the lock itself; what `Library.write()` does then is
described in `write-safety.md`.

## Without a Usable Lock

`LibraryLockUnavailableError` names the reason, the directory and `REFERENCE_MANAGER_LOCK_DIR`: no
`node:sqlite`, a directory or file that cannot be written, or an unknown account home. Reading does not
touch the lock and keeps working.

Some file systems without file locks report "in use" for every file. So if the wait times out and no running
process is known as the holder, a temporary file in the same directory is locked as a check. Only if that
fails, too, does the error advise another directory: while the lock is really in use, following this advice
for one process would remove the protection.

## New Library

Only an existing file has a real path. `createLibraryFile()` creates an empty library (`[]`) if there is
no file, and never replaces one. Taking the lock of a missing file fails.

- The content is written to `<library>.<uuid>.tmp`, synced and then hard-linked to the final name, so a
  full disk or a killed process never leaves an empty library. A killed process can leave the temporary file
- Without hard links (exFAT), the file is created directly. If that fails, it is deleted; only a process
  killed at that moment leaves an empty file. A rename instead could replace a library that another process
  has just created and filled
- A symbolic link to a missing file is refused. The disk with the real library may just be missing, so
  neither the link is replaced nor an empty library created there

## Tests

- `library-lock.e2e.test.ts` runs several processes, with Node and, if `REFERENCE_MANAGER_TEST_BUN` names a
  `bun` executable, as a compiled binary. CI does both on Linux, Windows and macOS, with the Bun version of
  `release-binary.yml`
- All tests and test scripts must set `REFERENCE_MANAGER_LOCK_DIR`; see `spec/guidelines/testing.md`
