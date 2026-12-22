# Duplicate Detection

## Priority

1. DOI
2. PMID
3. ISBN (with type-based rules)
4. arXiv ID (`custom.arxiv_id`, version suffix ignored)
5. ERIC ID (`custom.eric_id`, exact match)
6. Scopus ID (`custom.scopus_id`, exact match)
7. Title + Authors + Year

## ISBN Matching Rules

ISBN matching considers the reference type:

| Type | Match Criteria |
|------|----------------|
| `book` | ISBN only |
| `book-section` | ISBN + title (same book can have multiple chapters) |

**Rationale**: A book has a unique ISBN, but a book can contain multiple chapters (book-section) that share the same ISBN.

## Default Behavior

- DOIs are compared without regard to case (`10.1038/ABC` = `10.1038/abc`), after removing a `doi:` or
  `https://doi.org/` prefix; the same in `add`, in `ref duplicates` and between the items of one `add`.
  The DOI is kept as written (#156)
- Duplicate detected → **reject**
- Use `--force` to skip duplicate check
- The check runs under the lock of the library, on the current file: of two simultaneous `add` of one DOI, one
  adds it and the other reports the duplicate
- `add` looks up existing references through an index that is built once (`DuplicateIndex`), with the same
  matches as comparing one by one
- Each reference that `add` adds joins the index, so an item that duplicates an earlier one of the same call
  (the same DOI twice in one file, for example) is skipped as a duplicate of it. The library comes first:
  of several matches, the reference in the library is named (#156)
- In `add`, a reference with the uuid of one in the library is compared like any other: adding one's own
  export again is a duplicate by its DOI and the other rules. Before, the same uuid meant "the same item" and
  was never a duplicate. Other commands that compare a reference with the library still skip its own uuid
