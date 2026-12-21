# Task: Remove a Reference Together with Its Attachments

## Purpose

Removing a reference can leave its attachment files on disk, referenced by nothing, without telling
the user (#134). Decided by the maintainer:

- CLI `ref remove --force` deletes every attachment, not only the full text, and lists the deleted
  files. The result does not depend on whether a server is running.
- MCP `remove` keeps attachments by default and reports where they are. Deleting them takes an
  argument other than `force`.
- Files that stay are reported by the CLI without `--force` and by HTTP too.

## References

- Spec: `spec/features/attachments.md` (Reference Removal Integration), `spec/features/json-output.md`,
  `spec/architecture/mcp-server.md`, `spec/architecture/http-server.md`, `spec/architecture/cli.md`
- Related: `src/features/attachments/cleanup.ts`, `src/features/operations/remove.ts`,
  `src/cli/commands/remove.ts`, `src/mcp/tools/remove.ts`, `src/server/routes/references.ts`
- Overlaps: #124 (may add warnings to server responses)

## Design

- The process that knows the user's `attachments.directory` deletes the files: the CLI itself, also
  when the reference is removed through a server, and the MCP server. HTTP never deletes files.
- Files are touched only after the removal has been saved.
- Only plain file names recorded in `attachments.files` are deleted, from a folder that is strictly
  inside `attachments.directory`, is not reached through a symbolic link and is not used by another
  reference. Everything else is kept and reported with the reason.

## Steps

### Step 1: Delete or report attachments safely

- [ ] Write test: `src/features/attachments/cleanup.test.ts` (real files in a temp directory)
- [ ] Verify Red
- [ ] Implement `src/features/attachments/cleanup.ts`
- [ ] Verify Green, lint, typecheck

### Step 2: `removeReference()`

- [ ] Write test: `src/features/operations/remove.test.ts` (save first; nothing deleted if it fails)
- [ ] Implement, verify Green

### Step 3: CLI, JSON output, TUI action

- [ ] Write test: full text + supplement, with and without a server, same result and output
- [ ] Implement, verify Green

### Step 4: MCP and HTTP

- [ ] Write test: kept by default and reported; `deleteAttachments: true` deletes; HTTP reports
- [ ] Implement, verify Green

### Step 5: Documentation

- [ ] Specs, README (en/ja), CHANGELOG

## Manual Verification

**Script**: `test-fixtures/test-remove-attachments.sh` (everything in a temp directory)

- [ ] `--force` with and without a server: same files deleted, same output
- [ ] MCP: kept by default, deleted with `deleteAttachments`

## Completion Checklist

- [ ] Related tests pass (the full suite runs in CI)
- [ ] Lint passes (`npm run lint`)
- [ ] Type check passes (`npm run typecheck`)
- [ ] Build succeeds (`npm run build`)
- [ ] Manual verification
- [ ] CHANGELOG.md updated
- [ ] Close linked issue (include `Closes #134` in PR description)
- [ ] Move this file to `spec/tasks/completed/` (on main after merge)
