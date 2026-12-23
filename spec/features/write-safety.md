# Write Safety & Conflict Handling

Every change goes through `Library.write(change)`. Reasons, limits and alternatives:
`spec/decisions/ADR-018-lock-and-reload-on-every-write.md`; the lock: `library-lock.md`.

## Steps of a Write

1. Take the lock of the library
2. Read the file. If it differs from the content in memory, replace the memory
3. Apply the change to a draft and validate it. If nothing changed, stop here
4. Back up the file
5. Write and sync `<library>.<uuid>.tmp` beside the real path, with the mode and owner of the library
6. Look at the library again. If its content differs from step 2, or its inode, size or times change
   while it is read, start again at step 2 (at most 5 times, then fail)
7. Rename the temporary file. If this is refused (`EPERM`, `EBUSY`, `EACCES`: on Windows, another program has
   the file open), go back to step 6 for at most 2 s. Only now does the draft become the content in memory
8. Release the lock

So a failed change leaves nothing behind: not in the file, and not in memory, where a later write could save
it. Temporary files older than a day, left by killed processes, are deleted after a successful write.

See: `src/core/library.ts` (`write`, `writeUnderLock`), `src/core/replace-library-file.ts`

### The Change

- Gets the draft with `find`, `getAll`, `add`, `update`, `remove` and `replace` (a complete item, for merging). Whatever it decides (duplicates, new ids,
  the target of an update) must come from the draft, not from what was read earlier
- Synchronous, and may run more than once. Files, network and prompts come before or after the write
- To find a reference that was read earlier, give the reference itself: it is found by uuid, or by id if the
  file has no uuid for it. A uuid that several references have, now or in an earlier read of the process, is
  refused, and so is an id that occurs twice: which one is meant would be a guess. `findAgain()` tells whether
  such a reference was removed or is ambiguous, and for the latter which references share the uuid or id. The
  message (`features/operations/ambiguity.ts`) names them and how to tell them apart: `ref remove <id>` for an
  unneeded copy, or deleting the `"uuid"` line of one of them in the library file, which gives it a new uuid
- `add()` gives a new uuid to a reference whose uuid the draft already has, so adding an edited export does not
  make a uuid occur twice; such a reference does not keep `custom.attachments`
- Work outside the lock that cannot be undone (deleting attachment files) comes after the write that may refuse
  it
- `write(change, steps)` runs steps on files under the lock: `beforeSave` once, after the first run of the change
  and before anything is saved; `afterSave` after the save, with the last result; `undo` if `beforeSave` ran and
  the change was not saved. The draft's `version` names the content it starts from, to tell whether the library
  changed between two writes. Attachment files use them (`spec/features/attachments.md`, "Files and the lock")
- Writes within a process run one after another. A change must not wait for another write

### What a Change Computes From the Draft

ADR-018, section 3. Two changes to different fields of a reference both stay; for the same field, the later
command wins, except as below. An update of a removed reference fails; a changed reference can still be
removed.

| Operation | In the change |
|---|---|
| `add` | Duplicates and new ids, through an index built once |
| `update`, `deprecate` | The new value; `+=` and `-=` (`--set custom.tags+=x`) apply to the current list |
| `attach add`, `detach`, `sync`, `open`; `fulltext` | Add, rename or remove entries of the current list of attachments. `open` creates an empty list only if there is still none |
| `check` | Only `custom.check`, for all results in one write |
| `edit`, `check --fix` | Only the fields that the user changed. Tags and notes are added to the current ones, as with `tags+=`. If another field no longer has the value that the user was shown, that reference is left alone and the command names the field |

See: `src/features/operations/user-changes.ts`, `src/features/operations/attachments/save.ts`,
`src/features/operations/array-operations.ts`

**Commands that wait** (prompts, the search TUI, `edit`, `check --fix`, network requests) hold no lock
meanwhile. What they show may be old; what they write is computed from the current file. A command that writes
several times says which writes were saved: `check --fix` stops at a fix that cannot be saved, and
`fulltext fetch` names the files it attached. `edit` keeps its text if not everything in it was saved.

### Unreadable and Missing Files

- A file that cannot be read, or is missing although this process loaded it or it has backups, is tried again
  for 2 s without the lock: a sync client may be replacing it. Then the command fails and names the newest
  backup. The file is never replaced
- A missing library without backups is new. The first write creates it; reading never does
- A command that finds the library damaged when it starts fails at once and names the newest backup, too. If
  the library is missing but has backups, it says so on stderr and goes on with an empty library; stdout and
  the exit code of reading commands stay the same

### Interrupting

SIGINT and SIGTERM end the waiting for the lock, for a readable file and for a refused rename. Nothing is
saved then, and the CLI exits with 130 or 143. A change whose rename has already happened is saved, and the
command goes on. A second signal ends the process at once, which never leaves a partly written library.

The first signal does not end the waiting for the network or for stdin. The command goes on until its write,
which is refused, unless a second signal ends it before.

`ref check` is the exception: the first signal ends its checks, and what they have found is still saved (`check.md`,
Interrupting). The write is not interrupted by that signal then, also while it waits for the lock.

While an external editor is open (`ref edit`), SIGINT belongs to the editor and is ignored.

See: `src/cli/interruption.ts`

### Notice About Older Versions

Versions without the lock can overwrite changes, and this cannot be detected. So the first write of an
account, unless to a library that the command itself created, tells the user once on stderr to end them. The
file `old-versions-notice` in the lock directory records this.

## Validation

- The library is validated before every write; content that could not be read back is never written
- In a batch import, an invalid item is reported as `failed` and the others are added
- See `guidelines/validation.md`

## Backup

`Library.write()` copies the on-disk file to the backup directory before replacing it. Library API users opt
in with `Library.load(path, { backup })`.

The backup is made under the lock, after validation. Simultaneous commands therefore back up every state they
replace, and a refused change does nothing to the backups.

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
- Unreadable content is not backed up, as `write()` never replaces it. A `last-invalid.json` in the
  directory comes from an older version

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

Warnings go to stderr; stdout and `-o json` stay unchanged. A command prints the same warning once.

See: `src/utils/warnings.ts`

### `--no-backup` and `--backup-dir`

They apply to the one command they are given to.

### Restore

There is no restore command. Decompress the chosen backup over the library while no `ref` command runs:

```bash
ls ~/.cache/reference-manager/backups/          # one directory per library
cp library.json library.json.broken             # keep the current file
gunzip -c ~/.cache/reference-manager/backups/<library>/<backup>.json.gz > library.json
```

PowerShell has no `gunzip`; see the README for the equivalent.

## Hashing

- SHA-256 via Node.js `crypto`

## Conflict Detection

- Between `ref` processes there are no conflicts: each change is made to the current file, under the lock
- An external change that is there before step 6 is taken over. One that comes between this last look and the
  rename is lost; this gap is small but cannot be closed

## Conflict Copies

Two computers that change the library before the sync client has passed the first change on make the client
keep one version as a conflict copy beside the library. `ref` names such copies on every command, and
`ref conflicts` lists, merges, sets aside and ignores them: `features/conflict-copies.md`, ADR-019. A merge
matches references by uuid and goes field by field from a common ancestor among the backups; it is a change on
the draft like any other, so concurrent writes stay. A field changed on both sides is asked about in a terminal, and
needs `--prefer` elsewhere: there is no last-write-wins by `custom.timestamp`, and no conflict file is written.

## Timestamp Update

- `custom.timestamp` is automatically updated when:
  - Any field is modified via `Reference.updateField()`
  - Reference is explicitly touched via `Reference.touch()`
  - Library performs any CRUD operation that modifies a reference
- `custom.created_at` is set once at creation and **never** changed
- Legacy migration: old `timestamp` field is moved to `created_at` on first load

## Exit Codes

- `0` success
- `2` stopped without a change because a decision is missing: a cancelled prompt, or, for
  `ref conflicts merge`, many removals without `--allow-removals`, or, without a terminal, a conflict without
  `--prefer` or dropped values without `--yes`
- `3` parse error
- `4` I/O error
