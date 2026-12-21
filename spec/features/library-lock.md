# Library Lock

One lock per library, so that simultaneous `ref` processes do not remove each other's changes. Reasons,
limits and alternatives: `spec/decisions/ADR-018-lock-and-reload-on-every-write.md`.

**Status**: the lock exists, but no command uses it yet (ADR-018, step 3a).

See: `src/core/library-lock/`

## How It Works

- An open `BEGIN IMMEDIATE` transaction on an empty SQLite file, through `node:sqlite`, or `bun:sqlite` in
  the single binary. The operating system releases it when the process ends for any reason
- Not reentrant: a second request in the same process waits like any other
- A lock file must never be opened in another way or deleted. On Linux and macOS, closing any handle of a
  file drops the locks that the process has on it

## Place

| | Rule |
|---|---|
| Directory | `REFERENCE_MANAGER_LOCK_DIR` if set and not empty, which must be an absolute path. Otherwise `<account home>/.reference-manager/locks/` |
| Lock file | `library-<00-ff>.sqlite`: the first byte of the SHA-256 of the library's real path in NFC and lower case. **Never change this**: versions with different names would not protect the library from each other |
| Holder | `library-<00-ff>.holder.json`: PID and start time of the process that took the lock last. For messages only |

`REFERENCE_MANAGER_LOCK_DIR` set in only one of two processes silently removes the protection.

### Account Home

It must not depend on `HOME`, `USER` etc., or two processes could use different locks.

| | Source |
|---|---|
| Node | `os.userInfo()` |
| Binary, Linux and macOS | `/bin/sh`: `id -un`, then `~<name>`. Bun's `os.userInfo()` believes the environment |
| Binary, Windows | `GetUserProfileDirectoryW`, which Node uses too, through `bun:ffi` |

`HOME` is used only for a user id without an account (not on Windows). In every other case without a usable
answer, taking the lock fails.

## Waiting

- Retry every 10-30 ms
- After 2 s, say once on stderr which process is being waited for
- After 30 s with the same holder, fail with `LibraryLockTimeoutError`. The time starts again when the
  holder changes

## Without a Usable Lock

`LibraryLockUnavailableError` names the reason, the directory and `REFERENCE_MANAGER_LOCK_DIR`: no
`node:sqlite`, a directory or file that cannot be written, or an unknown account home. Reading does not
touch the lock and keeps working.

Some file systems without file locks report "busy" instead. That ends in the time-out, whose message then
mentions this possibility, as no holder is recorded.

## New Library

Only an existing file has a real path. `createLibraryFile()` creates an empty library (`[]`) if there is
no file, and never replaces one. Taking the lock of a missing file fails.

## Tests

- `library-lock.e2e.test.ts` runs several processes, with Node and, if `REFERENCE_MANAGER_TEST_BUN` names a
  `bun` executable, as a compiled binary. CI does both on Linux, Windows and macOS, with the Bun version of
  `release-binary.yml`
- All tests and test scripts must set `REFERENCE_MANAGER_LOCK_DIR`; see `spec/guidelines/testing.md`
