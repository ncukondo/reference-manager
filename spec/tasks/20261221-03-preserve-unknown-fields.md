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

- [ ] Write test: `src/core/library.unknown-fields.test.ts`, `src/core/csl-json/types.test.ts`
- [ ] Verify Red
- [ ] Implement: nested schemas in `src/core/csl-json/types.ts` pass unknown keys through
- [ ] Verify Green
- [ ] Lint/Type check

### Step 2: Metadata fetched from remote services stays as before

Crossref and others attach `affiliation`, `sequence`, `ORCID` etc. to each author.

- [ ] Write test in `src/features/import/`
- [ ] Verify Red (fails once Step 1 is in)
- [ ] Implement: `FetchedCslItemSchema`
- [ ] Verify Green
- [ ] Lint/Type check

### Step 3: Operations that rebuild a nested object

- [ ] Write test: attachment add / detach, `edit` with an unchanged date
- [ ] Verify Red
- [ ] Implement
- [ ] Verify Green
- [ ] Lint/Type check

### Step 4: Entry points

- [ ] Write test: HTTP routes, JSON import (used by CLI / HTTP / MCP `add`), `edit` validation
- [ ] Confirm that known keys are still validated
- [ ] Lint/Type check

## Manual Verification

**Script**: `test-fixtures/test-unknown-fields.sh`

Non-TTY tests (automated):
- [ ] Updating one reference leaves unknown nested fields of the others as they were

TTY-required tests (run manually in a terminal):
- [ ] `ref edit` that changes only the title keeps unknown keys of authors and dates

## Completion Checklist

- [ ] All tests pass (`npm run test`)
- [ ] Lint passes (`npm run lint`)
- [ ] Type check passes (`npm run typecheck`)
- [ ] Build succeeds (`npm run build`)
- [ ] Manual verification: `./test-fixtures/test-unknown-fields.sh`
- [ ] CHANGELOG.md updated
- [ ] Close linked issue (include `Closes #128` in PR description)
- [ ] Move this file to `spec/tasks/completed/`
