# Task: Serialize Library Saves

## Purpose

Simultaneous updates through the HTTP server all answer 200, but some of them may be missing from
`library.json` until the next save (#125). A change that was reported as successful must be in the
file at that point.

Cause (confirmed): `writeFileAtomic()` awaits `mkdir` before `write-file-atomic` queues the write,
so overlapping saves can write in a different order and an older state ends up in the file. With
8 parallel `PUT`s against a real server, changes were missing in 53 of 80 rounds; making only that
`mkdir` synchronous brought it to 0 of 80.

Two related gaps share the fix:

- `reload()` running between the rename and the hash update takes our own write for an external one
  and drops changes whose save is still to come.
- `save()` clears the dirty flag even if something changed during the write, so the flush on
  server shutdown can be skipped.

## References

- Spec: `spec/features/write-safety.md`, `spec/features/file-monitoring.md`
- Related: `src/core/library.ts`, `src/utils/file.ts`
- Overlaps: #123 (validation before save), #124 (backup before write). Final order inside the
  queue: validate → back up → write

## Steps

### Step 1: Reproduce

- [x] Write test: `src/core/library.concurrent-save.test.ts` (controls how long `mkdir` takes)
- [x] Verify Red: write order, HTTP responses, dirty flag, `reload()` during a save

### Step 2: Serialize `save()` and `reload()` per `Library`

- [ ] Implement in `src/core/library.ts`
- [ ] Verify Green
- [ ] A failed save rejects for its caller only and does not block later ones
- [ ] Update specs and CHANGELOG
- [ ] Lint/Type check

## Manual Verification

- [ ] Repeat the 80 rounds against the built server with a temporary config and library

## Completion Checklist

- [ ] All tests pass (`npm run test`)
- [ ] Lint passes (`npm run lint`)
- [ ] Type check passes (`npm run typecheck`)
- [ ] Build succeeds (`npm run build`)
- [ ] Manual verification
- [ ] CHANGELOG.md updated
- [ ] Close linked issue (include `Closes #125` in PR description)
- [ ] Move this file to `spec/tasks/completed/` (on main after merge)
