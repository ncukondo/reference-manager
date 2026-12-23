# Task: `ref check` does not report differences that are only notation (#209)

## Purpose

About three quarters of the references of a large library get `metadata_outdated`, nearly all for another way of writing the
same data. Real updates, such as page numbers added after publication, are lost among them.

## Decisions

- A difference that is only notation is **no finding**: with no other difference the reference is `ok`. Only its number is
  told, once for the run: a line after the summary, and a count for each result and in the summary of the JSON output
- Only notation, compared by field:
  - `title`, `container-title`, names: case, kinds of hyphens, dashes, quotation marks and spaces, Unicode normalization,
    markup such as `<i>` and the spaces around it, HTML entities, punctuation at the end
  - `author`: dots after initials; a given name against its initials (`Megan J` and `M. J.`). A missing or additional author,
    or another order, is a real difference
  - `container-title`: an abbreviation of the other. No list of journals and no request: each word of the short form
    begins a word of the long one, in order, only words such as "of", "the", "and" are skipped. The first letters of
    the words as an acronym (`BMJ`) are not decided here: report in the PR what you chose and why
  - `issued`: one is the other with less detail (`2016-7` and `2016-7-1`). Another year or month is a real difference
  - `page`: a shortened last page (`123-9` and `123-129`), kinds of dashes; `volume`, `issue`: `Volume 13` and `13`, leading zeros
- When in doubt, it is a real difference. A value missing locally is real; a field that only the remote record lacks: decide
  from what `--fix` could do with it, and write it in the spec
- `metadata_mismatch`: compare title and authors after the same normalization, so that notation alone never makes one. A wrong
  registration must still be found: do not loosen the thresholds
- A finding lists only fields with a real difference. `--fix` and `ref update` still take the whole remote record as before
  when the user asks for it; if the fix would also change fields that differ only in notation (a journal title to its long
  or short form), the preview shows this. Say in the PR if they cannot be shown without a larger change
- A saved `metadata_*` finding goes with the next comparison, as the spec says already; test it, and tell in CHANGELOG that the
  next `ref check` after `--days` (or `--days 0`) clears them
- Pure functions with a table test: real pairs from the issue, and for every rule a pair that must stay a difference
  (`J Clin Med` and `J Clin Medicine Res`, volumes `13` and `31`, `e123` and `123`)

## References

- Spec: `spec/features/check.md` (Metadata Comparison, Classification Logic, output formats)
- Code: `src/features/check/metadata-comparator.ts`, `metadata-similarity.ts`, `checker.ts`, `fix-actions.ts`,
  `src/features/operations/check.ts`, `src/cli/commands/check.ts`
- #210 is implemented at the same time in another branch (requests, progress and saving): stay out of these parts

## Steps (TDD: failing test first, see `spec/guidelines/testing.md`)

- [ ] Comparison by field, table tests
- [ ] Classification, with mismatches that are notation, and wrong registrations that must stay mismatches
- [ ] Text and JSON output with the counts; saved findings go
- [ ] `--fix` preview
- [ ] Specs and CHANGELOG

## Completion Checklist

- [ ] Unit tests, lint, typecheck and build pass; the e2e files concerned pass locally, all e2e in CI
- [ ] Specs, README (en/ja) where concerned, and CHANGELOG.md updated
- [ ] PR created
