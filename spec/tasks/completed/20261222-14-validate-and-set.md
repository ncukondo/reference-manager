# Task: Check Values Before Saving; Several `--set` on One Field

## Purpose

Fix #157 and #176.

- #157: `edit`, `update` and `add` save an invalid `type`, an empty `id` and impossible dates
  (`2021-13-45`). `--set keyword=` / `--set custom.tags=` store empty entries. `edit` cannot remove a
  field (a deleted line is ignored), cannot drop the hidden part of a date, and cannot remove an unknown
  field that holds `null`. In `check --fix`, a fix whose value is rejected ends the session.
- #176: several `--set` on one field keep only the last one; `+=`/`-=` are not applied on top of each
  other.

## Decisions

- **Checked values** (`src/core/csl-json/value-checks.ts`): `type` is a CSL 1.0.2 type, `id` is not
  empty, `issued`/`accessed` hold real dates (integers; month 1–12; day within the month; a `raw` in
  the form `YYYY-MM[-DD]` likewise). Checked for values that `add` adds and that an update changes,
  not when the library file is read: a library with such values stays readable, and a field that is not
  changed is not checked again.
- **`edit`** runs the same checks for the fields the user changed before saving, so the user can
  re-edit. Removing a field: delete its line, or leave its value empty (`page:` / `null`). `id` and
  `type` cannot be removed. A date that holds more than the editor's `YYYY-MM-DD` form can show
  (season, range, `raw`, unknown keys, a year outside 1000–9999) is shown as its object, so each part
  can be changed or deleted.
- **`--set` with an empty value** removes the field, for every settable field (`id` and `type` are
  refused as before). Empty elements of a list are dropped. `+=`/`-=` with nothing to add or remove,
  and `+=`/`-=` on a field that is not a list, are errors.
- **Several `--set` on one field** are applied in the order given. After an `=`, the result is computed
  at once; `+=`/`-=` without `=` are applied in order to the value read under the lock (ADR-018).
- **`check --fix`**: a fix whose value is rejected is reported as not applied; the session goes on.
  Other errors (such as a lock that is not free) still end it.

## References

- Issues: #157, #176
- Spec: `spec/core/data-model.md`, `spec/features/edit.md`, `spec/architecture/cli.md`,
  `spec/features/metadata.md`, `spec/features/check.md`
- Related: `src/core/reference-collection.ts`, `src/features/edit/`, `src/cli/commands/update.ts`,
  `src/features/operations/array-operations.ts`, `src/features/check/fix-interaction.ts`

## Steps

### Step 1: Value checks in the core (add, update)

- [x] Write test: `src/core/csl-json/value-checks.test.ts`, `src/core/reference-collection.test.ts`
- [x] Implement: `src/core/csl-json/value-checks.ts`; use in `ReferenceCollection.add` / `update`
- [x] Verify Green, lint, typecheck

### Step 2: `--set`: empty values and several operations on one field (#176)

- [x] Write test: `src/cli/commands/update.test.ts`, `src/features/operations/update.test.ts`
- [x] Implement: `src/cli/commands/update.ts`, `src/features/operations/array-operations.ts`
- [x] Verify Green, lint, typecheck

### Step 3: `edit`: checks before saving, removing fields, dates as objects

- [x] Write test: `src/cli/commands/edit.validate-and-remove.test.ts`, edit feature tests
- [x] Implement: `src/features/edit/`
- [x] Verify Green, lint, typecheck

### Step 4: `check --fix` goes on after a rejected value

- [x] Write test: `src/features/check/fix-interaction.test.ts`
- [x] Implement: `src/features/check/fix-interaction.ts`
- [x] Verify Green, lint, typecheck

### Step 5: e2e, specs, README (en/ja), CHANGELOG

- [x] e2e test of several `--set` and rejected values through the CLI
- [x] Specs, README.md, README_ja.md, CHANGELOG.md

### Step 6: Review of PR #182

- [x] Season months 13–16 and 21–24 without a day are accepted; leap days of the years 0–99
- [x] `BREAKING:` labels in the CHANGELOG
- [x] No tag left removes `custom.tags`
- [x] `custom.tags+=`/`-=` split on commas (#153); values of `+=`/`-=` are trimmed
- [x] Change summary: removed `null`, dates with hidden parts, `{"date-parts":[[]]}`
- [x] `edit` aborted after a validation error exits with 2
- [x] An item without id is named by its title in `add` errors
- [x] Tests: conflict on a deleted line, e2e of a removal in `edit`

## Manual Verification

**Script**: `test-fixtures/test-validate-and-set.sh` (isolated with `test-fixtures/lib/isolation.sh`)

- [x] `--set "custom.tags-=a" --set "custom.tags+=z"` on `[a, b]` gives `[b, z]`
- [x] `--set type=nonsense`, `--set issued.raw=2021-13-45`, `--set id=` are refused; nothing changes
- [x] `--set custom.tags=` and `--set keyword=` remove the field

## Completion Checklist

- [ ] All tests pass (`npm run test`)
- [ ] Lint passes (`npm run lint`)
- [ ] Type check passes (`npm run typecheck`)
- [ ] Build succeeds (`npm run build`)
- [ ] Manual verification script
- [ ] CHANGELOG.md updated
- [ ] Close linked issues (`Closes #157`, `Closes #176` in the PR description)
- [ ] Move this file to `spec/tasks/completed/` (on main after merge)
