# Task: Isolate the verification scripts from the user's files

## Purpose

Some manual verification scripts in `test-fixtures/` and some commands could touch the user's real
configuration, library or cache (#155):

- Eight scripts did not point HOME and the XDG directories at a temporary folder, and three of them
  read the user's configuration.
- `ref config set` / `unset` ignored the global `--config <file>` and wrote to the user (or local)
  configuration file.
- `test-sync-role-assignment.sh` failed six checks with `process.stdin.ref is not a function` when
  the caller's environment had `REF_SKIP_TTY_CHECK=1` and stdin was not a terminal, pipe or socket.

## References

- Issue: #155
- Spec: `spec/guidelines/testing.md` (Manual Verification), `spec/features/config-command.md`
- Related: `test-fixtures/`, `src/test-isolation.test.ts`, `src/features/config/write-target.ts`,
  `src/cli/helpers.ts`

## TDD Workflow

For each step, follow the Red-Green-Refactor cycle (see `spec/guidelines/testing.md`).

## Steps

### Step 1: Every script isolates itself through one shared file

- [x] Write test: `src/test-isolation.test.ts` runs `test-fixtures/lib/isolation.sh` and checks that
      HOME, XDG_*, TMPDIR and the lock directory are in a temporary folder, that inherited
      `REFERENCE_MANAGER_*` variables and `REF_SKIP_TTY_CHECK` are unset, and that every script
      sources it and starts the CLI with `--config` and `--library`
- [x] Verify Red
- [x] Implement: `test-fixtures/lib/isolation.sh`, and every `test-fixtures/test-*.sh` uses it
- [x] Verify Green
- [x] Lint/Type check

### Step 2: `config set` / `unset` / `edit` follow `--config`

- [x] Write test: `src/features/config/write-target.test.ts`, `src/features/config/edit.test.ts`,
      `src/cli/config.e2e.test.ts` (only the given file changes)
- [x] Verify Red
- [x] Implement: `resolveWriteTarget` and `getConfigEditTarget` take the `--config` path;
      `--config` with `--local` or `--user` is an error
- [x] Verify Green
- [x] Lint/Type check

### Step 3: Prompts do not fail on a stdin without `ref()`

- [x] Write test: `src/cli/helpers.test.ts` (`readConfirmation` and `readChoice` with
      `REF_SKIP_TTY_CHECK=1` and a stdin stream that has no `ref()`)
- [x] Verify Red
- [x] Implement: call `process.stdin.ref()` only when it exists
- [x] Also: a prompt on a stdin that has ended answers the default (no / the default choice)
      instead of never settling (Node then exited with 13)
- [x] Verify Green
- [x] Lint/Type check

### Step 4: Review of PR #166

- [x] Write test: `src/test-isolation.test.ts` (working directory, Windows paths with a fake
      `cygpath`, fixed trap; `node "$CLI"` / `"$BINARY"` without `--config`, runs before the source
      line, `set -euo pipefail` before it, changes of `TEST_DIR` / `CONFIG`),
      `src/features/config/path.test.ts`, `src/cli/config.e2e.test.ts`
- [x] Verify Red
- [x] Implement: `lib/isolation.sh` changes to `TEST_DIR` (scripts use absolute paths after it),
      writes paths through `native_path` (`cygpath -m` in Git Bash), and fixes the trap's directory;
      `ref config path` lists the `--config` file
- [x] Verify Green
- [x] Lint/Type check

## Manual Verification

Run the eight scripts of the issue that make no network request, and check that every file they
create is inside their temporary HOME / test directory. `test-check-metadata.sh` queries Crossref
and is not run.

- [x] Each script ran inside an outer temporary HOME / XDG / TMPDIR / lock directory, from a copy of
      `test-fixtures/` whose `lib/isolation.sh` listed `TEST_DIR` before removing it. Afterwards the
      outer directories were empty: every file was in the script's `TEST_DIR`
- [x] `test-binary-distribution.sh` (binary built with Bun 1.3.10), `test-citation-key-format.sh`,
      `test-id-collision-resolution.sh`, `test-install-skills.sh`, `test-superseded.sh`,
      `test-sync-role-assignment.sh` (also with `REF_SKIP_TTY_CHECK=1` inherited), `test-url-command.sh`
- [x] The other six scripts, changed to the shared file, as well
- [ ] `test-check-metadata.sh`: not run (network)
- [x] After the review: the 13 scripts again, started in a directory whose
      `.reference-manager.config.toml` makes every command that reads it fail: all passed

## Left for Later Steps

- With only `REFERENCE_MANAGER_CONFIG=<file>` (no `--config`), `config set` / `unset` write the user
  config while reads use that file. The scripts unset the variable, so they are not affected
- `test-install-skills.sh` tests the `ref` on PATH (the installed release) by default;
  `node "$PROJECT_DIR/bin/cli.js"` would test the build
- `attach sync --yes` prints the roles from before the suggestions (`role: other`) while it renames
  and records the suggested ones (`fulltext`, `supplement`)
- `promptForUnknownRoles` defaults to the first role (`fulltext`) when nothing is suggested;
  `other (keep as-is)` would be safer if the default is ever applied without a later confirmation

## Completion Checklist

- [x] All tests pass (`npm run test`)
- [x] Lint passes (`npm run lint`)
- [x] Type check passes (`npm run typecheck`)
- [x] Build succeeds (`npm run build`)
- [x] Manual verification of the scripts
- [x] CHANGELOG.md updated
- [ ] Close linked issue (include `Closes #155` in PR description)
- [ ] Move this file to `spec/tasks/completed/`
