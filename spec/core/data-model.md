# Data Model

## Canonical File

- Single CSL-JSON file (array of items)
- Example: `library.csl.json`
- No non-standard top-level extensions

## Identifiers

### CSL-JSON `id` (Citation Key)

- Serves as Pandoc citation key and BibTeX key equivalent
- Must be unique within library. A hand-edited or merged file can break this; see "Identifiers That
  Several References Have" below
- Human-readable, BibTeX-compatible (ASCII letters, digits, hyphens, underscores)

**Generation Format:**
```
<FirstAuthorFamily>-<Year>[-<TitleSlug>][<suffix>]
```

**Generation Rules:**
- First author family name (ASCII only)
- Year from `issued.date-parts`
- Title slug: first 32 chars, non-ASCII dropped (used when author or year missing)
- Collision suffix: `a`, `b`, ... `z`, `aa`, `ab`, ...

**Fallbacks:**
- No author → `Anon-<Year>-<TitleSlug>`
- No year → `<Author>-nd-<TitleSlug>`
- No title and no year → `<Author>-nd-Untitled`

### Internal UUID

Stored in `custom.uuid` field:
- Used for internal identity and 3-way merge
- Generated at load time if missing or invalid, and on add if missing or already in the library
- Not relied on for Pandoc citation

### Identifiers That Several References Have

A library edited or merged by hand can have two references with one id, or with one uuid, or both. No
command guesses which one is meant (#156):

- Every lookup by id or uuid that matches several references fails with `AmbiguousReferenceError`
  (`src/core/ambiguous-reference-error.ts`), and nothing is read or changed. Commands exit with 1 and print
  its message: the references, their uuids if the library file has them, and what to do:
  - Same id, each with its own uuid in the file: choose one with `--uuid <uuid>`; tell them apart for good
    with `ref update --uuid <uuid> --set id=<new-id>`
  - Same id, and a uuid that the file lacks (made up anew at every read) or that they share: correct the file
    in a text editor (another id; delete the `"uuid"` line of the copy, so that it gets a new uuid)
  - Same uuid, different ids: choose one by its id; delete the `"uuid"` line of the copy to give it a new one
- `cite` fails only for that identifier, as for one that is not found. `remove` adds that its selection
  screen can choose one when `--uuid` cannot (not every one of them has a uuid in the file) and no two of
  them share a uuid
- The actions of `search -t` and `check --fix` name the chosen reference by its uuid. `search -t` reports a
  reference that cannot be told apart and goes on with the others; it then ends with exit code 1
- Changes to a reference read earlier are refused if its uuid (or its id, without a uuid in the file) occurs
  twice (`spec/features/write-safety.md`)
- `ref check` lists every id and uuid of the library that several references have (`spec/features/check.md`)
- The selection screens of every command (`show`, `edit`, `update`, `cite`, `url`, `attach`, `fulltext`,
  `check`, `remove`, `search -t`) give the chosen reference by its uuid if another reference has its id, so
  one of two references with the same id can be chosen there; otherwise by its id
  (`spec/features/interactive-id-selection.md`)
- A command given a reference by its uuid suggests further commands with `--uuid` (as in the preview of
  `ref attach sync`); `ref check` does so for an id that several references have
- A new id or uuid is compared with every reference that still has it, also after another reference with
  it was renamed or removed in the same change. The same holds for lookups by DOI, PMID and ISBN; a DOI is
  found whatever its case

## Custom Metadata

The `custom` field stores reference-manager-specific metadata:

```json
"custom": {
  "uuid": "<uuid>",
  "created_at": "2024-01-01T00:00:00.000Z",
  "timestamp": "2024-01-02T10:30:00.000Z",
  "additional_urls": ["https://example.com/resource"],
  "tags": ["review", "important"],
  "superseded_by": "<uuid of successor>",
  "superseded_reason": "duplicate",
  "superseded_at": "2026-08-07T00:00:00.000Z",
  "attachments": {
    "directory": "Smith-2024-PMID12345678-<uuid-prefix>",
    "files": [
      { "filename": "fulltext.pdf", "role": "fulltext", "format": "pdf" },
      { "filename": "fulltext.md", "role": "fulltext", "format": "markdown" },
      { "filename": "supplement-table-s1.xlsx", "role": "supplement", "format": "xlsx", "label": "Table S1" }
    ]
  }
}
```

| Field | Purpose |
|-------|---------|
| `uuid` | Internal stable identifier for merge |
| `created_at` | Creation time (immutable) |
| `timestamp` | Last modification time (for LWW conflict resolution) |
| `additional_urls` | Optional array of additional URLs |
| `tags` | User-defined tags for categorization (see `features/metadata.md`) |
| `superseded_by` | uuid of the reference to cite instead (see `features/superseded.md`) |
| `superseded_reason` | `duplicate` \| `published_version` \| `other` |
| `superseded_at` | When the mark was set |
| `attachments` | Attached files (see `features/attachments.md`) |
| `attachments.directory` | Per-reference directory name |
| `attachments.files` | Array of attached file metadata |

### Unknown Fields (Passthrough)

Unknown keys are preserved at every level: the item, each `author` / `editor`, `issued` / `accessed`,
`custom`, `custom.attachments` and its `files`, `custom.check` and its `findings`:

- **Read**: Ignored by reference-manager, but kept in memory
- **Write**: Preserved as-is in output

This ensures:
- Compatibility with external tools (e.g., Zotero)
- Forward compatibility with future versions
- User-added custom data is not lost

Known keys are still validated. An unknown key goes away only with the object that holds it: when an
update replaces the authors, a date is edited, an attached file is overwritten or detached, or a new
check result is stored.

Exception: for metadata fetched from remote services (Crossref, PubMed, ...), names and dates keep only
the known keys. The services attach their own to every author (`affiliation`, `sequence`, `ORCID`, ...).
See: `FetchedCslItemSchema` in `src/core/csl-json/types.ts`

## Standard Metadata Fields

| Field | Format | Notes |
|-------|--------|-------|
| `DOI` | `10.xxxx/...` | Normalized on read/write |
| `PMID` | Numeric string | e.g., `"12345678"` |
| `PMCID` | `PMC` + number | Normalized with prefix |
| `ISBN` | 10 or 13 digits | Normalized: hyphens removed, X uppercase |
| `URL` | URL string | Primary URL |
| `keyword` | Semicolon-separated string | Also read as an array; array in memory. See `features/metadata.md` |

## Operation Results

### UpdateResult

Result of a reference update operation:

```typescript
interface UpdateResult {
  updated: boolean;
  item?: CslItem;
  idChanged?: boolean;
  newId?: string;
  errorType?: 'not_found' | 'id_collision';
}
```

| Field | Description |
|-------|-------------|
| `updated` | `true` if data was actually changed |
| `item` | The item (returned when reference is found, regardless of changes) |
| `idChanged` | `true` if ID was changed due to collision resolution |
| `newId` | The new ID after collision resolution |
| `errorType` | Error type: `'not_found'` or `'id_collision'` |

**State interpretation:**

| State | updated | item | errorType |
|-------|---------|------|-----------|
| Changed | `true` | present | - |
| No changes | `false` | present | - |
| Not found | `false` | - | `'not_found'` |
| ID collision | `false` | - | `'id_collision'` |

### Removing Fields

In an update, `null` (or `undefined`) removes the field together with its key, both at the top level
and directly under `custom`. This is done in the `update` of the draft that `Library.write()` changes, so
`update`, `edit` and `check --fix` behave alike. `update --set field=` (an empty value) removes the field
(`spec/architecture/cli.md`). In `edit`, deleting a field's line or leaving its value empty (`null`) removes
it (`spec/features/edit.md`); `""` is stored as an empty string.

- `null` is user input. It is a validation error for `id`, `type`, `custom` as a whole, and the
  managed `custom` fields that `--set` refuses (`MANAGED_CUSTOM_FIELDS`: `uuid`, `attachments`,
  `superseded_*`, ...)
- `undefined` is a removal by the code that manages a field, such as `deprecate --unset` or detaching
  the last attachment. It is refused only for `id`, `type` and `PROTECTED_CUSTOM_FIELDS` (`uuid`,
  `created_at`, `timestamp`)
- `keyword` accepts the semicolon-separated string form and an array, as the library file does; no keyword left (`""`, `[]`) removes it
- `custom.tags` with no tag left (`[]`) is removed as well (#157), whichever command empties it
- `null` deeper inside a value is not a removal and is validated like any other value
- A `null` already stored in an unknown field is kept when an update sends it back unchanged

### Values Checked Before Saving

The schema lets some values through that no reference should get. `add`, `update`, `edit` and `check --fix`
refuse them (#157), with the item, the field and the reason, and change nothing:

| Field | Refused |
|---|---|
| `type` | Anything but a CSL 1.0.2 type (`article-journal`, `book`, `chapter`, ...) |
| `id` | Empty or only spaces (`add` makes up an id for an empty one instead) |
| `issued`, `accessed` | A date that does not exist: a number that is not whole, a month outside 1–12, a day outside the month (leap years count, also for the years 0–99), more than year, month and day. A season month without a day is accepted, as citeproc-js reads it: 13–16 (CSL) and 21–24 (EDTF) for spring, summer, autumn, winter; with a day it is refused (`2021-13-45`). A `raw` date of the form `YYYY-MM[-DD]` likewise; other `raw` forms are left to the citation processor |

They are checked for what `add` adds and for the fields that an update gives another value, not when the
library file is read: a library with such values, written by another tool or an older version, stays readable,
and a field that a change leaves as it is is not checked again. `add` reports such an item as failed
(`validation_error`) and adds the others.

See: `src/core/csl-json/value-checks.ts`

### Change Detection

Updates only occur when data actually changes:

- **Changed fields**: Comparison excludes `custom.timestamp`, `custom.uuid`, `custom.created_at`
- **No changes**: Returns `updated: false` with `item` present
- **timestamp**: Only updated when actual changes are made
