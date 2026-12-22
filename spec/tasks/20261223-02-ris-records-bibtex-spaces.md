# Task: One RIS record is one reference; BibTeX keeps full-width spaces (#190, #186)

## Purpose

- **RIS (#190)**: citation-js skips a tag without a value before it looks at the tag, so neither an empty `TY` nor
  the usual `ER  -` ends a record. A second record with an empty `TY` is silently merged into the first, or, if both
  have dates, the whole file fails. A first record with an empty `TY`, or one record with two `PY`, also makes
  the whole file fail. A record with an unknown type loses every field.
- **BibTeX (#186)**: citation-js reads U+3000 as a space, in every field.

## Decisions

- Split RIS into records here (`TY`, `ER`) and convert each on its own. One bad record is reported with its
  number and reason; the others are imported
- An empty or unknown `TY` is imported as `document`, with a warning that names the record. A record that starts
  without a `TY` line after an `ER` must not be merged into another one or be lost silently
- NBIB goes through RIS: one entry stays one record, and its identifiers stay with the right entry
- BibTeX: stand-in for U+3000 before citation-js, restored after it, in all fields including names, the id and
  `custom`. Input that already holds the stand-in character must not be changed. Keywords keep their rules
- Names: only keep the space here. Order of Japanese names and organizations are #187, a later task

## References

- Spec: `spec/features/add.md` (RIS Lines, BibTeX Symbols, Inputs With Nothing to Import, Keywords)
- Code: `src/features/import/parser.ts`, `bibtex-fields.ts`, `keywords.ts`, `importer.ts`

## Steps (TDD: failing test first, see `spec/guidelines/testing.md`)

- [ ] RIS record splitting: CRLF, no `ER`, `ER` with and without trailing space, text before the first record,
      wrapped lines, the examples of #190 with and without dates
- [ ] Failures per record, reported by `ref add` (text, JSON, exit code)
- [ ] Empty and unknown types with a warning
- [ ] NBIB: number of entries and records agree
- [ ] BibTeX: U+3000 in title, author, journal, note, keywords; a Japanese export as sample (made-up data)

## Completion Checklist

- [ ] Unit tests, lint, typecheck and build pass; the e2e files concerned pass locally, all e2e in CI
- [ ] Specs, README (en/ja) where concerned, and CHANGELOG.md updated
- [ ] PR created
