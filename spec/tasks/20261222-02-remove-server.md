# Task: Remove the HTTP Server and What Only It Used (ADR-018, step 3b)

## Purpose

Since step 3a, no command contacts or starts a server, and every write goes through `Library.write()` under
the lock. The server, its client, the file watcher, their settings and dependencies, the old methods of
`Library` and the `ILibrary` abstraction can no longer be reached. They are deleted; nothing else changes.

## References

- Design: `spec/decisions/ADR-018-lock-and-reload-on-every-write.md`, sections 5 and 6, step 3b
- Left from 3a: `spec/tasks/completed/20261221-07-locked-writes.md`, "Left for Later Steps"
- Related: `src/server/`, `src/cli/server-*.ts`, `src/cli/spawn-args.ts`, `src/features/file-watcher/`,
  `src/config/`, `src/core/library.ts`, `src/core/library-interface.ts`, `src/features/operations/`
- Issue: #135 (`Refs`, not `Closes`)

## Accepted when

- Deletions only: `ref server …` and `ref mcp` keep their notice and exit code
- Old `server.*` and `watch.*` settings do no harm, whatever their value: ignored when loading, `config set`
  says that the key was removed, `config unset` deletes it from the file
- A production install (`npm pack`, without dev dependencies) and the single binary (Bun 1.3.10) run
  `--version`, `list`, `add` and `server start` (notice)

## Steps

See `spec/guidelines/testing.md` for the TDD cycle.

### Step 1: Old `server.*` and `watch.*` settings

- [x] Write test: `loader.test.ts`, `key-parser.test.ts`, `set.test.ts`, `unset.test.ts`, `no-server.e2e.test.ts`,
      `completion.test.ts` (`--section`)
- [x] Verify Red
- [x] Implement: remove them from the schema, defaults, registry and templates; treat them like `mcp.*`
- [x] Verify Green, lint, typecheck

### Step 2: Delete the server, its client and the file watcher

- [x] `src/server/`, `server-client`, `server-detection`, `server-daemon`, `spawn-args`, `commands/server.ts`
- [x] `src/features/file-watcher/`, `FileWatcher` in the public API, collecting warnings for a response
- [x] `server` entry and externals in `vite.config.ts`; `hono`, `@hono/node-server`, `chokidar`, `@types/chokidar`

### Step 3: One implementation of the library

- [x] `save`, `reload`, `add`, `update`, `remove` (and what only they used) of `Library`
- [x] `ILibrary`, `ILibraryOperations`, `ExecutionContext.mode`: operations take what they use of
      `Library` (`LibraryAccess`, a `Pick` of it), commands `OperationsLibrary`
- [x] Tests of the deleted code go; tests of behavior that stays move to `write()`

### Step 4: Documents, CI, completion

- [x] Specs (architecture, settings), ADR-005 and ADR-009 "Superseded by ADR-018"
- [x] README (English and Japanese), CHANGELOG
- [x] `test-fixtures/*.sh`, CI and release workflows, shell completion (nothing left in the workflows; the
      `[server]` lines of three scripts are kept, as they are ignored)

## Manual Verification

Isolated `HOME`, `XDG_*`, `TMPDIR` and `REFERENCE_MANAGER_LOCK_DIR`, with `--config` and `--library` in a
temporary directory:

- [x] `npm pack`, installed with production dependencies only (137 packages): `--version`, `list`, `add`,
      `server start`, `mcp`
- [x] The single binary built with Bun 1.3.10: the same; `locked-writes.e2e.test.ts` with it
- [x] A config file with invalid `server.*` and `watch.*` values: `list` and `update` work, `config set` says
      the key was removed
- [x] `./test-fixtures/test-backup.sh`, `test-remove-attachments.sh`, `test-unknown-fields.sh`

## Completion Checklist

- [x] All tests pass (`npm run test`)
- [x] Lint passes (`npm run lint`)
- [x] Type check passes (`npm run typecheck`)
- [x] Build succeeds (`npm run build`)
- [x] CHANGELOG.md updated
- [x] `Refs #135` in the PR description
- [ ] Move this file to `spec/tasks/completed/` (on main after merge)
