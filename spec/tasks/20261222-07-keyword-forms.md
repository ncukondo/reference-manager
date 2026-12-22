# Task: One form of `keyword` on every path (#153)

## Purpose

`keyword` is handled differently by each command. An array `keyword` in `library.json` is dropped on
read and lost on the next write; `ref add <file.json>` refuses the CSL-JSON string form that `ref update`
accepts; `--set keyword=` splits on commas; JSON outputs other than `export` emit an array, which is not
CSL-JSON. Decide which forms are accepted, stored and emitted, apply them on every path, and never drop
a value that is not accepted: report it.

## Decision

- **Stored** (library file): the CSL-JSON string, keywords joined with `"; "` (unchanged)
- **Accepted** (library file, `add` JSON/stdin, records fetched by DOI/PMID/ISBN, `update` JSON, `edit`):
  - a string: keywords separated by `;`; a comma is part of a keyword
  - an array of strings: each element is a keyword; a `;` inside an element separates as well
  - surrounding spaces are trimmed, empty keywords are dropped, no keyword left means no field
  - anything else (number, object, `null` outside `update`, an array with a non-string) is an error
    naming the field; `null` in `update` removes the field
- `update --set keyword=...` takes the string form (`;`-separated); `keyword=` removes the field;
  `keyword+=`/`keyword-=` take one or more `;`-separated keywords
- **In memory**: array of keywords (unchanged)
- **Emitted**: the CSL-JSON string wherever a CSL-JSON item is written (library file, `export`,
  `list`/`search`/`show` JSON, `add`/`update`/`remove`/`deprecate`/`check --full`, interactive export)
  and in what is given to the CSL processor (`cite`). The `edit` buffer keeps a list, as it is an
  editing view

## References

- Spec: `spec/features/metadata.md`, `spec/core/data-model.md`, `spec/features/edit.md`,
  `spec/features/json-output.md`, `spec/architecture/cli.md`
- Related: `src/core/csl-json/`, `src/core/reference-collection.ts`, `src/cli/commands/update.ts`,
  `src/features/operations/array-operations.ts`

## Steps

### Step 1: Shared keyword conversion

- [x] Write test: `src/core/csl-json/keyword.test.ts`
- [x] Create stub: `src/core/csl-json/keyword.ts`
- [x] Verify Red
- [x] Implement
- [x] Verify Green
- [x] Lint/Type check

### Step 2: Accept both forms when reading and adding; reject other forms

Library file, `add` JSON, fetched records, `edit` validation (`CslItemSchema`).

- [x] Write test: `parser.test.ts`, `validator.test.ts`, `importer.test.ts`, `edit-validator.test.ts`
- [x] Verify Red
- [x] Implement
- [x] Verify Green
- [x] Lint/Type check

### Step 3: Same rules in `update` (JSON, `--set`, `+=`/`-=`) and `edit`

- [x] Write test: `reference-collection.test.ts`, `update.test.ts`, `edit.keyword.test.ts`
- [x] Verify Red
- [x] Implement
- [x] Verify Green
- [x] Lint/Type check

### Step 4: Emit the CSL-JSON string in every JSON output

- [x] Write test: `src/cli/keyword-output.test.ts`, `show-normalizer.test.ts`
- [x] Verify Red
- [x] Implement
- [x] Verify Green
- [x] Lint/Type check

### Step 5: Docs

- [x] Specs, README (en/ja), CHANGELOG

### Step 6: Review of PR #165

- [x] `deprecate -o json --full`: test in `keyword-output.test.ts`, then `toSerializableCslItem`
- [x] Every other place that writes or hands on a CSL item checked again; `cite` gave the array to
  citeproc, which printed only the first keyword: test in `citation-csl.test.ts`, then fixed
- [x] Fix hints (`→ ...`) for keyword errors again: test in `validator.test.ts`, then implemented
- [x] Spec and CHANGELOG

## Manual Verification

**Script**: `test-fixtures/test-keyword-forms.sh`

Non-TTY tests (automated):
- [x] Library with an array `keyword` keeps it after an unrelated update (stored as string)
- [x] Library with a number `keyword` fails to load with an error naming the field
- [x] `ref add` accepts the string and the array form, stores the same string
- [x] `ref update` JSON and `--set` give the same result; `--set keyword=` removes the field
- [x] `list -o json` and `export -o json` emit the same string

## Completion Checklist

- [x] All tests pass (`npm run test`)
- [x] Lint passes (`npm run lint`)
- [x] Type check passes (`npm run typecheck`)
- [x] Build succeeds (`npm run build`)
- [x] Manual verification: `./test-fixtures/test-keyword-forms.sh`
- [x] CHANGELOG.md updated
- [x] Close linked issue (include `Closes #153` in PR description)
- [ ] Move this file to `spec/tasks/completed/`
