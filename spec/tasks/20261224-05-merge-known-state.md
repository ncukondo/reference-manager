# Task: `ref conflicts merge <file>` can merge a state that this computer has had before (#215)

## Purpose

A file whose content is that of one of this computer's backups is a `known-state`: "nothing in it can be missing". This is only
true as long as the library goes on from its own backups. If a sync client has put another version in its place, a change
can be in the backup and not in the library. A user who then gets the right version from the cloud's version history and puts it
beside the library cannot merge it.

## Decisions

- `ref conflicts merge <file>` with a known state **named by the user** makes a plan. Without a name, known states are left out
  as now. There is no new warning on other commands: after an ordinary conflict a known state is the normal case
- Such a copy is merged **two-way**, as with `--no-base`, without looking for a common ancestor: the backup equal to the copy would be
  taken, and every difference would be read as a change of the library. So nothing is removed, references that only the copy has are
  added, and a field with two values is a conflict that is asked about. The plan says why, and that references removed from the
  library since then come back
- `--base <file>` still decides, if given. Decide what happens if it names the very state of the copy, and write it in the spec
- If the copy is the same as the library now, or the plan has nothing to add or ask, it says that nothing is to be merged
- Several files in one command: known states among them follow the same rule, each with its own way of merging. Check the order, and
  `--allow-removals`
- A copy already merged (`mergeRecorded`), undoing a merge, and setting the copy aside after the merge work as for other copies.
  Take care of a known state that is one only because of a merge (`isBeforeMerge`)
- **Texts**: "nothing in it is missing" is not said any more in `ref conflicts`, in `merge`, in the README and the spec. Say what is known (the library has
  had this content on this computer) and what to do if a change from it is missed. `set-aside` without names still moves known
  states: they are backed up
- No new option, and no change of the verdict names or of the JSON fields that exist

## References

- Spec: `spec/features/conflict-copies.md` ("Verdicts", merge), `spec/decisions/ADR-019-conflict-copies.md`
- Code: `src/features/conflict-copies/find.ts`, `base.ts`, `src/cli/commands/conflicts.ts`, `conflicts-merge.ts`
- README (en/ja): the part on versions from the version history (#214)

## Steps (TDD: failing test first, see `spec/guidelines/testing.md`)

- [ ] The five steps of the issue as a failing test
- [ ] Specs and ADR-019, then the merge of a named known state
- [ ] Texts, README (en/ja), CHANGELOG
- [ ] The steps of the issue once with the CLI, in temporary folders

## Completion Checklist

- [ ] Unit tests, lint, typecheck and build pass; the e2e files concerned pass locally, all e2e in CI
- [ ] Specs, README (en/ja) and CHANGELOG.md updated
- [ ] PR created
