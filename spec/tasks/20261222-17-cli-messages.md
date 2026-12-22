# Task: CLI messages (#160, #177, #178)

## Purpose

Small display and guidance problems of the CLI, each telling the user something that is not the
actual state:

- #160: "ID collision resolved" without a collision; `ref add --verbose` changes nothing; `ref config get`
  of an unknown or removed key exits with 1 without a word; `--section` completion lacks `attachments`
  and `url`; a library path that is a folder prints the raw `EISDIR` message. (The failed entries of
  `ref add` already name the source and the entry since the validation messages list each problem;
  this task adds a test of the formatted text.)
- #177: with `--limit`, `--ids-only` / `--pandoc-key` / ... print the `# Showing` header on stdout,
  which breaks pipes; the header is also printed when all results are shown.
- #178: `ref completion install` writes the completion script of `$SHELL`, not of the chosen shell;
  `uninstall` likewise removes only that of `$SHELL`.

## References

- Spec: `spec/features/pagination.md`, `spec/features/config-command.md`, `spec/features/shell-completion.md`
- Related: `src/cli/commands/{update,edit,add,search,list,config}.ts`, `src/cli/completion.ts`,
  `src/core/library.ts`

## Steps

### Step 1: ID change messages (#160)

- [ ] Write test: `update.test.ts`, `edit.test.ts` — plain rename shows no collision line; collision names requested → given id
- [ ] Verify Red
- [ ] Implement: compare the requested id with the one given (display only)
- [ ] Verify Green, lint/typecheck

### Step 2: Pagination header (#177)

- [ ] Write test: `search.test.ts`, `list.test.ts`, `pagination.e2e.test.ts` — no header when all are shown; header only in pretty output, on stderr for the other formats
- [ ] Verify Red
- [ ] Implement
- [ ] Verify Green, lint/typecheck

### Step 3: Completion for the chosen shell (#178)

- [ ] Write test: `completion.test.ts` (SHELL during install/uninstall, notice), `completion.install.test.ts` (real tabtab in a temporary HOME)
- [ ] Verify Red
- [ ] Implement: set `process.env.SHELL` to the chosen shell only while tabtab runs; uninstall for every shell with an installed script
- [ ] Verify Green, lint/typecheck

### Step 4: Other messages (#160)

- [ ] `ref add --verbose` (global option takes the flag) — test, implement
- [ ] `ref add` failure text names source and entry — test of the formatted text
- [ ] `ref config get` unknown / removed key — message on stderr
- [ ] `ref config show --section` unknown section — error
- [ ] `--section` completion offers every section (derived from the key registry)
- [ ] Library path that cannot be read (folder, permission) — readable message
- [ ] Verify Green, lint/typecheck

### Step 5: Docs

- [ ] spec (pagination, config-command, shell-completion), README / README_ja, CHANGELOG

## Manual Verification

**Script**: `test-fixtures/test-cli-messages.sh`

Non-TTY tests (automated):
- [ ] `update --set id=` without collision: no "collision" line
- [ ] `list`/`search --limit --ids-only`: stdout only ids; header on stderr; no header when all shown
- [ ] `config get` unknown / removed key: message on stderr, exit 1
- [ ] `add --verbose`: multi-line error details kept

TTY-required tests (run manually in a terminal):
- [ ] `completion install` choosing fish with `SHELL=/bin/bash` in a temporary HOME: `ref.fish` written, notice printed

## Completion Checklist

- [ ] All tests pass (`npm run test`)
- [ ] Lint passes (`npm run lint`)
- [ ] Type check passes (`npm run typecheck`)
- [ ] Build succeeds (`npm run build`)
- [ ] Manual verification: `./test-fixtures/test-cli-messages.sh`
- [ ] CHANGELOG.md updated
- [ ] Close linked issues (`Closes #160`, `Closes #177`, `Closes #178` in the PR description)
- [ ] Move this file to `spec/tasks/completed/`
