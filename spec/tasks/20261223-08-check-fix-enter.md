# Task: `ref check --fix` goes on after Enter (#204)

Builds on #199 (`20261223-06`), which changed the labels and actions of `--fix`.

## Purpose

`selectFixAction` waits for Ink to exit, but `onSelect` and `onCancel` never end it: Enter does nothing, and Ctrl-C
then applies the choice. After a reference was removed, `--fix` still asks about its other findings.

## Decisions

- Enter applies the choice and goes to the next finding; cancelling (Esc) skips that finding only
- Ctrl-C ends `--fix` and applies nothing more. What was applied before stays, and the summary is shown
- After a removal, the other findings of that reference are not asked
- Look at how `style-select.ts` and `validation-prompt.ts` end their screens, and check the others for the same defect
- The tests run the real component (`ink-testing-library` or a pseudo-terminal), not a replaced `render`

## References

- Issue: #204. Spec: `spec/features/check.md`. Code: `src/features/check/fix-interaction.ts`

## Steps (TDD: failing test first, see `spec/guidelines/testing.md`)

- [ ] Enter, Esc and Ctrl-C
- [ ] Removal ends the questions about that reference
- [ ] Two and more findings in a row; the terminal is left in a usable state

## Completion Checklist

- [ ] Unit tests, lint, typecheck and build pass; driven once in a pseudo-terminal with replaced services
- [ ] Spec and CHANGELOG.md updated
- [ ] PR created
