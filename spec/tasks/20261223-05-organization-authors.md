# Task: Organizations as authors, and the order of Japanese names (#187)

Builds on #190/#186 (`20261223-02`), which rewrote the RIS and NBIB reading in `parser.ts`.

## Purpose

- BibTeX `{{World Health Organization}}` is stored as a `family` name; NBIB `CN` is dropped
- `ref export` writes a `literal` author to BibTeX without braces, so it is read back as "Organization, World Health"
- Without a comma, citation-js takes the last word as the family name: `山田 太郎` becomes family 太郎, given 山田
- NBIB entries without a blank line between them are merged silently

## Decisions

- BibTeX: an author wholly in one more pair of braces is a `literal`. A braced family name with a given name
  (`{van der Berg}, Jan`) stays a person
- NBIB: `CN` is a `literal` author, in its place among the authors
- RIS: a name of several words without a comma is a `literal` already. One word (`UNESCO`) and a name with a comma
  (`Ministry of Health, Labour and Welfare`) cannot be told from a person: unchanged, and said so in the spec
- BibTeX output writes a `literal` in braces, so export and import give the same author. Check editors too
- **Japanese names**: a name without a comma, wholly in kanji/kana, of two parts separated by white space (ASCII or
  U+3000), is "family given", in BibTeX and RIS alike. Double braces keep such a name as a `literal`
- Latin names separated by U+3000 are split like those separated by a space (a step back of #186)
- NBIB: a second `PMID` starts a new entry, also without a blank line
- `ref check` compares and shows `literal` authors correctly; Crossref gives organizations as `name`
- Existing libraries are not changed. CHANGELOG tells how to find such authors, with a command that works
- Ids of new references and duplicate detection against references stored in the old form: test, and describe
  what changes

## References

- Spec: `spec/features/add.md`, `spec/features/check.md`
- Code: `src/features/import/` (`parser.ts`, `bibtex-fields.ts`), `src/features/format/bibtex.ts`,
  `src/features/check/metadata-comparator.ts`, `crossref-client.ts`, `src/features/duplicate/detector.ts`

## Steps (TDD: failing test first, see `spec/guidelines/testing.md`)

- [x] BibTeX organizations, also several and mixed with persons, and editors
- [x] BibTeX output and round trip
- [x] NBIB `CN` and entry separation
- [x] Order of Japanese names, in both formats; Latin names with U+3000
- [x] Check, duplicates, ids

## Completion Checklist

- [x] Unit tests, lint, typecheck and build pass; the e2e files concerned pass locally, all e2e in CI
- [x] Specs, README (en/ja) where concerned, and CHANGELOG.md updated
- [ ] PR created
