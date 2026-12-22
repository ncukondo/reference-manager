# Task: Import cleanup (keyword entities and duplicates, BibTeX symbols, RIS rules, temp ids)

## Purpose

Fix what is left of the import cleanup for BibTeX, RIS and NBIB (#159, found in the review of PR #130):

- An HTML entity in a keyword (`R&amp;D`) is split at its `;`, and in BibTeX it switches the whole list to
  `;` mode. The same keyword can be kept twice (`MH  - Humans` plus `OT  - humans`).
- BibTeX spacing commands (`\,` and the like) are kept as written, and an escaped comma-like `\,` in
  `keywords` splits a keyword. `doi` and `url` keep LaTeX escapes (`\_`, `\%`).
- The RIS rules for MeSH keywords and wrapped lines are not in the spec; a wrapped `KW` value is split.
- RIS and NBIB items keep the `temp_id_…` id that citation-js gives an entry without one, instead of the
  author-year id that other imports get.

## References

- Spec: `spec/features/add.md` (Keywords, RIS, BibTeX), `spec/features/metadata.md`
- Related: `src/features/import/keywords.ts`, `src/features/import/parser.ts`

## Decisions

- Entities (`&amp;`, `&lt;`, `&gt;`, `&quot;`, `&apos;`, `&#NN;`, `&#xHH;`) are decoded in keyword values of
  every format before the separators are looked for. Other fields are left as citation-js gives them.
- Duplicate keywords of one item are dropped on import, ignoring letter case; the first form is kept.
- MeSH headings are kept as written (`*` for a major topic, `/qualifier`): nothing is lost, and the same
  heading reads the same from RIS and NBIB.
- RIS: in a `KW` value, an unindented line without a tag is a keyword of its own (EndNote); an indented
  one continues the keyword above (a wrapped line). Other tags: citation-js joins wrapped lines with a space.
- BibTeX: `\,`, `\:`, `\>`, `\;` become a space and `\!` is removed in every field but `doi` and `url`; in
  `doi` and `url`, `\_ \% \& \# \$` lose the backslash. Braces (`{{...}}`) are already removed by
  citation-js; a `keywords` value wholly in one more brace group stays one keyword unless it has a `;`.
- A `temp_id_` id from citation-js is cleared, so `add` generates the id as for DOI or PMID imports.
  Ids already in a library are kept; the CHANGELOG says how to find and rename them.

## Steps

### Step 1: Keyword entities, duplicates and wrapped RIS keywords

- [ ] Write test: `src/features/import/keywords.test.ts`, `src/features/import/parser.test.ts`
- [ ] Verify Red
- [ ] Implement: `src/features/import/keywords.ts`
- [ ] Verify Green
- [ ] Lint/Type check

### Step 2: BibTeX spacing commands and escapes in `doi`/`url`

- [ ] Write test: `src/features/import/parser.test.ts`
- [ ] Verify Red
- [ ] Implement: `src/features/import/parser.ts`
- [ ] Verify Green
- [ ] Lint/Type check

### Step 3: No `temp_id_` id from RIS and NBIB

- [ ] Write test: `src/features/import/parser.test.ts`, `src/features/operations/add.test.ts` or importer test
- [ ] Verify Red
- [ ] Implement: `src/features/import/parser.ts`
- [ ] Verify Green
- [ ] Lint/Type check

### Step 4: Spec, README, CHANGELOG

- [ ] `spec/features/add.md`: keyword table, RIS rules, BibTeX symbols, ids
- [ ] README (en, ja) where import is described
- [ ] CHANGELOG: changes and how to find `temp_id_` ids

## Completion Checklist

- [ ] All tests pass (`npm run test`)
- [ ] Lint passes (`npm run lint`)
- [ ] Type check passes (`npm run typecheck`)
- [ ] Build succeeds (`npm run build`)
- [ ] CHANGELOG.md updated
- [ ] Close linked issue (include `Closes #159` in PR description)
- [ ] Move this file to `spec/tasks/completed/`
