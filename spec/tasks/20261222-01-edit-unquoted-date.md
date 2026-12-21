# Task: Unquoted dates in `ref edit` (#142)

## Purpose

In `ref edit` (YAML), an unquoted `issued: 2021-01-02` was loaded by js-yaml's default schema as a
`Date`. The edit checks passed it through, it was saved as `"2021-01-02T00:00:00.000Z"`, and the
library could not be read any more: every command failed. Unquoted `2021` became a number and was
rejected with a schema error.

Released as 0.37.1 from `v0.37.0` (not from `main`), so the change is kept to the YAML loading,
the edit checks and the check before a save.

## References

- Issue: #142
- Spec: `spec/features/write-safety.md`
- Related: `src/features/edit/yaml-deserializer.ts`, `src/core/library.ts`, `src/core/csl-json/parser.ts`

## TDD Workflow

For each step, follow the Red-Green-Refactor cycle (see `spec/guidelines/testing.md`).

## Steps

### Step 1: Load YAML without timestamps; take unquoted years as dates

- [x] Write test: `src/features/edit/yaml-deserializer.test.ts` (unquoted `2021-01-02`, `2021-01`, `2021`
      for `issued` and `accessed`; no `Date` anywhere, e.g. inside `custom`)
- [x] Verify Red
- [x] Implement: `yaml.load()` with `CORE_SCHEMA`; a number in a date field is read as its text
- [x] Verify Green
- [x] Lint/Type check

### Step 2: Never save content that cannot be read back

- [x] Write test: `src/core/library.test.ts` (a value that changes when written as JSON, such as a
      `Date` in `issued`, is refused and the file is left as it was)
- [x] Verify Red
- [x] Implement: check the JSON about to be written the way reading checks it
- [x] Verify Green
- [x] Lint/Type check

## Manual Verification

**Script**: `test-fixtures/test-edit-unquoted-date.sh`

Automated (`script` gives `ref edit` a terminal; the editor is a script):
- [x] Unquoted `2021-01-02`, `2021-01`, `2021` are saved as `date-parts`; `ref list` still works
- [x] JSON format editing is unchanged

## Completion Checklist

- [x] All tests pass (`npm run test`)
- [x] Lint passes (`npm run lint`)
- [x] Type check passes (`npm run typecheck`)
- [x] Build succeeds (`npm run build`)
- [x] Manual verification: `./test-fixtures/test-edit-unquoted-date.sh`
- [x] CHANGELOG.md updated
- [ ] Close linked issue (include `Closes #142` in PR description)
- [ ] Move this file to `spec/tasks/completed/`
