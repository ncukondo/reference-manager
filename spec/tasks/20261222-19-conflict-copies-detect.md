# Task: Find conflict copies and tell the user (#136, ADR-019 step 1)

## Purpose

When two PCs write the library before the sync client has passed the first change on, the client keeps one
version and renames the other into a conflict copy beside it (`library-DESKTOP-1AB2C3D.json`,
`library (Taro's conflicted copy 2026-12-22).json`, ...). `ref` never looked at such files, so the changes in
them stayed out of the library unnoticed.

Step 1 of ADR-019: find such copies, tell the user on every command that loads the library, and let them list,
set aside and ignore copies with `ref conflicts`. Merging (ADR-019 steps 2 and 3) comes in later PRs.

## References

- ADR: `spec/decisions/ADR-019-conflict-copies.md` (sections 1, 2, 4, 6)
- Spec: `spec/features/conflict-copies.md` (new), `spec/features/write-safety.md`, `spec/architecture/cli.md`
- Related: `src/utils/backup.ts`, `src/cli/execution-context.ts`, `src/core/library.ts`

## Steps

### Step 1: Name rule

- [ ] Write test: `src/features/conflict-copies/names.test.ts` (names of all clients in ADR-019, Japanese
      computer name, translated Dropbox label, NFC/NFD, case; negatives: `.tmp`, `library.jsonl`,
      `library.json.broken`, other stems, the library itself)
- [ ] Create stub, Verify Red
- [ ] Implement `isConflictCopyName()`
- [ ] Verify Green, Lint/Type check

### Step 2: Verdicts and their cache

- [ ] Write test: `src/features/conflict-copies/find.test.ts` (known-state by library hash and by backup
      hash; not-a-library: not JSON, no shared uuid, empty library not cached; has-changes; ignored until
      the content changes; one `readdir` and no cache read without candidates; no file read on a second
      run; directories and symbolic links skipped; cache that cannot be written)
- [ ] Create stub, Verify Red
- [ ] Implement `findConflictCopies()`, the cache (`conflict-copies.json` in the library's backup
      directory), `ignoreConflictCopy()`
- [ ] Verify Green, Lint/Type check

### Step 3: Setting aside

- [ ] Write test: `src/features/conflict-copies/set-aside.test.ts` (gzip in `conflict-copies/` of the
      backup directory, owner only, original deleted; a copy that changed meanwhile is kept; old set-aside
      files pruned after `max_age_days`)
- [ ] Create stub, Verify Red
- [ ] Implement `setAsideConflictCopy()`
- [ ] Verify Green, Lint/Type check

### Step 4: Notice on every command

- [ ] Write test: `src/cli/execution-context.test.ts` (warning per copy with changes on stderr; none for
      known-state, not-a-library, ignored; never fails the command)
- [ ] Verify Red
- [ ] Implement in `createExecutionContext()`
- [ ] Verify Green, Lint/Type check

### Step 5: `ref conflicts`, `set-aside`, `ignore`

- [ ] Write test: `src/cli/commands/conflicts.test.ts`, `src/cli/conflicts.e2e.test.ts` (two simulated PCs
      in temp folders; text and JSON output; exit codes; `--force`; names and paths)
- [ ] Verify Red
- [ ] Implement command, registration, shell completion
- [ ] Verify Green, Lint/Type check

### Step 6: Speed

- [ ] Test: thousands of references and several candidate files; the notice adds one `readdir` and, on
      later runs, no reading of copies. Measure the time of a command with and without copies

### Step 7: Documents

- [ ] `spec/features/conflict-copies.md`, `spec/_index.md`, `spec/features/write-safety.md` (merge
      sections replaced, exit codes), `spec/architecture/cli.md`, `spec/patterns/error-handling.md`,
      ADR-018 section 7 pointer
- [ ] README.md, README_ja.md, CHANGELOG.md

## Manual Verification

**Script**: `test-fixtures/test-conflict-copies.sh`

Non-TTY tests (automated):
- [ ] A copy made on a simulated second PC is named on stderr by `ref list`; stdout unchanged
- [ ] `ref conflicts` lists it; `-o json` too
- [ ] `ref conflicts set-aside` refuses it without `--force`; with `--force` the file moves to the cache
- [ ] `ref conflicts ignore` silences it until it changes

## Completion Checklist

- [ ] All tests pass (`npm run test`)
- [ ] Lint passes (`npm run lint`)
- [ ] Type check passes (`npm run typecheck`)
- [ ] Build succeeds (`npm run build`)
- [ ] Manual verification: `./test-fixtures/test-conflict-copies.sh`
- [ ] CHANGELOG.md updated
- [ ] PR refers to #136 (`Refs #136`; the issue stays open for steps 2 and 3)
