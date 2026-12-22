# Task: `locked-writes.e2e.test.ts` does not depend on a fast Windows runner

## Purpose

"tries again, and saves when the file is closed" failed once in CI on Windows (exit code 4). `ref` retries the rename
for 2 seconds (`RENAME_TIMEOUT_MS`). The test waits 500 ms of them, and on a slow runner the polling of the
test and of PowerShell use up the rest.

## Decisions

- Shorten the fixed wait, and allow a retry for this test only
- The test must still show that `ref` was refused at least once before the file was released
- The 2 seconds of the product do not change, and no switch for tests is added to the product

## References

- Code: `src/cli/locked-writes.e2e.test.ts`, `src/core/replace-library-file.ts`

## Steps

- [x] Change the test; the next test ("fails after 2 seconds") stays as strict as before
- [x] CI passes on Windows; run the Windows job more than once if it can be done without extra commits

## Completion Checklist

- [x] Lint, typecheck pass; CI passes on all systems
- [x] No CHANGELOG entry (tests only)
- [x] PR created
