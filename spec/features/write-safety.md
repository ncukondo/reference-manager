# Write Safety & Conflict Handling

## Atomic Write

- Implemented via `write-file-atomic`

## Validation

- The library is validated before every write; content that could not be read back is never written
- In a batch import, an invalid item is reported as `failed` and the others are added
- See `guidelines/validation.md`

## Backup

`Library.save()` copies the on-disk file to the backup directory before overwriting it. This covers
every write path: CLI, HTTP server and MCP server. Library API users opt in with
`Library.load(path, { backup })`.

The backup runs inside the save queue (see Serialized Saves), after validation. Overlapping saves
therefore back up every state they overwrite, and a refused save changes nothing in the backups.

See: `src/utils/backup.ts`

### Location

`<backup.directory>/<library-name>-<path hash>/<UTC timestamp>-<content hash>.json.gz`

- `backup.directory` defaults to `{cache}/backups` (platform-specific cache directory)
- The hash of the library's real path keeps libraries with the same file name apart. Moving a library
  therefore starts a new directory; the old one stays
- `library-path.txt` in each directory names the library it belongs to
- Files are gzip-compressed and readable by the owner only

### What becomes a generation

- The bytes on disk, not the in-memory state. External edits made since loading are preserved
- Skipped when identical to the newest backup
- Never an empty file, an empty library (`[]`) or content that could not be loaded as a library, so
  damaged files cannot push good generations out. Old backups are not pruned in these cases either
- Non-empty unreadable content is kept in a single `last-invalid.json` (overwritten each time), with a
  warning

### Retention

After each new backup:

1. Keep the newest 10, or half of `max_generations` if that is less, whatever their age. After a long
   pause they can be the only good ones: if the library was damaged in the meantime, its first new
   backups must not expire them. This only buys time: once that many newer backups exist, expired good
   ones are deleted (with `max_generations` 1 or 2, by the first new backup)
2. Of the older ones, drop those older than `max_age_days` (default 365) and keep at most one per hour.
   A burst of saves such as `ref check --fix` therefore cannot replace the whole history
3. Keep at most `max_generations` (default 50)

Limit: of the backups made within one hour, by one command or several, only the newest ones of step 1 and
one older state are certain to stay. With more saves than that, the state before them can be thinned out if
another backup from less than an hour earlier exists.

Backups dated in the future (made while the clock was wrong) are left alone until their date arrives and
are not counted. Each period with a wrong clock can therefore add up to `max_generations` files on top of
the normal limit; they may be deleted by hand. Temporary files older than an hour, left by a process that
died, are removed.

### Failure

A failed backup causes a warning and the write continues. The warning is issued before the write, so it does
not say whether the change was saved. The write itself is atomic, and an unwritable
cache directory should not make the library read-only. If only deleting old backups fails, the warning says
so; the new backup exists.

These warnings, and the one about `last-invalid.json`, must reach the user who made the change:

| Path | Where |
|------|-------|
| Local command | stderr |
| Through a server (also `auto_start` and `--daemon`) | Response header `X-Reference-Manager-Warnings`, which the CLI prints to stderr. Bodies and `-o json` stay unchanged |
| MCP | An extra text block `Warning: ...` in the tool result, also when the tool fails |

Every request gets the warning. The writing process's own stderr (`server.log` for a background server)
gets a lasting failure only once. A command prints the same warning once.

See: `src/utils/warnings.ts`

### `--no-backup` and `--backup-dir`

Backup settings belong to the process that writes the file:

- The flags apply to local commands, `ref server start` (including `--daemon`) and `ref mcp`
- With a flag given, a command does not auto-start a server
- If a server is already running for the library, its settings apply. The CLI warns that the flags have no
  effect when a command writes

### Restore

There is no restore command. Stop any server and MCP client that uses the library, then decompress the
chosen backup over it:

```bash
ref server stop
ls ~/.cache/reference-manager/backups/          # one directory per library
cp library.json library.json.broken             # keep the current file
gunzip -c ~/.cache/reference-manager/backups/<library>/<backup>.json.gz > library.json
```

PowerShell has no `gunzip`; see the README for the equivalent.

## Hashing

- SHA-256 via Node.js `crypto`

## Serialized Saves

- Each `Library` runs its saves one at a time, in the order they were requested. When a save
  succeeds, the state at the time of that call is in the file
- The queue covers everything that belongs to one save, not just the write: validate → back up → write
- A failed save rejects for its caller only. Later saves still run
- `reload()` uses the same queue; see `file-monitoring.md`
- Not covered: several processes, or several `Library` instances, writing the same file. The lock for this
  exists but is not used yet; see `library-lock.md`
- No timeout: if reading or writing the file stalls (e.g. on a cloud or network mount), later saves
  wait until it finishes, including the one at shutdown

## Conflict Detection

- Base hash recorded at read
- Rechecked before write
- Mismatch triggers merge

## Merge Strategy

- 3-way merge with **Last-Write-Wins (LWW)** strategy
- Identity via `custom.uuid`
- Field-by-field comparison
- Automatic conflict resolution via `custom.timestamp`

Resolution priority:
1. **No change** (base == local == remote) → keep base
2. **One side changed** → use changed version
3. **Both changed to same value** → use that value
4. **Both changed to different values:**
   - Compare `custom.timestamp` (last modification time)
   - **Newer timestamp wins automatically** (LWW)
   - If timestamps equal → apply `--prefer` or report conflict

Default behavior:
- Auto-resolved (LWW or unambiguous) → write, exit 0
- Conflict (same timestamp, no --prefer) →
  - Generate conflict CSL file: `<library>.conflict.csl.json`
  - Generate conflict report: `<library>.conflict-report.txt`
  - Do not update canonical file
  - Exit 2

## `--prefer`

- `--prefer=local|remote`
- Used as tie-breaker when `custom.timestamp` values are equal
- Applies only to conflicting fields
- Overrides LWW strategy for same-timestamp conflicts

## Timestamp Update

- `custom.timestamp` is automatically updated when:
  - Any field is modified via `Reference.updateField()`
  - Reference is explicitly touched via `Reference.touch()`
  - Library performs any CRUD operation that modifies a reference
- `custom.created_at` is set once at creation and **never** changed
- Legacy migration: old `timestamp` field is moved to `created_at` on first load

## Exit Codes

- `0` success
- `2` conflict
- `3` parse error
- `4` I/O error
