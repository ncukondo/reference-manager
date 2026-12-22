# Task: `ref check` reads all of Crossref's update types (#199)

Builds on #192 (`20261223-01`), which rewrote `src/features/check/`.

## Purpose

Crossref spells the type `expression_of_concern`; the code knows only `expression-of-concern`. `partial_retraction`,
`withdrawal` and `removal` are ignored and give `ok`. `update-to` (this record updates another) and `updated-by` (this
record was updated) are read alike, so a retraction notice itself is reported as retracted.

## Decisions

- Types are compared without regard to case, `_` and `-`
- `withdrawal` and `removal` are findings as severe as `retracted`; `partial_retraction` says that it is partial.
  The message names what happened
- `updated-by` says something about the reference itself, and so does `update-to` if it names the reference's own
  DOI (an update in place). An `update-to` for another DOI never makes it retracted. Check against
  Crossref's documentation, not against the live API, how a preprint names its published version, and keep that
  detection working
- Corrections and unknown types are not errors: not silently dropped, and not a warning that hides real ones.
  Choose the form, write it in the spec and explain it in the PR
- `--fix` offers fitting actions for the new findings

## References

- Issue: #199. Types: https://www.crossref.org/documentation/crossmark/participating-in-crossmark/
- Spec: `spec/features/check.md`
- Code: `src/features/check/`

## Steps (TDD: failing test first, see `spec/guidelines/testing.md`)

- [x] Client: direction and spelling of updates
- [x] Checker: findings per type (table test over the 12 types)
- [x] CLI labels, priority, summary, `--fix`, what is saved

## Completion Checklist

- [x] Unit tests, lint, typecheck and build pass; the e2e files concerned pass locally, all e2e in CI
- [x] Specs, README (en/ja) where concerned, and CHANGELOG.md updated
- [x] PR created
