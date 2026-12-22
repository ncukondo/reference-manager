# Task: Contact address for external services set by the user

## Purpose

`ref add` sent a contact address that was fixed in the source (`src/features/import/fetcher.ts`) to
Crossref and the services that citation-js asks (doi.org, Google Books, Open Library). The user could not
set their own (#162).

The address now comes from the existing top-level `email` setting (env `EMAIL`), which the README already
describes as the shared address for Crossref. Without it, requests carry no contact address.

What the services ask, from their public documents:

| Service | Contact | Effect |
|---------|---------|--------|
| Crossref REST API (and doi.org content negotiation, which redirects to it) | Optional, recommended (`mailto` in the User-Agent or the query) | Polite pool: 10 DOI lookups/s and 3 concurrent instead of 5/s and 1; Crossref can contact the user before blocking |
| Open Library (ISBN, through citation-js) | Asked of applications that call it often (User-Agent with a contact) | 3 req/s instead of 1 |
| Google Books (ISBN) | Not asked | — |
| PMC Citation Exporter (PMID) | Not asked (3 req/s, no concurrency) | `pubmed.email` is still sent as before |
| arXiv API | Not asked | — |

Guidance: none on every request (no service requires an address). When a service answers 429 (rate
limit) or 403 (blocked) and no address is set, the error says how to set `email`. The README and the spec
explain the setting.

## References

- Issue: #162
- Spec: `spec/features/add.md`, `spec/features/config-command.md`
- Related: `src/features/import/fetcher.ts`, `src/features/import/importer.ts`,
  `src/features/operations/add.ts`, `src/cli/commands/add.ts`, `src/cli/index.ts`,
  `src/features/check/fix-actions.ts`

## TDD Workflow

For each step, follow the Red-Green-Refactor cycle (see `spec/guidelines/testing.md`).

## Steps

### Step 1: Fetcher takes the contact address from its caller

- [ ] Write test: `src/features/import/fetcher.test.ts` — User-Agent with and without `mailto`
  (Crossref fallback request through a stubbed `fetch`, citation-js `util.setUserAgent`), DOI and ISBN;
  hint on 429/403 only without an address
- [ ] Verify Red
- [ ] Implement: `buildUserAgent(email?)`, `fetchDoi(doi, { email })`, `fetchIsbn(isbn, { email })`;
  no address in the source
- [ ] Verify Green
- [ ] Lint/Type check

### Step 2: Pass `email` from the config to the import and to `ref check` fixes

- [ ] Write test: importer / add operation / `executeAdd` pass `contactEmail` to the fetcher; fix actions pass it
- [ ] Verify Red
- [ ] Implement
- [ ] Verify Green
- [ ] Lint/Type check

### Step 3: Documents

- [ ] Spec: `spec/features/add.md` (contact address), `spec/features/config-command.md` (`email`, `EMAIL`)
- [ ] `ref config keys` description of `email`
- [ ] README (en, ja): which services receive `email`; examples use `example.com`
- [ ] CHANGELOG

## Completion Checklist

- [ ] All tests pass (`npm run test`)
- [ ] Lint passes (`npm run lint`)
- [ ] Type check passes (`npm run typecheck`)
- [ ] Build succeeds (`npm run build`)
- [ ] CHANGELOG.md updated
- [ ] Close linked issue (include `Closes #162` in PR description)
- [ ] Move this file to `spec/tasks/completed/`
