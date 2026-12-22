# Task: Maintenance (CHANGELOG versions, dependency checks, kept edit texts)

## Purpose

Small maintenance items found in PR reviews and releases (#161):

- CHANGELOG.md has no version headings: everything since 0.1.0 is under `[Unreleased]`, so 0.37.0, 0.37.1
  and 0.38.0 cannot be told apart. The release procedure gets a step that turns `[Unreleased]` into a version.
- Node 22.13.0 prints the `punycode` deprecation warning (DEP0040) on every `ref` run.
- Nothing checks that every package the build imports is in `dependencies`; one only in `devDependencies`
  breaks `ref` installed from npm (almost happened in ADR-018 stage 2).
- Texts that `ref edit` keeps after a failed save stay in the temp directory for ever.
- The e2e test `add-large` fails now and then on the Windows runner (lock held 3.3-7 s against 3 s).

## References

- Issue: #161
- Spec: `spec/meta/development-process.md` (release), `spec/features/edit.md` (kept text)
- Related: `bin/cli.js`, `src/features/edit/`, `src/features/operations/add-large.e2e.test.ts`,
  `.github/workflows/ci.yml`

## Steps

### Step 1: Packages that the build imports are dependencies

- [x] Write test: `src/dist-imports.test.ts` (bare imports found in built files, package names, undeclared ones)
- [x] Create stub: `test-fixtures/dist-imports.ts`
- [x] Verify Red
- [x] Implement
- [x] Verify Green
- [x] E2E test on the real build: `src/dist-dependencies.e2e.test.ts`
- [x] CI: install the packed package (`npm pack`) without devDependencies and run it
  (`test-fixtures/test-packed-install.sh`, runs only in CI or with `--offline`)

### Step 2: No `punycode` deprecation warning

- [x] Write test: e2e, `ref` loads no built-in `punycode` and prints no DEP0040
- [x] Verify Red
- [x] Implement: `bin/cli.js` gives `require("punycode")` the userland package before loading the CLI
- [x] Verify Green

### Step 3: Kept edit texts are cleaned up

- [x] Write test: `src/features/edit/edit-session.test.ts` (folder, removal of old texts; texts of earlier versions in the temp directory itself are left alone)
- [x] Create stub
- [x] Verify Red
- [x] Implement, message names how long the text is kept
- [x] Verify Green
- [x] Spec: `spec/features/edit.md`

### Step 4: Lock time limit of `add-large`

- [x] Limit per OS, reasons in the test

### Step 5: CHANGELOG versions and release procedure

- [x] Split `[Unreleased]` into `[Unreleased]`, `[0.38.0]`, `[0.37.1]`, `[0.37.0]` and the earlier versions,
  by the release tags
- [x] Breaking changes first in `[Unreleased]`
- [x] Release procedure in `spec/meta/development-process.md`

### Step 6: Review of PR #193

- [x] Texts to edit in a folder of the account, 0700, files 0600 (tests in `edit-session.test.ts`; the folder
  is in the account's cache folder since Step 7)
- [x] Release procedure as releases are made (`--no-git-tag-version`, own commit, annotated tag, fix releases
  from a branch); what `release-binary.yml` checks
- [x] Dependency check counts `require.resolve` / `import.meta.resolve`
- [x] Exit-code changes and `AmbiguousReferenceError` in the list of breaking changes
- [x] Entries for developers only removed from CHANGELOG

### Step 7: Second review of PR #193

- [x] Texts to edit in `edit/` of the account's cache folder (0700/0600 and the 7-day removal stay); a folder
  that cannot be used is reported in words with exit code 1

### Step 8: Third review of PR #193

- [x] Tests point HOME, USERPROFILE, APPDATA and LOCALAPPDATA into their temp folder too, so env-paths gives
  temporary folders on macOS and Windows (`vitest.isolation.ts`, checked in `src/test-isolation.test.ts`)
- [x] e2e: a file in the path of the folder of the texts gives exit code 1 and the reason

## Completion Checklist

- [x] All tests pass (`npm run test`)
- [x] Lint passes (`npm run lint`)
- [x] Type check passes (`npm run typecheck`)
- [x] Build succeeds (`npm run build`)
- [x] CHANGELOG.md updated
- [ ] Close linked issue (include `Closes #161` in PR description)
- [ ] Move this file to `spec/tasks/completed/`
