# Task: `ref check` never says ok for what it could not check (#192)

## Purpose

`ref check` asks only Crossref about a DOI and ignores every failure. A DOI of another agency (JaLC, DataCite)
gets a 404 and is reported and saved as `ok`. The same happens on a 503, a network error, and a check that
throws (`buildFallbackResult`), and PubMed failures are dropped too. The saved `ok` also keeps the reference from being
checked again for 7 days, so a retraction stays unnoticed.

## Decisions

- A new result status says that the reference was not (fully) verified, with a machine-readable reason:
  the DOI belongs to another registration agency (named), or a service failed (which, and why)
- On a Crossref 404, ask doi.org's doiRA for the agency, reusing `fetchDoiRa` of `import/fetcher.ts`
- Another agency: shown as "not covered" for both metadata and updates such as retractions. It is saved,
  so `--days` applies. Comparing with the record of doi.org or JaLC is out of scope (separate issue)
- A result with a service failure is saved, with the reason and with what the other source found. A reference
  whose saved check has a failure is checked again on the next run, whatever `--days` says (decided in the
  review of PR #196; before: not saved)
- A failure or a lesser finding does not remove a saved finding, such as a retraction: it stays until its
  source answers again, and is marked as kept. If the source answers without it, it goes. An earlier `ok` is
  not kept: a failure after it is saved as `unverified`
- Findings of the other source are kept: a retraction found in PubMed is a warning even if Crossref failed or
  does not cover the DOI. Never `ok` while a source that should have answered did not
- Timeouts for `queryCrossref` and `queryPubmed`, as in `import/fetcher.ts`
- Text output, summary counts and JSON show the new status. New JSON values are listed in CHANGELOG
- CHANGELOG tells users to run `ref check --all --days 0` once: earlier `ok` results may be of this kind

## References

- Spec: `spec/features/check.md`
- Code: `src/features/check/`, `src/features/operations/check.ts`, `src/cli/commands/check.ts`

## Steps (TDD: failing test first, see `spec/guidelines/testing.md`)

- [x] Crossref client: timeout; 404 told apart from other failures
- [x] PubMed client: timeout; failures reported to the checker, also those of the metadata comparison
- [x] Checker: agency lookup, new status, combination of both sources (table test)
- [x] Operation: what is saved, `--days`, thrown errors, summary
- [x] CLI: text and JSON output, `--fix` with the new status
- [x] No test sends a request: `fetch` is replaced

## Completion Checklist

- [x] Unit tests, lint, typecheck and build pass; the e2e files concerned pass locally, all e2e in CI
- [x] Specs, README (en/ja) where concerned, and CHANGELOG.md updated
- [x] PR created
