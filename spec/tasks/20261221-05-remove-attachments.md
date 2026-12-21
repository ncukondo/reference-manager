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

- [x] Write test: `src/features/attachments/cleanup.test.ts` (real files in a temp directory)
- [x] Verify Red
- [x] Implement `src/features/attachments/cleanup.ts`
- [x] Verify Green, lint, typecheck

### Step 2: `removeReference()`

- [x] Write test: `src/features/operations/remove.test.ts` (save first; nothing deleted if it fails)
- [x] Implement, verify Green

### Step 3: CLI, JSON output, TUI action

- [x] Write test: full text + supplement, with and without a server, same result and output
- [x] Implement, verify Green

### Step 4: MCP and HTTP

- [x] Write test: kept by default and reported; `deleteAttachments: true` deletes; HTTP reports
- [x] Implement, verify Green

### Step 5: Documentation

- [x] Specs, README (en/ja), CHANGELOG

### Step 6: Review of PR #137

- [x] Remove exactly the selected reference; refuse an id or uuid that several references have
- [x] Compare real paths on both sides when `attachments.directory` is a symbolic link
- [x] Report recorded files that cannot be confirmed
- [x] Check the folder again before each deletion; treat links that differ only in case as links
- [x] Never delete the library file, its neighbours or backups
- [x] `ref check --fix`: report the files that stay; clearer reasons and refusal text; known limits

### Step 7: Second review of PR #137

- [x] Selection screen: identify rows by position, not by id; tests run the real component
- [x] Refuse an ambiguous id before any question, and suggest only what works; readable `409`
- [x] Keep a recorded link that is the folder of another reference; no internal error messages

## Manual Verification

**Script**: `test-fixtures/test-remove-attachments.sh` (everything in a temp directory)

- [x] `--force` with and without a server: same files deleted, same output
- [x] MCP: kept by default, deleted with `deleteAttachments`

## Completion Checklist

- [x] Related tests pass (the full suite runs in CI)
- [x] Lint passes (`npm run lint`)
- [x] Type check passes (`npm run typecheck`)
- [x] Build succeeds (`npm run build`)
- [x] Manual verification
- [x] CHANGELOG.md updated
- [x] Close linked issue (include `Closes #134` in PR description)
- [ ] Move this file to `spec/tasks/completed/` (on main after merge)
