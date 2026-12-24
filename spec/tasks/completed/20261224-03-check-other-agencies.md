# Task: `ref check` compares the metadata of DOIs of other agencies (#194)

## Purpose

`ref check` compares metadata only with Crossref. A DOI of another agency (JaLC, DataCite, mEDRA, ...) is `unverified`, and a
wrong title, volume or page of such a reference is not found. The agencies have records to compare with.

## What the records look like

Ten public records were looked at (seven of JaLC, three of DataCite). Of the seven of JaLC:

- Title in Japanese and English: 3; in Japanese only: 3; in English only: 1. Authors in both: 2
- `lang` is `null` in some entries of 3 records, also where another entry has one. `content_language` can be `null` or not
  be the language of the first entry. Entries of the authors can have no `lang` where the title has
- `journal_title_name_list` has `type` `full`, `abbreviation` and `before` (an earlier title), several of one language, and an entry
  without `lang` and `type` such as `<Japanese title> = <English title>`
- A subtitle can be in one language only. `publication_date` can have only the year. `article_number` can stand beside pages

DataCite at doi.org (CSL-JSON): the DOI in capitals; arXiv gives only the year; a DOI for all versions of a software (Zenodo)
gives the date of the newest version, whichever was cited; a group is a `family` name; `type` can be `software`.

## Decisions

- **Source**: after a Crossref 404, doiRA is asked as now. For JaLC the JaLC REST API is asked, with the entries of all
  languages; for every other agency doi.org by content negotiation. With `--no-metadata` neither is asked. One more
  request per such DOI, through the `RequestRun` like the others (retries, spacing, progress, Ctrl+C, 10-second limit)
- **Language**: the script of a value decides, not `lang`: Japanese if it has kana or kanji, else not. Only values of
  the same language are compared. Title, authors and journal are decided one by one: a reference can have a Japanese title and romanized
  authors. If the record has several values of that language, one that is the same is enough
- **No value in the language of the reference**: the field is not compared, and it is no difference. The result names these fields
  (text and JSON output, and saved), such as `Not compared: title, author (the record has them only in Japanese)`
- **Journal**: `abbreviation`, `before` and each side of ` = ` count as titles of the journal, for being the same only. They are
  never offered as the new value
- **Year, volume, issue, page** are compared in any language, with the notation rules of #209. If both pages and
  `article_number` are there, either is the same
- **Dates of datasets and software are not compared** (the type of the record or of the reference). They need not be named as not compared
- **Status**: a real difference is `metadata_outdated` or `metadata_mismatch`, as for Crossref. Without one the
  reference stays `unverified`, never `ok`: only Crossref publishes updates such as retractions. `other_agency` then has only the
  part `updates`, and the message says that the metadata is the same as the record of the agency, and that updates were not
  checked. If no field could be compared, the metadata stays unverified, too. Decide how a title that was not compared
  is counted for `metadata_mismatch`: a wrong registration should be found, but never from the language alone
- **Failure** of the agency's service (error, timeout, refusal, a record that cannot be read): `service_failed` for `metadata`,
  naming the service, asked again on the next run. Changed after the review of #217: a 404, a 406 and an answer that is not JSON
  are lasting, so they are `no_record`, and `--days` applies. Never a finding. `updates` stays `other_agency`
- **`--fix`** takes the values from the same record and of the same language as the comparison, so that it never replaces an
  English title by the Japanese one or the reverse, and never changes a field that was not compared. The preview shows
  what is written
- **Kept findings**: `metadata_*` of such a DOI goes or stays by the rules of "What Is Kept of the Previous Check" with the
  agency as the source. Findings saved by earlier versions, and saves read by 0.41.0, must do no harm: say in the PR what
  happens in both cases
- `ref add` does not change

## References

- Spec: `spec/features/check.md` (What Could Not Be Verified, Metadata Comparison, output formats), `spec/features/add.md` (DOI Records)
- Code: `src/features/check/` (`checker.ts`, `unverified.ts`, `metadata-comparator.ts`, `notation.ts`, `saved-check.ts`,
  `fix-actions.ts`), `src/features/import/doi-records.ts`, `src/features/import/fetcher.ts`, `src/cli/commands/check.ts`

## Steps (TDD: failing test first, see `spec/guidelines/testing.md`)

- [x] Specs first: the rules above in `check.md`
- [x] Reading a record of JaLC with all its languages, and of other agencies at doi.org; table tests with made-up records of
  every shape above
- [x] Comparison by language; for every rule also a pair that must stay a difference (another volume, another Japanese title)
- [x] Status, messages, JSON output, saving, kept findings
- [x] `--fix` and its preview
- [x] An e2e or script check of the CLI with a replaced network, for one JaLC and one DataCite DOI
- [x] README (en/ja) where concerned, and CHANGELOG

## Completion Checklist

- [ ] Unit tests, lint, typecheck and build pass; the e2e files concerned pass locally, all e2e in CI
- [x] Specs, README (en/ja) where concerned, and CHANGELOG.md updated
- [ ] PR created
