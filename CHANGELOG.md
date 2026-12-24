# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.42.0] - 2026-12-24

**After upgrading, run `ref check --all --days 0` once** if you have references with DOIs of JaLC (J-STAGE), DataCite or other
agencies: their metadata was not compared before (Added: #194).

Breaking changes, each described below:

- `ref check` has findings for DOIs of agencies other than Crossref. In `-o json`, their `other_agency` entry can have only the
  part `updates`, `checkedSources` and `sources` can have `agency`, and there is the reason `no_record` (Added: #194)
- `ref conflicts merge` merges the files in a `known state` that a script names, and refuses `--base <file>` with just the
  content of the copy (Changed: #215)
- `ref attach sync` and `ref attach open` exit with 1 instead of 0 in a terminal if the sync fails. `ref attach sync` exits with
  1 also if it left out a file that changed meanwhile, and gives a new file another name if its name is taken (Fixed: #200)
- Library API: `syncAttachments()` returns an error if a name in `renames` is taken (Changed: #200)

### Added

- **`ref check` compares the metadata of DOIs of JaLC, DataCite and other agencies** (#194) with the record of the agency. Before, a
  wrong title, volume or page of such a reference was not found
  - A difference is `[OUTDATED]` or `[MISMATCH]`, as for Crossref. Without one the reference stays `[UNVERIFIED]`, as
    only Crossref publishes updates such as retractions; the message says that the metadata is the same
  - Title, authors and journal are compared only in the language that the reference has, Japanese or not. Fields that the record
    lacks in that language are named (`Not compared: title, author (the record has them only in Japanese)`,
    `notCompared` in `-o json`, `not_compared` in `custom.check`). `--fix` never replaces an English title by the Japanese one or the reverse
  - The type is not compared, nor are the dates of datasets and software
  - If JaLC or doi.org fails, the next run asks again. If it has no record to give, `--days` applies (`no_record` in `-o json`)
  - In `-o json`, the `other_agency` entry has only the part `updates` if the metadata was compared, `checkedSources` and
    the `sources` of a finding can have `agency`, and such a finding has `details.agency`
  - Differences only in notation are also, in all records: spaces next to kana or kanji, the wave dash and the fullwidth tilde, and
    `第61巻` and `22号` for `61` and `22`. A Japanese title that differs only a little, such as `コンピュータ` and `コンピューター`,
    is `[OUTDATED]`, not `[MISMATCH]`
  - References checked within `--days` (7 by default) are skipped: run `ref check --all --days 0` to compare them now. It sends
    one more request for each such DOI, to JaLC at most one per second

### Changed

- `ref conflicts merge --base <file>` refuses a file with just the content of the copy (exit code 1): little or nothing would be
  taken from the copy (#215)
- Scripts that pass all names of `ref conflicts` to `ref conflicts merge`: those in a `known state` were skipped so far, and
  are merged now. With `--prefer copy --yes`, they set fields back to older values, also those just taken from another copy
  of the command. Pass only names with the verdict `has-changes`, or no names (#215)
- Library API: `syncAttachments()` changes nothing and returns an error if a name in `renames` is taken in the folder or in
  the list. Before, it left out the rename with a warning, or recorded the name a second time (#200)

### Fixed

- **`ref conflicts merge <file>` merges a version that the library has had before on this computer** (`known state`), if you
  name it (#215). If a sync client had replaced the library by a version without your changes, the right one from the version
  history could not be merged: `ref` said that nothing in it was missing
  - It is merged without a common ancestor: nothing is removed. References, tags and attachment entries that were removed since
    come back without a question, and the plan lists them. Each other field that differs is a conflict. If the library has all of it, nothing is merged
  - With several files, those in a known state are merged after the others
  - `ref conflicts` no longer says that nothing in such a copy is missing, but how to merge it
- **`ref attach sync` records no name twice** (#200)
  - A new file that was renamed to the name of a missing file got a second entry of that name. Now a name that is taken in
    the folder or in the list, also in another letter case, gets a number: `supplement-mmc1-2.pdf`. The preview and the
    questions show it. The entry of the missing file stays until `--fix` removes it
  - Lists that have a name twice are repaired: if the entries are equal, `--yes` and `--fix` keep one (a terminal asks
    first). If they differ, for example in the label, they are shown with commands that keep one, and none is changed
- **`ref attach sync` tells files that it cannot read from missing ones** (#200)
  - One entry of the folder that cannot be read, such as a broken link, made all files look missing. Now it is named with
    the reason, the other files are read, and its entry in the list is kept, also with `--fix`
  - If the folder itself cannot be read, the command says so with the reason, and changes nothing. Before, it said that the
    folder does not exist, or listed all files as missing
  - A file that changes between the preview or questions and the change itself, or can be read only one of the two times, is
    left as it is and named, and the exit code is 1. In a terminal, `attach sync` and `attach open` also exit with 1 now if
    the sync fails
  - If a file cannot be checked before it is renamed, the message says so in words, and no temporary file is left
- `ref attach sync --fix` removes the entry of a missing file also if a folder has its name. Before, it always ended with
  `changed meanwhile by another command` (#200)

## [0.41.0] - 2026-12-24

Breaking changes, each described below:

- Library API: `Merge.threeWayMerge()` is replaced by `Merge.mergeLibraries()`, which has other arguments, results and
  types (Changed: #136)

### Added

- **`ref conflicts merge`** (#136, ADR-019) merges conflict copies of sync clients into the library.
  It finds the last state that both computers had among the backups and keeps the changes of both: different
  fields of one reference, tags, attachment entries, additions and removals
  - A field that both computers changed to different values is a conflict: both values are shown. In a terminal, `merge`
    asks about each: the library's value, the copy's (also for all that follow), or leave the whole reference as it is.
    Then it shows the plan with your answers. Ctrl+C or Esc cancels, also Ctrl+C before the first question or a SIGINT
    from elsewhere, and nothing is written. Without a terminal, or with `-o json`, nothing is written, and the exit
    code is 2. `--prefer library` or `--prefer copy` decides all conflicts
  - The plan lists every value, tag, attachment entry and reference of either version that is dropped, and what is taken
    instead. In a terminal, the merge asks before it writes. Without one, or with `-o json`, it exits with 2 if something is
    dropped, unless `--yes` is given. At the end it names the backup that undoes the merge
  - Records of `ref check` are no conflict: the later one is taken, and the plan has only their number, unless a finding
    such as a retraction, or a notice such as a correction, would go. Tags in another order are no difference
  - `--dry-run` shows the plan, `-o json` gives plan, conflicts and result as JSON, `--base <file>` names the
    backup to start from, and `--no-base` merges without one
  - The copy can be the version of the other computer or of this one, and there can have been conflicts before
  - If many references would be removed by all copies together, or one version has less than half of the other's,
    nothing is written and the exit code is 2. `--allow-removals` accepts it
  - A field is a conflict also if it is not certain which side changed it. A tag, attachment or reference stays then, and
    is listed
  - The common state is inferred from the backups, so look at the plan: where a change was made in a text editor, or a
    value was set back to an earlier one, the wrong value can be taken, and only the plan shows it (see the README)
  - A reference that one side removed and the other changed stays. Works added on both computers stay as two
    references and are listed as likely duplicates
  - After its merge, a copy is moved out of the library's folder into the backup directory, as by `ref conflicts
    set-aside`, and its path is given (`setAside` in the JSON). With `--keep` it stays, but is not named or merged again
    until it changes; `ref conflicts` and its JSON (`merged`) show it. A copy that changed during the merge stays, too
  - To undo a merge, `merge` names all steps at its end: restore the backup, put the copies back, tell `ref` with `ref
    conflicts ignore --undo <file>`, and merge again, with the same questions and result. The paths and names can be
    pasted into bash, zsh and PowerShell: they have quotes where they need them
- The commands that `ref conflicts` suggests have, in quotes, also most names with a `$`, backquote, `\`, `!`, `%` or `"`
  (#136). A name is still given as `<file>` where it cannot be pasted into every shell as it is
- **`ref check` shows its progress, and keeps its results when stopped** (#210)
  - In a terminal, a line such as `Checking 1234/7783 (about 12 min left)` appears after some seconds, and is removed at
    the end. Without a terminal, or with `--quiet`, nothing changes, nor does the output on stdout
  - Ctrl+C ends the checks, saves the results so far, and shows them with the number of references that were not
    checked (`notChecked` in `-o json`); the exit code is 130. The next run goes on with the others. Before, all
    results were lost. A second Ctrl+C ends the command at once
- Shell completion offers the options of subcommands, such as `ref conflicts merge --<TAB>`, and the values of
  `--prefer`

### Changed

- **`ref check` asks again when Crossref, PubMed or doi.org refuses a request for now** (#210), with status 429 or 503: up to 3 times,
  after the time that the service names, or 1, 2 and 4 seconds. Before, such a reference was `[UNVERIFIED]` until the
  next run. If a service asks for more than a minute, the request fails as before, and one that refuses everything
  for 2 minutes is not asked any more in that run
- `ref add` and `ref check` send requests to PubMed and Crossref 10% slower than these allow, so that fewer are refused (#210)
- **`ref check` does not report differences that are only notation** (#209), such as `Med. Teach.` and `Medical Teacher`,
  `Megan J` and `M. J.`, upper and lower case, `<i>` tags, kinds of dashes, `2016-7` and `2016-7-1`, `13` and `Volume 13`,
  `Cancers` and `Cancers (Basel)`, `Good T.L.` in one field, the dates of the electronic and the printed version. They
  make neither `[OUTDATED]` nor `[MISMATCH]`. A line after the summary has their number, and so has the JSON
  output (`notationDifferences`, for each result and in `summary`)
  - `metadata_outdated` and `metadata_mismatch` that earlier versions saved for such differences go with the next check of the
    reference. References checked within `--days` (7 by default) are skipped, so run `ref check --all --days 0` once to clear
    them now
  - A field that only your reference has, and the remote record lacks, is not reported any more: there is nothing to update it from
  - The question of `--fix` shows each field that an update changes, also those that differ only in notation
- **BREAKING (library API): `Merge.threeWayMerge()` is replaced by `Merge.mergeLibraries()`** (#136). It follows the
  rules above and reports conflicts instead of taking the value with the later timestamp. The types of the old
  function (`ItemConflict`, `MergeStatus`, `PreferOption`) are gone, and `FieldConflict`, `MergeOptions` and
  `MergeResult` have other fields. To move:
  - `threeWayMerge(base, local, remote, options)` is now `mergeLibraries({ base, library, copy }, options)`. Each
    version is an object with `items`; without `base` it merges two-way
  - The option `prefer` is `decide`, a function that gives `"library"`, `"copy"`, `"leave"` (leave the whole reference as
    it is in the library; see `leftReferences` in the result) or `undefined` for each conflict
  - In the result, `merged` is `items`, `localOnly` is `onlyInLibrary`, `remoteOnly` is `added`, `deletedInLocal` is
    `omitted`, and `deletedInRemote` is `removed`. `conflicts` has one entry for each field, with `library`, `copy`
    and `resolution` for `local`, `remote` and `resolved`. There is no `status`
  - A conflict without a decision leaves the library's value in `items`, so check `openConflicts(result)` before you
    save them

## [0.40.0] - 2026-12-23

**After upgrading, run `ref check --all --days 0` once**: an `ok` that an earlier version saved may hide a retraction
or another problem (Fixed: #192 and #199).

Breaking changes, each described below:

- `ref check` has new results. `-o json` and `custom.check` have the status `unverified`, the findings `withdrawn`,
  `removed` and `partially_retracted`, and `notices`; a script that looks only for `retracted` misses the new
  findings, and `checkedSources` has only the sources that answered (Fixed: #192 and #199)
- `ref check` finds expressions of concern by DOI only, not for a reference that has only a PMID (Fixed: #199)
- Organizations are stored as `literal` instead of `family`, from BibTeX, NBIB and DOIs, and are no longer dropped. The
  generated id of such a new reference can differ from before (Fixed: #187 and #205)
- A Japanese name of two parts without a comma is read as family and given name, from BibTeX and RIS (Fixed: #187)
- A `.bib` file or `-i bibtex` input that holds another format fails (Fixed: "BibTeX is read with its format given")
- An RIS record with an empty or unknown type, and an NBIB entry that starts without a blank line before it, become
  references of their own (Fixed: #190 and #187)
- BibTeX output has organizations in braces, particles, suffixes and an `editor` field (Fixed: #187)
- `ref duplicates --fix` exits with 1 instead of 4 if a group cannot be saved (Fixed: #204)

### Fixed

- **`ref add <DOI>` keeps organizations as authors** (#205): Crossref gives an organization as `name`, and such an
  author disappeared without a warning. Now it is stored as an organization (`literal`), in its place among the
  authors, editors and the other names, and `ref check --fix` stores it too
  - The generated id (citation key) of such a reference changes, because it comes from the first author: a DOI with
    only an organization gets `world_health_organization-2024` instead of `anon-2024-guide_org`, and one with the
    organization before Smith the same instead of `smith-2024`. Adding a DOI to a new library may so give another key
    than the one in your manuscript. The ids of references in the library stay, also with `ref check --fix`
  - An author from JaLC with only a first name was dropped too, and is now stored under that name
  - An author without any name is left out. Some were stored as an empty author (`{}`)
  - References in the library are not changed. To find those with a DOI and without an author, or with an author
    without a name:

    ```bash
    ref export --all | jq -r '.[] | select(.DOI and ((.author // []) | length == 0 or any(.[]; (.family or .given or .literal) | not))) | .id'
    ```

    Some of these have no author at Crossref either. A reference that kept other authors is found only if the
    organization was stored as an empty author (`{}`). If it left no trace, as with most DOIs, only `ref check <id>`
    tells, with a different `author`. In both cases,
    `ref check <id> --fix` updates the authors, with the other fields that differ; or add the organization with
    `ref edit <id>`
- **`ref check` no longer says `ok` for a reference that it could not check** (#192). It asks Crossref about
  a DOI, and ignored that Crossref does not hold the DOIs of other agencies, such as JaLC (J-STAGE) or
  DataCite. A Crossref or PubMed failure was ignored in the same way. Such a reference is now
  `[UNVERIFIED]`, with the reason: the agency of the DOI, a DOI or PMID that does not exist, a
  malformed PMID, or the service that failed and why
  - **Run `ref check --all --days 0` once**: an `ok` that an earlier version saved may be of this kind, so a
    retraction may have gone unnoticed
  - When a service failed, that is saved, too, and the next run asks again, whatever `--days` says. For a DOI
    or PMID that belongs to another agency, does not exist or is malformed, `--days` applies.
    A reference whose DOI or PMID has changed since its check is not skipped either
  - A saved finding, such as a retraction, stays until its source answers again: neither a failure nor a
    lesser finding of the other source removes it. It is shown with `Kept from the check of <date>`. One that
    an earlier version saved stays until at least one source has answered and none has failed
  - If the DOI or PMID of a reference is changed while it is checked, the result is not saved, and the output says so.
    It also says so if another check saved a finding meanwhile that this one does not show
  - A retraction found in PubMed is reported and saved even if Crossref failed or does not cover
    the DOI, with what could not be checked below it
  - Requests to Crossref and PubMed are given up after 10 seconds; they could wait much longer
  - New values in `-o json`: `status: "unverified"` in `results`; `unverified` in a result that was not
    fully checked, a list of `reason` (`other_agency`, `not_found`, `invalid_identifier`, `service_failed`, `check_failed`),
    `source`, `parts` (`metadata`, `updates`), `message`, and `agency`, `service` or `error` depending on the
    reason; `summary.unverified`. `checkedSources` has only the sources that answered. `custom.check` can
    have `status: "unverified"` and `unverified`, too; its `status` is now that of the most severe finding.
    Findings have `sources` (who found it, asked about which DOI or PMID) and, if kept, `keptFrom`
    (`kept_from` in `custom.check`). `custom.check` has `identifiers`, the DOI and PMID that it is about. The exit code stays 0
- **`ref check` reads all update types of Crossref** (#199). Expressions of concern, withdrawals, removals and
  partial retractions in Crossref were ignored, so that such a reference was `[OK]`
  - New findings `[WITHDRAWN]`, `[REMOVED]` and `[PARTIALLY RETRACTED]` (`withdrawn`, `removed`,
    `partially_retracted` in `-o json` and `custom.check`). `--fix` offers fitting tags and notes, and to remove
    a withdrawn or removed reference
  - **Run `ref check --all --days 0` once** (once for this and #192): an `ok` saved by an earlier version may hide one of these
  - A retraction notice in the library is no longer reported as retracted, neither from Crossref, which names in
    it the article that it retracts, nor from PubMed, where the notice has a publication type of its own. The
    next check clears the false finding
  - `Expression of Concern` in PubMed is no longer a finding: it is the type of the notice, not of the article in
    question. So expressions of concern are found by DOI only, not for a reference that has only a PMID
  - Dates of which Crossref gives only the year or the month are shown that way (`in 2024`), not as January 1
  - The published version of a preprint is found in the relation in which Crossref records it
    (`is-preprint-of`), so `[VERSION]` appears for more preprints. New versions and editions of other works are
    named as such (`updateType`)
  - Corrections, errata, addenda, clarifications and update types that `ref` does not know are shown as notices
    under the reference. They change neither its status nor the exit code. `-o json` and `custom.check` have them
    in `notices`
- **`ref check --fix` goes on after Enter** (#204). Enter and Esc did nothing, and Ctrl-C then applied the last
  choice. Now Enter applies the choice and goes on to the next finding, and Esc skips the finding. Ctrl-C ends
  `--fix` without applying anything more; what was applied before stays, and the summary is shown
  - After a reference was removed, its other findings are no longer asked, and each reference is asked about once
  - Enter is ignored for a moment after a question appears, so that a held key does not answer the next one
  - The summary counts fixes that could not be applied (`not applied`)
  - A fix changes or removes the reference that was shown, even if its id occurs twice or was given to another
    reference meanwhile. References with the same id are shown with their titles
  - The same for `ref duplicates --fix`, which had the same defects: with two references of the same id, it could mark
    the one chosen to keep. If a group cannot be saved, it shows the summary and exits with 1 (was 4).
    References that could not be marked are counted (`not marked`)
- **One RIS record is one reference** (#190): a record with an empty `TY` was merged into the one before it, or made
  the whole file fail
  - Each record is read on its own. One that cannot be read (such as one with two `PY`) is reported with its number
    and the reason, and the others are added; before, the whole file failed. The same for NBIB entries
  - A record with an empty or unknown type, or without a `TY` line, is added as `document` with a warning, in text
    output and in `warnings` of `-o json`. Records with an unknown type lost all their fields before, as did those
    of type `WEB`, which are now read as web pages. The warning names the tags that are dropped
  - A malformed type line (`TY  -JOUR`, `TY - BOOK`) starts a record, instead of being joined to the value above it
- **BibTeX is read with its format given**, not guessed from the content: a `.bib` file or `-i bibtex` input that
  holds another format (RIS, CSL-JSON, Bib.TXT) was read as that, and now fails with
  `No valid BIBTEX entries found`, or with `Failed to parse BIBTEX: ...` if it holds
  an `@`. Name the file by its format, or give it with `-i`
- **BibTeX keeps full-width spaces** (#186): U+3000 (`医療　安全`) became an ASCII space in every field. In names, it
  separates the parts as a space does (see below). The id is the BibTeX key as before
- **Organizations as authors and editors, and Japanese names** (#187)
  - BibTeX: a name wholly in one more pair of braces (`{{World Health Organization}}`) is stored as an organization
    (`literal`), not as a family name. `{van der Berg}, Jan` stays a person
  - NBIB: organizations (`CN`) are added among the authors; before, they were dropped. An entry whose only author is
    one gets an id from it, instead of `anon-...`
  - NBIB: a second `PMID` starts a new entry, also without a blank line (not if it is empty or
    repeats the line above it); before, the entries were merged silently
  - A Japanese name without a comma (`山田 太郎`, with an ASCII or a full-width space) is read as family and given
    name from BibTeX and RIS. Before, BibTeX had them swapped, and RIS kept the name whole. A BibTeX file that writes
    the given name first (`太郎 山田`) needs commas now (`山田, 太郎`), and an organization of two such words
    (`{架空 学会}`) needs braces
  - RIS: a full-width space in other names (`John　Smith`) is read as a space
  - BibTeX output writes organizations in braces, so that they are read back as such, and now has an `editor` field.
    Particles (`van der`) and suffixes (`Jr`) of names are written, too
  - White space at the ends of names is dropped; at the end of a BibTeX value, it made the family name a given name
  - `ref check` compares and shows organizations, which it saw as an author without a name. A reference
    with only persons where Crossref has only an organization is now a mismatch, not outdated
  - `ref remove` names organizations when it asks for confirmation, and `ref search` sorts by their names
  - References in the library are not changed, and those stored with swapped or unsplit names are found as duplicates
    only by an identifier such as the DOI, not by title, author and year. To find names without a given name that
    hold a space (organizations as family names, and unsplit names) among authors and editors:

    ```bash
    ref export --all | jq -r '.[] | select(any((.author, .editor)[]?; (.given | not) and ((.family // "") | test("\\s")))) | .id'
    ```

    To list Japanese names in two parts or with a space, to check their order:

    ```bash
    ref export --all | jq -r '.[] | .id as $id | (.author, .editor)[]? | select([.family, .given, .literal] | map(values) | join(" ") | test("^[\\p{Han}\\p{Hiragana}\\p{Katakana}ー〆ｰﾞﾟ\\p{M}]+\\s+[\\p{Han}\\p{Hiragana}\\p{Katakana}ー〆ｰﾞﾟ\\p{M}]+$")) | "\($id): \(tojson)"'
    ```

    Correct them with `ref edit <id>` (for an organization, write `literal:` instead of `family:`). Neither command
    finds organizations stored as a person (`family` Organization, `given` World Health), nor names in other fields,
    such as `translator`
- **`ref attach sync` recognizes a file whose name changed only in case** (#188): after `fulltext.pdf` was
  renamed to `Fulltext.pdf` in a file manager, `--yes` recorded it as a supplement, renamed it to
  `supplement-Fulltext.pdf` and left the fulltext entry without a file. Now it stays the same attachment, with its role
  and label, and `--yes` records the new name; the file is not renamed. The same applies to names that differ
  only in Unicode form (NFC/NFD). In a terminal, `attach sync` and `attach open` ask first. `--fix` alone
  keeps such an entry and points to `--yes`
- `ref attach sync --fix` no longer fails with "changed meanwhile" each time on macOS and Windows when an
  entry differs only in case from another file in the folder (#188). It removes that entry, and the list of
  missing or removed entries now says that the folder has such a file
- If you ran `ref attach sync --yes` of 0.39.0 or earlier after such a rename, the list has two entries for the
  file (#188): `fulltext.pdf`, which is missing, and a second one with the name of the file. `--fix` would
  remove the first one, with its label. To keep it, remove the second entry instead, without `--remove-files`,
  so that the file stays:
  - After `--yes`, the file is `supplement-Fulltext.pdf` (0.39.0) or `fulltext-Fulltext.pdf` (0.38.0). Run
    `ref attach detach <id> supplement-Fulltext.pdf` with that name, then rename the file in the folder back to
    `fulltext.pdf`
  - After `--yes --no-rename`, the file is still `Fulltext.pdf`. Run `ref attach detach <id> Fulltext.pdf`, then
    `ref attach sync <id> --yes`, which records the new name

## [0.39.0] - 2026-12-23

Breaking changes, each described below:

- `ref edit` removes a field whose line you delete or whose value you leave empty (Changed)
- `ref update --set` errors exit with 1 instead of 4 (Changed)
- `+=`/`-=` on a field that is not a list is an error (Changed)
- `custom.tags+=` and `custom.tags-=` separate tags with commas (Changed)
- `keyword` is given as the CSL-JSON string in every JSON output (Changed)
- `ref update --set keyword=...` separates keywords with `;` (Changed)
- The contact address is read from `REFERENCE_MANAGER_EMAIL`, not `EMAIL` (Changed)
- `ref attach add --role fulltext` and `ref fulltext attach` refuse a file of another format (Fixed: "One
  fulltext limit for `ref attach add`, `ref fulltext attach` and `ref attach sync`")
- A lookup by id or uuid that matches several references fails with exit code 1; in the library API, `find()`,
  `update()` and `remove()` throw `AmbiguousReferenceError` (Fixed: "References with the same id or uuid are no
  longer confused")
- `ref add` exits with 1 when nothing was added and an input failed (Fixed: "`ref add` fails on inputs with
  nothing to import")
- `ref edit` aborted after a validation error exits with 2 instead of 1 (Fixed: "`ref edit` says
  `Edit aborted.`")

### Added

- **Conflict copies of sync clients** (#136, ADR-019, first step): when two computers change the
  library before OneDrive, Dropbox, iCloud, Google Drive, Box, Nextcloud or Syncthing has passed
  the first change on, the client keeps one version as a copy beside the library, such as
  `library-DESKTOP-1AB2C3D.json`, and its changes are missing from the library. `ref` now looks
  for such copies
  - Every command that loads the library names each copy with changes on stderr; stdout, `-o json`
    and the exit code stay the same, and the command goes on. It costs one listing of the
    library's folder; a copy is read only when it is new or has changed
  - A file counts as a candidate if its name starts with the library's name and a separator and
    ends with its extension, whatever the client and the language. Its content decides: a state
    that the library has had on this computer (the library or a backup) holds nothing new, a file
    whose name only a client gives (`(… conflicted copy …)`, `library 2.json`) is a copy, any other is a
    copy only if at least half of the smaller of the two is shared with the library (by uuid or id;
    one reference if the smaller has fewer than 5), and a file that is not JSON (damaged, or not
    completely synced) is named as unreadable
  - `ref conflicts` lists the copies (`-o json` too); `ref conflicts set-aside` moves copies that
    hold nothing new into the backup directory, compressed, and others with `--force`; they are
    deleted from there after `max_age_days`, except the newest 10. `ref conflicts ignore <file>`
    silences a file until it changes, and `--by-name` silences a file that you named yourself, such
    as another library, until half of the library's references come to be in it, it is set aside
    or it is gone
  - Merging a copy into the library follows in a later version. `write-safety.md` no longer
    describes the merge by timestamps, `--prefer` and conflict files that were never connected

### Changed

- **BREAKING: `ref edit` removes a field whose line you delete** (#157), or whose value you leave empty
  (`volume:`, or `null` in JSON). Before, a deleted line was ignored, so a field could not be removed, nor an
  unknown field that holds `null`. **Do not delete lines just to shorten the text: that now removes the
  fields.** `id` and `type` cannot be removed. A date that holds more than `YYYY-MM-DD` can show (a season, the
  end of a range, unknown keys) is now shown as its object, so each part can be changed or deleted; before,
  those parts were hidden and could not be removed. The change summary shows such a date as JSON, and a
  removed `null` as `null → (removed)`

- **BREAKING: `ref update --set` errors exit with 1 instead of 4** (#157): a wrong `--set` (syntax,
  protected or unknown field, the cases below) is a user error, as the exit-code table says; 4 is for I/O
  errors

- **BREAKING: `+=`/`-=` on a field that is not a list is an error** (#157): `--set "title+=x"` used to set
  the title to `x`. `+=`/`-=` with nothing to add or remove (`custom.tags+=`) is an error too

- **BREAKING: `custom.tags+=` and `custom.tags-=` separate tags with commas** (#153, #157), as
  `custom.tags=` does: `--set "custom.tags+=a,b"` adds two tags instead of one tag `a,b`. Values are trimmed
  (`+= c ` adds `c`). `custom.additional_urls+=` still takes one URL, as a URL may hold a comma

- **BREAKING: `keyword` is given as the CSL-JSON string in every JSON output** (#153): `list`/`search -o json`,
  `show -o json`/`-o yaml`, `add`/`update`/`remove`/`deprecate`/`check -o json --full` and the CSL-JSON/YAML export of
  `search -t` gave `keyword` as an array (`["a", "b"]`), which pandoc and other CSL-JSON readers reject.
  They now give `"a; b"`, as `ref export` and the library file do. Scripts that read the array split the
  string on `;`. The editor of `ref edit` still shows a list

- **BREAKING: `ref update --set keyword=...` separates keywords with `;`, not `,`** (#153), as the CSL-JSON
  string form does: `--set "keyword=AI; Diabetes Mellitus, Type 2"` gives two keywords, keeping the comma.
  `--set keyword=` removes the field instead of storing an empty string, and `keyword+=`/`keyword-=` take one
  or more `;`-separated keywords. `custom.tags` is still separated by commas

- **BREAKING: the contact address is read from `REFERENCE_MANAGER_EMAIL`, not `EMAIL`** (#162): `EMAIL` is a
  general variable that other programs (git, mail tools) also read, and an address set for them was sent to
  Crossref, PubMed, Unpaywall and NCBI
  - If you set `EMAIL` for reference-manager, set `REFERENCE_MANAGER_EMAIL` instead, or run
    `ref config set email <address>`
  - Without either, no contact address is sent. Unpaywall is skipped unless
    `fulltext.sources.unpaywall_email` or `UNPAYWALL_EMAIL` is set
  - A blank address is no address. `REFERENCE_MANAGER_EMAIL=` (set but empty) sends none whatever the
    config says

- **Texts that `ref edit` keeps are deleted after 7 days** (#161): a text that was not saved stayed in the
  temp directory for ever. Texts to edit are now in a folder of the account, `edit/` in its cache folder
  (`$XDG_CACHE_HOME/reference-manager/edit`, by default `~/.cache/reference-manager/edit`, on Linux;
  `~/Library/Caches/reference-manager/edit` on macOS; `%LOCALAPPDATA%\reference-manager\Cache\edit` on
  Windows), which only the account can use, and `ref edit` deletes the kept texts that were last changed more
  than 7 days ago; the message says so (`ref edit deletes it after 7 days.`). If that folder cannot be used,
  `ref edit` says why and exits with 1. Texts that earlier versions kept are directly in the temp directory
  (`ref-edit-*.yaml`, `ref-edit-*.json`) and are left alone; delete them by hand

- **`ref update --set` with an empty value removes the field, for every field** (#157): `custom.tags=` and
  `custom.additional_urls=` stored an empty entry (`[""]`), `author=` an author without a name, and
  `issued.raw=` an empty date. Empty elements of a list are dropped (`custom.tags=a,,b`)

- **No tag left removes `custom.tags`** (#157), as with `keyword`: `--set custom.tags-=` of the last tag, a
  JSON update with `"tags": []` and deleting the tags in `ref edit` stored `"tags": []`

- **Crossref requests follow its published rate limits** (#162): 5 per second without a contact address
  and 10 with one (the limiter allowed 50). Adding many uncached DOIs is slower: about 20 seconds per 100
  without an address, 10 with one

### Fixed

- **References with the same id or uuid are no longer confused** (#156): a hand-edited or merged library
  can have two references with one id. `show`, `cite`, `edit`, `update`, `export`, `deprecate`, `attach`,
  `fulltext`, `url` and `check` used one of them, which may not have been the one meant, and could change it.
  Every lookup by id or uuid that matches several references now fails with exit code 1 and changes nothing.
  The message names the references with their uuids and says how to choose one (`--uuid <uuid>`), or, if they
  share the uuid or the file has none, how to correct the library file. `cite` fails only for that id
  - `ref search -t` removes, edits and opens the selected reference by its uuid. Removing one whose id and
    uuid another reference has stopped the whole command with exit code 4; it is now reported, the other
    selected references are removed, and the command ends with exit code 1. `check --fix` also finds the
    reference of a result by its uuid
  - The selection screens of `show`, `edit`, `update`, `cite`, `url`, `attach`, `fulltext`, `check` and
    `ref search -t` give the chosen reference by its uuid if another reference has its id, so either of two
    references with one id can be chosen there; otherwise by its id, which the messages then show
  - Commands given a reference by its uuid suggest further commands with `--uuid`: the preview of
    `ref attach sync` and the hints of `ref fulltext convert`. `ref check` suggests `ref update <uuid> --uuid`
    for a reference whose id another has
  - `check -o json --full` gave a result the item of another reference with the same id; it now finds it by
    its uuid
  - `ref attach <subcommand> --uuid` (as in `ref attach add --uuid <uuid> file.pdf`) treated the uuid as an
    id: the `--uuid` of `attach` took the option before the subcommand saw it
  - Renaming or removing one of two references with the same id (or uuid) made the library forget that
    another still had it, so a later change in the same process could give a third reference that id
  - `ref check` lists every id and uuid of the library that several references have, with how to correct
    each (`repeated` in JSON, with the `id`, `title` and file `uuid` of each reference)
  - One `ref add` compares its items with each other too: an item that duplicates an earlier one of the same
    input (the same DOI twice, for example) is skipped like a duplicate in the library, unless `--force`.
    The output says "added from the same input" (`inSameInput: true` in JSON)
  - DOIs are compared without regard to case (`10.1038/ABC` and `10.1038/abc` are the same) when `add` looks
    for duplicates, in the library and among its items, in `ref duplicates`, and when `check --fix` looks
    for a published version already in the library. A lookup by DOI, PMID or ISBN still finds a reference
    after another one with the same value was changed or removed
  - Library API: `AmbiguousReferenceError` (`find()`, `update()` and `remove()` by id or uuid throw it), and
    `runFixInteraction()` passes the check result, not its id, to `findItem`

- **`ref add <DOI>` adds DOIs registered with JaLC** (#118): J-STAGE journals such as 医学教育 failed with
  `Invalid CSL-JSON data for DOI …: [`, because doi.org's record for them has no `type`
  - Every DOI record (doi.org, Crossref REST API, JaLC REST API) is normalized before it is checked, so a
    DOI gives the same record whichever service answers: a missing `type` becomes `article-journal` when
    the record names a journal, volume or pages, else `book` with an ISBN, else `document`; an article's
    `number` becomes its `issue`; a list of ISSNs or ISBNs keeps the first, and an ISSN is written
    `NNNN-NNNN`; a subtitle is joined to the title; Crossref's type names (`journal-article`,
    `monograph`, …) become CSL's on every path
  - The Crossref REST API fallback used to save Crossref's own type names, such as `journal-article`
    instead of `article-journal`: references added that way while doi.org was failing keep them until
    you change their `type` (`ref update <id> --set "type=article-journal"`)
  - When doi.org fails, or its record is still invalid, `ref add` asks doi.org which agency registered
    the DOI and then that agency's API: Crossref REST API (as before) or the JaLC REST API, whose records
    keep their ISBN, article number (as pages) and kind of book (report, thesis). DOIs of other agencies
    (DataCite, …) get no second request, and a DOI doi.org does not know is reported as not registered.
    When doi.org cannot tell the agency, Crossref is asked, as before. The agency lookup (5
    requests/second) and JaLC (1 request/second) receive no contact address
  - A timeout names the service and the DOI
  - A record that is still invalid is reported as the service's, naming the field and the problem
    (`title: expected string, received number`) in text output too, with no fix to apply; the same for
    records fetched by PMID, ISBN and arXiv ID
  - Japanese titles and names (`family`/`given`) are saved as fetched

- **Pagination header out of pipes** (#177): with `--limit` or `--offset`, `list` and `search` printed
  `# Showing 1-5 of 20 references` as the first line of stdout in every format, so
  `ref search … --limit 5 --ids-only | xargs …` got `#` as an id. The formats that programs read
  (`--ids-only`, `--uuid-only`, the key formats, BibTeX) now write it to stderr (left out with `--quiet`);
  pretty output keeps it. When all results are shown (`--limit 10` with 5 results), there is no header,
  as `spec/features/pagination.md` says

- **Shell completion for the chosen shell** (#178): `ref completion install` wrote the script of `$SHELL`,
  so choosing fish in bash put a bash script into `config.fish`. It now writes that of the chosen shell, and
  says when `$SHELL` is another. `ref completion uninstall` removes the completion of every shell that has
  it, not only that of `$SHELL`, names the shell of each, and says when none is installed or why one failed

- **Messages that told something else than what happened** (#160)
  - `ref update <id> --set id=<new id>` and `ref edit` reported `ID collision resolved` for a free id. The
    change is now shown as `id: "old" → "new"`; a collision names the requested and the given id
  - `ref add --verbose` kept errors short: the global `--verbose` took the flag, before and after `add`
  - `ref config get` of an unknown key, or of a removed one (`mcp.*`, `server.*`, `watch.*`), says so on
    stderr instead of only exiting with 1. A key that is not set still exits with 1 without a word
  - `ref config show` lists every setting: `email`, `fulltext.*`, `url.*`, `citation.default_key_format`
    and `cli.tui.clipboard_auto_copy` were missing. `--section` of `show` and `keys` refuses a section that
    does not exist instead of printing nothing, and its shell completion offers `attachments` and `url`
  - `ref config show` hides API keys (`pubmed.api_key`, `fulltext.sources.core_api_key`): `****abcd`, only
    the last 4 characters, or `****` for a short one. `ref config get <key>` still gives the whole value
  - A library path that is a folder, or cannot be read, is named with the reason in words instead of
    Node's `EISDIR: illegal operation on a directory, read`

- **Several `--set` on one field are all applied, in the order given** (#176): only the last one took effect.
  `ref update <id> --set "custom.tags-=a" --set "custom.tags+=z"` on `[a, b]` now gives `[b, z]`, not
  `[a, b, z]`. `+=` and `-=` without an `=` are applied to the list as it is when the change is written, so a
  tag that another command adds meanwhile stays; after an `=`, the list is computed at once. The same holds for
  `keyword` and `custom.additional_urls`

- **An invalid `type`, an empty `id` and dates that do not exist are no longer saved** (#157): `add`, `update`,
  `edit` and `check --fix` accepted `type: nonsense`, `id: ""` and `2021-13-45`. They now refuse them, naming
  the reference, the field and the reason, and change nothing; `add` reports such an item as failed and adds the
  others, named as it was given (an item without id by its title). `ref edit` shows the errors in the text and
  lets you edit again. Values already in the library are not checked again, so a library written by another tool
  stays readable. A season month without a day (13–16, 21–24, as citeproc-js reads them) is accepted, and leap
  days of the years 0–99 count

- **`ref check --fix` goes on after a fix whose value is refused** (#157): such a fix ended the session, and
  the remaining findings were not offered. It is now reported as `Not applied:` with the reason

- **`ref edit` says `Edit aborted.`** when you abort after a validation error, instead of `Error: Edit failed`,
  and exits with 2 (cancelled by the user), as `remove` does, instead of 1

- **The command examples of the Agent Skills and READMEs work** (#171, #170): AI agents copy the Skills
  that `ref install skills` writes, and their first command failed. Reinstall them with
  `ref install skills --force`
  - Skills: `ref add … -o json` (not `--json`), tags in `custom.tags` (`--set "custom.tags+=x"`), Pandoc
    keys with `ref search … --pandoc-key` (not `ref cite --key`), `ref check` without `--metadata` (the
    default), `ref list --sort published --order desc`, `ref export --search … > included.json`, existing
    config keys for PDF converters, BibTeX from stdin with `-i bibtex`; search fields that do not exist
    (`type:`, `C/`) are gone, and `keyword` (`;`-separated) and the contact address (`email`) are explained
  - README (en, ja): the Pandoc examples use `ref export --all > references.json`, a CSL-JSON array, with
    `--citeproc` (`ref list --format json` does not exist, and `ref list -o json` wraps the items);
    `-o json` / `--ids-only` instead of `--format`, `fulltext get|open --markdown` instead of `--md`, and
    `--role` for `ref attach add`
  - `llms-install.md`: `ref config set library …` and `citation.default_style`
  - Tests parse every example with the CLI and run the ones that need no terminal, network or PDF
    converter on a temporary library, so that a change of the CLI cannot leave an example behind; see
    `spec/guidelines/testing.md`

- **`ref attach sync --yes` no longer records a second fulltext PDF** (#154): it suggested `fulltext` for a
  new PDF while a fulltext PDF was recorded, and for each of two new PDFs with unknown names. Suggestions now
  count the recorded fulltext of the same format and the earlier suggestions: such a PDF gets `supplement`
  (a recorded `fulltext.md` leaves `fulltext` free for a PDF). A new file named as the fulltext of a format
  that has one (`fulltext-v2.pdf`) gets `supplement` with its label; of `fulltext.pdf` and `fulltext-v2.pdf`
  both new, `fulltext.pdf` stays the fulltext. In a terminal, sync asks first whether to remove missing
  files, then for roles, and offers no `fulltext` for a format that has one; Ctrl+D or Ctrl+C at these
  questions cancels (`Cancelled.`, exit code 2, as `remove`). Sync refuses to record a
  second fulltext of a format, and changes nothing. New files are taken in the order of their names in
  NFC. Where a list already records two, the first is used by `fulltext` and
  `attach open/get --role fulltext`, and `fulltext detach` names each file it detaches; see "More than
  one fulltext of a format" in `spec/features/attachments.md`

- **`ref attach sync --yes` reports what it recorded** (#169): it showed the name and role before the change
  (`mmc1.pdf → role: other`). It now shows the name in the list, the old name if the file was renamed, and
  the role and label applied (`supplement-mmc1.pdf (renamed from mmc1.pdf) → role: supplement`). Without
  `--fix`, missing files are no longer reported as removed; with it, only the entries removed are listed.
  The sync operation returns them as `addedFiles` and `removedFiles`

- **`ref attach sync` suggests `notes` for Markdown and text files with other names** (#179), as the spec
  says: it suggested `fulltext` or `supplement` for `readme.md`, and nothing for `memo.txt`. This tool
  writes a fulltext Markdown as `fulltext.md`, so another `.md` or `.txt` is most likely the user's notes
  (`notes-readme.md` with `--yes`). Files named by the convention (`fulltext.md`, `supplement-x.md`) keep
  their roles

- **One fulltext limit for `ref attach add`, `ref fulltext attach` and `ref attach sync`** (#180): a fulltext
  is a PDF or Markdown file, and a list records one of each format; only the fulltext of the file's format
  counts. They disagreed on lists of earlier versions, and now record alike:
  - a fulltext Markdown where a list records two fulltext PDFs (`attach add` and `fulltext attach` refused
    it with "max 2 files"); a third PDF is still refused. The first PDF is the fulltext, and
    `ref fulltext get` without a format now returns it too (it returned the last)
  - a fulltext PDF beside a `fulltext.txt` that `attach sync` recorded (the others refused it)
  - **BREAKING:** `attach add --role fulltext` refuses a file of another format
    (`A fulltext is a PDF or Markdown file (.pdf, .md)`); it recorded one when no fulltext was recorded.
    The message suggests another role (`--role supplement`). `attach sync` infers `fulltext.txt` and
    `fulltext-v2.docx` as `other` (so `.txt` gets `notes`), and `attach add` records `.markdown` as
    `fulltext.md`, as `fulltext attach` does
  - **BREAKING:** `ref fulltext attach` refuses a type that the file does not hold: `--markdown paper.pdf`,
    `--pdf paper.md`, and `--pdf` for a file that does not start with `%PDF-`. It recorded such a file
    under its own extension (`--pdf document.txt` as `fulltext.txt`, which the fulltext commands did not
    use). A PDF
    with another extension (`--pdf download`) is recorded as `fulltext.pdf`, and `--markdown notes.txt`
    as `fulltext.md`
  - `--force` replaces a fulltext recorded under another name (`Fulltext.pdf`, `fulltext-v2.pdf`) under
    that name; `ref fulltext attach --force` and `ref attach add --role fulltext --force` failed with
    "Use --force to overwrite" even with it

- **`ref attach sync` reads names of the convention in any case and renames with a lower-case
  extension** (#180): `FULLTEXT.pdf` and `Notes-x.md` are named by the convention; `README.MD` is renamed
  `notes-README.md`, as `attach add` names files

- **The preview of `ref attach sync` (and `attach open`) in a terminal shows the label that is recorded**
  (#180): for a file whose role was chosen, it showed the label inferred from its name
  (`paper.pdf → role: fulltext, label: "paper"`), which is not recorded. The guide of `ref attach open` no
  longer lists `{custom}-{label}.ext` as a custom role: sync infers such names as `other` and asks

- **`ref attach sync` reports what `--yes` and `--fix` did not change** (#180): with only missing files,
  `--yes` called the run a dry run (`(dry-run: no changes made)`, after two blank lines); it now says
  `No changes made.`, as `--fix` with only new files does. `--fix` with new and missing files lists the new
  files as found, with the hint to run with `--yes`. The preview without a terminal hints at `--fix` for
  missing files (it only suggested `--yes`). In a terminal, declining everything says `No changes made.`
  (was `No changes applied.`), and the report after the questions names no flags

- **The binary reads stdin given as a file** (#158): `ref update <id> < file` failed with "Empty input",
  and `ref add < file`, `ref remove < file` and `ref fulltext attach <id> --markdown < file` read nothing.
  A redirect, a pipe and `/dev/null` now behave the same in the binary and with Node

- **`ref update` reads JSON that starts with a byte order mark** (#158), as `ref add` does: it failed
  with `Invalid JSON`

- **`tabtab` is pinned to 3.0.2** (#158): `ref completion install` calls its installer by path

- **`ref completion install` ends at the end of input** (#158): it asks with its own prompts instead of
  tabtab's, which never ended there (Node exited with code 13; the binary used a full CPU and ignored
  SIGTERM). Ctrl+D or Ctrl+C cancels (`Cancelled.`, exit code 2, as `remove`). Without a terminal it asks
  nothing and exits with 1.
  The confirmation of the file and another file work as before; the default shell is now that of `$SHELL`

- **An array `keyword` in `library.json` is no longer lost** (#153): it was dropped when the file was read
  and gone after the next change to the reference. It is now read, and written back as the CSL-JSON string
  (`"a; b"`). A `keyword` of another type (number, object, `null`) is reported with the reference and the
  field instead of being dropped

- **`ref add` accepts `keyword` in the CSL-JSON string form** (#153): CSL-JSON written by other tools
  (`"keyword": "a; b"`) was refused with `expected array`. Every path (library file, `add`, records fetched
  by DOI/PMID/ISBN, `update`, `edit`) now reads the string and an array alike; see
  `spec/features/metadata.md`

- **`ref cite` with a style that prints keywords gives all of them** (#153): citeproc was given the
  in-memory array and printed only the first keyword

- **`ref add` reads files with CRLF line endings** (#152): a PubMed `.nbib` file with Windows line endings
  was added as an empty reference and reported as success. NBIB, RIS and BibTeX files and stdin are now read
  the same with LF, CRLF or CR line endings

- **`ref add` fails on inputs with nothing to import** (#152): an empty file, a BibTeX file with only `%`
  comments, and each BibTeX, RIS or NBIB entry without a field that could be read are reported as failed
  instead of added. `ref add` exits with 1 when nothing was added and an input failed. A CSL-JSON `[]`
  (for example the export of an empty library) still adds nothing without failing

- **`ref add` keeps the PMID of a PubMed `.nbib` file** (#167): it was dropped, so a later
  `ref add pmid:…` of the same article was not found as a duplicate, and `ref check` could not ask PubMed
  about it. The PMID and the PMCID (`PMC`) are now kept, and the DOI is also read from `LID` when no
  `AID` has one

- **`ref add` adds each author of a PubMed `.nbib` file once** (#168): every author was added twice, with
  the full name (`FAU`) and as a literal short name (`AU`, "Smith JA"). The full name is used, and the
  short one only for an author without a full name (records before 2002). References added before are not
  changed. To list them (each also lacks its PMID), run
  `jq -r '.[] | select(any(.author[]?; has("literal")) and any(.author[]?; has("family"))) | .id' library.json`
  on your library file, then remove the `literal` authors with `ref edit <id>`, or remove the references
  and add the `.nbib` file again. References with an organisation as an author are listed too

- **`ref add` reads a PubMed record with several publication types as one reference**: a `.nbib`
  record with several `PT` lines (`Journal Article`, `Research Support, …`) was read as several, the first
  one empty, and an empty reference was added next to it. To list those added before, run
  `jq -r '.[] | select((keys - ["id", "type", "citation-key", "custom"]) == []) | .id' library.json`.
  It also lists CSL-JSON references added with only an `id` and a `type` (kept since #152), so look at
  each one before removing it.
  The ISSN no longer keeps PubMed's `(Electronic)` or `(Print)`

- **`ref add` cleans up keywords and LaTeX of BibTeX, RIS and NBIB files** (#159):
  - An entity in a keyword (`R&amp;D`) was split at its `;`, and in BibTeX it made the commas of the whole
    list stop separating. The named entities of HTML 4 (`&eacute;`, `&nbsp;`, ...) and character
    references are decoded first, double-encoded ones too (`&amp;amp;`). `AT&T;` and other text that is
    no entity is left as written
  - The same keyword is kept once, ignoring letter case (`MH  - Humans` and `OT  - humans` give `Humans`).
    MeSH headings are kept as written (`*Diabetes Mellitus, Type 2/drug therapy`)
  - An indented line in a RIS `KW` value continues the keyword above instead of starting a new one
  - BibTeX `\,` and the other LaTeX spaces become a space instead of staying as written (`10\,mg`); in
    `keywords`, `\,` no longer separates. `doi` and `url` lose LaTeX escapes (`10.1000/a\_b`)
  - References already in the library are not changed

- **`ref add` gives RIS and NBIB records an author-year id** (#159): they were saved with the temporary id
  of the parser (`temp_id_` and digits), unlike other imports. A RIS `ID` tag is still used as the id,
  unless it is such a temporary id itself (as is a BibTeX key).
  References added before keep their id. To list them, run `ref list --ids-only | grep '^temp_id_'`, and
  rename one with `ref update <id> --set id=<new-id>`

- **`ref add` sends your contact address, or none** (#162): DOI and ISBN imports sent a contact address
  fixed in the source to Crossref, Google Books and Open Library. They now send the `email` setting
  (or `REFERENCE_MANAGER_EMAIL`), and no address when it is not set. `ref check --fix` does the same.
  When Crossref or Open Library limits or blocks requests sent without an address, `ref add` says how to
  set one, on its own line. `ref check` sends the same User-Agent to Crossref. See "Contact Address" in
  the README

- **`ref --config <file> config set|unset|edit` change that file only** (#155): they ignored `--config`
  and changed the local or user config. `--config` together with `--local` or `--user` is now an error.
  `ref config path` lists the `--config` file

- **Prompts no longer fail without a terminal under `REF_SKIP_TTY_CHECK=1`** (#155): with a file as stdin
  (e.g. `/dev/null`) they failed with `process.stdin.ref is not a function`. A prompt on a stdin that has
  ended (that file, or Ctrl+D at an earlier prompt) now answers no / the default instead of never settling

- **No `punycode` deprecation warning with Node.js 22** (#161): every `ref` command printed
  `[DEP0040] DeprecationWarning: The punycode module is deprecated`. `@citation-js/core` loads `node-fetch` 2,
  whose `whatwg-url` 5 and `tr46` 0.0.3 require the module of Node.js; `ref` now gives them the `punycode`
  package instead, which has the same API. Programs that use the library API (`dist/index.js`) can still get the
  warning

- **Verification scripts no longer touch your config, library or cache** (#155): eight scripts in
  `test-fixtures/` used your HOME and XDG directories, and three read your config. Every script now
  sources `test-fixtures/lib/isolation.sh` (temporary HOME, XDG, temp and lock directories and config;
  works in its temporary directory, so no local `.reference-manager.config.toml` is read; your
  `REFERENCE_MANAGER_*` settings, e-mail addresses and API keys unset) and passes `--config` and
  `--library`; `src/test-isolation.test.ts` checks them

## [0.38.0] - 2026-12-22

### Removed

- **BREAKING: MCP server** (#135, ADR-018): `ref mcp`, the Claude Desktop extension (`.mcpb`) and the
  `mcp.*` settings are gone. Every `ref` process keeps its own copy of the library, and an MCP server
  kept one for hours; removing it is the first step towards writes that cannot undo each other
  - Remove the reference-manager entry from your MCP client, and **uninstall the Claude Desktop
    extension**: an installed one does not update itself and keeps running the old version
  - If `ref mcp` or the extension used another library, set that file as `library` in the config
  - AI agents that can use a terminal run `ref` directly; `ref install skills` teaches them how. Apps
    without a terminal can no longer use reference-manager
  - Do not pin an old version to keep `ref mcp`: it can overwrite changes made by other `ref` commands
  - `ref mcp` remains until 1.0 as a hidden command. It prints what replaces it to stderr and exits with 1
  - `mcp.default_limit` and `REFERENCE_MANAGER_MCP_DEFAULT_LIMIT` are ignored if still present.
    `ref config set` says that the key was removed, and `ref config unset mcp` deletes the section
  - Library API: `Config` no longer contains `mcp`, `McpConfig` and `mcpConfigSchema`

- **BREAKING: HTTP server** (#135, ADR-018): no command starts or uses a background server any more. Each
  works on the library file directly
  - **Run `ref server stop` before upgrading.** After upgrading, `ref server` names the process of an old
    server that may still be running, but does not end it
  - Remove `ref server` from scripts. It remains until 1.0 as a hidden command that prints a notice to stderr
    and exits with 1
  - `server.*` and `watch.*` settings are ignored if still present, whatever their value: an invalid one no
    longer makes every command fail. `ref config set` says that the key was removed, and
    `ref config unset server` (`watch`) deletes the section
  - The server's code, the file watcher and their dependencies (`hono`, `@hono/node-server`, `chokidar`)
    are gone
  - Library API: `FileWatcher`; `add()`, `update()`, `remove()`, `save()`, `reload()` and `isDirty()` of
    `Library`, which now changes the file only with `write()`; the `ILibrary` and `ILibraryOperations`
    interfaces; `Config` no longer contains `server`, `watch` and `configPath` (the `--config` path, which was
    passed on to a spawned server), `WatchConfig` and `watchConfigSchema`

### Changed

- **Node.js 22.13 or later is required** (not 23.0–23.3) (#135): these versions have the built-in SQLite
  that will protect the library from simultaneous writes. The single binary is not affected

- **Ctrl+C and SIGTERM keep a command from changing the library** (#135): the first one ends the waiting for
  the library, nothing is saved, and the command exits with 130 or 143 (SIGTERM: 0 before). It does not end
  the waiting for the network or for input from a pipe; press Ctrl+C a second time for that, which ends the
  command at once. Before, Ctrl+C did not end a running command at all

- **Library API** (#135): change a library with `Library.write(change)`. `Library.load()` no longer creates a
  missing file; the first write does. `write(change, steps)` runs steps on files under the lock around the save
  (`beforeSave`, `afterSave`, `undo`), and the draft's `version` tells whether the library has changed

- **`ref edit` and `ref check --fix` do not overwrite what another command has changed meanwhile** (#135): if a
  field that the user changed no longer has the value that was shown, that reference is left alone and the
  command names the fields (edit: `Not saved: title was changed by another command meanwhile`, exit code 1).
  Tags and notes are added to the current ones instead, as with `tags+=`. Before, the later command won without
  a message
  - **`ref edit` keeps the edited text** whenever something in it was not saved: after such a conflict, when
    the library cannot be written, and when the text cannot be read. It prints the path
    (`The edited text is kept in ...`). Before, the text was deleted
  - `ref edit` names a reference by the id it has now, also if another command has changed it meanwhile
  - Each fix of `check --fix` starts from the reference as the fix before has left it, so two tags of one
    reference are both kept. If a fix cannot be saved (for example, the lock is not free), `--fix` stops, says
    that the fixes applied before were saved and the others were not (or `No fix was saved.`), and exits with 1
  - `fulltext fetch` says that the PDF was saved if saving the Markdown fails

- **A reference whose uuid occurs twice is not written by `edit`, `attach`, `fulltext` or `check`** (#135):
  which one is meant would be a guess, so they refuse it and say so, as `remove` does. Before, `edit` and the
  others chose by the id
  - The message names the references that have the uuid and how to tell them apart: `ref remove <id>` for a
    copy that is not needed, or delete the `"uuid"` line of one of them in the library file (it gets a new
    uuid). The same applies to an id that occurs twice in a file without uuids
  - `check` lists the results it could not save under `Not saved:`, with the reason (the reference was
    removed meanwhile, or it is not certain which one is meant). Before, they were dropped without a word
  - `attach detach --remove-files` (and `fulltext detach`) deletes the files only after the list is saved,
    so a refused change deletes nothing

- **`ref add` gives a new uuid to a reference whose uuid the library already has** (#135): adding an edited
  export of the library created a second reference with the same uuid, which later commands could not tell
  apart. The same holds for the published version that `check --fix` adds. A uuid that is not taken is kept
  - **Adding one's own export again is a duplicate** (#135): `add` compares a reference with a uuid that the
    library has like any other, so it is skipped as a duplicate (by DOI and the other rules) unless `--force`
    is given. Before, the same uuid was never a duplicate
  - **A reference that `add` gives a new uuid does not keep `custom.attachments`** (#135): the copy shared the
    attachment folder of the original, and `attach detach --remove-files` on the copy deleted the original's
    files

- **Attachment files are put in place and deleted under the lock of the library** (#135, ADR-018): whatever
  fails or runs at the same time, no attachment file is lost, and no reference is left without its file
  - `attach add` (and `fulltext attach` and `fetch`) copies the file to a temporary name in the folder and puts
    it in place together with its entry. A failed save, a refused change (the reference was removed meanwhile,
    or is ambiguous, or a fulltext of the format was added meanwhile), Ctrl+C or a lock that is not released
    leave no copy behind, and the source of `--move` stays. Before, the file was copied or moved first and
    stayed without an entry
  - **A file of the same name that is not recorded is replaced only with `--force`** (`File already exists`).
    Before, it was overwritten without a word
  - `--force` replaces the old file only after the entry is saved. If that fails (for example, a viewer on
    Windows has the file open), the old file stays and the new one is kept beside it as `<name>.new.<ext>`;
    the command says where and exits with 1
  - `--move --force` on the attached file itself leaves it unchanged. The source of `--move` is deleted only
    after the file is in place
  - `remove --force` and `attach detach --remove-files` check the files against the library as it is then,
    take the lock again, and set the files aside only if the library has not changed since; then they delete
    them. A file that another reference started to use meanwhile, or that `attach add` recorded again under
    the same name, is kept and reported (`Detached: <name> (not deleted: <reason>)`). `detach` now makes the
    checks of `remove` too (#137)
  - `attach sync` creates a new name as a link or copy, only if it is free, and removes the old name after the
    save. Under the lock it checks that the files are still those it listed; if another command recorded,
    replaced or deleted one meanwhile, it changes nothing and asks to run it again. Files that other commands
    are adding or deleting (`.refmgr-<uuid>.tmp`, `.deleted`) are ignored, and those older than a day are
    deleted
  - An attachment folder that does not answer within 5 seconds under the lock (a cloud drive, a network
    share) no longer blocks other commands: the command releases the lock, ends, and says that the result is
    unknown and where to look. The copy before the lock and the deletion after it have no such limit; there a
    folder that does not answer can still hold up the command, but no other command
  - Files set aside for deletion that are not deleted are renamed back, or reported under their new names
  - Ctrl+C or SIGTERM after the save of `remove` or `detach --remove-files` keeps the files, says that the
    check was interrupted (not that the change was not saved), and ends with 130 or 143
  - `attach add` and `fulltext attach` name a file of the same name that is in the folder but not recorded as
    such, and point to `ref attach sync`. A source of `--move` that cannot be deleted is reported as a warning

### Fixed

- **Tests no longer open files with the system's applications** (#145): two e2e tests ran
  `ref fulltext open` with the real opener, so on WSL a fake PDF reached Windows and Acrobat showed an
  error. `REFERENCE_MANAGER_NO_OPEN=1` now turns opening off (the path is still resolved and reported);
  vitest and the `test-fixtures` scripts always set it

- **Simultaneous `ref` commands no longer remove each other's changes** (#135): each command saved its own copy
  of the whole library, so some of several simultaneous updates were missing afterwards, although all were
  reported as saved. Now each change is made to the current file, under a lock that all `ref` processes of the
  user account share
  - Two simultaneous `add` of the same DOI add one reference
  - Changes by editors and sync clients that were saved before the write are kept, too
  - The protection needs every process to run a version that has it. The first write says once to end older
    ones, above all MCP clients and extensions
  - `REFERENCE_MANAGER_LOCK_DIR` changes the directory of the lock files. Set it for every process or for
    none: set for only one, it removes the protection
  - On Windows, saving is tried again for up to 2 s while another program has the library open
  - `ref edit` writes only the fields that were edited, so it keeps what other commands have saved while the
    editor was open. If some references could not be saved, it exits with 1 (0 before)
  - Two `ref edit` started in the same millisecond no longer share one temporary file, where one could read or
    delete the other's text
  - `update --set custom.tags+=...` (and `-=`), `attach add`, `detach`, `sync` and `open`, and
    `fulltext attach`, `detach` and `fetch` change the list as it is when they write: of several simultaneous
    ones on one reference, all entries are kept. Before, some were lost
  - `check` saves its results into the current references, so an attachment added during `check --all` stays
  - A library that cannot be read is never overwritten; the command names the newest backup. If the file is
    missing although it has backups, commands say so on stderr instead of silently showing an empty library
  - A save is refused unless the JSON being written passes the same checks as reading it, also
    for the writes under the lock

- **The exit code of `ref update` and `ref remove` no longer depends on file names** (#135): a path that
  contained words such as `validation` or `not found` could change it

- **A change that could not be saved is no longer saved later** (#133): it stayed in memory, and the next
  successful save of the same process wrote it, although the user had been told that it failed

- **Adding many references is faster** (#135): 1,000 references are added to 7,700 in less than a second instead
  of almost a minute

## [0.37.1] - 2026-12-22

### Fixed

- **Unquoted dates in `ref edit` no longer make the library unreadable** (#142): an unquoted
  `issued: 2021-01-02` was saved as `"2021-01-02T00:00:00.000Z"`, which the library rejects on reading, so
  every later command failed
  - `issued` and `accessed` written as `2021-01-02`, `2021-01` or `2021` without quotes are saved like the
    quoted ones
  - An unquoted date in any other field (`custom`, `original-date`, ...) is saved as the text that was
    written, such as `"2020-05-06"`, not as `"2020-05-06T00:00:00.000Z"`
  - YAML merge keys (`<<`) and the explicit tags outside the YAML core schema (`!!timestamp`, `!!binary`,
    `!!set`, ...) are no longer understood in the edited text. `<<` is read as an ordinary key, and such a
    tag is a parse error. Core tags such as `!!str` still work
  - A save is refused unless the JSON being written passes the same checks as reading it

## [0.37.0] - 2026-12-21

### Fixed

- **Backups are now actually created** (#122): `library.json` is backed up before every write from the
  CLI, HTTP server and MCP server. The settings and flags existed, but nothing used them
  - Stored gzip-compressed in `<backup.directory>/<library-name>-<path hash>/`; `~` in
    `backup.directory` is expanded
  - Empty files and files that cannot be read as a library never become a generation, and bursts of
    saves are thinned out so they cannot push older generations out
  - The newest 10 (or half of `max_generations`) are kept whatever their age, so the first saves after a
    long pause do not delete the good backups
  - A failed backup warns and the write continues. The warning reaches the user through a background
    server (response header `X-Reference-Manager-Warnings`) and MCP (extra text in the tool result) too
  - `--no-backup` and `--backup-dir` work for commands, `ref server start` and `ref mcp`. A server that
    is already running keeps its own settings, and the CLI says so
  - Servers started with `--daemon` or `auto_start` now receive `--config`
  - See "Backups" in the README for how to restore

- **`null` in an update no longer makes the library unreadable** (#121): `ref update <id> file.json`
  with `{"page": null}` printed `(removed)` but stored `null`, which the read-time schema rejects,
  so every later command failed
  - `null` now removes the field, at the top level and directly under `custom`, for the CLI, the
    HTTP server and `check --fix` alike. `id`, `type`, `custom` as a whole and managed fields
    such as `custom.attachments` cannot be removed this way
  - Adding or updating with a value the schema rejects fails before anything changes, and saving
    refuses to write a library that could not be read back. In a batch import, only the invalid
    item fails, and `ref add` lists its id, fields, problems and fixes
  - An invalid library is reported with the file, item `id`, field and how to fix it, instead of a
    raw schema dump with array indices
  - A background server that fails to start reports the actual reason instead of
    `portfile not created within 5000ms`; `server start --daemon` no longer claims success, and a
    server that cannot listen (port in use) exits instead of lingering. `auto_start` now allows a
    slow library 30 s to load
  - `--set field=` and `deprecate --unset` now work through a running server; they had no effect
  - `--set type=` is refused instead of claiming an update that kept the type
  - `ref update` prints an error once, writes only JSON with `-o json`, and exits 1 on validation
    errors

- **Unknown keys inside authors, dates, attachments and check results are no longer lost** (#128):
  a key such as `"static-ordering": true` on an author disappeared from `library.json` on the next
  save, even one about another reference, because loading dropped it without a warning
  - `attach add` / `attach detach` keep unknown keys of `custom.attachments` and of the other files
  - `ref edit` keeps a date as it was unless you edit it. Season, the end of a date range and unknown
    keys, which the editor does not show, used to be dropped whatever field was edited
  - CSL-JSON given to `ref add` keeps such keys too. Metadata fetched from Crossref, PubMed etc. is
    stored as before

- **MCP `remove` now deletes the reference from `library.json`** (#126): it answered
  `Removed reference: <id>` but only changed the server's memory, so the reference came back after a
  restart. The file is now saved before success is reported

- **Removing a reference no longer leaves attachment files behind silently** (#134):
  - `ref remove --force` deletes the attachments of every role, not only the full text, and lists
    them. Through a running server it used to delete nothing; the result is now the same
  - MCP `remove` keeps the files and reports where they are. The new `deleteAttachments: true`
    deletes them
  - Without `--force`, and in the HTTP `DELETE` response, files that stay are reported. "Remove" in
    `ref search -t` no longer deletes the full text
  - Files are deleted only after the removal has been saved, and only if they are recorded, are inside
    the attachments directory and their folder is not used by another reference. Others are kept and
    reported with the reason
  - If recorded files cannot be confirmed, e.g. because their drive is not connected, this is reported
    with their location
  - "Remove from library" in `ref check --fix` keeps the files and reports them too
  - JSON output of `remove` has a new `attachments` field
  - Selecting a reference in `ref remove` or `ref search -t` removes exactly that one, even if another
    has the same id. If an id or uuid given to `remove` belongs to several references, nothing is
    removed, and the message tells how to choose one; previously the last one was removed

- **The selection screen marks only the selected reference** (#134): if two references had the same id,
  marking one marked both, and a search in `ref search -t` showed one of them twice. Where only one
  reference can be selected, a new mark now replaces the previous one; previously the first in the
  list was used

- **Simultaneous updates are no longer missing from `library.json`** (#125): overlapping saves in the
  HTTP and MCP servers could finish out of order and leave an older state in the file, although
  every request had answered with success
  - `Library.save()` now runs one save at a time, in order. A failed save is reported to its own
    caller and does not block later ones
  - A reload triggered by the file watcher no longer undoes changes that were already saved, are being
    saved, or were made while it was reading the file. Changes synced from another machine are still
    loaded, with one exception: if you save a change here before such a synced version has been loaded,
    your save overwrites the file and the synced version is lost
  - Changes made while a save is being written still count as unsaved, so shutdown flushes them

- **BibTeX, RIS and NBIB records with keywords can be added again** (#127): `ref add` always failed
  with `keywords.join is not a function`. Keywords are split by each format's own separators, and a
  comma inside a keyword (`Diabetes Mellitus, Type 2`) is kept

## 0.36.1 and earlier

Versions 0.2.0 to 0.36.1 were released without headings in this file, so their changes are listed together.
The git tags (`v0.2.0` to `v0.36.1`) mark each release.

### Added

- **Superseded references** (#108): `ref deprecate <id> --to <id>` records that a reference
  should no longer be cited and where to cite instead, without deleting it — deleting would
  leave an unresolvable key in any manuscript that already cites it
  - New reserved fields `custom.superseded_by` / `superseded_reason` / `superseded_at`.
    `superseded_by` holds the successor's **UUID**, not its citation key, so the pointer
    survives the key renames that collision resolution performs
  - `ref deprecate` is the only writer: the three fields joined `MANAGED_CUSTOM_FIELDS`, so
    `update --set custom.superseded_*` is rejected and `edit` restores the originals. That is
    what keeps the successor-exists, self-reference and cycle checks meaningful
  - Options: `--to <id>`, `--unset`, `--reason duplicate|published_version|other`, `--uuid`,
    `-o json`, `--full`
  - Read commands report on **stderr** only — stdout stays byte-identical, so existing
    pipelines are unaffected:
    - `show` warns and adds a `SUPERSEDED by` line to pretty output
    - `cite` and `search` warn without filtering
    - `list` hides superseded records; `--include-superseded` restores them
    - `export` keeps the record and adds a summary line naming how many were included
  - Chains are followed to the final successor; a cycle introduced by hand-editing
    `library.json` is reported rather than looped over
  - Delivered across three PRs: pointers and `ref deprecate` (#110), the `ref duplicates` scan
    (#112), and the `check --fix` action below

- **Retroactive duplicate scan** (#108): `ref duplicates` applies the `add`-time matching rules
  to the whole library at once. `add` skips duplicates as they arrive but says nothing about
  what the library already holds
  - `--by doi,pmid,isbn,arxiv,eric,scopus,title` (default: all but `title`, which is the
    noisiest rule and pairs errata and translations across a whole library), `--fix`,
    `--include-resolved`, `-o json`
  - Groups by key rather than comparing pairs. `detector.ts` compares one incoming record
    against every existing one, which applied to a library is O(n²) — 6,000 references would
    mean 18 million normalized comparisons
  - Two deviations from the pairwise rules, both to avoid false positives at library scale:
    chapters are keyed by ISBN + title (otherwise one edited volume reports as an N-way
    duplicate of its own chapters), and a book is never grouped with its own chapter
  - Records matching on more than one key form a single group rather than overlapping ones,
    so `--fix` cannot try to mark the same record twice
  - Groups already linked by `superseded_by` are hidden, so the scan converges instead of
    reporting the same pairs on every run
  - `--fix` requires a TTY, matching `check --fix`: which record to keep is a judgement call.
    The suggestion ranks by metadata completeness, then publication year — the ordering that
    separates an online-first record from its version of record

- **MCP superseded handling** (#108): the `list` tool omits superseded references and gains an
  `includeSuperseded` parameter to get them back, matching `ref list`; the `show` tool resolves
  the pointer to a citation key so an agent sees something it can cite rather than a bare uuid

- **`check --fix` can keep both versions** (#108): `version_changed` findings gain an
  `add_published_and_supersede` action that adds the published version as a new record and marks
  the preprint as superseded by it
  - Listed before the existing in-place update, which silently changes what the preprint's
    citation key resolves to — a manuscript citing the preprint would render the published
    article under a key that no longer describes it
  - Reuses an existing record when the published DOI is already in the library, rather than
    adding a second copy of it

### Fixed

- **Server/MCP mode now notices `library.json` changes synced from another machine**:
  the file watcher relied on native file-system events only, which are never delivered
  for changes made on the Windows side of a WSL drvfs (9p) mount or, on some mounts,
  for cloud-sync replaces (OneDrive, Dropbox, Google Drive). The in-memory library
  silently diverged from disk and the next server-side mutation overwrote the other
  PC's edits
  - `FileWatcher` now runs a lightweight `fs.stat` poll (inode/size/mtime) every
    `watch.poll_interval_ms` alongside native events; both feed the same debounce and
    `reload()`'s hash check, so a change seen twice still reloads once
  - New `watch.use_polling` config key (default `false`) switches chokidar to its own
    polling mode for mounts where native watching fails outright
  - `watch.poll_interval_ms` is now honoured by the MCP server too (it was dropped)

- **Config loader tests are isolated from the host environment** (#105):
  `src/config/loader.test.ts` read the developer's real
  `~/.config/reference-manager/config.toml`, so default-value assertions
  failed on any machine that has one (CI was unaffected). All calls now go
  through a `loadTestConfig()` helper that pins `userConfigPath` to a
  non-existent path in the per-test temp directory, and every environment
  variable the loader reads is cleared before each test. The two e2e tests
  that build a config from `loadConfig` are isolated the same way

- **Self-Upgrade hardening** (#101):
  - Update-check fetch now aborts after 3s so a hung GitHub API request
    cannot stall the CLI past the user's command
  - Unix binary replacement is a single overwriting `rename()`; the previous
    `rm` + `rename` sequence left a crash window with no binary installed
  - Update notification only fires when the latest release is semver-newer
    than the running version (no more notices when the local build is ahead)

### Added

- **Self-Upgrade checksum verification** (#101): the release workflow now
  publishes a `SHA256SUMS` asset, and `ref upgrade` verifies the downloaded
  binary against it before execution. Mismatch aborts the upgrade and
  discards the download; releases without `SHA256SUMS` skip verification
  with a notice on stderr

- **Self-Upgrade**: `ref upgrade` subcommand and update-check notifier (#95)
  - One-line notice on TTY invocations when a newer GitHub release exists
    (suppressed by `REFERENCE_MANAGER_NO_UPDATE_CHECK=1`, `--no-update-check`,
    or non-TTY output)
  - `ref upgrade` detects the install method via `realpathSync(process.argv[1])`
    and dispatches to the matching strategy:
    - Single binary (`~/.local/bin/ref` etc.): downloads the platform asset
      from GitHub Releases, verifies with `--version`, then atomically
      replaces (Unix) or rotates to `.old` (Windows)
    - npm-global (`npm i -g …`): prints the recommended `npm i -g` command
      (or runs it with `--yes`)
    - Dev / npx: prints guidance and exits 2
  - Options: `--check`, `--version <tag>`, `--yes`, `--install-dir <path>`
- **URL Import (Phase 2)**: Enhanced metadata extraction for URL imports
  - JSON-LD (Schema.org) parsing with `@graph` support and nested objects
  - Automatic CSL type inference from JSON-LD `@type` (Legislation, Report, Article, etc.)
  - Highwire Press / Google Scholar `citation_*` meta tag extraction
  - Dublin Core (`DC.*`) metadata extraction
  - Open Graph (`og:*`) fallback extraction
  - Multi-source metadata merge with priority: JSON-LD → citation_* → DC → OG → HTML
- **URL Import (Phase 1)**: `ref add <URL>` imports web pages as references
  - Detects http/https URLs as new `url` input format
  - PubMed/PMC URLs auto-detected and processed via existing PMID pipeline
  - Browser-based page fetching via Playwright (system Chrome/Chromium)
  - Basic metadata extraction: title, URL, accessed date (type: webpage)
  - Markdown fulltext generation via Readability + Turndown (GFM support)
  - MHTML archive creation via CDP (or single HTML with `--archive-format html`)
  - New `archive` reserved role for attachment files (max 1 file)
  - `[url]` config section: `archive_format`, `browser_path`, `timeout`
  - CLI options: `--archive-format <mhtml|html>`, `--no-archive`
- **Install Skills Command**: `ref install skills` installs Agent Skills (SKILL.md) for AI coding agents
  - Creates `.agents/skills/ref/` directory with skill templates (cross-client standard)
  - Creates `.claude/skills/ref` symlink for Claude Code compatibility
  - Includes reference skills: systematic-review, manuscript-writing, fulltext
  - `--force` flag to overwrite existing files
  - `llms-install.md` for AI agent-guided onboarding via raw GitHub URL
- **Show Command**: `ref show <id>` for comprehensive single-reference inspection
  - Pretty output with aligned labels, fulltext paths, attachments, and abstract
  - JSON output (`--json` / `--output json`) with normalized agent-friendly structure
  - YAML and BibTeX output formats
  - UUID lookup with `--uuid` flag
  - Interactive selection when no identifier provided in TTY mode
  - MCP `show` tool for AI agent integration
- **PDF-to-Markdown Conversion**: `fulltext convert` now supports PDF input with pluggable external converters
  - Built-in support for marker, docling, mineru, and pymupdf CLI tools
  - Custom converter system via config with command templates and placeholders
  - Auto-detection: XML preferred over PDF, `--from pdf` to force PDF conversion
  - `--converter <name>` to select a specific converter
  - Auto mode: iterates priority list, uses first available converter
  - Actionable error messages with install hints when no converter is available
  - Auto-convert PDF to Markdown on `fulltext fetch` when `preferred_type = "markdown"`
  - New config fields: `fulltext.pdf_converter`, `fulltext.pdf_converter_priority`, `fulltext.pdf_converter_timeout`, `fulltext.converters.<name>`

### Fixed

- **Export keyword normalization (#106)**: `ref export -o json` / `-o yaml` no longer emit `keyword` as a JSON array (which is invalid CSL-JSON and breaks pandoc/citeproc on the whole bibliography). Export output now applies the same array→`"; "`-string normalization as the storage serializer.
  - Extracted reusable `toSerializableCslItem` / `toSerializableCslLibrary` helpers from `serializeCslJson` (`src/core/csl-json/serializer.ts`) and applied them in `formatExportOutput` (`src/cli/commands/export.ts`) for both JSON and YAML, covering single-object and array output. BibTeX output is unaffected (it does not emit `keyword`).
- **Server Mutation Persistence (#93)**: Mutations made via the HTTP server now survive restart.
  - `POST /api/references/` now persists via a new `addReference` helper (`src/features/operations/add-reference.ts`) that bundles `library.add()` with `library.save()`, matching the PUT/DELETE helpers so future mutation routes cannot forget to persist.
  - Server shutdown (`SIGINT`/`SIGTERM`) flushes the in-memory library to disk before closing the file watcher. If the shutdown flush itself fails, `dispose()` sets `process.exitCode = 1` (rather than throwing) so the CLI exits non-zero while watcher cleanup still runs. The cleanup handler no longer writes `exitCode = 0` at its tail, so the failure code set by `dispose()` survives to process exit (PR #94 review2 #1).
  - `Library` now tracks a private `dirty` flag set by `add`/`update`/`remove` and cleared by `save()`/`reload()`. `dispose()` short-circuits `save()` when the library is clean, avoiding a redundant disk rewrite on mutation-free shutdowns (PR #94 review2 #3).
  - `ref server stop` now sends `SIGTERM` to the running server process so its shutdown handler runs (previously only the portfile was removed, leaving the server process alive and unsaved state in memory). `ESRCH` remains silent, but any other `process.kill` failure (e.g. `EPERM`) is now surfaced as a stderr warning instead of being silently swallowed.
  - `ref server stop` now polls `process.kill(pid, 0)` after sending `SIGTERM` and only reports "Server stopped successfully" once the server PID has actually exited. If the PID is still alive after a 5s timeout, a stderr warning naming the pid and timeout is emitted instead — so a hung shutdown is visible rather than silently reported as success (PR #94 review2 #4).
  - `AddReferenceResult` no longer carries a tautological `added: true` literal — `addReference()` throws on failure, so the flag always held the same value and was asymmetric with `UpdateResult.updated` / `RemoveResult.removed` (PR #94 review2 #2).
  - `POST /api/references/` now returns `500` on `library.save()` I/O failures (ENOSPC, EACCES, etc.) instead of misreporting them as `400 "Invalid request body"`. JSON parse/validation errors still produce a `400` (PR #94 review3 #1).
  - `Library.save()` now derives `currentHash` from the in-memory serialized bytes rather than re-reading the file after writing, closing a race where an external writer landing inside the save window could poison `currentHash` and cause a later `reload()` to silently skip the external change as a "self-write" (PR #94 review3 #2).
  - `waitForPidExit` now returns a tagged `{status: 'exited' | 'timeout' | 'unreachable', ...}` result and `serverStop` uses it to write an accurate warning: a post-SIGTERM EPERM (or similar) probe failure now produces "could not confirm … unreachable (EPERM)" instead of the misleading "did not exit within {timeoutMs}ms" (PR #94 review3 #3).
  - `runShutdown` now guards `server.close()` and `removePortfile()` with try/catch. On failure each writes to stderr and sets `process.exitCode = 1`, but subsequent stages still run so a `close()` failure does not skip the save and a dispose failure does not leave a stale portfile (PR #94 review3 #4).
  - Test hardening: the external-file-change watcher tests (`src/mcp/context.test.ts` and `src/server/index.test.ts`) now poll until the reloaded state is visible rather than sleeping for a fixed 50 ms — fixes a flake that could fire on slow shared machines where the reload did not finish before the assertion (PR #94 review3 #5).
- **Server Autostart in Bun Binary**: Fix server autostart and `--daemon` mode when running as a bun-compiled single binary. The spawn logic now correctly detects compiled binary mode and avoids passing a redundant script path argument.

### Added

- **Single-Binary Distribution**: Standalone binary via `bun build --compile` — no Node.js required
  - One-line installer: `curl -fsSL .../install.sh | bash`
  - Supports Linux x64, Linux arm64, and Windows x64
  - GitHub Actions workflow for automated binary releases on version tags
  - Installs to `~/.local/bin/ref` with automatic PATH configuration

### Changed

- **Fulltext Get `--stdout` Auto-Markdown**: `ref fulltext get <id> --stdout` without `--pdf`/`--markdown` now auto-selects markdown content. If only PDF exists, provides guidance on stderr to use `--pdf` flag. Fixes #77.

### Added

- **arXiv ID Import Support**: `ref add` now accepts arXiv IDs as a fourth identifier type
  - Supports bare IDs (`2301.13867`), versioned (`2301.13867v2`), prefixed (`arXiv:2301.13867`), and URLs (`https://arxiv.org/abs/2301.13867`)
  - Fetches metadata from arXiv Atom API with journal DOI priority over arXiv DOI
  - Stores arXiv ID in `custom.arxiv_id` for fulltext discovery and duplicate detection
  - Rate-limited to 1 req/sec with in-memory cache
  - Duplicate detection matches on `custom.arxiv_id` (version-insensitive)
  - Fulltext discovery passes arXiv ID for direct OA source lookup
  - CLI: `--input arxiv` format option, shell completion updated

### Changed

- **CslCustomSchema Type Refinement**: Added typed zod schemas for `arxiv_id`, `attachments`, and `check` fields in `CslCustomSchema`
  - Replaced `as Record<string, unknown>` casts with typed access throughout the codebase
  - Passthrough preserved for external tool compatibility

### Added

- **Fulltext Fetch Failure Diagnostics**: `ref fulltext fetch` now provides structured diagnostic information on failure
  - Shows which OA sources were checked (pmc, unpaywall, arxiv, core)
  - Reports discovery-phase errors (API failures, missing config)
  - Reports per-download-attempt failure reasons (HTTP 403, 404, conversion failure)
  - Suggests `ref url <id>` when no OA sources found and reference has DOI
  - MCP `fulltext_fetch` tool also includes diagnostics in error responses

- **Fulltext Get Multi-ID Support**: `ref fulltext get` now accepts multiple identifiers
  - Variadic argument: `ref fulltext get id1 id2 id3`
  - Multi-line stdin input: pipe multiple IDs via stdin
  - Interactive multi-select in TTY mode
  - JSON output format: `-o json` (single ID → object, multiple IDs → array)
  - `--stdout` restricted to single ID (errors with multiple)
  - Backward compatible: single-ID output unchanged

- **Check Metadata Comparison**: `ref check` now compares local metadata against Crossref remote records
  - Detects **metadata mismatch** (title/author significantly differs from remote) and **metadata outdated** (publication fields updated remotely)
  - Title similarity using Jaccard and Containment coefficients; author overlap ratio
  - Field diffs shown in text output: `title: "Old" → "New"`
  - Summary counts: `1 mismatch, 2 outdated`
  - `--no-metadata` option to skip metadata comparison
  - `--fix` interactive repair: update all changed fields from remote
  - Server endpoint and MCP tool support `metadata` option

- **Check Command**: `ref check` to detect retractions, expressions of concern, and preprint-to-published version changes
  - Queries Crossref REST API and PubMed E-utilities
  - Selection modes: `[ids...]`, `--all`, `--search`, interactive (TTY)
  - Output formats: text (default), JSON (`-o json`)
  - Results saved to `custom.check` (skip with `--no-save`)
  - `--days <n>` to skip recently checked references (default: 7)
  - `--fix` interactive repair: add tags, notes, update metadata, or remove references
  - HTTP server endpoint: `POST /api/check`
  - MCP tool: `check`

- **Search Help Enhancement**: `ref search --help` now includes query syntax documentation, searchable field list, case sensitivity rules, and usage examples

- **Fulltext Preferred Type**: Configurable preferred fulltext type (pdf/markdown) for `fulltext open` and `fulltext get`
  - New config option: `fulltext.preferred_type` (`"pdf"` or `"markdown"`, default: none → PDF)
  - Environment variable: `REFERENCE_MANAGER_FULLTEXT_PREFERRED_TYPE`
  - CLI option: `--prefer <type>` on `fulltext open` and `fulltext get` commands
  - 3-layer priority: config file < environment variable < CLI option
  - MCP tools pass config-level preferred type through to operations

- **Resource Indicators**: Text-based labels in reference displays showing available resources at a glance
  - Pretty format: indicator line (`pdf md file url tag`) at end of each reference entry
  - TUI interactive: indicator prefix on meta line in search results
  - Labels: `pdf` PDF fulltext, `md` Markdown fulltext, `file` attachments, `url` URL, `tag` tags
  - Dim-compatible design: blends with surrounding dimmed text

- **TUI Meta Line Source Display**: Show journal/publisher name instead of item type
  - Fallback order: container-title-short → container-title → type-specific (book→publisher, others→formatted type)

- **Shared Choice Builder**: Unified `toChoice` and helper functions in `choice-builder.ts`
  - Eliminates duplication between `runSearchFlow.ts` and `search-prompt.ts`
  - Resource indicators now shown in all interactive TUI selections (search, fulltext, edit, attach)

- **Auto-Fetch Fulltext on Add**: Automatically discover and download OA fulltext when adding references
  - New CLI option: `--fetch-fulltext` / `--no-fetch-fulltext` on `ref add`
  - New config option: `fulltext.auto_fetch_on_add` (default: `false`) to enable auto-fetch globally
  - CLI flag takes precedence over config setting
  - Best-effort: fetch failures do not affect the add command's exit code
  - Reports per-item fetch results on stderr

- **Fulltext Retrieval Configuration**: Config and environment variable support for OA fulltext retrieval sources
  - New config section: `[fulltext]` with `prefer_sources` and `[fulltext.sources]` for `unpaywall_email` / `core_api_key`
  - Default source priority: `["pmc", "arxiv", "unpaywall", "core"]`
  - Environment variable overrides: `UNPAYWALL_EMAIL`, `CORE_API_KEY`
  - Config command integration: `ref config list-keys/get/set` works with fulltext keys

- **Root Command Default TUI Search**: `ref` (no subcommand) now launches interactive TUI search
  - TTY: Launches TUI search (same as `ref search -t`)
  - Non-TTY (pipe, script): Shows help (previous behavior preserved)
  - All existing subcommands unchanged

- **Clipboard Support**: Auto-copy CLI output to system clipboard
  - New global options: `--clipboard` / `--no-clipboard`
  - Config setting: `cli.tui.clipboard_auto_copy` (TUI output only)
  - Environment variable: `REFERENCE_MANAGER_CLIPBOARD_AUTO_COPY` (all commands)
  - Priority: CLI flag → env var → config → default (false)
  - Platform-aware detection: pbcopy (macOS) → clip.exe (WSL) → wl-copy (Wayland) → xclip (X11)
  - Graceful degradation when clipboard is unavailable
  - Applied to: search, list, export, cite, url commands

- **TUI Action Menu Enhancement**: Expanded interactive search (`ref search -t`) action menu
  - Dynamic action menu: different actions for single vs. multiple entry selection
  - New side-effect actions: Open URL, Open fulltext, Manage attachments, Edit reference(s), Remove
  - Output format submenu: IDs, CSL-JSON, BibTeX, YAML
  - Default citation style from `config.citation.defaultStyle` (replaces hardcoded APA)
  - Citation key action with config-driven Pandoc/LaTeX format label
  - Side-effect action execution architecture in `executeInteractiveSearch`
  - Remove action now shows confirmation prompt before deletion
  - Open fulltext action shows error message when no fulltext is attached

### Fixed

- **`--config` CLI flag**: The global `--config <path>` option was defined in Commander but never passed to `loadConfig()`. Now correctly loads the specified config file with highest priority.

- **Citation Key Output Formats**: Pandoc and LaTeX citation key output for `list`/`search` commands
  - New output formats: `--output pandoc-key` (`@smith2023`), `--output latex-key` (`\cite{smith2023}`)
  - `--key` convenience flag: uses `citation.default_key_format` config setting
  - Config: `[citation] default_key_format = "pandoc"` (or `"latex"`)
  - TUI action: "Citation key" action in search action menu with config-driven format label

- **`ref url` Command**: Resolve and display reference URLs with type filters and browser opening
  - URL resolution priority: DOI > URL > PMID > PMCID > `custom.additional_urls`
  - Type filters: `--default`, `--doi`, `--pubmed`, `--pmcid`
  - `--open` flag: open URL in system browser
  - Output: single ID → URLs only; multiple IDs → TSV (`id\turl`); with filter → plain URL
  - Interactive ID selection fallback for TTY environments

- **workmux integration**: Parallel agent orchestration with tmux-based visual monitoring
  - DevContainer: tmux and workmux pre-installed
  - `.workmux.yaml`: Project-specific configuration for worktree management
  - IPC status protocol: File-based inter-agent communication (`<handle>.status.json`)
  - `/implement` command: workmux orchestration controller with monitoring loop
  - `/code-with-task`: Worktree auto-detection and IPC status reporting
  - `/merge-pr`: Automatic workmux cleanup after merge
  - `/status`: workmux and IPC agent status display
  - All commands maintain backward compatibility without workmux

- **`ref attach` default open behavior**: `ref attach` (without subcommand) now behaves like `ref attach open`
  - `ref attach` (TTY, no args) → interactive ID selection → open attachments directory
  - `ref attach <identifier>` → open attachments directory for that reference
  - Supports `--uuid` option; use explicit `ref attach open` for `--print` / `--no-sync`
  - All existing subcommands (`open`, `add`, `list`, `get`, `detach`, `sync`) continue to work

- **`--attachments-dir` CLI global option**: Override attachments directory at runtime (e.g., `ref --attachments-dir /tmp/test fulltext get <id>`)

- **Edit/Update ID Collision Auto-Resolution**: Automatic ID collision resolution for `ref edit` and `ref update` CLI commands
  - When an edited/updated ID collides with an existing entry, a suffix is appended (e.g., `Smith-2024a`) instead of failing
  - `EditItemResult` includes `idChanged`/`newId` fields to report resolved IDs
  - Output shows collision resolution details (e.g., `ID collision resolved: Smith-2024 → Smith-2024a`)
  - JSON output includes `idChanged`/`previousId` for both updated and unchanged results
  - Aligns CLI behavior with HTTP server defaults (`onIdCollision: "suffix"`)

- **Edit Validation Pipeline**: Two-stage validation with retry loop for the edit command
  - Stage 1: Validates edit-format fields (date formats: YYYY, YYYY-MM, YYYY-MM-DD)
  - Stage 2: Validates against CSL-JSON schema after field transformation
  - Validation errors display as terminal summary with affected entries and fields
  - Interactive prompt on validation failure: re-edit (with error annotations) / restore original / abort
  - YAML error annotations: file-top summary + per-entry error blocks
  - JSON error annotations: `_errors` array (stripped on re-parse)

- **Update Change Detection**: Added change detection to update and edit operations
  - `ref update --set field=same_value` now reports "No changes" when value is unchanged
  - `ref edit <id>` without changes shows "No changes" instead of "Updated"
  - `UpdateResult.errorType` field replaces `idCollision` for cleaner error handling
  - Edit command output shows "Updated X of Y references" with detailed breakdown
  - JSON output includes `unchanged: true` field for unchanged items
  - **Change details display**: Shows which fields changed in update/edit output
    - Text output: `title: "Old Title" → "New Title"`, `author: +1 entry`
    - JSON output: `changes` array with changed field names
    - Supports all field types (strings, arrays, custom fields)

### Changed

- **Config: Unified attachments directory**: Replaced `[fulltext]` config section with `[attachments]`
  - `config show` now displays `[attachments]` section instead of `[fulltext]`
  - `config set/get attachments.directory` replaces `fulltext.directory`
  - `config init`/`config edit` templates use `[attachments]` section
  - Environment variable `REFERENCE_MANAGER_ATTACHMENTS_DIR` overrides `attachments.directory`
  - Fixed bug: `attachments` config was missing from merge logic (config file values were ignored)
  - Fixed bug: `config show`/`config get` now reflect CLI global option overrides (`--attachments-dir`, `--backup-dir`, `--library`, etc.)

- **Interactive TUI**: Migrated from Enquirer to React Ink for all interactive components
  - Improved declarative UI model with better state management
  - Terminal history preserved using alternate screen buffer
  - Single App Pattern for multi-step flows (e.g., `cite` command)
  - All interactive commands (`search -t`, `cite`, `edit`, `remove`, `fulltext open`, `attach open`) now use React Ink
  - **Known limitation**: Terminal resize may cause header/status to scroll off-screen

### Fixed

- **Edit command**: `id_collision` error result now includes `oldItem` for consistency
- **Edit command**: UUID-less items fall back to ID-based update instead of returning `not_found`

### Refactored

- Extract `isEqual` deep equality utility to `src/utils/object.ts` (shared by library and change-details)
- Unify protected field constants with two-level architecture (`PROTECTED_CUSTOM_FIELDS` and `MANAGED_CUSTOM_FIELDS`)

### Removed

- **Legacy `custom.fulltext`**: Removed all references to the legacy fulltext metadata structure (`custom.fulltext.pdf`, `custom.fulltext.markdown`), replaced by the attachments system
- **`FulltextManager` class**: Deleted dead code that was no longer instantiated in production
- **Enquirer dependency**: Replaced with React Ink and readline for confirmations

### Added

- **Attachments System**: Comprehensive attachment management replacing the limited fulltext feature
  - `ref attach open <id>`: Open reference's attachment folder in file manager
  - `ref attach add <id> <file> --role <role>`: Add attachment with role (fulltext, supplement, notes, draft)
  - `ref attach list <id>`: List all attachments, optionally filter by `--role`
  - `ref attach get <id> <filename>`: Get attachment file path
  - `ref attach detach <id> <filename>`: Remove attachment, with `--delete` to remove file
  - `ref attach sync <id>`: Synchronize metadata with filesystem after manual file operations
  - Per-reference directories named `{id}-{uuid-prefix}`
  - Role-based file naming: `{role}[-{label}].{ext}`
  - Interactive mode for `attach open`: auto-syncs on completion
  - WSL support: uses `wslview` for opening files/directories

- **Shell Completion for attach command**: Tab completion for subcommands, `--role` option values, and reference IDs

### Changed

- **BREAKING: CLI Option Consistency**: Unified input/output format options and short option conventions across all commands
  - `add`: `--format` → `-i, --input` (input format)
  - `export`: `-f, --format` → `-o, --output` (output format)
  - `cite`: `--format` → `-o, --output` (output format)
  - `edit`: `-f, --format` → `--format` (removed short option to avoid conflict with `--force`)
  - `search`: `-i, --interactive` → `-t, --tui` (TUI mode)
  - `list`/`search`: `--uuid` → `--uuid-only` (output mode flag)
  - `list`/`search`: added `-o, --output` option for output format
  - `config show`: `--json` → `-o, --output json`
  - `config`: `list-keys` subcommand renamed to `keys`
  - Config: `[cli.interactive]` section renamed to `[cli.tui]`
  - Short option conventions: `-i` for input, `-o` for output, `-f` for force, `-t` for TUI, `-n` for limit

- **Shell Completion**: Command-context-aware `--output` completions
  - `cite`: text|html|rtf
  - `export`: json|yaml|bibtex
  - `list`/`search`: pretty|json|bibtex|ids|uuid
  - `add`/`remove`/`update`: json|text
  - `config show`: text|json

- **BREAKING: Default Paths**: Default paths now follow platform conventions using XDG Base Directory Specification on Linux, standard paths on macOS/Windows
  - **Linux**: Config in `~/.config/reference-manager/`, data in `~/.local/share/reference-manager/`, cache in `~/.cache/reference-manager/`
  - **macOS**: Config in `~/Library/Preferences/reference-manager/`, data in `~/Library/Application Support/reference-manager/`, cache in `~/Library/Caches/reference-manager/`
  - **Windows**: Config in `%APPDATA%\reference-manager\Config\`, data in `%LOCALAPPDATA%\reference-manager\Data\`, cache in `%LOCALAPPDATA%\reference-manager\Cache\`
  - Library file renamed from `csl.library.json` to `library.json`
  - Backups now stored in cache directory instead of system temp
  - **Migration**: Move existing data from `~/.reference-manager/` to new locations or use config to specify custom paths

- **MCP Tools**: `search` and `list` tools now always return raw `CslItem[]` data
  - Removed `format` parameter from MCP list tool
  - LLMs can process structured data directly and format if needed
  - Simpler, more consistent API

- **Architecture**: Separated data retrieval from formatting
  - Operations layer (`searchReferences`, `listReferences`) now always return `CslItem[]`
  - Formatting moved to CLI layer only (using `formatItems()`)
  - Improved type safety with consistent return types

### Fixed

- **Search/List JSON Output**: Fixed double-escaped JSON in `--json` output for `search` and `list` commands
  - Previously: `{"items":["{\"id\":\"ref-1\",...}"],...}` (items were escaped strings)
  - Now: `{"items":[{"id":"ref-1",...}],...}` (items are proper JSON objects)
  - Output can now be directly piped to `jq` without additional parsing

### Added

- **Config Command**: New `config` command for managing configuration via CLI
  - `config show`: Display effective configuration (TOML/JSON, with source annotations)
  - `config get <key>`: Get specific configuration value with dot notation
  - `config set <key> <value>`: Set configuration value with type validation
  - `config unset <key>`: Remove configuration value (revert to default)
  - `config keys`: List all available configuration keys with types
  - `config path`: Show configuration file paths and existence status
  - `config edit`: Open configuration file in external editor
  - Consistent write target: writes to local config if exists, else user config
  - `--local` / `--user` flags for explicit target selection
  - Environment variable override warnings when applicable
  - Zod schema validation for all values

- **Edit Command**: New `edit` command for interactive reference editing
  - Opens references in external editor (YAML or JSON format)
  - Editor resolution: `$VISUAL` → `$EDITOR` → platform fallback (vi/notepad)
  - Protected fields (uuid, created_at, timestamp, fulltext) shown as comments
  - Date fields transformed to ISO format for easy editing
  - Multi-reference editing in a single file
  - Validation with error recovery (re-edit, restore, abort)
  - Examples: `ref edit smith2024`, `ref edit --format json smith2024`
  - Configuration: `[cli.edit]` section with `default_format` option

- **Export Command**: New `export` command for raw CSL-JSON output
  - Export specific references: `ref export smith2024 jones2023`
  - Export all: `ref export --all`
  - Export search results: `ref export --search "author:smith"`
  - Output formats: JSON (default), YAML, BibTeX (`--format yaml|bibtex`)
  - Single ID outputs as object; multiple items output as array
  - Lookup by UUID: `ref export --uuid <uuid>`
  - Designed for external tools like pandoc, jq

- **Citation Key Search (`id:` prefix)**: Search references by citation key using `id:` prefix
  - Example: `ref search "id:smith2023"`
  - Exact match only (no partial matching)
  - Case-insensitive matching
  - Citation key (`id` field) is also searched in multi-field search

- **Case-Insensitive ID Field Matching**: All ID fields now use case-insensitive exact matching
  - Affects: `id`, `DOI`, `PMID`, `PMCID`, `ISBN`, `URL`
  - Example: `doi:10.1234/ABC` now matches `10.1234/abc`

- **ISBN Search Field Prefix**: Search references by ISBN using `isbn:` prefix
  - Example: `ref search "isbn:9784000000000"`
  - Exact match (no partial matching)
  - Case-insensitive for X check digit in ISBN-10 (e.g., `isbn:400000000x` matches `400000000X`)

- **JSON Output Option**: Machine-readable JSON output for add/remove/update commands
  - New `--output json` (`-o json`) option for add, remove, update commands
  - New `--full` option to include full CSL-JSON data in output
  - Structured output with summary, added/skipped/failed items (add)
  - Includes `duplicateType` for skipped duplicates (doi, pmid, isbn, isbn-title, title-author-year)
  - Includes `reason` for failed imports (not_found, fetch_error, parse_error, validation_error, unknown)
  - `idChanged` and `previousId` for ID changes (both collision resolution and explicit changes)
  - JSON output to stdout, text output to stderr
  - See `spec/features/json-output.md` for full specification

- **Update Command --set Option (Phase 20)**: Inline field updates for the `update` command
  - New `--set <field=value>` option (repeatable)
  - String fields: `title`, `abstract`, `DOI`, `PMID`, `ISBN`, `URL`, etc.
  - Array operations: `+=` to add, `-=` to remove (for `custom.tags`, `keyword`)
  - Author parsing: `--set "author=Smith, John; Doe, Jane"`
  - Date setting: `--set "issued.raw=2024-03-15"`
  - ID change: `--set "id=new-key"`
  - Clear fields: `--set "abstract="`
  - Protected fields validation: `custom.uuid`, `custom.timestamp`, etc. cannot be set
  - Mutually exclusive with file argument
  - See `spec/architecture/cli.md` (Update Command section) for full specification

- **Fulltext Open Command**: Open PDF/Markdown files with system default application
  - New `fulltext open` subcommand: `ref fulltext open <ref-id>`
  - Automatic file type selection: PDF prioritized when both exist
  - Explicit type options: `--pdf`, `--markdown`
  - Pipeline support: `ref search "query" --limit 1 --format id | ref fulltext open`
  - Stdin support: reads identifier from stdin when not provided as argument
  - Cross-platform: macOS (`open`), Linux (`xdg-open`), Windows (`start`)
  - Descriptive error messages for missing files and references
  - See `spec/features/fulltext.md` for full specification

- **Interactive ID Selection (Phase 22)**: Fallback to interactive search when commands are invoked without ID in TTY
  - Supported commands: cite, edit, remove, update, fulltext subcommands
  - Multi-select for cite/edit/remove, single-select for update/fulltext
  - Style selection prompt for cite command when `--style` not specified
  - Lists built-in styles (apa, vancouver, harvard) and custom styles from `csl_directory`
  - Default style shown first with `(default)` marker
  - Non-TTY mode: error message prompts user to provide ID or run interactively
  - Examples:
    - `ref cite` → Opens interactive search, select references, choose style
    - `ref edit` → Opens interactive search, select references to edit
    - `ref fulltext open` → Opens interactive search for single reference
  - See `spec/features/interactive-id-selection.md` for full specification

- **Interactive Search (Phase 18)**: Real-time interactive reference search mode
  - New `-i, --interactive` flag for search command: `ref search -i [query]`
  - Real-time filtering: results update as you type (200ms debounce)
  - Multi-select support: choose multiple references with Space key
  - Action menu for selected references:
    - Output IDs (citation keys)
    - Output as CSL-JSON
    - Output as BibTeX
    - Generate citation (APA or choose style)
  - TTY requirement: exits gracefully in non-interactive environments
  - Configurable: `cli.interactive.limit` (default: 20), `cli.interactive.debounce_ms` (default: 200)
  - Supports existing search query syntax (field prefixes, phrases, etc.)
  - See `spec/features/interactive-search.md` for full specification

- **Shell Completion (Phase 17)**: Bash/Zsh/Fish auto-completion using tabtab
  - New `completion` command: `ref completion [install|uninstall]`
  - Static completion: subcommands, global options, command-specific options
  - Option value completion: `--sort`, `--format`, `--style`, `--log-level`, etc.
  - Dynamic ID completion: reference IDs from library for cite, remove, update, fulltext commands
  - ID completions include brief description (Zsh/Fish): `smith2023:RNA interference...`
  - Performance optimized: limit candidates to 100, use server if running
  - Silent error handling: returns empty completions on failure
  - See `spec/features/shell-completion.md` for full specification

- **Pagination and Sorting (Phase 16)**: Add sorting and pagination to list/search commands
  - Sort fields: `created`, `updated`, `published`, `author`, `title` (+ `relevance` for search)
  - Sort aliases: `pub`→`published`, `mod`→`updated`, `add`→`created`, `rel`→`relevance`
  - Pagination: `--limit/-n`, `--offset` options
  - Secondary sort for stability: `created` (desc), then `id` (asc)
  - CLI: `ref list --sort pub --order desc -n 10 --offset 20`
  - HTTP API: Body params `sort`, `order`, `limit`, `offset`
  - MCP: Default limit=20 (configurable via `mcp.default_limit`)
  - JSON output includes pagination metadata: `{ items, total, limit, offset, nextOffset }`
  - Non-JSON output shows header when paginated: `# Showing 1-10 of 150 references`
  - Input validation: negative limit/offset rejected, invalid sort field/order rejected
  - See `spec/features/pagination.md` for full specification

- **MCP ILibraryOperations Pattern (Phase 15)**: Unified MCP tool implementation
  - All MCP tools use `ILibraryOperations` interface
  - Consistent with CLI and HTTP server patterns

- **ISBN Support (Phase 14)**: Add ISBN support to the add command
  - ISBN-10 and ISBN-13 format detection and normalization
  - Metadata fetching via `@citation-js/plugin-isbn` (Google Books API, Open Library)
  - Response caching for ISBN queries (same pattern as DOI/PMID)
  - Duplicate detection with ISBN matching (priority: DOI > PMID > ISBN)
    - `book` type: ISBN only
    - `book-section` type: ISBN + title (same book can have multiple chapters)
  - Library ISBN index with `idType: 'isbn'` support in `find()` method
  - Unified `idType` parameter in FindOptions (replaces deprecated `byUuid`)
  - CLI: `--format isbn` option and `ISBN:` prefix detection
  - Examples: `add ISBN:978-4-00-000000-0`, `add --format isbn 9784000000000`

- **MCPB Publishing (Phase 13)**: Enable publishing to MCPB registry
  - `manifest.json` for Claude Desktop integration
  - Automated `.mcpb` bundle creation in GitHub release workflow
  - MCPB installation instructions in README
  - User config: `config_path` for library configuration file path

- **MCP Server (Phase 12)**: Model Context Protocol stdio server for AI agent integration
  - New `mcp` CLI command: `reference-manager mcp [--library <path>]`
  - **Tools**: search, list, cite, add, remove, fulltext_attach, fulltext_get, fulltext_detach
  - **Resources**: `library://references`, `library://reference/{id}`, `library://styles`
  - File watching with auto-reload on library file changes
  - Compatible with Claude Code, Cursor, and other MCP-enabled AI tools
  - Configuration example for Claude Code in `~/.config/claude/claude_desktop_config.json`

- **ILibrary Interface**: Unified interface for local and server mode operations
  - All ILibrary methods are async (Promise-based)
  - Unified `find()`, `update()`, `remove()` methods (replaces id/uuid-specific variants)
  - `ILibraryOperations` interface for high-level operations (search, list, cite, import)
  - `OperationsLibrary` class wrapping ILibrary with operation functions
  - `ServerClient` implements `ILibraryOperations` for HTTP server mode
  - Simplified CLI commands with no mode branching logic

- **HTTP Server File Reload**: Auto-reload on library file changes (same pattern as MCP server)

- **Search Enhancements (Phase 11)**: Improved search functionality
  - Case-sensitive matching for consecutive uppercase letters (AI, RNA, API, etc.)
    - Query "AI" matches "AI therapy" but not "ai therapy" or "Ai therapy"
    - Query "api" still matches "API endpoint" (no consecutive uppercase in query)
    - Works with partial matches: "RNA" matches "mRNA sequencing"
  - Author full given name search support
    - Query "author:Takeshi" matches author with given name "Takeshi"
    - Previously only matched on family name and initial
  - Custom tags field support (`custom.tags`)
    - New `tag:` search prefix for tag-specific search
    - Tags included in multi-field (bare) search
    - Schema updated to include `tags` in CslCustomSchema

- **Full-text Management (Phase 10)**: New `fulltext` command for PDF and Markdown file management
  - `fulltext attach`: Attach PDF or Markdown files to references
    - Auto-detect format by file extension
    - Support stdin input with `--pdf` or `--markdown` flags
    - Copy (default) or move (`--move`) files to fulltext directory
    - Overwrite protection with `--force` option
  - `fulltext get`: Retrieve attached file paths or content
    - Output paths for PDF and/or Markdown files
    - Output content to stdout with `--stdout` option
  - `fulltext detach`: Remove file associations from references
    - Detach metadata only (default) or delete files with `--delete`
  - Auto-generated filenames: `{id}[-PMID{PMID}]-{uuid}.{ext}` format
  - Configuration: `fulltext.directory` setting in `config.toml`
  - Reference removal integration: Warn if fulltext attached, delete with `--force`
  - Server mode support: Uses `executeUpdate` infrastructure

### Changed

- **Server Mode Performance Optimization (Phase 9)**: Introduced `ExecutionContext` pattern
  - New discriminated union type `ExecutionContext` for server/local mode distinction
  - `createExecutionContext()` function checks server availability before loading library
  - In server mode, library is NOT loaded redundantly - commands use HTTP API instead
  - All CLI commands updated to use `ExecutionContext` pattern
  - New server routes with `byUuid` option: `/api/references/id/:id` and `/api/references/uuid/:uuid`
  - `ServerClient` methods now support `{ byUuid?: boolean }` option for ID vs UUID lookup
  - E2E tests for server/local mode transitions
  - Performance tests validating server mode optimization

- **Operation Integration (Phase 8)**: Refactored all commands to use unified pattern
  - Unified operation layer in `features/operations/` for all commands
  - Dedicated server routes (`POST /api/list`, `/api/search`, `/api/cite`)
  - ServerClient methods (`list()`, `search()`, `cite()`, `remove()`, `update()`)
  - Consistent `executeXxx()` + `formatXxxOutput()` pattern across CLI commands
  - Architecture: CLI → operations → server API or direct library access

### Added

- **Multi-Format Import**: Extended `add` command to support multiple input formats
  - BibTeX (`.bib`) and RIS (`.ris`) file parsing via citation-js plugins
  - DOI lookup via Crossref API (supports `10.xxx` and URL formats)
  - PMID lookup via PMC Citation Exporter API
  - Automatic format detection by file extension and content
  - DOI URL normalization (doi.org, dx.doi.org variants)
  - Multiple identifiers support (whitespace-separated PMID/DOI mix)
  - stdin content handling for piped input
  - Variadic input: `add [input...]` accepts multiple files/identifiers
  - `--format` option to explicitly specify input format
  - `--verbose` option for detailed error information
  - Response caching to avoid redundant API calls
  - Rate limiting for PMID (3-10 req/sec) and DOI (50 req/sec) APIs
  - PubMed configuration in `config.toml`:
    - `pubmed.email`: Contact email (recommended by NCBI)
    - `pubmed.api_key`: NCBI API key (increases rate limit to 10 req/sec)
  - Environment variable support: `PUBMED_EMAIL`, `PUBMED_API_KEY`
  - Server mode support: Uses server API when server is running

- **Citation Generation**: New `cite` command for generating formatted citations
  - Generate bibliography entries using CSL (Citation Style Language) styles
  - Generate in-text citations with `--in-text` option
  - Support for multiple citation styles (APA, Vancouver, Harvard)
  - Custom CSL file support via `--csl-file` option
  - Multiple output formats: text, HTML, RTF (`--format` option)
  - Locale support for internationalization (`--locale` option)
  - UUID lookup support (`--uuid` option)
  - Automatic fallback to simplified format when CSL processor fails
  - Configuration options in `config.toml`:
    - `citation.default_style`: Default CSL style (default: "apa")
    - `citation.csl_directory`: Directories for custom CSL styles
    - `citation.default_locale`: Default locale (default: "en-US")
    - `citation.default_format`: Default output format (default: "text")
  - Server mode support: Uses server API when server is running

## [0.1.0] - Initial Release

### Added

- Core reference management functionality
- CSL-JSON as single source of truth
- Library management with UUID-based tracking
- CLI commands:
  - `list`: List all references
  - `search`: Search references
  - `add`: Add new references
  - `remove`: Remove references
  - `update`: Update existing references
  - `server`: Manage HTTP server for library access
- Multiple output formats: JSON, BibTeX, pretty-print
- Duplicate detection
- File monitoring and automatic reload
- Write safety and conflict handling
- Configuration file support (TOML format)
- Backup system for library files
- HTTP server with REST API
- Cross-platform support (Linux, macOS, Windows)

[Unreleased]: https://github.com/ncukondo/reference-manager/compare/v0.42.0...HEAD
[0.42.0]: https://github.com/ncukondo/reference-manager/compare/v0.41.0...v0.42.0
[0.41.0]: https://github.com/ncukondo/reference-manager/compare/v0.40.0...v0.41.0
[0.40.0]: https://github.com/ncukondo/reference-manager/compare/v0.39.0...v0.40.0
[0.39.0]: https://github.com/ncukondo/reference-manager/compare/v0.38.0...v0.39.0
[0.38.0]: https://github.com/ncukondo/reference-manager/compare/v0.37.1...v0.38.0
[0.37.1]: https://github.com/ncukondo/reference-manager/compare/v0.37.0...v0.37.1
[0.37.0]: https://github.com/ncukondo/reference-manager/compare/v0.36.1...v0.37.0
