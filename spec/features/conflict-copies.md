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

A candidate's name is **marked by a client** if what lies between the stem and the extension has one of the
forms that clients give: in parentheses after a space, a client's words (Dropbox's `conflicted copy`,
`Case Conflict`, `Selective Sync Conflict`, `Ignored Item Conflict`, `Unicode Encoding Conflict`, Japanese
`競合コピー` / `競合したコピー` and Spanish `copia en conflicto`; Nextcloud's `conflicted copy`; Seafile's
`SFConflict`), ` [Conflict]` or ` [Conflict <n>]` (Google), `_conflict-<date>-<time>` (ownCloud, older
Nextcloud), `.sync-conflict-<date>-<time>[-<device>]` (Syncthing), ` <1–3 digits>` (iCloud on a Mac) or
`(<1–3 digits>)` (iCloud for Windows, Google). The word alone elsewhere does not mark a name
(`library_conflicts_notes.json`, `library-conflicts.json`, `library (conflict notes).json`,
`library (競合メモ).json`). Not marked either, and found by content only: Dropbox in the other languages
(such as German `Konflikt` and French `conflit`), and a client's numbered duplicate of a marked name
(`library [Conflict] (1).json`). A copy held by an interrupted `set-aside` (`<name>.set-aside-<pid>-<ms>`)
keeps the mark of its name. Users rarely give such names. OneDrive's `-<computer name>` and Box's
`(<address>)` look like names that a user gives (`library-thesis.json`), so they are not marked.

See: `src/features/conflict-copies/names.ts`

## Verdicts

| Verdict | Test, in this order | Named on every command |
|---|---|---|
| `known-state` | Its SHA-256 is the library's, or the hash in the name of one of this computer's backups. Nothing in it can be missing | No |
| `unreadable` | Not JSON: damaged, cut off, empty, or still being written by the client | Yes, unless ignored |
| `not-a-library` | JSON but not an array, or a name not marked by a client and too few of its references in the library (below): another library kept beside it | No |
| `has-changes` | Anything else | Yes, unless ignored |

A reference of the copy is **shared** if its `custom.uuid` **or** its `id` is in the library. Both count,
because two computers give a library without uuids different ones: each write saves a new uuid for every
reference that has none in the file.

A JSON array is a version of the library (`has-changes`) if its name is marked by a client, whatever it
shares, or if the shared references are at least half of the smaller of the two (the copy or the library); if
the smaller has fewer than 5 references, one shared reference is enough. So `library-thesis.json` with 2 of
its 6 references from a library of 12 is `not-a-library`. The smaller of the two, because a real copy can have
far more references than the library (the other computer imported many) or far fewer (it deleted many), and a
missed copy loses changes. A file that passes but is another library, such as one made from some of the
library's references, is ignored once by name (`ignore --by-name`). One shared uuid is not enough: a reference
copied into another library keeps its uuid.

**Missed**: a copy whose name is not marked by a client (OneDrive, Box, a renamed file) in which the other
computer replaced more than half of the references that both had, such as 11 of 20 deleted and 10 added, or the
only reference of a library replaced. Such a copy is `not-a-library`; `ref conflicts` still lists it.

A JSON array is **like the library** if at least half of the library's references are in it, as with a copy of
the whole library rather than a library made from part of it. This decides whether a mark to ignore by name
still holds (below).

If the library cannot be loaded (`ref conflicts` with a damaged library), a JSON array that is not a known
state counts as `has-changes`, and this verdict is not kept.

A file that cannot be opened at the moment (a sync client may be replacing it) is left out until the next
command.

### Cache

`conflict-copies.json` in the library's backup directory (`backup.directory`, also with `--no-backup`) keeps for
each candidate its size, mtime, hash, verdict, whether it is like the library, and the marks of `ignore` (by
content or by name). A candidate whose size and mtime are
unchanged is not read again; one whose content is unchanged is not judged again, except that its hash is
compared with the library's and the backups' each time: a copy whose content the library has taken over
becomes `known-state`. A verdict made while the library has no references is not kept: a library not yet
synced to this computer can still get them. Entries of files that are gone are dropped, except marks to
ignore a content: a mark to ignore a name goes with its file, since a client may give the name to a new copy.
A file that is there but cannot be examined or read at the moment (`lstat` or the read fails with anything
but ENOENT) keeps its entry, and a folder that is missing (a drive not mounted) changes nothing. A search
that saves keeps, for a file that it did not see, an entry that another command made or changed since the
search read the cache (such as a mark set by `ignore --by-name` on a file that came back after the search
listed the folder). A cache that cannot be read is empty; one that cannot be written is not an error.

The marks to ignore belong to `ref conflicts ignore`. The cache is changed under the library's lock
(ADR-018), on the cache as it is then: a search takes the marks from it, and `ignore` changes only the mark of
its file, keeping the verdict that the search saved (or none, such as one made while the library was empty).
So a search, an `ignore` or an `--undo` running at the same time lose nothing of each other. While it waits for
the lock, `ref conflicts` and its subcommands tell so on stderr after 2 seconds, as writes do. The notice does
not: it stops waiting once the lock has not changed hands for 2 seconds (longer if other commands keep taking
turns with it) and leaves the verdicts to a later command. The cache is written
through a temporary file; such files older than an hour, left by processes that died, are deleted after each
write.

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

**Cost**: one `realpath` of the library and one `readdir` of its folder, without file types, and one read of
the cache on this computer's disk (also without candidates, to drop the name marks of files that are gone).
The backup directory is derived from the same real path. Only candidates are `lstat`ed; the library's lock is
taken only when the cache changes. On a cloud or network drive each of these
is a round trip. With 5,000 references (4.5 MB) and five candidates, `ref list --limit 1` took 749 ms
against 736 ms without them (median of 7, Linux); the first run, which judges the copies, 799 ms.

See: `src/features/conflict-copies/notice.ts`, `src/cli/execution-context.ts`

## Command

```
ref conflicts [-o text|json]
ref conflicts set-aside [files...] [--force]
ref conflicts ignore <files...> [--by-name] [--undo]
```

A file is a name in the library's folder, or a path (it contains `/` or `\`). It is matched exactly (in NFC),
and otherwise without case, as on the file systems of Windows and macOS. One that is not a candidate, or that
matches more than one without case (the error names them), is an error, and nothing is done.

If the library cannot be loaded, `set-aside` and `ignore` change nothing, give its error and exit with 4.

### `ref conflicts`

Lists the candidates, oldest first, with verdict, `ignored`, `ignored by name` or `no longer ignored by name`,
local modification time and size, lined up by terminal columns (names can hold wide characters), and what can
be done. For a copy with changes that is: compare it, add what
is missing, then `set-aside --force`; for a file that the user named and keeps there on purpose, such as another
library, not that, but `ignore --by-name`; for a copy with a name marked by a client, never that, but giving
the file a name of one's own or `set-aside`. `-o json`:

```json
{
  "library": "/path/library.json",
  "copies": [
    { "name": "library-PC.json", "path": "/path/library-PC.json", "verdict": "has-changes",
      "ignored": false, "ignoredByName": false, "nameMarkLapsed": false, "size": 4523011, "modified": "2026-12-22T01:31:00.000Z" }
  ]
}
```

Without candidates: `No conflict copies beside <library>.` Exit 0; 1 for an unknown format. If the library
cannot be loaded, the copies are still listed (one may be its good version), with advice to restore the library
from a backup rather than to set aside or ignore, which cannot be done then; its error is given and the exit
code is 4, as with `ref list`.

### `ref conflicts set-aside`

Without files: all copies in a known state (`No copy in a known state to set aside.` on stderr if there are
none, exit 0). Other copies only with `--force`; without it, each is named on stderr, nothing is done, exit 1.

For each copy:

1. Rename it in its folder to `<stem>.set-aside-<pid>-<ms><extension>`, such as
   `library-PC.set-aside-4242-1766395000000.json`. From here on only this file is checked, stored and deleted:
   a file that a sync client puts at the copy's name meanwhile is left alone. The name is still a candidate's,
   so a copy left under it by a process that stopped is found and listed again. If the copy is gone, that is
   said in words (`<name> is no longer there: ...`), and nothing is done.
2. Read it; if its hash is no longer the one listed, give it its name back and report it.
3. Write it gzip-compressed, owner only, to a temporary file in `<backup dir of the library>/conflict-copies/`,
   and sync it to the disk.
4. Give it the first free name of `<UTC time>-<name>.gz`, `<UTC time>-<name>.2.gz`, ...: through a hard link,
   which fails if the name is taken, so no stored file is ever replaced (where there are no hard links: a
   rename after a look).
5. Read the stored file back and decompress it; it must be the copy byte for byte.
6. Delete the renamed copy. If that reports an error but the file is gone, the stored file stays.
7. If any step fails, the stored file is removed and the copy gets its name back through a hard link, which
   fails if a sync client has put a new file at that name meanwhile. Then, and where there are no hard links
   (a rename could replace such a file), the copy stays under the name of step 1 and the error says so.
8. Delete files set aside longer ago than `backup.max_age_days`, as with backups except thinning: the newest
   10 stay whatever their age, and files dated in the future (set aside while the clock was wrong) are left
   alone and not counted. Temporary files older than an hour are deleted.

The sync client passes the deletion on, so other computers no longer see the copy. Then what the cache keeps
of the name is removed, marks to ignore included: clients reuse names (OneDrive's `library-<computer>.json`,
iCloud's `library 2.json`), and a new copy under the name must be told about. If that fails, a warning says
how to take the mark back. A copy left under the name of step 1 is stored, and its held name forgotten, as
any other; the stored file takes its original name (`<UTC time>-library-PC.json.gz`). stdout:
`Set aside <name>: <stored path>`. A copy that fails is named on stderr; the others go on; exit 1.

See: `src/features/conflict-copies/set-aside.ts`

### `ref conflicts ignore`

Marks each copy in the cache, with its hash: it is no longer named until its content changes, also while the
file is away for a while. With `--by-name`, it is no longer named whatever its content, until `--undo`,
`set-aside` or the file is gone: for a file that the user named and keeps there on purpose, such as another
library. It is refused (exit 1, nothing marked) for a name marked by a client, which the client reuses for new
copies; the error offers giving the file a name of one's own, or `set-aside`. A name mark stops holding, and
the file is named again (`no longer ignored by name`), once the file is like the library while it was not
when ignored: a client may have reused a name such as `library-<computer>.json` for a copy. Ignoring it by name
again renews the mark for its present state. `--undo` takes both marks back, also given with `--by-name`.
A command suggested in a message gives a name bare if no shell needs quotes for it, otherwise in double quotes
(`"library (Taro's conflicted copy).json"`), which cmd.exe, PowerShell and POSIX shells all take. A name with a
character that one of them expands even in double quotes (`$`, a backquote, `\`, `!`, `%`, `"`) is given as
`<file>`, with the name after it. The marks
are kept on this computer only. stdout: `Ignoring <name> until it changes.` / `Ignoring <name> by name, whatever its
content.` / `No longer ignoring <name>.`

See: `src/cli/commands/conflicts.ts`
