# Task: `ref attach sync` records no name twice, and reads a folder with an unreadable entry (#200)

## Purpose

- With an entry `supplement-mmc1.pdf` whose file is missing, a new file `mmc1.pdf` is renamed to that name by `sync --yes`, and a
  second entry of the same name is added. Such a pair also stops the matching of names that differ only in case (#188)
- `getFilesOnDisk()` gives an empty list if `stat` fails for one entry, such as a broken symbolic link. Then all files are
  shown as missing

No file is lost in either case.

## Decisions

- A new name must be free in the folder **and** in the list, also in names that differ only in letter case or Unicode form
  (`nameKey`). If it is taken, a number is added before the extension: `supplement-mmc1-2.pdf`, `-3`, ... The same for two
  new files that would get one name
- The entry of the missing file is **not** taken over: the new file need not be the same one. It stays missing, as now. If the
  same run removes it (`--fix`), its name is free
- The names are checked again under the lock: another command may have recorded one meanwhile. Nothing is changed then, as for
  the other checks there
- What the user sees before the change (preview, TUI, JSON) shows the name that is really taken. The label stays that of the
  original suggestion
- **Lists that already have a name twice**: entries that are equal in everything become one with `sync --yes` (or `--fix`), and
  the output says so. If they differ in role, label or anything else, none is removed: they are reported, with how to solve it
- An entry of the folder that cannot be read (`stat` fails) is left out alone, and named as unreadable, in text and JSON
  output. If it is in the list, it is **neither missing nor removed** by `--fix`. One that is gone since the folder was listed (`ENOENT` and no
  entry of that name any more) is simply not there; a broken link is there, and unreadable
- A folder that itself cannot be read is an error that names the folder and the reason, not "does not exist" and not a list of
  missing files. Nothing is changed
- Look whether other commands (`attach add`, `list`, `open`, `cleanup`, fulltext) have either problem in shared code. Fix it there if it is
  the same function, else report it

## References

- Spec: `spec/features/attachments.md` (or where `attach sync` is specified), `spec/decisions/ADR-018-*.md` section 4
- Code: `src/features/operations/attachments/sync.ts`, `changed-names.ts`, `src/cli/commands/attach.ts`, `src/features/attachments/`

## Steps (TDD: failing test first, see `spec/guidelines/testing.md`)

- [ ] Reproduce both problems in tests (the second has only been read in the code)
- [ ] Specs, then names, existing pairs, unreadable entries and folders
- [ ] CLI output (text, JSON, TUI), CHANGELOG, README (en/ja) where concerned

## Completion Checklist

- [ ] Unit tests, lint, typecheck and build pass; the e2e files concerned pass locally, all e2e in CI
- [ ] Specs, README (en/ja) where concerned, and CHANGELOG.md updated
- [ ] PR created
