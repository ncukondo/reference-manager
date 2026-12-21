# Task: Null Values Must Not Make the Library Unreadable (#121)

## Purpose

`ref update <id> file.json` with `{"page": null}` prints `(removed)` but writes `null` to
`library.json`. The read-time schema rejects `null`, so every later command fails: one bad value
makes the whole library unusable. Nothing validates on write, and the read error names only an array
index. With `server.auto_start = true` even that is hidden behind a portfile timeout.

## References

- Issue: #121
- Spec: `spec/core/data-model.md`, `spec/features/write-safety.md`, `spec/guidelines/validation.md`,
  `spec/architecture/http-server.md`
- Related: `src/core/library.ts`, `src/core/csl-json/{validator,parser}.ts`,
  `src/server/routes/references.ts`, `src/cli/commands/{update,server}.ts`,
  `src/cli/server-detection.ts`

## Decisions

1. **`null` in an update removes the field**, at the top level and directly under `custom`. This is
   done in `Library.update`, so CLI, HTTP and `check --fix` behave alike.
   - `id`, `type` and `custom` itself cannot be removed: error. Dropping `custom` would lose the
     uuid, attachments and superseded pointers.
   - `null` deeper inside a value (`author[0].given`) is not a removal; it is validated like any
     other value, so it is rejected where the schema forbids it.
   - A `null` already stored in an unknown (passthrough) field stays as is when an update repeats
     it. `edit` and `check` send whole items back, and must not drop another tool's data.
2. **Validate before mutating memory, and again in `save()`.** `add` / `update` reject an invalid
   item before it enters the in-memory library; otherwise one bad request to a running server would
   make every later save fail. `save()` is the last gate for any other path.
3. **Reading stays strict, with an actionable error**: item `id`, position, field, and how to fix
   it. Nothing is skipped or repaired silently, since the next save would make that permanent.
4. **A failed server start reports its cause.** The daemon's stderr goes to a log next to the
   portfile. The parent stops waiting as soon as the child exits and shows what it wrote.

## Non-Goals

- Backup before write (#122)
- A repair command

## TDD Workflow

For each step, follow the Red-Green-Refactor cycle (see `spec/guidelines/testing.md`).

## Steps

### Step 1: Validation errors that name the item

- [x] Write test: `src/core/csl-json/validator.test.ts`, `parser.test.ts`
- [x] Implement: `CslValidationError`, `validateCslJson`; use it in `parseCslJson`
- [x] Verify Green, lint, typecheck

### Step 2: `Library` — null removal and validation before write

- [x] Write test: `src/core/library.test.ts`
- [x] Implement: `update`, `add`, `save`
- [x] Verify Green, lint, typecheck

### Step 3: Entry points

- [x] Write test: `src/server/routes/references.test.ts` (400, library still usable),
      `src/cli/server-client.test.ts`,
      `src/cli/update.e2e.test.ts` (issue reproduction, exit code, message printed once)
- [x] Implement
- [x] Verify Green, lint, typecheck

### Step 4: Server start failures

- [x] Write test: `src/cli/server-daemon.test.ts`, `server-detection.test.ts`,
      `commands/server.test.ts`
- [x] Implement: `src/cli/server-daemon.ts`, used by auto-start and `server start --daemon`
- [x] Verify Green, lint, typecheck

### Step 5: Docs

- [x] Specs, README (en/ja), CHANGELOG

### Step 6: Review follow-up (PR #123)

- [x] 1: report a failed `listen` at once and exit; kill the child on timeout
- [x] 2: an invalid item in a batch import fails alone
- [x] 3: accept `keyword` as a string
- [x] 4: refuse `null` for managed fields
- [x] 6: say in the spec how `edit` treats `null`
- [x] 7: do not report a server started by another process as ours
- [x] 8: readable 400 errors from `ServerClient.add`
- [x] 9: test `null` through `check --fix`
- [x] `undefined` removes fields through a running server
- [x] Isolate the manual script from the user's cache

### Step 7: Second review follow-up (PR #123)

- [x] A: `ref add` text output names the entry, field, problem and fix, also for JSON files
- [x] B: say in the spec that `edit` cannot remove a field
- [x] C: do not merge the `remove` list into an invalid `custom`
- [x] D: refuse to remove required and protected fields with `undefined` as well
- [x] H: isolate `server-start.e2e.test.ts` from the developer's config

## Manual Verification

**Script**: `test-fixtures/test-update-null-values.sh` (temporary config and library only)

- [x] `null` removes the key and the library stays readable
- [x] A value the schema rejects is refused and the file is unchanged
- [x] A library that already contains `null` reports id, field and fix

## Completion Checklist

- [x] All tests pass (`npm run test`)
- [x] Lint passes (`npm run lint`)
- [x] Type check passes (`npm run typecheck`)
- [x] Build succeeds (`npm run build`)
- [x] Manual verification: `./test-fixtures/test-update-null-values.sh`
- [x] CHANGELOG.md updated
- [x] Close linked issue (include `Closes #121` in PR description)
- [ ] Move this file to `spec/tasks/completed/`
