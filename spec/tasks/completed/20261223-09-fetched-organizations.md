# Task: `ref add <DOI>` keeps organizations as authors (#205)

Completes #187 (`20261223-05`), which did the same for BibTeX, RIS and NBIB.

## Purpose

Crossref (through doi.org) gives an organization as `{"name": "World Health Organization"}`. Neither the conversion
by citation-js nor the validation of fetched data reads `name`, so the author disappears without a warning.
`ref check --fix` uses the same code.

## Decisions

- `name` becomes a CSL `literal`, at its place in the list, for `author`, `editor` and every other name field
- An entry with `family` stays a person, also if it has a `name`. Other keys (`sequence`, `affiliation`) stay dropped
- Check the other sources too (PubMed, arXiv, ISBN, JaLC): fix what loses an organization in the same way
- References in the library are not changed; the CHANGELOG says how to find those without an author
- No request to a service: replace fetch

## References

- Issue: #205. Spec: `spec/features/add.md`
- Code: `src/features/import/fetcher.ts`, `FetchedCslItemSchema` in `src/core/csl-json/types.ts`

## Steps (TDD: failing test first, see `spec/guidelines/testing.md`)

- [x] `ref add <DOI>`: organizations only, and mixed with persons
- [x] Other name fields and other sources
- [x] `ref check` and its `--fix` agree with what is stored

## Completion Checklist

- [x] Unit tests, lint, typecheck and build pass; the e2e files concerned pass locally, all e2e in CI
- [x] Specs and CHANGELOG.md updated
- [x] PR created
