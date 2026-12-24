# Conflict Copies

When two computers change the library before the sync client has passed the first change on, the client keeps
one version as the library and renames the other into a conflict copy beside it. `ref` finds such copies,
names them on every command, and lets the user list, merge, set aside and ignore them. Reasons and sources:
`spec/decisions/ADR-019-conflict-copies.md`.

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
(such as German `Konflikt` and French `conflit`), and a numbered duplicate of a name with Google's, ownCloud's
or Syncthing's mark (`library [Conflict] (1).json`). One of a name with the words in parentheses is marked:
`library (Taro's conflicted copy 2026-12-22) (1).json`. A copy held by an interrupted `set-aside` (`<name>.set-aside-<pid>-<ms>`)
keeps the mark of its name. Users rarely give such names. OneDrive's `-<computer name>` and Box's
`(<address>)` look like names that a user gives (`library-thesis.json`), so they are not marked.

See: `src/features/conflict-copies/names.ts`

## Verdicts

| Verdict | Test, in this order | Named on every command |
|---|---|---|
| `known-state` | Its SHA-256 is the library's, or the hash in the name of one of this computer's backups, except those from a merge of it that was undone ("After the merge"). See below | No |
| `unreadable` | Not JSON: damaged, cut off, empty, or still being written by the client | Yes, unless ignored |
| `not-a-library` | JSON but not an array, or a name not marked by a client and too few of its references in the library (below): another library kept beside it | No |
| `has-changes` | Anything else | Yes, unless ignored |

A `known-state` need not be merged after an ordinary conflict, so no command names it, and `merge` takes it only if the
user names it. But **a change in it can be missing**: the backups say that the library had it, not that the library still
goes on from them. If a sync client has put another version in the place of the library since, a change made here can be in
a backup only. Then the user can put the version from the client's version history beside the library and merge it by its
name ("A known state that is named"). `ref conflicts` says so (#215).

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

`conflict-copies.json` in the library's backup directory (`backup.directory`, also with `--no-backup`) keeps for each
candidate its size, mtime, hash, verdict, whether it is like the library, and the marks of `ignore` (by content or by
name) and `merge` (the content that was merged); and the records of merges ("After the merge"). A candidate whose
size and mtime are unchanged is not read again; one whose content is unchanged is not judged again, except that its
hash is compared with the library's and the backups' each time: a copy whose content the library has taken over
becomes `known-state`. A verdict made while the library has no references is not kept: a library not yet synced to
this computer can still get them. Entries of files that are gone are dropped, except marks on a content (ignored,
merged): a mark to ignore a name goes with its file, since a client may give the name to a new copy. A file that is
there but cannot be examined or read at the moment (`lstat` or the read fails with anything but ENOENT) keeps its
entry, and a folder that is missing (a drive not mounted) changes nothing. A search that saves keeps, for a file that
it did not see, an entry that another command made or changed since the search read the cache (such as a mark set by
`ignore --by-name` on a file that came back after the search listed the folder). A cache that cannot be read is
empty; one that cannot be written is not an error.

The marks belong to `ref conflicts ignore` and `merge`. The cache is changed under the library's lock
(ADR-018), on the cache as it is then: a search takes the marks from it, and `ignore` changes only the mark of
its file, keeping the verdict that the search saved (or none, such as one made while the library was empty). Only an
`--undo` of a merge drops the verdict, as it can rest on that merge.
So a search, an `ignore` or an `--undo` running at the same time lose nothing of each other. While it waits for
the lock, `ref conflicts` and its subcommands tell so on stderr after 2 seconds, as writes do. The notice does
not: it stops waiting once the lock has not changed hands for 2 seconds (longer if other commands keep taking
turns with it) and leaves the verdicts to a later command. The cache is written
through a temporary file; such files older than an hour, left by processes that died, are deleted after each
write.

See: `src/features/conflict-copies/find.ts`

## Notice

Every command that loads the library through `createExecutionContext()` (all but `config`, `completion`,
`conflicts` and `--help`) writes one warning per copy with changes, or unreadable, that is neither ignored nor
merged, to stderr, before any TUI starts:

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
ref conflicts merge [files...] [--dry-run] [--yes] [--prefer library|copy] [--allow-removals]
                    [--base <file> | --no-base] [--keep] [-o text|json]
ref conflicts set-aside [files...] [--force]
ref conflicts ignore <files...> [--by-name] [--undo]
```

A file is a name in the library's folder, or a path (it contains `/` or `\`). It is matched exactly (in NFC),
and otherwise without case, as on the file systems of Windows and macOS. One that is not a candidate, or that
matches more than one without case (the error names them), is an error, and nothing is done.

If the library cannot be loaded, `merge`, `set-aside` and `ignore` change nothing, give its error and exit with 4.

### `ref conflicts`

Lists the candidates, oldest first, with verdict, `merged`, `ignored`, `ignored by name` or `no longer ignored by
name`, local modification time and size, lined up by terminal columns (names can hold wide characters), and what can
be done. For a copy with changes that is: `merge --dry-run`,
then `merge`, or `set-aside --force` to discard them; for a merged one, `set-aside`; for a file that the user named and keeps there on purpose, such as another
library, not that, but `ignore --by-name`; for a copy with a name marked by a client, never that, but giving
the file a name of one's own or `set-aside`. `-o json`:

```json
{
  "library": "/path/library.json",
  "copies": [
    { "name": "library-PC.json", "path": "/path/library-PC.json", "verdict": "has-changes",
      "ignored": false, "ignoredByName": false, "nameMarkLapsed": false, "merged": false, "size": 4523011, "modified": "2026-12-22T01:31:00.000Z" }
  ]
}
```

Without candidates: `No conflict copies beside <library>.` Exit 0; 1 for an unknown format. If the library
cannot be loaded, the copies are still listed (one may be its good version), with advice to restore the library
from a backup rather than to set aside or ignore, which cannot be done then; its error is given and the exit
code is 4, as with `ref list`.

### `ref conflicts merge`

Without files: all copies with changes that are neither ignored nor merged. Each copy whose merge is recorded is named on
stderr with the advice about undoing ("After the merge"), whatever its verdict. A file that is named is merged also
if it is ignored, or in a known state (below); one that is the same as the library now or merged already has nothing to
merge (said on stderr, exit 0); an unreadable one and one that is `not-a-library` are refused (exit 1), since references
that another library does not have could be removed. If that is because the library is empty, the message advises to restore a backup.

1. **Plan**, without the lock: read each copy, choose the common ancestor, merge. The copies are planned oldest
   first, those in a known state after all others, each into the library as the ones before leave it
2. Print the plan (with `-o json`, at the end). It names **everything that is dropped, of either version** (below)
3. If a merge would drop many references without `--allow-removals` (below), or a conflict has no decision and
   cannot be asked about, write nothing for any copy and exit with **2**, also with `--dry-run`.
   Otherwise `--dry-run` ends here, with 0
4. **Ask** about each conflict, in a terminal ("Questions about conflicts"), and print the plan with the answers. Then
   **confirm**, once for all copies (below)
5. **Write**, one `Library.write()` per copy: the merge runs again on the draft, under the lock. The result must be
   just what the plan says, also what is only kept. So **nearly any write by others since the plan stops the merge**,
   also `ref add` of an unrelated reference, which would be one more that only the library has. Then nothing of this copy
   is saved, what the others wrote stays, the command says so, names the copies merged before, and exits with 1
6. After each write, record the copy as merged, so that it is not named or merged again until its content changes, and
   then **set it aside** ("After the merge"), before the next copy is written
7. Name the backup of the library from before the first copy, to undo the merge, and what is needed after that to
   merge the copies again

| Before writing | Terminal | No terminal, or `-o json` |
|---|---|---|
| Something is dropped | Asks `This drops 2 value(s), 1 reference(s). Merge as shown? (y/N)` | Exit 2, nothing written; `--yes` writes |
| Nothing is dropped | Asks `Merge as shown? (y/N)` | Writes |
| `--yes` | Writes | Writes |

Dropped means: a value, tag or attachment entry of either version is not in the result, a reference is removed or left
out, or gets another id, or a finding or notice of `ref check` goes (below). What several copies of a run drop alike
counts once. An answer other than yes, or Ctrl+C: `Cancelled.`, exit 2. `--yes` stands only for the confirmation, as
with `attach sync` (`remove` has `--force`, and does not ask without a terminal): not for `--prefer`, nor for
`--allow-removals`. If several of them are missing, the message names all. With an open conflict it names `--yes` too,
although nothing may be dropped yet, as the decision drops one of the two values, and advises to look at the plan with
the decision first. In a terminal, what drops nothing is asked too, as the common ancestor is only inferred and the
user has just seen the plan. `--yes` does not stand for the questions about conflicts either: in a terminal they
are still asked.

`--prefer library|copy` decides all conflicts; the other changes of both sides are merged all the same. There is
no last-write-wins. It does not apply to an attachment that both sides describe differently: the library's entry
stays, and this is reported. `--base` and `--no-base` together are refused (exit 1).

An error (an unreadable copy, a file missing, a library that cannot be loaded, unknown options) is told in
words on stderr with exit 1 or 4, also with `-o json`: then there is no JSON on stdout. If only a write fails, the
JSON is printed too, with `status: "failed"`.

See: `src/features/conflict-copies/merge.ts`, `src/cli/commands/conflicts-merge.ts`

#### A known state that is named

`ref conflicts merge <file>` merges it **two-way**, as with `--no-base`, and does not look for a common ancestor. The backup
with its own content would fit best, and differences would be read as changes that the library made since, so that
little or nothing would come from the copy.

- Nothing is removed. References that only the copy has are added, and listed as `Added again` (`wasInBackup`). Tags and
  files are joined. A field with two values, or that only one side has, is a conflict
- So **what was removed from the library since then comes back**, as no one can tell it from what was lost. The plan starts
  with this, and lists the tags and attachment entries among it apart from other values (`Tags and attachments that come
  back`). In the JSON, `base` is `null`
- `--prefer copy` takes the older value of every field that differs, also of those changed on purpose since,
  and removes a field that only the library has
- `--base <file>` decides, if it is given. **A file with just the content of the copy** (compressed or not) **is refused**, exit 1,
  nothing written, for a copy of any verdict: little or nothing would be taken from the copy
- **Nothing to merge**: if it is the same as the library now, or if nothing would be added, asked about or dropped (a
  difference in times alone does not count), stderr says so, exit 0. It is not in the plans, not recorded as merged and
  not set aside; `set-aside` takes it, as any known state. That the library **has all that is in it** is said only of the
  library as it is after the command. If only the copies before it would bring that, and they are not written (`--dry-run`,
  exit 2, an answer other than yes), it says that nothing is left to merge after them
- **With other copies** in one command, each is merged in its own way: one with changes from its ancestor, a known state
  two-way. The known states come **last**, whatever their times: a file from a version history has the time of the
  download. If one came first, the library would have older values when the ancestor of the next copy is looked for,
  and that copy could remove again what has just come back. A two-way merge removes nothing, so it never needs
  `--allow-removals` itself; if another copy needs it, none is written
- Setting aside, `--keep`, the record of the merge and its undoing work as for other copies. As a known state is left out
  without its name, the last step of the undoing names the copies then: `ref conflicts merge <names>`
- One that was merged is reported as such first ("After the merge"). One that is a known state only because of a merge
  that was undone is `has-changes` after `ignore --undo`, and is merged from its ancestor

#### Questions about conflicts

In a terminal, without `--prefer`, `--dry-run` and `-o json`, there is one question for each conflict. Nothing is asked if
the merge would be refused anyway, as `--allow-removals` is missing for one of the copies.

```
Conflict 3/12 in library-PC.json: Smith-2020 "The title of the reference"
  note (not certain which side changed it)
    library: "B" (reference changed later)
    copy:    "C"
Which value should the library have?

❯ The library's value
  The copy's value
  Leave this reference as it is in the library (takes nothing of the copy)
  The library's value, here and in all that follow (9 more in this copy)
  The copy's value, here and in all that follow (9 more in this copy)
```

- **Leave this reference**: the reference stays just as it is in the library. The copy's other changes of it are left out
  too, also what would have been no conflict, and its record of `ref check`. This settles all conflicts of the reference:
  the rest are not asked, and an answer given before for one of them does not count. The plan names the reference, and
  lists all that the copy has otherwise as dropped
- **All that follow** are those of the same copy: in the next one, "the copy's value" is that of another file
- Values are shown as in the plan ("Output"), and the title is cut to 60 characters
- **Several copies** are planned and asked about one after another, as a plan depends on the answers about the copies
  before it. Then all plans are printed again with the answers (`With your answers:`), and confirmed once. If the answers
  bring about that `--allow-removals` is needed for a later copy, the command stops there with 2
- Ctrl+C or Esc at any question, or Ctrl+C before or between them: `Cancelled.`, exit 2, nothing written for any copy.
  A SIGINT that comes while a plan is made is reported only when the event loop goes on, which can be after the question
  has appeared; and one from elsewhere (`kill`) is no key for Ink. So an open question listens to the interruption
  signal, too
- Enter does not answer for the first 0.6 s of a question, nor while it is held, also if its
  repeats arrive together (`ENTER_GUARD`). Before the confirmation,
  what was typed ahead is dropped in the same way, also if nothing was asked before it, so that it is only answered by
  a key pressed after it has appeared

See: `src/cli/commands/conflicts-merge-questions.ts`, `src/features/interactive/select-prompt.ts`, `typed-ahead.ts`

#### After the merge

The copy is moved into the backup directory as by `ref conflicts set-aside`, also without a terminal, and its path is
printed (`Set aside <name>: <path>`; `setAside` in the JSON). `--keep` leaves it beside the library, recorded as merged:
then `set-aside` takes it without `--force`.

| Case | Result |
|---|---|
| The file has changed since the plan, or is gone | It is not touched. A warning on stderr, exit 0. A new content is named again, and can be merged |
| It cannot be moved | It stays, recorded as merged. A warning on stderr, which names both files if it is there under two names, exit 0 |
| Ctrl+C during the write of the last copy, or later | The copy is still recorded and moved, exit 0. In the last milliseconds, after all is saved and printed, Node may have given up its handlers: then the process ends by the signal (130 in shells). A second one ends the command at once |
| The command ends between the write and the record of it | The library has the merge, but the copy is named again. Merging it again loses nothing, but asks again about the conflicts that were not decided for the copy |
| The command ends between the record and the move | The copy stays, recorded as merged: nothing is asked twice. Also if it is left under the name by which `set-aside` holds it: the record of its original name counts for it |

**Undoing**: the output gives all steps, in this order, with the names of all copies of the run:

1. Decompress the backup from before the run over the library
2. Decompress each copy that was set aside back into the folder of the library, under its own name
3. `ref conflicts ignore --undo <names>`: only this tells `ref` that the merge was undone. Nothing is inferred from the
   backups: the same content twice among them can come from many other things
4. `ref conflicts merge`, with the names if one of them is a known state

The paths and names are given as arguments for a shell ("`ref conflicts ignore`"). A path that cannot be given so is
shown without quotes, and characters that are not seen by their numbers. The JSON has the paths as they are.

For this, the cache has a **record of each merge** (`merges`): the copy's hash; the **origin** of its run, which is the
library's hash before the first write, and the time of the latest backup then (`since`); and the library's hash after the
merge (`result`). It stays when the copy is set aside. `--undo` sets the time (`undone`) in all records of this content,
and drops the saved verdict. It can be given again, which is needed if it came before the backup was restored; the output
says so if the library is not the origin. From then on, **for a copy with this content only**:

- Backups made after `since` and until `undone` do not make it a `known-state`, and are no candidates for the common
  ancestor. Later ones count as usual
- The backup of the origin that the run made is a candidate only once the library has changed again, so that the merge
  asks the same questions and gives the same result as the first time
- While the library **is** the origin (the same hash, and not that of `result`), all backups after `since` are left out,
  whatever `--undo` has told

While a merge is recorded and not undone, **a copy with that content counts as merged**, whatever its name and verdict,
also if a sync client brings it back after it was set aside: no command names it, `ref conflicts` shows it as `merged`,
and `set-aside` takes it without `--force`. **Not if the library is the origin**: then what came from the copy is
certainly not in it, so the copy is named again and is no `known-state`. In both cases `merge` does not merge it: it says
that it was merged already, and that `ignore --undo` comes first if a backup was restored since, or if a sync client has
replaced the library again (then no backup need be restored). Otherwise the states from the
merge would make the library look as if it had undone the changes of the copy.

Limits:

- If the library was restored without `--undo` and has changed since, no command but `merge` names the copy, and one with
  just the content of a backup is a `known-state` that `set-aside` without files takes (it is kept, compressed)
- After many writes between the merge and its undoing, or with few generations, the backup of the split can have been
  thinned out: then an older ancestor is used, which can ask more
- Only the latest 200 merges are recorded. `--undo` of an older one takes back only the mark of a copy that is still there

See: `src/features/conflict-copies/merge-records.ts`

#### Common ancestor

The backups are the states that the library had on this computer. The state from which both versions were made is the
**split**. Either version can be the copy:

- the other computer's version; or
- **this computer's own**: a sync client (OneDrive, Dropbox, Nextcloud) renames the version of the computer that
  synced last, and puts the other one in its place

The backups are **not one line of versions**. After a version that came by sync, and after a merge, they go on with
something that was not made from the backup before it. So an older backup need not be an ancestor of a newer one, or
of the copy. A backup can also have a change that one of the two versions never had; taken as the ancestor, it makes
that version look as if it had undone the change.

- For one version, the split is **the oldest backup from which it differs in the fewest references**: what the
  version did not change is in it as it was at the split. A reference differs if its content or its
  `custom.timestamp` does, or if only one of the two has it (unless the other version does not have it either)
- This is looked for **from the copy**, then, among that backup and the older ones, **from the library**, then
  again from the copy, and so on **until both give the same backup**
- Candidates: backups made until the copy's mtime, and the next one if no reference in it was changed after that
  mtime, as the time of a backup is when its content was *replaced*. The newest 10 are looked at, and older ones
  while the oldest of these fits best
- **States can be missing everywhere**, also among the newest backups: a version that came by sync, an edit in a
  text editor and a write with `--no-backup` are replaced without a backup. So a backup is only taken if it does
  not look later than the split: no reference in it was changed after the version's, and the version has all that
  changed since the backup before it. Otherwise the backup before it is tried. The oldest one is not taken if it
  looks later, or if there are `max_generations` backups, so that older ones may have been deleted
- What the **oldest** backup has already cannot be compared with a state before it. A reference that is still like
  that in the ancestor is not used, but merged as if both sides had added it, if a side does not have it like that
  and it was changed after all that this side is known to have from the ancestor
- **No common ancestor** if the backup and the copy, or the backup and the library, share too few references:
  less than half of the smaller of the two (one, if that has fewer than 5), as in "Verdicts". An example is a
  computer on which `ref add` ran before the library had been synced to it
- None left, or `--no-base`: a **two-way** merge, which removes nothing. `--base <file>` (a name in the library's
  backup directory, or a path; compressed or not) is taken without these checks, unless it has just the content of the
  copy: that is refused

See: `src/features/conflict-copies/base.ts`, `similarity.ts`

#### What older backups say

A side that differs from the ancestor, while the other side does not, would normally be the one that made a change.
But if a backup **older** than the ancestor differs from the ancestor there, the side may come from that one, and
never have had the change that the ancestor has. Then it is not taken for a change:

- A field: a **conflict** (`isUncertain`), if **any** older backup has a value other than the ancestor's, not only if the
  side has just that value: the side can have changed the field itself after it had missed the change
- A tag or an attachment entry: it stays, and is listed (`keptElements`)
- A reference that the side does not have, while an older backup does not have it either, or has it with other values:
  it stays, and is listed (`kept` with the reason `unseen`)

The cost is a question or a kept reference where the side really went back to an earlier state.

#### What the times say

Each change that `ref` makes gives the reference the time of the change (`custom.timestamp`). It never decides which
value is right. It shows where the common ancestor may not be the split for a reference, and then a field of
which only one side differs from the ancestor is a **conflict** (`isUncertain`) instead of being taken, and of tags and
attachment entries all stay that either side has (`keptElements`):

- The reference of the side that differs is **not later** than the ancestor's: that side cannot simply have changed
  it. The ancestor may have a change of the other side
- The reference of the *other* side is as in the ancestor, but **later**: it was changed and changed back, or it undid
  a change that is not in the ancestor

| Case | Treatment |
|---|---|
| Clock of one computer behind, so that a real change is not later than the ancestor | A conflict that would not be needed; nothing is lost |
| Changed by another program or in a text editor, which leaves the time as it was | Mostly the same. **It can be lost**: see "What is not promised" |
| The ancestor's reference has no uuid in the file | No time to compare (`ref` never wrote it): merged by the rules below only |
| A side's reference has no uuid, but the ancestor's has one | Not later: a conflict |
| No `timestamp`, but a uuid | `created_at` counts as the time, as everywhere |

#### Many removals

What a file lacks looks like removed. So nothing is written (exit 2, also with `--dry-run`) if references would go and

- the version without them has less than half of the other one's references (`unlike`), or
- they are more than a tenth of the version that has them, and more than 5 (`many`); or
- they are half of it or more, and more than one (`many`)

The numbers are `MAX_REMOVALS` in `src/features/conflict-copies/merge.ts`. The removals of **all copies of a run**
count together, for the library against its size at the start of the run. If one copy is over the limit, none is
merged.

This holds for references removed from the library, and also for references of the copy that are left out because
the library does not have them (`omitted`): the library can be the small one, if another computer's version took its
place. The number and the ids are told. `--allow-removals` accepts them. A merge that drops nothing is not stopped,
however little the copy has in common with the library.

#### Rules

References are matched by `custom.uuid`, and by `id` where a version has no uuid in its file. So a library to which
both computers gave uuids of their own is matched through a backup without uuids; without such a backup its
references are taken for different ones, and all of the copy's are added (`--dry-run` shows it). A field is a
top-level CSL field, or one key of `custom`.

| Situation | Result |
|---|---|
| Field changed on one side, or on both to the same value | That value |
| Changed on both to different values, or changed and removed | **Conflict** |
| `custom.tags`, file list of `custom.attachments` | Additions and removals of both sides; in doubt (above), all that either side has |
| `custom.tags` or the file list only in another order | No difference: the library's order stays, nothing is written |
| `custom.check` | **Never a conflict**: the record with the later `checked_at` (the library's if none is later), or the only one there is, since `ref check` can be run again. Taken as a whole, and only counted in the plan (`checks`), unless a finding or notice goes: see "Records of `ref check`" |
| A file that both sides describe differently (label, role) | The library's entry, reported |
| Attachments of both sides in different folders | One conflict for `custom.attachments`: the lists cannot be joined |
| Attachment entry removed on one side, changed on the other | The entry stays, reported (`keptAttachments`) |
| `custom.superseded_by`, `superseded_reason`, `superseded_at` | One field, `custom.superseded_by`: its value in a conflict is an object of the three |
| The merge leaves a `superseded_by` whose successor is missing, or a circle | Kept, reported (`successorProblems`), unless the library had it before |
| `custom.uuid`, `custom.created_at` | Those of the library |
| `custom.timestamp` | The later one |
| Reference added on one side | Added. If another reference has its id, it gets a new one as in `add`, reported |
| On both sides with the same uuid, but not in the ancestor | Merged two-way: both have it from a state that the ancestor is older than |
| Added in the copy, and a duplicate of one in the library | Both stay, reported for `ref duplicates` |
| Removed on one side, unchanged on the other | Removed, unless an older backup makes it doubtful (above). Attached files are left alone |
| Removed on one side, changed on the other (also if only its `timestamp` is later) | Kept with the changes, reported (`kept` with the reason `changed`) |
| In the copy only, not in the ancestor, but in another backup | Added; the output says that it may have been removed from the library (`wasInBackup`) |
| Two-way: on one side only | Kept |
| Two-way: same reference, a field differs or only one side has it | Conflict; tags and files are joined |

`uuid`, `created_at` and `timestamp` do not count as changed fields. A later `timestamp` alone still keeps a reference
that the other side removed: it was changed, and the change undone. Where only the `timestamp` is later in the copy,
the reference is listed as such, and not counted as changed. If a `custom.superseded_by` of the copy holds a uuid that
the library does not use for that reference, it is translated. The merge is refused (exit 1) if a uuid occurs twice in
the library or in the copy, or if an id would occur twice in the result; the message for the latter names the uuid of
the library's reference, for `ref update --uuid`.

Of lists, some rare cases are not told apart:

- Two attachment entries with the same file name, which only an edit by hand makes, are looked up by the name: if one
  of them goes, it can be missing in the plan
- The order of the files matters where `attach get` or `attach open` takes the first one of a role. The library's order
  stays, and that the copy has another is not said
- A tag that is there twice counts as one: the library's stay as they are, and one that only the copy has, twice, is
  added twice

See: `src/features/merge/` (`mergeLibraries()`, `Merge` in the library API)

#### Records of `ref check`

`custom.check` is taken as a whole from one side, with its `unverified`, `identifiers`, `sources` and `kept_from`. The
later check need not have looked at everything: a service can have failed, or `--no-metadata` was given, which the
record does not say. So a reference is listed with what the other record has and the one taken lacks
(`droppedFindings`, `droppedNotices`). This counts as dropped, and needs the confirmation:

| In the record left out | Not listed if |
|---|---|
| A finding about the work: `retracted`, `withdrawn`, `removed`, `partially_retracted`, `concern`, `version_changed`, or any type not known here | The record taken has one of the same type with the same DOI of the notice or new version. If just one of them has a DOI (PubMed gives none), the type is enough; if none has, the message must be the same |
| `metadata_mismatch`, `metadata_outdated` | The result has other values in all fields that it names, or another DOI or PMID; or the record taken has a finding about the metadata too, of a comparison of its own (no `kept_from`) or with all these fields |
| A notice, such as a correction | The record taken has one of the same type and DOI |
| `unverified` | Always: it finds nothing |

If the two checks were of different works, nothing in the one stands for something in the other: what both
`identifiers` have of DOI and PMID must be the same, and at least one must be in both. Records without `identifiers`
(0.39.0 or before) count as of the same work.

The plan advises `ref check --days 0 <id>`: without `--days 0`, a reference that was checked in the last days is
skipped. A finding about the metadata is also listed if the later check did compare and found the record corrected at
the source, as this looks the same as `--no-metadata`.

See: `src/features/merge/check-records.ts`

#### Output

Text, for each copy: its common ancestor; conflicts without a decision, with both values and the side whose reference
was changed later; what is dropped; then, apart from that, what drops nothing (values that only one side has,
references added, kept or only in the library); then what to check (likely duplicates, kept tags, successors). All are
listed, none is cut off. Only the number is given for records of `ref check` (all references whose record is not the
same on both sides, also if only one side has one), and where nothing but `custom.timestamp`, or `uuid` and
`created_at`, differ.

```
library-PC.json:
  Common ancestor: backup of 2026-12-22 10:31 (/cache/20261222T013100000Z-0123456789ab.json.gz); the copy differs from it in 2 reference(s)
  Values that are dropped: 2
    Smith-2020 title
      taken:   "C" (copy)
      dropped: "B" (library)
    Lee-2019 custom.tags review
      taken:   (none) (library)
      dropped: "review" (copy)
  Nothing is dropped by the following
  Added: 1
    Doe-2021a
```

The dropped values are found by **comparing both versions with the result**, not from the reasons of the merge: so a
choice that is wrong because the ancestor was is shown like any other.

- A value of more than 200 characters is cut to the part around the first difference, and marked `(shortened, N
  characters)`, with `; it differs further on too` if that is not the only one
- If two values look the same or nearly, such as `é` as one character and as two, other spaces, dashes or Cyrillic
  letters, the characters that differ are given by number: `Caf<U+00E9>` and `Cafe<U+0301>`
- Texts from files are tidied for the output (`src/utils/printable.ts`): each entry is one line, with characters that
  are not visible given by number, in JSON as `\uXXXX`
- A conflict decided by `--prefer` (or `by your answer`) is marked, also where the other side does not have the field, so that nothing is dropped
- With several copies, a first line says that they are merged one after another: each plan is for the library as the copies
  before it leave it. So a reference can be in several plans, a value can be under an id that a later copy changes, and
  a reference left out for one copy can be added from the next

`-o json` has all, in full:

```json
{
  "library": "/path/library.json",
  "dryRun": false,
  "backup": "/cache/20261222T093000000Z-ba9876543210.json.gz",
  "copies": [
    { "name": "library-PC.json", "path": "/path/library-PC.json", "status": "merged",
      "base": { "path": "/cache/20261222T013100000Z-0123456789ab.json.gz", "time": "2026-12-22T01:31:00.000Z", "differences": 2 },
      "setAside": "/cache/conflict-copies/20261222T093001000Z-library-PC.json.gz",
      "updated": [{ "uuid": "...", "id": "Smith-2020", "fields": ["title", "custom.tags"] }],
      "added": [{ "uuid": "...", "id": "Doe-2021a" }],
      "needsAllowRemovals": false, "needsYes": true,
      "droppedValues": [{ "uuid": "...", "id": "Smith-2020", "field": "title", "droppedFrom": "library", "dropped": "B", "taken": "C", "isConflict": true }],
      "filledValues": [{ "uuid": "...", "id": "Smith-2020", "field": "note", "missingFrom": "copy", "taken": "n" }],
      "checks": [{ "uuid": "...", "id": "Lee-2019", "takenFrom": "copy", "taken": {}, "dropped": {},
                   "droppedFindings": [{ "type": "retracted", "message": "..." }], "droppedNotices": [] }],
      "timeOnly": [], "otherIdentity": [],
      "removed": [], "omitted": [], "kept": [{ "uuid": "...", "id": "Lee-2019", "removedFrom": "copy", "reason": "unseen" }],
      "renamed": [{ "uuid": "...", "id": "Doe-2021a", "originalId": "Doe-2021" }],
      "onlyInLibrary": [],
      "duplicates": [{ "uuid": "...", "id": "Doe-2021a", "type": "doi", "existing": { "uuid": "...", "id": "Doe-2021" } }],
      "attachmentDifferences": [], "keptAttachments": [], "successorProblems": [],
      "keptElements": [{ "uuid": "...", "id": "Smith-2020", "field": "custom.tags", "name": "review", "missingFrom": "copy" }],
      "conflicts": [{ "uuid": "...", "id": "Smith-2020", "field": "title", "base": "A", "library": "B", "copy": "C",
                      "later": "copy", "resolution": "copy" }] }
  ]
}
```

`status`: `merged`; `conflicts` (without a decision); `removals` (needs `--allow-removals`; `needsAllowRemovals` and
`refusedRemovals`, with `reason`, `fromLibrary`, `fromCopy` and, for copies before it in the run, `before`, tell it
also beside conflicts); `unconfirmed` (needs `--yes`); `failed`; or `planned` (not written, because of `--dry-run` or
because another copy has conflicts or failed). `needsYes` is true wherever something is dropped or a conflict is open,
whatever the status. `setAside` is the path of the copy after its merge; it is absent with `--keep`, and if the copy could
not be moved. A dropped value has `name` for a tag or a file, no `taken` if the result has nothing there, and
`isConflict` if `--prefer` decided it, as has a filled one. `backup` is the library from before the merge; it is there
only after one, and not with `--no-backup`. `base` is `null` for a two-way merge. A conflict has `isUncertain` if only
one side differs from the ancestor (above); in it, `base`, `library` and `copy` are absent where the field is, and
`resolution` as long as there is no decision.

#### What is not promised

The common ancestor is inferred: nothing records from which state a version was made. Two property tests show how well
this works; `MERGE_HISTORIES=1000` runs that many histories for each condition and prints counts:

Both also check that the plan names every value of either version that is not in the result (`unshown`), in all
histories.

- `merge-histories.test.ts`: one conflict of two computers, with the copy as the other computer's version and as this
  one's, and with backups complete, thinned, missing at random or without the split
- `sync-histories.test.ts`: two or three computers in a synced folder, up to three conflicts one after another, copies
  merged on several computers and several in one run, with 100 and with 8 references. A backup of every write

So the merge can still choose the wrong value. **It does not do so without a word**: whatever is dropped is in the
plan, with the value taken, and is written only after a yes. Known cases in which the merge does not ask as for a
conflict, but only lists the choice:

- **A value that a side set back** to what the ancestor has looks unchanged, and the other side's value is taken. The
  side can have done that by an edit (after `x`, `y`, `x` again), or by the decision of an earlier conflict. It needs an
  ancestor older than the split, or one that does not know of the earlier decision. Issue #206 (a record of the changes)
  would close it
- **A change made in a text editor can be lost.** It leaves the time of the reference as it was, and no backup. If it is
  the first change after the split, no backup has the state of the split, and all of them have the change already: then
  it looks as if the other side had undone it
- **A removal can come back**: with an older ancestor, a tag, file or field that one side removed looks like an addition
  of the other. It is listed under what drops nothing; a reference that a backup has, as `Added again`
- If both sides made the same change and one then changed it again, that last value can be taken without a conflict
- With `--base`, the file is taken as the ancestor as it is: what older backups say is not looked at
- With `--yes`, nobody sees the plan before the write. Its output still has all, and the backup is named

And without a loss: a clock that is wrong hides what the times tell, or makes needless conflicts; a reference added or
changed shortly before the split can become one too.

### `ref conflicts set-aside`

Without files: all copies in a known state, as their content is in a backup already, and is kept
compressed (`No copy in a known state to set aside.` on stderr if there are none, exit 0). A merged copy only if it is named. Other copies only with `--force`; without it, each is named on stderr, nothing
is done, exit 1.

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

Marks each copy in the cache, with its hash: it is no longer named until its content changes, also while the file is
away for a while. With `--by-name`, it is no longer named whatever its content, until `--undo`, `set-aside` or the
file is gone: for a file that the user named and keeps there on purpose, such as another library. It is refused (exit
1, nothing marked) for a name marked by a client, which the client reuses for new copies; the error offers giving the
file a name of one's own, or `set-aside`. A name mark stops holding, and the file is named again (`no longer ignored
by name`), once the file is like the library while it was not when ignored: a client may have reused a name such as
`library-<computer>.json` for a copy. Ignoring it by name again renews the mark for its present state. `--undo` takes
both marks back, also given with `--by-name`, and tells that a merge of the copy was undone ("After the merge"). A
command suggested in a message gives a name so that it can be pasted into a shell:

- Bare if no shell needs quotes for it, otherwise in double quotes (`"library (Taro's conflicted copy).json"`)
- In single quotes if bash, zsh or PowerShell would expand something in double quotes: `$`, a backquote, `!`, `"`, on
  POSIX `\`, on Windows `\\`. Apostrophes are doubled in these on Windows, for PowerShell
- As `<file>`, with the name after it, where it cannot be pasted into every shell as it is: a name with characters that
  are not seen or with `“`, `”` or `„`; and of those in single quotes, one with an apostrophe or `‘`, `’`, `‚`, `‛` on
  POSIX, and one with `&`, `|`, `<`, `>`, `^` or `%` on Windows

The marks are kept on this computer only. A name that is no copy beside the library is an error (exit 1); with
`--undo`, it says that a copy that was set aside has to be put back first. stdout: `Ignoring
<name> until it changes.` / `Ignoring <name> by name, whatever its content.` / `No longer ignoring <name>.` / `<name>
no longer counts as merged, and can be merged again.`

See: `src/cli/commands/conflicts.ts`
