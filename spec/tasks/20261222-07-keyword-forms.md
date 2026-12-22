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
  `list`/`search`/`show` JSON, `add`/`update`/`remove --full`, interactive export). The `edit` buffer
  keeps a list, as it is an editing view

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

- [ ] Write test: `parser.test.ts`, `validator.test.ts`, `importer.test.ts`, `edit-validator.test.ts`
- [ ] Verify Red
- [ ] Implement
- [ ] Verify Green
- [ ] Lint/Type check

### Step 3: Same rules in `update` (JSON, `--set`, `+=`/`-=`) and `edit`

- [ ] Write test: `reference-collection.test.ts`, `update.test.ts`, `array-operations.test.ts`
- [ ] Verify Red
- [ ] Implement
- [ ] Verify Green
- [ ] Lint/Type check

### Step 4: Emit the CSL-JSON string in every JSON output

- [ ] Write test: `list.test.ts`, `search.test.ts`, `show.test.ts`, `json-output.test.ts`, `action-menu.test.ts`
- [ ] Verify Red
- [ ] Implement
- [ ] Verify Green
- [ ] Lint/Type check

### Step 5: Docs

- [ ] Specs, README (en/ja), CHANGELOG

## Manual Verification

**Script**: `test-fixtures/test-keyword-forms.sh`

Non-TTY tests (automated):
- [ ] Library with an array `keyword` keeps it after an unrelated update (stored as string)
- [ ] Library with a number `keyword` fails to load with an error naming the field
- [ ] `ref add` accepts the string and the array form, stores the same string
- [ ] `ref update` JSON and `--set` give the same result; `--set keyword=` removes the field
- [ ] `list -o json` and `export -o json` emit the same string

## Completion Checklist

- [ ] All tests pass (`npm run test`)
- [ ] Lint passes (`npm run lint`)
- [ ] Type check passes (`npm run typecheck`)
- [ ] Build succeeds (`npm run build`)
- [ ] Manual verification: `./test-fixtures/test-keyword-forms.sh`
- [ ] CHANGELOG.md updated
- [ ] Close linked issue (include `Closes #153` in PR description)
- [ ] Move this file to `spec/tasks/completed/`
