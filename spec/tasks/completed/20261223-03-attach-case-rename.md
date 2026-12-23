# Task: `attach sync` recognizes a file whose name changed only in case (#188)

## Purpose

After `fulltext.pdf` is renamed to `Fulltext.pdf` in a file manager, `attach sync --yes` renames it to
`supplement-Fulltext.pdf`, records it as a supplement and leaves the fulltext entry pointing to a missing file. On
a file system that ignores case, `--fix` fails every time with "changed meanwhile".

## Decisions

- A recorded name that is not in the folder, and exactly one unrecorded file whose name differs only in letter
  case or Unicode form (NFC/NFD), are the same file: role and label are kept, and **the record takes the name of
  the file**. The file is not renamed
- The rule is the same on every file system. If both names exist, or several files or records fit, they are
  different files as before
- It is a change like the others: shown in the dry run, applied with `--yes`, and in TTY mode. Neither a new nor
  a missing file. `--fix` alone must not remove such an entry nor fail because of it; decide whether it
  corrects the name and write it in the spec
- Under the lock, check again that list and folder still say the same (ADR-018, section 4)

## References

- Spec: `spec/features/attachments.md`
- Code: `src/features/operations/attachments/sync.ts`, `src/cli/commands/attach.ts`

## Steps (TDD: failing test first, see `spec/guidelines/testing.md`)

- [x] Matching, with the ambiguous cases
- [x] Applying under the lock; concurrent change of the list or the folder
- [x] Case-insensitive file systems: a test that runs in CI on macOS and Windows
- [x] CLI: dry run, `--yes`, `--fix`, both, `--no-rename`, TTY, JSON output; `attach open` which syncs too

## Completion Checklist

- [x] Unit tests, lint, typecheck and build pass; the e2e files concerned pass locally, all e2e in CI
- [x] Specs, README (en/ja) where concerned, and CHANGELOG.md updated
- [x] PR created
