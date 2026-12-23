# Task: `ref check` retries refused requests, shows its progress, and keeps results when stopped (#210)

## Purpose

`ref check --all` on thousands of references takes about 30 minutes without a word. Some requests are refused with 429, so a
second run is needed, and stopping it loses everything, as the results are saved at the end.

## Decisions

- Retry 429 and 503 from Crossref and PubMed, also in the other requests that `ref check` makes: up to 3 retries. Wait as
  `Retry-After` says (seconds or an HTTP date); without it 1, 2, 4 seconds with some jitter. If it asks for more than 60
  seconds, do not wait: it counts as failed. No retry for other errors or timeouts
- While one request waits, all others to the same service wait too (in the rate limiter). Requests already on their way that
  come back with 429 must not add up their waits. A retry goes through the rate limiter like any request
- If the retries fail: `service_failed`, as now. If a service refuses all the time, a run over thousands of references must
  not wait for each of them: decide a limit for the run, and write it in the spec
- Send a little slower than the published limits (about 10%) for PubMed and Crossref. Say in the spec which commands this
  concerns, as `ref add` uses the same limiter; its behaviour otherwise stays
- Progress on stderr, only if stderr is a terminal: one line that is rewritten (`Checking 1234/7783 (about 12 min left)`),
  removed at the end, shown only after some seconds. Without a terminal, with `--quiet` or the like: nothing new. stdout and
  `-o json` do not change. Waiting for a service is said there too
- Ctrl+C during the checks: no new requests, **one** write with the results so far, then the report of these and
  how many were not checked; exit code as for other interrupted commands (see `spec/patterns/error-handling.md`). A second
  Ctrl+C ends at once without damage to the library file. With `--no-save` nothing is written
- Do not save at intervals: every write makes a backup and pushes out older ones, which `ref conflicts merge` needs to find the
  common ancestor. Write this reason in the spec
- With `--fix`, Ctrl+C in the questions stays as it is
- Tests replace `fetch` and the clock; no test waits for real seconds

## References

- Spec: `spec/features/check.md` (External API Strategy, Rate Limiting, Operation, Exit Codes), `spec/features/add.md` (limits)
- Code: `src/features/import/rate-limiter.ts`, `src/features/import/request.ts`, `src/features/check/crossref-client.ts`,
  `pubmed-client.ts`, `src/features/operations/check.ts`, `src/cli/commands/check.ts`
- #209 is implemented at the same time in another branch (comparison of the metadata, `metadata-comparator.ts`): stay out of it

## Steps (TDD: failing test first, see `spec/guidelines/testing.md`)

- [x] Rate limiter: a pause for a service, shared by all requests
- [ ] Retries with `Retry-After` and without, the limits, a service that always refuses
- [ ] Progress line, in a pseudo terminal too
- [ ] Ctrl+C: once, twice, with `--no-save`, during a wait; one backup only
- [ ] Specs and CHANGELOG

## Completion Checklist

- [ ] Unit tests, lint, typecheck and build pass; the e2e files concerned pass locally, all e2e in CI
- [ ] Specs, README (en/ja) where concerned, and CHANGELOG.md updated
- [ ] PR created
