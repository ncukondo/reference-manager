# Task: README on conflict copies for researchers (#136, ADR-019 step 4)

## Purpose

Steps 1 to 3 each added items to "Conflict Copies" in the README. It is now a list of about 20 dense items, written for
someone who knows the feature. A researcher who sees the warning for the first time needs to know what has happened, that
nothing is lost yet, and what to type. ADR-019 step 4 asks for that, and for the places that `ref` cannot look in.

## Decisions

- `README.md` and `README_ja.md`, the same content and order in both. No code, no change of behaviour. If the text and the
  program do not agree, the text follows the program; if the program seems wrong, report it and do not change it
- Rewrite the section in this order:
  1. **What a conflict copy is**, and when it comes about, in a few plain sentences, with the file names of the clients. The
     changes in it are not lost, but not in the library either
  2. **What to do when the warning appears**: numbered steps from the warning to the finished merge, for a person at a terminal.
     Wait until the sync has finished; `ref conflicts`; `merge --dry-run`; `merge`; what a question looks like and what each
     answer does; look at the list of dropped values; where the copy goes. One short example of real output
  3. **If the merge was wrong**: the steps to undo it, in the right order, as `merge` prints them
  4. **How to avoid conflicts**: let the sync finish before the other computer changes the library; keep backups on
  5. **Copies that `ref` cannot find**: Google Drive's `Lost & Found` folder, version histories of the clients (OneDrive,
     Dropbox, Google Drive), an iCloud copy not downloaded yet. What to do: put the file beside the library under a name such as
     `library (1).json`, then `ref conflicts`. Check that this works. State where a client keeps such files only as far as
     ADR-019 has a source, and say that it can differ
  6. **For scripts and AI agents**: exit code 2, `--prefer`, `--yes`, `--allow-removals`, `-o json`
  7. **Details and limits**: what is left of the present items, shorter. Every limit by which a change could be lost or a copy
     missed must stay (editor changes, values set back, more than half replaced, another library in the folder, `ref check`
     records, `max_age_days`)
- Plain words. Keep it shorter than now if nothing needed goes. Section anchors that other sections link to must still work
- Mention in "Concurrent Commands" stays; no text twice
- ADR-019 step table: fill in row 4. `CHANGELOG.md`: one line only if a reader gains from it

## Reference Files

- `README.md`, `README_ja.md`: "Conflict Copies"
- `spec/features/conflict-copies.md`, `spec/decisions/ADR-019-conflict-copies.md`
- `src/cli/commands/conflicts*.ts` for the exact output

## Manual Verification

- [x] Every command and output in the section was run on a made-up library in a temporary folder with two simulated
  computers (ADR-019, "Testing without cloud drives"), the undo steps included, and copied from there
- [x] A copy brought from elsewhere and named `library (1).json` is found and merged

## Completion Checklist

- [x] Lint, typecheck and unit tests pass; links and anchors in both READMEs work
- [ ] CI passes
