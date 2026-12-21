# Task: Create Library Backups Before Writing

## Purpose

`spec/features/write-safety.md` promises a backup before every write, and there are config keys
(`backup.*`) and flags (`--no-backup`, `--backup-dir`) for it, but `createBackup` has no caller.
Users have no way back when `library.json` is damaged. (Issue #122)

## References

- Issue: #122
- Spec: `spec/features/write-safety.md`, `spec/features/config-command.md`, `spec/architecture/cli.md`
- Related: `src/utils/backup.ts`, `src/core/library.ts`, `src/cli/{helpers,execution-context,spawn-args}.ts`,
  `src/server/index.ts`, `src/mcp/context.ts`, `src/config/`
- Parallel work: #121 owns validation before save. Keep the `Library.save()` change minimal here.

## Decisions

1. **Where**: `Library.save()` backs up the on-disk bytes first. All write paths (CLI, HTTP, MCP) go
   through it. `Library.load(path, { backup })` receives the settings; without them (library API) no
   backup is made.
2. **Synchronous**: an `await` between a mutation and serialization would let the file watcher's
   `reload()` drop the mutation, or let concurrent saves finish out of order.
3. **Directory**: `<backup.directory>/<library-name>-<hash of real path>/`, so libraries that share a
   file name do not mix. `library-path.txt` inside names the library.
4. **Never rotate bad content in**: empty files, empty libraries and invalid JSON do not become a
   generation and do not trigger pruning. Invalid JSON is kept in one separate file.
5. **Bursts**: every distinct content is backed up (consecutive duplicates are skipped), then
   thinned: the newest 10 are kept, older ones at most one per hour. Throttling instead would lose the
   content immediately before a write.
6. **Size**: gzip level 1.
7. **Failure**: warn on stderr and continue. The write itself is atomic, and an unwritable cache
   directory must not make the library read-only.
8. **Running server**: the process that writes uses its own settings. The flags cannot reach a running
   server, so the CLI warns; with a flag given it does not auto-start one. Spawned servers now get
   `--config` and the backup flags.

## Steps

### Step 1: Backup module

- [x] Write test: `src/utils/backup.test.ts`
- [x] Implement: `src/utils/backup.ts`

### Step 2: `Library.save()`

- [ ] Write test: `src/core/library.backup.test.ts`
- [ ] Implement: `src/core/library.ts`

### Step 3: Wire config and flags into CLI, HTTP server and MCP

- [ ] Isolate tests from the user's config/cache directories (`vitest.config.ts`)
- [ ] Write test: helpers, execution-context, spawn-args, server, mcp, loader (`~` in `backup.directory`)
- [ ] Implement

### Step 4: Docs

- [ ] Specs, README (en/ja) including restore steps, CHANGELOG

## Manual Verification

**Script**: `test-fixtures/test-backup.sh` (isolated config, cache and temp directories)

- [ ] `update` creates a backup holding the previous content, and the documented restore works
- [ ] `--no-backup` and `--backup-dir` work
- [ ] HTTP server and MCP writes create backups

## Completion Checklist

- [ ] All tests pass (`npm run test`)
- [ ] Lint passes (`npm run lint`)
- [ ] Type check passes (`npm run typecheck`)
- [ ] Build succeeds (`npm run build`)
- [ ] CHANGELOG.md updated
- [ ] PR description includes `Closes #122`
- [ ] Move this file to `spec/tasks/completed/` (on main after merge)
