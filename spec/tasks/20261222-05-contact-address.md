# Task: Contact address for external services set by the user

## Purpose

`ref add` sent a contact address that was fixed in the source (`src/features/import/fetcher.ts`) to
Crossref and the services that citation-js asks (doi.org, Google Books, Open Library). The user could not
set their own (#162).

The address now comes from the top-level `email` setting or `REFERENCE_MANAGER_EMAIL`. The general `EMAIL`
variable is no longer read anywhere (decided by the user): other programs (git, mail tools) read it, and an
address set for them was sent to Crossref, PubMed, Unpaywall and NCBI. Without an address, requests carry
none.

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
- Related: `src/features/import/fetcher.ts`, `src/features/import/rate-limiter.ts`, `src/config/loader.ts`,
  `src/config/env-override.ts`, `src/features/check/fix-actions.ts`

## Steps

### Step 1: Fetcher takes the contact address from its caller

- [x] Write test: `src/features/import/fetcher.test.ts` — User-Agent with and without `mailto`
  (Crossref fallback request through a stubbed `fetch`, citation-js `util.setUserAgent`), DOI and ISBN;
  hint on 429/403 only without an address
- [x] Verify Red
- [x] Implement: `buildUserAgent(email?)`, `fetchDoi(doi, { email })`, `fetchIsbn(isbn, { email })`;
  no address in the source
- [x] Verify Green
- [x] Lint/Type check

### Step 2: `REFERENCE_MANAGER_EMAIL` instead of `EMAIL`

- [x] Write test: `src/config/loader.test.ts`, `src/config/env-override.test.ts` — the new variable sets
  `email` and the services' fallbacks; `EMAIL` is ignored
- [x] Verify Red
- [x] Implement
- [x] Verify Green
- [x] Lint/Type check

### Step 3: Pass `email` from the config to `ref add` and `ref check --fix`

- [x] Write test: importer / add operation / `executeAdd` pass `contactEmail`; fix actions and the fix
  interaction pass the contact to `fetchDoi`
- [x] Verify Red
- [x] Implement
- [x] Verify Green
- [x] Lint/Type check

### Step 4: Crossref rate limits of the public and polite pools

- [x] Write test: `rate-limiter.test.ts` (5/s without, 10/s with a contact), `fetcher.test.ts`,
  `crossref-client.test.ts`
- [x] Verify Red
- [x] Implement
- [x] Verify Green
- [x] Lint/Type check

### Step 5: Documents

- [x] Config templates and the `ref config keys` description of `email` (completion reads the same list)
- [x] Spec: `spec/features/add.md` (contact address, rate limits), `spec/features/config-command.md`
- [x] README (en, ja): contact address, `REFERENCE_MANAGER_EMAIL`, migration from `EMAIL`;
  examples use `example.com`
- [x] CHANGELOG

## Completion Checklist

- [ ] All tests pass (`npm run test`)
- [ ] Lint passes (`npm run lint`)
- [ ] Type check passes (`npm run typecheck`)
- [ ] Build succeeds (`npm run build`)
- [x] CHANGELOG.md updated
- [ ] Close linked issue (include `Closes #162` in PR description)
- [ ] Move this file to `spec/tasks/completed/`
