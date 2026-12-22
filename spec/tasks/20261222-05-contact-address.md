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

Guidance: none on every request (no service requires an address). When Crossref or Open Library answers
429 (rate limit) or 403 (blocked) and no address is set, the error ends with a hint naming that service;
`ref add` prints it whole on its own line. The README and the spec explain the setting.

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

### Step 6: Review of PR #163

- [x] The hint is printed whole on its own line in `ref add`'s text output (errors are cut to 80
  characters); JSON output unchanged — `src/cli/commands/add.test.ts`
- [x] The hint names the service that answered (Crossref, Open Library); none for Google Books or an
  unknown service — `src/features/import/contact.test.ts`, `fetcher.test.ts`
- [x] Blank addresses are no address on every path (loader, PubMed, `ref check`, Unpaywall, NCBI, the
  Crossref pool); a set but empty `REFERENCE_MANAGER_EMAIL` sends none — `loader.test.ts`,
  `pubmed-client.test.ts`, `crossref-client.test.ts`
- [x] `ref check`'s Crossref requests send the tool's User-Agent
- [x] Documents: README (en, ja), spec, CHANGELOG

## Left for Later Steps

Found during the work or the review; not fixed here:

- `ref check` checks 5 references at once, so its Crossref requests can exceed the concurrency limits
  (1 without a contact address, 3 with one); the limiter only spaces their starts. When Crossref answers
  429, `ref check` reports `[OK]`
- `ref check --fix` re-fetches a PMID with `fetchPmids([pmid], {})`: no `pubmed.email`, no API key
- Open Library allows 1 request per second (3 with a contact address), but ISBN requests share one
  limiter of 10 per second with Google Books (both are asked inside `Cite.async`)
- Adding many uncached DOIs is as slow as Crossref's limits: about 20 s per 100 without an address
  (10 s with one), with no progress output
- `ref add --verbose` does not reach `add`: the program-level `--verbose` takes the flag (#160)

## Completion Checklist

- [x] All tests pass (`npm run test`)
- [x] Lint passes (`npm run lint`)
- [x] Type check passes (`npm run typecheck`)
- [x] Build succeeds (`npm run build`)
- [x] CHANGELOG.md updated
- [x] Close linked issue (include `Closes #162` in PR description)
- [ ] Move this file to `spec/tasks/completed/` (on main after merge)
