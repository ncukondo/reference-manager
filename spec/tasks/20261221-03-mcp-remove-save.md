# Task: MCP `remove` persists to the library file

## Purpose

The MCP `remove` tool answers `Removed reference: <id>` but never writes `library.json` (#126).
It calls the low-level `ILibrary.remove()`, which only changes memory; the caller must `save()`.

## References

- Issue: #126 (related: #93)
- Spec: `spec/architecture/mcp-server.md`
- Related: `src/mcp/tools/remove.ts`, `src/features/operations/remove.ts`

## Design

- `ILibrary.add/update/remove` stay in-memory; `save()` persists. The CLI calls `save()` itself after
  them, so saving inside `OperationsLibrary` would write twice.
- The tool uses `removeReference()` (remove + one save), the operation behind the HTTP `DELETE` routes.

## Audit

| MCP tool | Write path | Saves |
|----------|------------|-------|
| `add` | `import()` -> `addReferences` | yes |
| `remove` | `ILibrary.remove()` | **no** (this task) |
| `check` | `check()` -> `checkReferences` (unless `save: false`) | yes |
| `fulltext_attach` / `fulltext_fetch` / `fulltext_convert` | `fulltextAttach` -> `addAttachment` | yes |
| `fulltext_detach` | `fulltextDetach` -> `detachAttachment` | yes |

`OperationsLibrary` methods: `import`, `check`, `attachAdd`, `attachDetach`, `attachSync` and `attachOpen`
save in their operation. `add`, `update` and `remove` do not, by contract; the CLI callers save.

## Steps

### Step 1: Save on remove

- [x] Write test: `src/mcp/tools/persistence.test.ts` (reads the file, not memory; every write tool)
- [x] Verify Red: only the `remove` cases fail
- [x] Implement: `src/mcp/tools/remove.ts`
- [x] Verify Green
- [x] Pin the contract: `OperationsLibrary.add/update/remove` do not save
- [x] Extend `src/mcp/mcp.e2e.test.ts` to check the file after `remove`
- [x] Lint/Type check

## Completion Checklist

- [x] All tests pass (`npm run test`)
- [x] Lint passes (`npm run lint`)
- [x] Type check passes (`npm run typecheck`)
- [x] Build succeeds (`npm run build`)
- [x] CHANGELOG.md updated
- [x] Close linked issue (include `Closes #126` in PR description)
- [ ] Move this file to `spec/tasks/completed/`
