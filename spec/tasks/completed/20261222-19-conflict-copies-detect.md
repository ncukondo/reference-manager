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

- [x] Write test: `src/features/conflict-copies/names.test.ts` (names of all clients in ADR-019, Japanese
      computer name, translated Dropbox label, NFC/NFD, case; negatives: `.tmp`, `library.jsonl`,
      `library.json.broken`, other stems, the library itself)
- [x] Create stub, Verify Red
- [x] Implement `isConflictCopyName()`
- [x] Verify Green, Lint/Type check

### Step 2: Verdicts and their cache

- [x] Write test: `src/features/conflict-copies/find.test.ts` (known-state by library hash and by backup
      hash; not-a-library: not JSON, no shared uuid, empty library not cached; has-changes; ignored until
      the content changes; one `readdir` and no cache read without candidates; no file read on a second
      run; directories and symbolic links skipped; cache that cannot be written)
- [x] Create stub, Verify Red
- [x] Implement `findConflictCopies()`, the cache (`conflict-copies.json` in the library's backup
      directory), `ignoreConflictCopy()`
- [x] Verify Green, Lint/Type check

### Step 3: Setting aside

- [x] Write test: `src/features/conflict-copies/set-aside.test.ts` (gzip in `conflict-copies/` of the
      backup directory, owner only, original deleted; a copy that changed meanwhile is kept; old set-aside
      files pruned after `max_age_days`)
- [x] Create stub, Verify Red
- [x] Implement `setAsideConflictCopy()`
- [x] Verify Green, Lint/Type check

### Step 4: Notice on every command

- [x] Write test: `src/cli/execution-context.test.ts` (warning per copy with changes on stderr; none for
      known-state, not-a-library, ignored; never fails the command)
- [x] Verify Red
- [x] Implement in `createExecutionContext()`
- [x] Verify Green, Lint/Type check

### Step 5: `ref conflicts`, `set-aside`, `ignore`

- [x] Write test: `src/cli/commands/conflicts.test.ts`, `src/cli/conflicts.e2e.test.ts` (two simulated PCs
      in temp folders; text and JSON output; exit codes; `--force`; names and paths)
- [x] Verify Red
- [x] Implement command, registration, shell completion
- [x] Verify Green, Lint/Type check

### Step 6: Speed

- [x] Test: thousands of references and several candidate files; the notice adds one `readdir` and, on
      later runs, no reading of copies. Measure the time of a command with and without copies
      (5,000 references, 4.5 MB, five candidates, `ref list --limit 1`, median of 7, Linux:
      736 ms without copies, 749 ms with them; the first run, which judges them, 799 ms. The call
      counts are tested in `find.test.ts`)

### Step 7: Documents

- [x] `spec/features/conflict-copies.md`, `spec/_index.md`, `spec/features/write-safety.md` (merge
      sections replaced, exit codes), `spec/architecture/cli.md`, `spec/patterns/error-handling.md`,
      ADR-018 section 7 pointer
- [x] README.md, README_ja.md, CHANGELOG.md

### Step 8: Review of #191

- [x] Write tests: a reference shared by id with different uuids (unit, and e2e with two computers and a
      library without uuids); cached verdict becomes known-state; unreadable copies (damaged, cut off,
      empty) named and listed; `--undo` during a search; stale temporary files of the cache and of
      set-aside; stored names never replaced; newest 10 and future-dated files kept; names in another
      case; a library that cannot be loaded (list with exit 4, set-aside and ignore refused)
- [x] Verify Red against the previous code
- [x] Implement in `find.ts`, `set-aside.ts` (fsync, read back), `notice.ts`, `conflicts.ts`
- [x] Verify Green, Lint/Type check
- [x] Spec, ADR-019, READMEs, CHANGELOG

### Step 9: Second review of #191

- [x] Write tests: another library sharing one reference is not a copy; a copy with far more or fewer
      references than the library is; `ignore --by-name` whatever the content; `ignore` keeps no verdict that
      must be found again; marks saved at the same time; advice without `set-aside --force` for another
      library and while the library cannot be loaded; the copies named when a name is ambiguous
- [x] Write tests for set-aside: a new file at the copy's name meanwhile is kept; a stored file that does not
      read back the same; no hard links (store and put back by rename); a deletion that reports an error;
      the clock test named for what it checks
- [x] Verify Red against the previous code
- [x] Implement: the rule for a version of the library, `--by-name`, the cache under the library's lock,
      set-aside under a name of its own
- [x] Verify Green, Lint/Type check
- [x] Spec, ADR-019 (rule, acceptance row), READMEs (`--by-name`, `max_age_days`), CHANGELOG

### Step 10: Third review of #191

- [x] Write tests: one shared reference makes a copy of a small library (2, 3, 4 references); a name marked
      by a client is a copy whatever it shares; a name mark lapses once the file is like the library, and is
      renewed by ignoring again; it holds for a file that was like the library when ignored; set-aside
      forgets the name; `--by-name` refused for client names; waiting for the lock is told (and not by the
      notice, which gives up soon while another command holds the lock)
- [x] Write tests for set-aside: no hard links leaves the held name; a copy that is gone is said in words
- [x] Verify Red against the previous code
- [x] Implement in `names.ts`, `find.ts`, `notice.ts`, `set-aside.ts`, `conflicts.ts`
- [x] Verify Green, Lint/Type check
- [x] Spec, ADR-019 (rule, misses, rejected options, acceptance row), READMEs (held name, rule, misses,
      `--by-name` for own files), CHANGELOG

### Step 11: Fourth review of #191

- [x] Write tests: `--by-name --undo` (also for a client name) and `--undo` alone take the marks back;
      `set-aside --force` without files; a name mark lapses at half of the library's references and holds
      below; it goes when the file is gone, not while it is unreadable; `conflict` only in the clients' forms;
      a held name keeps the client's mark; advice for client-named copies; names quoted for the shell; wide
      characters lined up
- [x] Verify Red against the previous code
- [x] Implement: undo first, `likeLibrary` by the library's count, name marks of absent files, client
      marks, `quoteFileName`, `displayWidth`
- [x] Verify Green, Lint/Type check
- [x] Spec, ADR-019 (client forms, like the library, the copy with most references deleted, cost), READMEs,
      CHANGELOG

### Step 12: Later items of the fifth review of #191

- [x] Write tests: client names that were missed (Dropbox 競合コピー, Case Conflict, Selective Sync Conflict,
      ownCloud `_conflict-`, Seafile `SFConflict`) and names still not marked; names for cmd.exe, PowerShell
      and POSIX shells; a failing `lstat` keeps the marks; a mark set for a file that appeared during a
      search stays; a held copy stored by its original name
- [x] Verify Red against the previous code
- [x] Implement in `names.ts`, `find.ts`, `set-aside.ts`, `conflicts.ts`; one JSDoc in `backup.ts`
- [x] Verify Green, Lint/Type check
- [x] Spec, ADR-019 (client forms, the deleted-most copy), READMEs

### Step 13: Later items of the sixth review of #191

- [x] Write tests: a name mark set during a search for a file that the search knew but did not see stays;
      user names with `conflict` or `競合` in parentheses or brackets are not marked, and Dropbox's other
      conflict labels and a numbered Google mark are
- [x] Verify Red against the previous code
- [x] Implement: keep an entry that differs from the cache the search read; the clients' words only
- [x] Verify Green, Lint/Type check
- [x] Spec, ADR-019 (client words, line wrapping)

### Step 14: Seventh review of #191

- [x] Write tests: the name mark of a file gone goes also when the file was ignored by content too (the
      content mark stays); Dropbox's Spanish label marks a name
- [x] Verify Red against the previous code
- [x] Implement: a saving search hands over only the entries of files that are there, so that the marks of
      files gone are taken once from the cache as it is now; `copia en conflicto`
- [x] Verify Green, Lint/Type check
- [x] Spec, ADR-019 (client words, line wrapping)

## Manual Verification

**Script**: `test-fixtures/test-conflict-copies.sh`

Non-TTY tests (automated):
- [x] A copy made on a simulated second PC is named on stderr by `ref list`; stdout unchanged
- [x] `ref conflicts` lists it; `-o json` too
- [x] `ref conflicts set-aside` refuses it without `--force`; with `--force` the file moves to the cache
- [x] `ref conflicts ignore` silences it until it changes
- [x] Another library beside it is ignored by name, also after it changes; after set-aside a new file of
      that name is named

## Completion Checklist

- [x] All tests pass (`npm run test`)
- [x] Lint passes (`npm run lint`)
- [x] Type check passes (`npm run typecheck`)
- [x] Build succeeds (`npm run build`)
- [x] Manual verification: `./test-fixtures/test-conflict-copies.sh`
- [x] CHANGELOG.md updated
- [x] PR refers to #136 (#191) (`Refs #136`; the issue stays open for steps 2 and 3)
