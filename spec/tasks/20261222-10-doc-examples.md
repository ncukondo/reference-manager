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
2. **Run** (e2e, `src/doc-examples.e2e.test.ts`): every block example is run on a fresh copy of a
   fixture library and must exit with 0, unless it
   - needs a terminal (`ref` alone, `search -t`, `edit`, `completion`, `config edit`, `--fix`, an
     omitted ID that selects interactively),
   - queries a remote service (`check`, `upgrade`, `fulltext fetch|discover`, `add` of an identifier,
     `--fetch-fulltext`), or
   - needs an external program (`fulltext convert`).
   Input from `echo …` or `cat <file>` and from another `ref` in the pipeline is given on stdin. Output
   redirected to a `.json` file must be a CSL-JSON array, to a `.bib` file BibTeX; output piped to `jq`
   must be JSON

## Steps

### Step 1: Extract the examples

- [ ] Write test: `src/doc-examples.test.ts` (extraction, tokenizing, placeholders, classification)
- [ ] Create stub: `test-fixtures/doc-examples.ts`
- [ ] Verify Red
- [ ] Implement
- [ ] Verify Green
- [ ] Lint/Type check

### Step 2: Parse every example

- [ ] Write test: parse check of every document in `src/doc-examples.test.ts`
- [ ] Verify Red (the current documents fail)
- [ ] Fix the Skills, READMEs and `llms-install.md`
- [ ] Verify Green
- [ ] Lint/Type check

### Step 3: Run the block examples

- [ ] Write test: `src/doc-examples.e2e.test.ts`
- [ ] Verify Red (e.g. `--set "tags=…"`, `--sort date-desc`, the Pandoc example)
- [ ] Fix the documents
- [ ] Verify Green
- [ ] Lint/Type check

### Step 4: Check the documents against the changes after 0.38.0

- [ ] `keyword` as a `;`-separated string, JSON output with `keyword` as a string
- [ ] Contact address: `email` / `REFERENCE_MANAGER_EMAIL`
- [ ] Spec (`spec/guidelines/testing.md`): the rules of the documentation examples

## Completion Checklist

- [ ] All tests pass (`npm run test`)
- [ ] E2E tests pass (`npm run test:e2e -- doc-examples`)
- [ ] Lint passes (`npm run lint`)
- [ ] Type check passes (`npm run typecheck`)
- [ ] Build succeeds (`npm run build`)
- [ ] CHANGELOG.md updated
- [ ] Close linked issues (`Closes #170`, `Closes #171` in the PR description)
- [ ] Move this file to `spec/tasks/completed/`
