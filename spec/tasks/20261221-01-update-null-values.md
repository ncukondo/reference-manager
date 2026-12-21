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

- [ ] Write test: `src/server/routes/references.test.ts` (400, library still usable),
      `src/cli/commands/update.test.ts` (exit code, message printed once),
      `src/cli/update.e2e.test.ts` (issue reproduction)
- [ ] Implement
- [ ] Verify Green, lint, typecheck

### Step 4: Server start failures

- [ ] Write test: `src/cli/server-daemon.test.ts`, `server-detection.test.ts`,
      `commands/server.test.ts`
- [ ] Implement: `src/cli/server-daemon.ts`, used by auto-start and `server start --daemon`
- [ ] Verify Green, lint, typecheck

### Step 5: Docs

- [ ] Specs, README (en/ja), CHANGELOG

## Manual Verification

**Script**: `test-fixtures/test-update-null-values.sh` (temporary config and library only)

- [ ] `null` removes the key and the library stays readable
- [ ] A value the schema rejects is refused and the file is unchanged
- [ ] A library that already contains `null` reports id, field and fix

## Completion Checklist

- [ ] All tests pass (`npm run test`)
- [ ] Lint passes (`npm run lint`)
- [ ] Type check passes (`npm run typecheck`)
- [ ] Build succeeds (`npm run build`)
- [ ] Manual verification: `./test-fixtures/test-update-null-values.sh`
- [ ] CHANGELOG.md updated
- [ ] Close linked issue (include `Closes #121` in PR description)
- [ ] Move this file to `spec/tasks/completed/`
