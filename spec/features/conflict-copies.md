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
client keeps elsewhere (Google's `Lost & Found`, version histories), and a mark that a client would put before
the stem.

See: `src/features/conflict-copies/names.ts`

## Verdicts

| Verdict | Test, in this order | Named on every command |
|---|---|---|
| `known-state` | Its SHA-256 is the library's, or the hash in the name of one of this computer's backups. Nothing in it can be missing | No |
| `not-a-library` | Not a JSON array, or none of its references is in the library: by `custom.uuid`, or by `id` for one without a valid uuid | No |
| `has-changes` | Anything else | Yes, unless ignored |

A file that cannot be read at the moment (a sync client may be writing it) is left out until the next command.

### Cache

`conflict-copies.json` in the library's backup directory (`backup.directory`, also with `--no-backup`) keeps for
each candidate its size, mtime, hash, verdict and the mark of `ignore`. A candidate whose size and mtime are
unchanged is not read again; one whose content is unchanged is not judged again. A verdict made while the
library has no references is not kept: a library not yet synced to this computer can still get them.
Entries of files that are gone are dropped, except marks to ignore. A cache that cannot be read is empty; one
that cannot be written is not an error.

See: `src/features/conflict-copies/find.ts`

## Notice

Every command that loads the library through `createExecutionContext()` (all but `config`, `completion`,
`conflicts` and `--help`) writes one warning per copy with changes that is not ignored, to stderr, before any
TUI starts:

```
Warning: library-DESKTOP-1AB2C3D.json beside the library may be a sync conflict copy with changes that are not in the library. Run 'ref conflicts' to see what to do.
```

stdout, `-o json` and the exit code stay the same, and the command goes on, writes included. Nothing here
fails a command: a folder that cannot be listed is looked at again by the next one.

**Cost**: one `readdir` of the library's folder, without file types. Only candidates are `lstat`ed, and only
then the cache is read. With 5,000 references (4.5 MB) and five candidates, `ref list --limit 1` took 749 ms
against 736 ms without them (median of 7, Linux); the first run, which judges the copies, 799 ms.

See: `src/features/conflict-copies/notice.ts`, `src/cli/execution-context.ts`

## Command

```
ref conflicts [-o text|json]
ref conflicts set-aside [files...] [--force]
ref conflicts ignore <files...> [--undo]
```

A file is a name in the library's folder, or a path (it contains `/` or `\`). One that is not a candidate is
an error, and nothing is done.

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

Without candidates: `No conflict copies beside <library>.` Exit 0; 1 for an unknown format or a library that
cannot be loaded.

### `ref conflicts set-aside`

Without files: all copies in a known state (`No copy in a known state to set aside.` on stderr if there are
none, exit 0). Other copies only with `--force`; without it, each is named on stderr, nothing is done, exit 1.

For each copy:

1. Read it; if its hash is no longer the one listed, keep it and report it.
2. Write it gzip-compressed, owner only, to `<backup dir of the library>/conflict-copies/<UTC time>-<name>.gz`
   (through a temporary file).
3. Read it again; delete it only if unchanged. Otherwise remove the stored file and keep the copy.
4. Delete files set aside longer ago than `backup.max_age_days`.

The sync client passes the deletion on, so other computers no longer see the copy. stdout:
`Set aside <name>: <stored path>`. A copy that fails is named on stderr; the others go on; exit 1.

See: `src/features/conflict-copies/set-aside.ts`

### `ref conflicts ignore`

Marks each copy in the cache, with its hash: it is no longer named until its content changes, also while the
file is away for a while. `--undo` takes the mark back. stdout: `Ignoring <name> until it changes.` /
`No longer ignoring <name>.`

See: `src/cli/commands/conflicts.ts`
