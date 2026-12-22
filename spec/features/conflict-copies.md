# Conflict Copies

When two computers change the library before the sync client has passed the first change on, the client keeps
one version as the library and renames the other into a conflict copy beside it. `ref` finds such copies,
names them on every command, and lets the user list, set aside and ignore them. Reasons, sources and the plan
for merging: `spec/decisions/ADR-019-conflict-copies.md`. Merging (ADR-019, steps 2 and 3) is not
implemented yet.

## Names

Copies of `library.json` made by the common clients:

| Client | Example |
|---|---|
| OneDrive | `library-DESKTOP-1AB2C3D.json` (computer name) |
| Dropbox | `library (Taro's conflicted copy 2026-12-22).json`, the label translated |
| Google Drive for desktop | Not documented; `library (1).json` or a `[Conflict]` mark reported |
| iCloud Drive | `library 2.json` (Mac), `library (1).json` (Windows) |
| Box | `library (user@example.com).json` |
| Nextcloud | `library (conflicted copy 2026-12-22 093612).json` |
| Syncthing | `library.sync-conflict-20261222-093612-ABCDEFG.json` |

A file in the folder of the library's real path is a **candidate** if, compared in NFC and case-folded, it

- is not the library itself,
- starts with the library's stem, followed by `-`, `_`, `.`, a space, `(` or `[`,
- ends with the library's extension, and not with `.tmp` (temporary files of a write),
- is a regular file (`lstat`: links and folders are not copies).

So `library-old.json` and `library 2024.json` are candidates too; their content decides. Not found: copies a
client keeps elsewhere (Google's `Lost & Found`, version histories), a copy that iCloud has not downloaded yet
(its placeholder `.library 2.json.icloud` starts with a dot), and a mark that a client would put before the
stem.

See: `src/features/conflict-copies/names.ts`

## Verdicts

| Verdict | Test, in this order | Named on every command |
|---|---|---|
| `known-state` | Its SHA-256 is the library's, or the hash in the name of one of this computer's backups. Nothing in it can be missing | No |
| `unreadable` | Not JSON: damaged, cut off, empty, or still being written by the client | Yes, unless ignored |
| `not-a-library` | JSON but not an array, or none of its references is in the library | No |
| `has-changes` | Anything else | Yes, unless ignored |

A reference of the copy is in the library if its `custom.uuid` **or** its `id` is. Both count, because two
computers give a library without uuids different ones: each write saves a new uuid for every reference that
has none in the file. Erring towards `has-changes` costs at most one `ignore`.

If the library cannot be loaded (`ref conflicts` with a damaged library), a JSON array that is not a known
state counts as `has-changes`, and this verdict is not kept.

A file that cannot be opened at the moment (a sync client may be replacing it) is left out until the next
command.

### Cache

`conflict-copies.json` in the library's backup directory (`backup.directory`, also with `--no-backup`) keeps for
each candidate its size, mtime, hash, verdict and the mark of `ignore`. A candidate whose size and mtime are
unchanged is not read again; one whose content is unchanged is not judged again, except that its hash is
compared with the library's and the backups' each time: a copy whose content the library has taken over
becomes `known-state`. A verdict made while the library has no references is not kept: a library not yet
synced to this computer can still get them. Entries of files that are gone are dropped, except marks to
ignore. A cache that cannot be read is empty; one that cannot be written is not an error.

The marks to ignore belong to `ref conflicts ignore`. A search that writes the cache reads it again first and
takes the marks from it as they are then, so an `ignore` or `--undo` made meanwhile stays. The cache is
written through a temporary file; such files older than an hour, left by processes that died, are deleted
after each write.

See: `src/features/conflict-copies/find.ts`

## Notice

Every command that loads the library through `createExecutionContext()` (all but `config`, `completion`,
`conflicts` and `--help`) writes one warning per copy with changes, or unreadable, that is not ignored, to
stderr, before any TUI starts:

```
Warning: library-DESKTOP-1AB2C3D.json beside the library may be a sync conflict copy with changes that are not in the library. Run 'ref conflicts' to see what to do.
Warning: library (1).json beside the library may be a sync conflict copy, but it cannot be read: it may be damaged or not yet synced completely. Run 'ref conflicts' to see what to do.
```

stdout, `-o json` and the exit code stay the same, and the command goes on, writes included. Nothing here
fails a command: a folder that cannot be listed is looked at again by the next one.

**Cost**: one `realpath` of the library and one `readdir` of its folder, without file types. Only candidates
are `lstat`ed, and only then the backup directory is found (another `realpath` of the library) and the cache
is read. On a cloud or network drive each of these is a round trip. With 5,000 references (4.5 MB) and five candidates, `ref list --limit 1` took 749 ms
against 736 ms without them (median of 7, Linux); the first run, which judges the copies, 799 ms.

See: `src/features/conflict-copies/notice.ts`, `src/cli/execution-context.ts`

## Command

```
ref conflicts [-o text|json]
ref conflicts set-aside [files...] [--force]
ref conflicts ignore <files...> [--undo]
```

A file is a name in the library's folder, or a path (it contains `/` or `\`). It is matched exactly (in NFC),
and otherwise without case, as on the file systems of Windows and macOS, if that leaves exactly one
candidate. One that is not a candidate is an error, and nothing is done.

If the library cannot be loaded, `set-aside` and `ignore` change nothing, give its error and exit with 4.

### `ref conflicts`

Lists the candidates, oldest first, with verdict, `ignored`, local modification time and size, and what can
be done. `-o json`:

```json
{
  "library": "/path/library.json",
  "copies": [
    { "name": "library-PC.json", "path": "/path/library-PC.json", "verdict": "has-changes",
      "ignored": false, "size": 4523011, "modified": "2026-12-22T01:31:00.000Z" }
  ]
}
```

Without candidates: `No conflict copies beside <library>.` Exit 0; 1 for an unknown format. If the library
cannot be loaded, the copies are still listed (one may be its good version), and then its error is given and
the exit code is 4, as with `ref list`.

### `ref conflicts set-aside`

Without files: all copies in a known state (`No copy in a known state to set aside.` on stderr if there are
none, exit 0). Other copies only with `--force`; without it, each is named on stderr, nothing is done, exit 1.

For each copy:

1. Read it; if its hash is no longer the one listed, keep it and report it.
2. Write it gzip-compressed, owner only, to a temporary file in `<backup dir of the library>/conflict-copies/`,
   and sync it to the disk.
3. Give it the first free name of `<UTC time>-<name>.gz`, `<UTC time>-<name>.2.gz`, ...: through a hard link,
   which fails if the name is taken, so no stored file is ever replaced.
4. Read the stored file back and decompress it; it must be the copy byte for byte.
5. Read the copy again; delete it only if unchanged. If any step fails, remove the stored file and keep the
   copy.
6. Delete files set aside longer ago than `backup.max_age_days`, as with backups except thinning: the newest
   10 stay whatever their age, and files dated in the future (set aside while the clock was wrong) are left
   alone and not counted. Temporary files older than an hour are deleted.

The sync client passes the deletion on, so other computers no longer see the copy. stdout:
`Set aside <name>: <stored path>`. A copy that fails is named on stderr; the others go on; exit 1.

See: `src/features/conflict-copies/set-aside.ts`

### `ref conflicts ignore`

Marks each copy in the cache, with its hash: it is no longer named until its content changes, also while the
file is away for a while. `--undo` takes the mark back. stdout: `Ignoring <name> until it changes.` /
`No longer ignoring <name>.`

See: `src/cli/commands/conflicts.ts`
