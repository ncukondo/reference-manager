# Task: Library Lock and Minimum Node Version (ADR-018, step 1)

## Purpose

Simultaneous `ref` processes remove each other's changes (#135). ADR-018 solves this with one short
lock per library around every write. This step adds the lock and tests it on every platform. **No
command uses it yet**; step 3a does.

## References

- ADR: `spec/decisions/ADR-018-lock-and-reload-on-every-write.md` (section 2; section 8, step 1)
- Spec: `spec/features/library-lock.md`
- Related: `src/core/library-lock/`, `test-fixtures/library-lock-worker.ts`

## Steps

### Step 1: Isolate the tests

- [x] Write test: every test script and `vitest.isolation.ts` set `REFERENCE_MANAGER_LOCK_DIR`
- [x] Set it in `vitest.isolation.ts` and `test-fixtures/*.sh`

### Step 2: Account home, lock directory and lock file name

- [x] Write test: `account-home.test.ts`, `lock-place.test.ts`; verify Red
- [x] Implement (Node; `/bin/sh` and, on Windows, the system call in the single binary)
- [x] Verify Green, lint, typecheck

### Step 3: Taking and releasing the lock

- [x] Write test: `library-lock.test.ts` (waiting, notice, time-out, unusable lock); verify Red
- [x] Implement
- [x] Verify Green, lint, typecheck

### Step 4: Several processes

- [x] Write test: `library-lock.e2e.test.ts` with Node and the compiled Bun binary
  - 8 processes × 50 rounds: exactly one holder; also Node with Bun
  - Free after SIGKILL; held after forced garbage collection
  - Same directory in Node and the binary with changed and unset `HOME`, `USER` etc.
- [x] Check that the tests fail without the protection they cover

### Step 5: Node versions, build and CI

- [x] `engines`, externals in `vite.config.ts`
- [x] CI: Node 22.13.0, and the Bun version that builds the releases

### Step 6: Documentation

- [x] Specs, README (en/ja), CHANGELOG

### Step 7: Review of PR #139

- [x] A lock file that can only be read is refused instead of giving a lock without protection
- [x] The time limit counts from the last acquisition, also by the same process; repeated message
- [x] `createLibraryFile()` never leaves an empty file, and refuses a link to a missing file
- [x] Waiting can be interrupted; only `withLibraryLock()` is exported
- [x] Messages: last known holder, own process, failed shell command; time limit for the shell
- [x] A lock file deleted during the wait is noticed; the remaining case is in the spec

### Step 8: Second review of PR #139

- [x] "In use" at any step of taking the lock means to wait, and never leads to the advice to change the
  directory (seen on Windows with Node: about 1 in 60 openings while 15 processes tried)
- [x] `createLibraryFile()` succeeds even if its temporary file cannot be deleted
- [x] ADR-018, step 3a: SIGINT and SIGTERM both abort the signal

## Completion Checklist

- [x] Unit tests pass (the full suite runs in CI)
- [x] Lint passes (`npm run lint`)
- [x] Type check passes (`npm run typecheck`)
- [x] Build succeeds (`npm run build`)
- [x] CHANGELOG.md updated
- [ ] PR refers to the issue with `Refs #135` (it stays open until step 3a)
- [ ] Move this file to `spec/tasks/completed/` (on main after merge)
