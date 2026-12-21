# Task: Preserve Unknown Nested Fields

## Purpose

Keys the schema does not know are dropped from nested objects (authors, dates, attachments, check
results) when the library is loaded, so the next save removes them from `library.json` without a
warning, even when the save is about another reference (#128). Reading and writing must not lose them.

## References

- Spec: `spec/core/data-model.md` (Unknown Fields)
- Related: `src/core/csl-json/types.ts`, `src/cli/commands/edit.ts`,
  `src/features/operations/attachments/`, `src/features/import/`

## TDD Workflow

See `spec/guidelines/testing.md`.

## Steps

### Step 1: Load and save keep unknown fields at every level

- [x] Write test: `src/core/library.unknown-fields.test.ts`, `src/core/csl-json/types.test.ts`
- [x] Verify Red
- [x] Implement: nested schemas in `src/core/csl-json/types.ts` pass unknown keys through
- [x] Verify Green
- [x] Lint/Type check

### Step 2: Metadata fetched from remote services stays as before

Crossref and others attach `affiliation`, `sequence`, `ORCID` etc. to each author.

- [x] Write test in `src/features/import/`
- [x] Verify Red (fails once Step 1 is in)
- [x] Implement: `FetchedCslItemSchema`
- [x] Verify Green
- [x] Lint/Type check

### Step 3: Operations that rebuild a nested object

- [x] Write test: attachment add / detach, `edit` with an unchanged date
- [x] Verify Red
- [x] Implement
- [x] Verify Green
- [x] Lint/Type check

### Step 4: Entry points

- [x] Write test: HTTP routes, JSON import (used by CLI / HTTP / MCP `add`), `edit` validation
- [x] Confirm that known keys are still validated
- [x] Lint/Type check

## Manual Verification

**Script**: `test-fixtures/test-unknown-fields.sh`

Non-TTY tests (automated):
- [x] Updating one reference leaves unknown nested fields of the others as they were

TTY-required tests (run manually in a terminal):
- [x] `ref edit` that changes only the title keeps unknown keys of authors and dates

## Completion Checklist

- [ ] All tests pass (`npm run test`)
- [x] Lint passes (`npm run lint`)
- [x] Type check passes (`npm run typecheck`)
- [x] Build succeeds (`npm run build`)
- [x] Manual verification: `./test-fixtures/test-unknown-fields.sh`
- [x] CHANGELOG.md updated
- [ ] Close linked issue (include `Closes #128` in PR description)
- [ ] Move this file to `spec/tasks/completed/`
