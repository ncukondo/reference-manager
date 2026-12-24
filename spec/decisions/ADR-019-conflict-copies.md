# ADR-019: Find and Merge Conflict Copies Made by Sync Clients

Date: 2026-12-22

## Status

Accepted (issue #136). Implemented in the steps of section 6; step 1 first.

Amended 2026-12-23 with step 2 (review of #202): the choice of the common ancestor, removals and what the times say, in
section 3. The first rule for the ancestor lost changes without a word. Also decided by the user then: everything that a
merge drops is shown and confirmed before the write (row 8 of the decisions, "Before writing" in section 3).

Step 3 (2026-12-23) adds two answers to the questions about conflicts: one side's value for this conflict and all that
follow in the copy. The plan is shown again with the answers before the confirmation. Each merge is recorded, and `ref
conflicts ignore --undo` tells that it was undone (section 3, review of #211).

Amended 2026-12-24 (#215): a change in a `known-state` can be missing from the library, if a sync client has put another
version in its place. So such a copy can be merged, two-way, if the user names it ("Known states", section 3).

## Context

ADR-018 keeps every change between `ref` processes of one account. Outside it (section 6): two PCs write the
same library before the sync client has passed the first change on. The client then keeps one version as the
library and renames the other into a conflict copy beside it. `ref` never looks at such a copy, so the changes
in it silently stay out of the library, and the user rarely notices the file.

What exists today:

- `src/features/merge/three-way.ts` (`threeWayMerge()`) is called from nowhere. It resolves a field changed on
  both sides by the reference's `custom.timestamp` (last write wins), treats `custom` as one field and never
  reports a conflict in it, drops a reference that one side removed and the other changed, and invents a base
  of type `article` for references added on both sides.
- `spec/features/write-safety.md` describes a merge, `--prefer`, conflict files and exit code 2 that were never
  connected (ADR-018, section 7).
- Backups (`src/utils/backup.ts`) are the states of the library file that **this PC** replaced, gzip files in
  the local cache, named `<UTC time>-<12 hex of SHA-256>.json.gz`, at most 50, thinned to one per hour after
  the newest 10. They are not synced, so each PC has its own history.
- Exit code `2` already means "stopped without a change because a decision is missing" (`Cancelled.` at a
  prompt, `spec/architecture/cli.md`).

### How sync clients name conflict copies

| Client | Copy of `library.json` | Source and how sure |
|---|---|---|
| OneDrive | `library-DESKTOP-1AB2C3D.json`: `<stem>-<computer name><ext>`. The computer name is anything the user chose, in any script | University IT and Microsoft Q&A; no Microsoft page states the rule [1][2][3] |
| Dropbox | `library (Taro's conflicted copy 2026-12-22).json`: user name, label, date. **The label is translated**: the Japanese help names it 「競合したコピー」 | Official help [4][5] |
| Google Drive for desktop | Not documented by Google. Third parties report a `[Conflict]` mark or a numbered name; files it cannot upload go to a `Lost & Found` folder outside the library's folder | Weak [6][7] |
| iCloud Drive (Mac) | `library 2.json`, then `library 3.json` | Apple TN2336 (new-file conflicts) [8] |
| iCloud for Windows | `library (1).json` reported | Forum reports [9] |
| Box Drive / Box Sync | `library (user@example.com).json` | Box support article (Box Sync), community posts for Box Drive [10][11] |
| Nextcloud / ownCloud | `library (conflicted copy 2026-12-22 093612).json`. Not uploaded by default, so only the PC that met the conflict has it | Official manual [12] |
| Syncthing | `library.sync-conflict-20261222-093612-ABCDEFG.json` (device id at the end in newer versions) | Official docs and FAQ [13][14] |

What they share: the copy **starts with the library's stem, then a separator** (`-`, `_`, `.`, space, `(` or
`[`), and **keeps the extension**. Beyond that the names differ by client, language, user name, computer name
and version, and two clients (Google, OneDrive) do not publish theirs.

Limits of finding copies by name:

1. **A list of exact patterns will miss copies**: translated labels (Dropbox), arbitrary computer names
   (OneDrive), undocumented clients (Google). So the rule below is broad, and the content decides.
2. **A broad rule matches files the user keeps on purpose**, such as `library-2024.json` or
   `library (old).json`. They are told apart by content (below) and can be ignored.
3. **Copies that are not in the folder are not found**: Google's `Lost & Found`, a client's own conflict
   folder, a copy that a client keeps only in its cloud version history, and a copy that iCloud has not
   downloaded yet (`.library 2.json.icloud`). The README names these.
4. A client that renames the copy with a mark **before** the stem (unknown today) is missed.

## Decision

The user chose these on 2026-12-22, and row 8 anew on 2026-12-23; the sections below follow them.

| # | Question | Decided | Rejected |
|---|---|---|---|
| 1 | Command name | `ref conflicts` with `merge`, `set-aside`, `ignore` | `ref sync-conflicts`, `ref merge <file>` |
| 2 | When to notice | Every command that loads the library | Writing commands only, once a day |
| 3 | Detection | Broad name rule, then a verdict from the content | Exact patterns per client |
| 4 | Merged copy | Moved to the local cache | Renamed in place, kept, deleted |
| 5 | Field changed on both sides | Asked in a terminal; otherwise exit 2 unless `--prefer` | Last write wins by timestamp |
| 6 | Removed on one side, changed on the other | Kept with the changes, reported | Removed, asked |
| 7 | Same paper added on both PCs (different uuids) | Both kept, listed for `ref duplicates` | Merged into one, asked |
| 8 | Not a terminal, no conflicts | Write after printing the plan if nothing is dropped; otherwise exit 2 unless `--yes` (changed 2026-12-23) | Write in any case (decided first), `--yes` in any case |
| 9 | Writes while a copy exists | Go on | Refuse |
| 10 | `three-way.ts` | Replaced | Adapted |

### 1. Finding copies

On each command that loads the library (section 2), `ref`:

1. Reads the names in the folder of the library's real path: **one `readdir`, without file types**.
2. Keeps the names that are not the library's, that after NFC and case folding start with its stem followed by
   one of `-_. ([`, and end with its extension. Names ending in `.tmp` (temporary files of ADR-018) and names in
   the ignore list are dropped. `lstat` only these candidates; a candidate that is not a regular file is
   dropped.
3. Looks up each candidate's `(name, size, mtime)` in a small verdict cache in the library's backup directory
   (`conflict-copies.json`). Only a new or changed candidate is read, once:

| Verdict | Test | Notice |
|---|---|---|
| `known-state` | Its SHA-256 matches the library or the hash in a backup's file name: a state this PC had. It is in a backup, so nothing is lost by clearing it; a change in it can still be missing from the library (section 3, "Known states") | None; `ref conflicts` lists it, and `set-aside` clears it |
| `unreadable` | Not JSON: damaged, cut off, or still being written | Yes, until it becomes readable, is set aside or ignored |
| `not-a-library` | JSON but not an array, or a name not marked by a client and too few of its references in the library (below): another library kept beside it | None |
| `has-changes` | Anything else | Yes, until merged, set aside or ignored |

Either the uuid or the id is enough to count a reference as shared: two PCs that write a library without uuids
give its references different ones (review of #191). A JSON array is a version of the library if:

- its name is **marked by a client**: between the stem and the extension, one of the forms that clients give,
  a client's words in parentheses after a space (Dropbox's `conflicted copy`, `Case Conflict`,
  `Selective Sync Conflict`, `Ignored Item Conflict`, `Unicode Encoding Conflict`, Japanese `競合コピー` or
  `競合したコピー`, Spanish `copia en conflicto`; Nextcloud; Seafile's `SFConflict`), ` [Conflict]` or
  ` [Conflict <n>]` (Google), `_conflict-<date>-<time>` (ownCloud, older Nextcloud),
  `.sync-conflict-<date>-<time>[-<device>]` (Syncthing), ` <n>` (iCloud on a Mac) or `(<n>)` (iCloud for
  Windows, Google), with n of 1 to 3 digits; not the word alone elsewhere, also not in a user's parentheses
  (`library_conflicts_notes.json`, `library (conflict notes).json`). A copy held by an interrupted `set-aside`
  keeps the mark. Users rarely name files so, and such a copy is found whatever it shares, also when all its
  references were replaced; or
- at least half of the smaller of the two is shared; if the smaller has fewer than 5 references, one shared
  reference is enough (third review of #191: in a small library a few replaced references are already half).

Another library in the same folder (`library-thesis.json`) that shares a reference or two with a library of
some size is `not-a-library` (second review of #191). The smaller, not the larger, because a copy from a PC
that imported or deleted many references must still be found: a missed copy loses changes, while a false one
costs one `ignore --by-name`. One shared uuid is not enough, since a reference copied into another library keeps
its uuid.

**Missed**: a copy whose name a client does not mark (OneDrive's `-<computer name>`, Box's `(<address>)`, which
look like names that users give) in which the other PC replaced more than half of the references that both
had, such as 11 of 20 deleted and 10 added, or the only reference replaced. Such a copy is `not-a-library`:
listed by `ref conflicts`, but not named on every command. Weighed and rejected:

- *Counting the references of this PC's backups too.* A reference that the copy shares with an earlier state
  of the library is missing from the current one only if **this** PC deleted it; the missed copies above are
  those in which the **other** PC replaced references, which no state of this PC holds. Where this PC deleted
  many, the smaller-side rule already finds the copy. It would cost decompressing backups for every new file
  that is not a copy, and nothing with backups off.
- *A lower share, such as a third.* It moves the miss from more than half replaced to more than two thirds
  but names more files kept on purpose, for every user; a clearer cut is the client's mark above.

A JSON array is **like the library** if at least half of **the library's** references are in it: a copy of
the whole library rather than a library made from part of it. A mark to ignore by name (`ignore --by-name`, for
a file that the user named and keeps there) stops holding once the file becomes like the library while it was
not when ignored, so a client that reuses the name for a copy (OneDrive's `library-<computer>.json`) cannot hide
it; ignoring it by name again renews the mark. `--by-name` is refused for names marked by a client (the user
renames such a file or sets it aside), and the mark goes with `set-aside` and when the file is gone, since
clients reuse names; a file that is only unreadable for a moment keeps it.

A copy under a name ignored by name in which the other PC deleted more than half of the library's references
is not like the library, so the mark still hides it (fourth review of #191). Decided: accepted. Such a copy
holds deletions, which lose nothing if missed, the edits of the references left, and any references that the
other PC added, which stay hidden as in the missed 11-of-20 case above. For it to be hidden, the user must
have ignored that very name, and the client must have put the copy there without `ref` running while the file
was absent, since the mark goes when a search sees the file gone. Counting the copy's size instead would lift
the mark for every library kept by name that grows. A cached verdict is compared with the library's and the
backups' hashes again on every search, so a copy whose content the library has taken over becomes
`known-state`.

The hash test needs no parsing; parsing (the second test) happens only for a new candidate whose hash is
unknown.

**Cost**: one `realpath` of the library, one `readdir` of its folder and one read of the local cache per command
(to drop the name marks of files that are gone), plus, with candidates, a `stat` per candidate. On a cloud mount the `readdir` is the only network round trip (step 1 measures it; the
folder is listed, not searched). A new candidate costs one read and hash (about 0.05 s for 23 MB) and at most
one parse (about 0.3 s), once.

### 2. Notice

- **When**: every command that loads the library, reading or writing, until the copy is dealt with. Not
  `completion`, `config`, `--help`, nor `conflicts` itself, which shows the list.
- **How**: one warning per copy with changes or unreadable, on stderr, through `reportWarning()`, before any
  TUI starts. stdout, `-o json` and the exit code stay unchanged:

  ```
  Warning: library-DESKTOP-1AB2C3D.json beside the library may be a sync conflict copy with changes that are not in the library. Run 'ref conflicts' to review and merge it.
  ```

- **The command goes on**, writes included. Writing more does not make the merge harder: any backup older
  than the split can still serve as the common ancestor (section 3), and the copy itself is never written by `ref`.

### 3. Merging: `ref conflicts`

```
ref conflicts                         # list copies, their verdicts, and what a merge would do (counts)
ref conflicts merge [<file>...]       # all copies with changes, oldest first, one write each
    --dry-run                         # show the plan; change nothing
    --prefer library|copy             # answer every field conflict that way (non-interactive use)
    --base <backup file> | --no-base  # override the choice of the common ancestor
    --allow-removals                  # merge also if many references go
    --yes                             # write without asking, although values are dropped
    --keep                            # leave the copy in place after merging
    -o json                           # plan and result as JSON
ref conflicts set-aside [<file>...]   # move copies out of the folder without merging (known-state, or forced)
ref conflicts ignore <file>           # stop noticing this file until its content changes
    --by-name                         # whatever its content: a file the user named and keeps there
```

#### Common ancestor (base)

Searched among this PC's backups, since only they hold earlier states. It should not be later than the split on
either side: what a side changed between the split and a later state looks as if the other side had undone it, and
the merge would silently undo it.

The backups are **not one line of versions**. A version that came by sync follows a state that it was not made from,
and so does every state after a merge: the backups hold this PC's own line, then the other PC's version, then the
merged one. So "older" is not the same as "ancestor", and an older base is safer but not safe:

- A base that has a change which one side never received makes that side look as if it had undone the change
- With a base older than the split, something that a side removed looks like an addition of the other side, and a
  field that a side set back to the value of the base looks unchanged

Three rules follow:

1. For one version, the split is the **oldest backup from which that version differs in the fewest references**. It
   is looked for from the copy, then from the library among the backup found and the older ones, then from the copy
   again among those, and so on **until both give the same backup**. Candidates are the backups until the copy's
   mtime and the first one after it (a backup's time is when its content was replaced), the newest 10 first.
2. No backup is trusted to follow directly on the one before it. A backup is taken only if it does not look later
   than the split when compared with the one before; otherwise the search goes back.
3. **Where a backup older than the base differs from it, a side that also differs may never have had the change** that
   the base has. If the other side is as in the base, this is not taken for a change: a field is a conflict, whatever
   the older value is, and a tag, an attachment or a reference stays and is reported. (Until the third review of #202, only
   a side with just the older value counted. A side that had missed a change and then changed the same field itself was
   taken for the newer one. In 1,000 random histories per condition, the looser rule
   makes 4% more conflicts where several follow one another, and 14% more, up to 31%, with a single one.)

If the backup shares few references with the copy or with the library (less than half of the smaller of the two),
there is no common ancestor.

Why not the sum: the first version of this ADR took the oldest backup with the fewest references that differ from the
library *plus* those that differ from the copy, on the assumption that this sum is the same for every state between
the split and the library. It is not: a reference changed on both sides counts once in later states and twice at the
split. A state after the split then won, and changes were lost in 27% to 72% of random histories. Counting from the
copy alone was as wrong, in 72% to 80% of them, where the copy is this PC's own version: OneDrive, Dropbox and Nextcloud
rename the version of the PC that synced last.

The plan names the backup chosen and its count. With `--no-base`, or if there is no common ancestor (backups off, a
different PC, all expired), it merges two-way: see the table.

#### What the times say

There is no last-write-wins, but `custom.timestamp` shows where the base may be wrong for a reference. If only one
side differs from the base in a field, the change is taken only if that side's reference is later than the
base's, and the other side's is not a later one with the content of the base. Otherwise it is a conflict. Clocks that
differ, and most edits in other programs, which leave the time as it was, so cost a question that was not needed. A base
without a uuid in the file has no time, and then this is not checked.

#### Removals

What a file lacks looks like removed, so a small file beside the library, or the first copy of a PC that had not
synced yet, could empty it. A merge that would drop references stops with exit 2, unless `--allow-removals` is
given, if one version has less than half of the other's references, or if it would drop more than a tenth of them
and more than 5, or several that are half of them or more. This applies to references of the library, and to those of
the copy that the library no longer has. The removals of all copies of a run count together.

#### What this cannot find

The base is inferred, as nothing records which state a version was made from. So the merge can still take the wrong value,
also with a backup of every write, where a side **set a value back** to that of the base. Example: this PC sets a field to
`x`, then `y`, then `x` again, and the other PC sets it to `z`; with a base that has `x`, only the other side seems to have
changed it, and `z` is taken. The same if the decision of an earlier conflict set it back. A change made in a text
editor can be taken for an older state where no backup shows the state before it.

These are not told apart from a change of one side, so they are no conflicts. But they are not silent: see "Before writing".

More rules for the choice of the base would not close this. Recording would: for example, how often each PC has changed
a field, kept in the file and so in every copy, tells for two versions which one has seen the change of the other, also
without backups. Issue #206 is about that.

#### Known states

A known state holds nothing new only as long as the library goes on from its own backups. After a sync client has put
another version in its place, a change can be in a backup and not in the library; the user finds the right version in the
client's version history, and it is a `known-state` (#215). Decided:

- **Merged only if named**, without a new warning: after an ordinary conflict a known state is the normal case
- **Two-way**. Its own backup would be the best ancestor, and then little or nothing is taken from it. Another ancestor would have to
  be older than the split of the version that came by sync, which nothing records (#206). The price: what was
  removed since comes back (also tags and attachment entries), and each other field that differs is a question
- **After the other copies** of the command: it would disturb the choice of their ancestors, and they could remove again
  what it brings back. The price: fields that the other copies have changed are asked about
- `--base` with the copy's own content is refused, rather than taking little or nothing

#### Rules

References are matched by `custom.uuid`, as everywhere since ADR-018 (by `id` only where a side has no uuid).
A field is a top-level CSL field, or one key of `custom`.

| Situation | Result |
|---|---|
| Field changed on one side | That side's value; a conflict if the times or an older backup say that it need not be a change of that side |
| Changed on both sides to the same value | That value |
| Changed on both to different values | **Conflict** (below) |
| `custom.tags`, the file list of `custom.attachments` | Set merge: additions and removals of both sides apply. In doubt, as above, all that either side has stays, reported |
| Tags or files only in another order | No difference |
| `custom.check` | The later `checked_at`, never a conflict: another `ref check` gives it again. What only the other one has found is listed ("Before writing") |
| `custom.superseded_by`, `superseded_reason`, `superseded_at` | One field |
| `custom.uuid`, `custom.created_at` | Unchanged. `custom.timestamp`: the later of the two |
| Reference added on one side | Added. If its `id` is taken by another uuid, it gets a new id as in `add` (its attachment folder keeps its recorded name); reported |
| On both with the same uuid, but not in the base | Merged two-way: both have it from a state that the base is older than |
| Added on one side, and a duplicate (DOI, PMID, …) of a reference on the other | Kept, and listed as a likely duplicate for `ref duplicates` |
| Removed on one side, unchanged on the other | Removed; see "Removals". Kept, reported, if an older backup lacks it or has it otherwise |
| **Removed on one side, changed on the other** | **Kept with the changes**, and reported (losing a removal is cheaper than losing edits) |
| Two-way (no base): present on one side only | Kept: whether it was added or removed cannot be known |
| Two-way: same uuid, different values | Every differing field is a conflict, except the set merge above (as a union) |

The result is validated like any write (#142); a uuid or id that would occur twice stops the merge.

#### Conflicts and asking the user

- **Terminal**: after the summary, one choice per conflicting field: the library's value, the copy's (each also for
  all that follow), or leave the reference as it is in the library. Each shows both values and the side with the later
  `custom.timestamp`. Ctrl+C or no answer: `Cancelled.`, exit 2, nothing written.
- **Not a terminal**: with conflicts and no `--prefer`, print the plan and the conflicts (stdout; `-o json`),
  write nothing, **exit 2**. No conflict file is written: it would land in the synced folder and be detected itself.
- `--prefer library|copy` answers all conflicts. There is **no automatic last-write-wins**: one timestamp per
  reference cannot say which field is newer, and the clocks of two PCs need not agree.
- `--dry-run` prints the same plan and exits 0, or 2 if conflicts would remain or `--allow-removals` is needed.

#### Before writing

The base can be wrong, and the merge cannot know. So the user must be able to notice:

- The plan lists **every value, tag, attachment entry and reference of either version that is not in the result**, with
  what is taken instead. This is found by comparing both versions with the result, not from the reasons of the merge. The
  library's value is as often the one dropped as the copy's. What drops nothing is listed apart from it; where only the
  time differs, the number is enough. So it is for `custom.check`, or the changes of users would be lost among those of
  one `ref check`; but a finding such as a retraction, or a notice, that the later record lacks is listed: the later
  check need not have looked for it. One about the metadata is not, if the result has the fields corrected.
- Characters that differ between two values that look the same are given by number.
- **Terminal**: the plan is confirmed before the write; the default is no. `--yes` skips the question.
- **Not a terminal, or `-o json`**: if something is dropped, nothing is written, **exit 2**, unless `--yes` is given.
  Otherwise it is written: requiring `--yes` there too would make scripts give it always, and it would mean nothing.
- Most merges drop something, as each change of one side replaces the other's older value: 70% to 90% of those in the
  random histories. The plan cannot tell these from a wrong choice, so it shows all of them.
- `--yes` stands for the confirmation only. A conflict still needs a side, and many removals `--allow-removals`: that
  guard is against the wrong file, which `--yes` in a script would not notice.
- At the end, the backup from before the merge is named.

#### Within the lock (ADR-018)

1. Without the lock: read the copy (keep its hash), choose the base, compute the plan, ask the questions.
   The answers are stored as `(uuid, field, library value shown, chosen value)`.
2. `Library.write(change)`: the change runs the merge again on the **draft** (the merge is pure and
   synchronous, so it may run more than once). If its result is not what the plan showed, whatever the
   difference, the write stops: nothing is saved, and the command asks to run it again. Like `edit`. In practice
   nearly any write of others stops it, also a new reference, as the plan lists what only the library has.
   What they wrote stays.
3. After the save, outside the lock: set the copy aside (section 4), only if its hash is still the one merged.
   Otherwise keep it and say that it changed.

The backup of step 4 of a write keeps the library as it was before the merge, so one merge can be undone
with the usual restore. The states from the merge are then still among the backups. The user tells of the undoing with `ref
conflicts ignore --undo <file>`: the backups from the merge until then prove nothing about this copy, and are no candidates
for its base. For that, the verdict cache keeps a record of each merge. `ref` does not guess it from the backups: a content
that comes back can also come from a sync client, a failed write or a removed reference.

### 4. After merging

The copy is **moved out of the synced folder**: compressed into `<backup dir>/conflict-copies/<UTC time>-<file name>.gz`
and then deleted from the folder, which the sync client passes on to the other PCs, so they stop seeing it.
The path is printed. The copy is first renamed in its folder, and only that file is checked, stored and
deleted, so a new copy that a sync client puts at its name meanwhile is left alone; if anything fails, it gets
its name back through a hard link, which never replaces such a file; where there are no hard links, it stays
under the name it was held by. The stored file is synced to the disk, never replaces another,
and is read back and compared before the copy is deleted. Those older than `max_age_days` go, but as with backups the newest 10
stay and files dated in the future are left alone, so a clock that jumps ahead loses none.
`--keep` leaves the copy. Its hash is not a backup's, so it would not become `known-state`: it is recorded as
merged in the verdict cache instead, and not noticed again until it changes. The same record covers a copy
that could not be moved, so a second run does not ask the same questions again.

`set-aside` does the same without merging, and forgets the name in the verdict cache, marks included.
The record of a merge stays (section 3): the same content counts as merged also if a sync client brings it back.
`ignore` writes `(name, SHA-256)` to the verdict cache, and `ignore --by-name` the name, with whether the file
was like the library then. The cache is changed under the library's lock, on its state at that time,
so a notice and an `ignore` at the same time lose nothing.

### 5. `three-way.ts` and `write-safety.md`

- **Replace `threeWayMerge()`** with a new pure function in the same module (`src/features/merge/`) that
  follows the rules above, and delete the last-write-wins code and its types (`auto-lww`, `prefer-*`). Of
  the old behaviour almost nothing is kept: field-wise comparison by uuid. Its test file is rewritten from
  the table above.
- `write-safety.md`: "Merge Strategy" and "`--prefer`" are replaced by a short "Conflict Copies" section that
  points here and to `features/conflict-copies.md` (new: names, verdicts, notice, command). Conflict files go.
  "Exit Codes": `2` = "stopped without a change because a decision is missing (a conflict without `--prefer`,
  or a cancelled prompt)", also in `patterns/error-handling.md`. "Timestamp Update" stays.
- ADR-018 section 7 gets a pointer to this ADR.

### 6. Steps

One PR each, with specs, README and shell completion.

| # | Step | Delivers | Accepted when |
|---|---|---|---|
| 1 | Finding and notice; `ref conflicts` (list), `set-aside`, `ignore`; `features/conflict-copies.md` | The user learns about copies on the next command, and can clear `known-state` ones | All names of the table detected; `library.jsonl`, `library.json.broken`, `.tmp` not. A copy whose references the PCs gave different uuids is `has-changes`, so are copies of small libraries sharing one reference and client-marked copies sharing none; `library-thesis.json` sharing 2 of 6 references with a library of 12 is `not-a-library`; a file ignored by name is not noticed whatever its content until it becomes like the library, and not after `set-aside`. One `readdir` per command (counted in a test); no parse on the second run |
| 2 | Merge engine (replaces `three-way.ts`), base choice, `merge --dry-run`, `merge --prefer` (non-interactive), exit 2 | Copies can be merged in scripts and by agents | Table tests; random-history property tests, with the copy as either PC's version, and with several PCs and conflicts one after another; files with few of the references remove nothing without `--allow-removals` |
| 3 | Prompts in a terminal, setting aside after the merge, two-way merge | The full flow for people | Cancelled prompt: nothing written. Concurrent `ref update` during a merge: kept or merge refused, 20 of 20 |
| 4 | README for researchers (what a conflict copy is; clients' own folders such as `Lost & Found`) | A researcher who sees the warning for the first time knows what has happened, and can merge the copy, undo the merge, and bring in a copy from where `ref` cannot look | `README.md` and `README_ja.md` have the same content. All commands and outputs in them were run on a simulated second PC, the undo steps and a copy named `library (1).json` by hand included |

Step 1 alone already turns a silent loss into a visible one.

### Testing without cloud drives

- **Names**: a table test of the matcher with the names of the table above, including a Japanese OneDrive
  computer name, a translated Dropbox label, NFC/NFD and case variants, and the negatives.
- **Simulated second PC**: in a temp folder, write library A with `Library.write()` (real backups in a temp
  backup dir); copy the file to a second folder as "PC B", write different changes there with its own backup
  dir; write more on A; then rename B's file into A's folder as `library-PCB.json`. This is exactly what a
  client does, and both histories are real.
- **Property test**: from a random library, apply random operation sequences (add, update field, tag,
  attach, remove) on two sides; the merge must contain every change of each side unless it is reported (a
  removal may come back if the base is older), and with `--prefer` it must equal applying one side's changes over the other.
- **Base choice**: backups made in the simulation, with the split at a known backup, the copy being the other PC's
  version or this PC's own; also with that backup
  deleted (an older one is chosen, no change lost) and with none.
- **Lock**: reuse the #135 harness: `ref conflicts merge` while other processes run `ref update`.
- **CLI**: `--library` and `--backup-dir` in temp folders; stderr notice present, stdout and `-o json`
  unchanged; exit codes 0/2.
- **Not verified this way**: what real clients do to mtime, to names in other languages, and whether they
  upload the copy (Nextcloud does not). Checked by hand on OneDrive before release.

## Rationale

1. **Nothing is lost silently**: a broad name rule finds copies whatever the client's language, a
   conflict is shown instead of decided by timestamps, and whatever a merge drops is shown before it is written.
2. **Cheap enough for every command**: one directory listing, and content is read only when a candidate
   is new or changed.
3. **Fits ADR-018**: the merge is a change on the draft, so concurrent writes keep working, and the usual
   backup makes it reversible.
4. **Uses what is there**: backups as history, `reportWarning()`, the prompt helpers, exit code 2.

## Consequences

### Positive

- Conflicts become visible on the next command, and both sides' changes can be kept.
- The unused merge code and the never-implemented spec go.

### Negative

- Files kept on purpose beside the library (`library-2024.json`) that share at least half of their references
  with it are noticed until ignored by name or moved.
- One more `readdir` on a cloud mount per command.
- The base is only as good as this PC's backups; with backups off, the merge is two-way and asks more.

### Neutral

- A merged copy leaves the synced folder; it stays in the local cache.
- Conflicts in attachment folders (files, not the library) are out of scope.

## Alternatives Considered

| Option | Why rejected |
|---|---|
| Exact patterns per client | Misses translated and undocumented names |
| Last-write-wins by `custom.timestamp` (`three-way.ts`) | One time per reference, not per field; PC clocks differ; loses a value without saying so |
| Stop all writes while a copy exists | Blocks work for a problem that more writes do not make worse |
| Notice only in `ref check` or once a day | The loss stays unnoticed for as long |
| Write conflict files (`.conflict.csl.json`) | They land in the synced folder and are detected themselves; stdout or JSON serve better |
| Sync the backups (or a history file) beside the library | Would be synced and conflict itself; more data in the user's cloud |
| Rename the copy in place after merging (`library.merged-….json`) | Clutters the synced folder and needs one more name to exclude |

## References

1. University of Windsor IT, "Known Issue: OneDrive duplicate files": https://uwindsor.teamdynamix.com/TDClient/1975/Portal/KB/Article/29832/Known-Issue-OneDrive-duplicate-files
2. Microsoft Q&A, "File Name Suffixed by Computer Name": https://learn.microsoft.com/en-us/answers/questions/259382/file-name-suffixed-by-computer-name
3. Microsoft Support, "Duplicate files in OneDrive": https://support.microsoft.com/onedrive/duplicate-files-in-onedrive
4. Dropbox Help, "What's a conflicted copy?": https://help.dropbox.com/organize/conflicted-copy
5. Dropbox Help (Japanese): https://help.dropbox.com/ja-jp/organize/conflicted-copy
6. Google Drive Help, "Fix problems in Drive for desktop": https://support.google.com/drive/answer/2565956
7. FileRev, "How to Find and Resolve Conflicted Files in Google Drive" (third party): https://filerev.com/blog/find-resolve-conflicted-google/
8. Apple, Technical Note TN2336: https://developer.apple.com/library/content/technotes/tn2336/_index.html
9. Obsidian forum, "iCloud on Windows creates duplicate files": https://forum.obsidian.md/t/icloud-on-windows-creates-duplicate-files/48358
10. Box Support, "Duplicate Files With Email Address Added After Sync": https://support.box.com/hc/en-us/articles/360044193953-Duplicate-Files-With-Email-Address-Added-After-Sync
11. Box Support, file conflict management in Box Drive: https://support.box.com/hc/en-us/articles/360044193873
12. Nextcloud manual, "Conflicts": https://docs.nextcloud.com/server/stable/user_manual/en/desktop/conflicts.html
13. Syncthing, "Understanding Synchronization": https://docs.syncthing.net/users/syncing
14. Syncthing FAQ (v1.0): https://docs.syncthing.net/v1.0.0/users/faq.html
- ADR-018, `spec/features/write-safety.md`, `src/utils/backup.ts`, `src/features/merge/three-way.ts`; issues #135, #136, #137, #142
