# Task: Working Command Examples in the Agent Skills and READMEs

## Purpose

The Agent Skills that `ref install skills` distributes, the READMEs (English, Japanese) and
`llms-install.md` contain commands that fail with the current CLI (#171, #170): `ref add … --json`,
`--set "tags=…"`, `ref cite --key`, `ref check --metadata`, `ref list --format json`,
`ref list --sort date-desc`, `fulltext get --md`, unknown config keys, and a Pandoc example that passes
the wrapped output of `ref list` to `--bibliography`. AI agents copy these examples as they are, so the
first command fails.

Fix every example, and test the examples, so that a change of the CLI that leaves one behind fails CI.

## References

- Issues: #171 (Skills), #170 (README Pandoc example)
- Documents: `src/cli/commands/install/skill-templates/**/*.md`, `README.md`, `README_ja.md`,
  `llms-install.md`
- Spec: `spec/guidelines/testing.md`, `spec/features/json-output.md`, `spec/architecture/cli.md`

## Which examples are tested

Written in `test-fixtures/doc-examples.ts`, which both tests use:

- Documents: the Skills templates, `README.md`, `README_ja.md`, `llms-install.md`
- **Block examples**: lines of fenced code blocks marked `bash`, `sh` or `shell`; a trailing `# comment`
  is dropped and `\` continues a line. Every pipeline segment whose command is `ref` (or `xargs … ref`)
  is an example
- **Inline examples**: inline code spans outside fenced blocks that start with `ref ` (or are `ref`)
- Placeholders (`<id>`, `<key>`, …) are replaced by sample values from a fixed table; an unknown
  placeholder fails the test. An example whose command name is a placeholder (`ref <command> --help`)
  is skipped

Checks:

1. **Parse** (unit, `src/doc-examples.test.ts`): every example is parsed by the real Commander program
   with the actions replaced: an unknown command, an unknown option, a missing or invalid option value
   or an excess argument fails
2. **Run** (e2e, `src/doc-examples.e2e.test.ts`): see `spec/guidelines/testing.md` (Documentation
   Examples) for which block examples run and what is checked besides the exit code

## Steps

### Step 1: Extract the examples

- [x] Write test: `src/doc-examples.test.ts` (extraction, tokenizing, placeholders, classification)
- [x] Create stub: `test-fixtures/doc-examples.ts`
- [x] Verify Red
- [x] Implement
- [x] Verify Green
- [x] Lint/Type check

### Step 2: Parse every example

- [x] Write test: parse check of every document in `src/doc-examples.test.ts`
- [x] Verify Red (the current documents fail)
- [x] Fix the Skills, READMEs and `llms-install.md`
- [x] Verify Green
- [x] Lint/Type check

### Step 3: Run the block examples

- [x] Write test: `src/doc-examples.e2e.test.ts`
- [x] Verify Red (e.g. `--set "tags=…"`, `--sort date-desc`, the Pandoc example)
- [x] Fix the documents
- [x] Verify Green
- [x] Lint/Type check

### Step 4: Check the documents against the changes after 0.38.0

- [x] `keyword` as a `;`-separated string, JSON output with `keyword` as a string
- [x] Contact address: `email` / `REFERENCE_MANAGER_EMAIL`
- [x] Spec (`spec/guidelines/testing.md`): the rules of the documentation examples
- [x] Spec (`spec/features/check.md`): there is no `--metadata`, only `--no-metadata`

### Step 5: Review of PR #175

- [x] No network at the socket level: `test-fixtures/no-network.mjs` in `NODE_OPTIONS` (also child
      processes), checked in `src/doc-examples.test.ts`; spec says what it does not cover (browsers)
- [x] `llms-install.md`: `config set` with `~/` paths (a relative path is saved as it is)
- [x] Extraction: `VAR=value ref`, `sudo ref`, `do ref`, `$(ref …)`, `(cd x && ref …)`, `\|` in tables
- [x] `--fix` runs unless it needs a terminal (`duplicates`, `check`)
- [x] `update` examples must change the reference (lists prepared before `+=`/`-=`), no "No changes"
- [x] Reading commands must find something; fixture with `jones2024` and 40 filler references

### Step 6: Second review of PR #175

- [x] `cd` of an example stays in the directory of the test, or the example fails
- [x] Assignments of the isolated variables (`HOME`, `XDG_*`, `REFERENCE_MANAGER_*`, ...) fail
- [x] A `cd` in a subshell ends with `)`; the unit test that expected otherwise is fixed

## Completion Checklist

- [x] All tests pass (`npm run test`)
- [x] E2E tests pass (`npm run test:e2e -- doc-examples`)
- [x] Lint passes (`npm run lint`)
- [x] Type check passes (`npm run typecheck`)
- [x] Build succeeds (`npm run build`)
- [x] CHANGELOG.md updated
- [x] Close linked issues (`Closes #170`, `Closes #171` in the PR description)
- [ ] Move this file to `spec/tasks/completed/`
