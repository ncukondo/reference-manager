# Task: Import Keywords from BibTeX, RIS and NBIB

## Purpose

Adding a BibTeX, RIS or NBIB record that has keywords always fails (`keywords.join is not a function`):
citation-js returns `keyword` as a string, while the in-memory `CslItem` holds an array. Convert keywords to an
array on import, using each format's own separators (#127).

## References

- Issue: #127
- Spec: `spec/features/add.md` (Keywords), `spec/features/metadata.md` (Keyword)
- Related: `src/features/import/parser.ts`, `src/features/import/keywords.ts`

## Design

citation-js joins keywords with a bare `,`, so a comma inside a keyword (`Diabetes Mellitus, Type 2`) can no longer
be told from a separator afterwards. Commas that belong to a keyword are replaced by a placeholder before
citation-js runs and restored when its result is split.

Out of scope: `src/features/operations/add.ts` (being changed in #123).

## Steps

### Step 1: Keyword helpers

- [x] Write test: `src/features/import/keywords.test.ts`
- [x] Create stub: `src/features/import/keywords.ts`
- [x] Verify Red
- [x] Implement
- [x] Verify Green

### Step 2: Use them in the parsers

- [x] Write tests: `src/features/import/parser.test.ts`, `src/features/operations/add.integration.test.ts`
- [x] Verify Red
- [x] Implement
- [x] Verify Green
- [x] Lint/Type check

## Manual Verification

**Script**: `test-fixtures/test-import-keywords.sh`

- [x] `ref add` of a `.bib`, `.ris` and `.nbib` file with keywords succeeds and stores the expected keywords

## Completion Checklist

- [x] All tests pass (`npm run test`)
- [x] Lint passes (`npm run lint`)
- [x] Type check passes (`npm run typecheck`)
- [x] Build succeeds (`npm run build`)
- [x] Manual verification: `./test-fixtures/test-import-keywords.sh`
- [x] CHANGELOG.md updated
- [ ] Close linked issue (include `Closes #127` in PR description)
- [ ] Move this file to `spec/tasks/completed/`
