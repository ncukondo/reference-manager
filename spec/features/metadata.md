# Metadata Fields

## DOI

- Stored in standard `DOI` field
- Normalized to:
  ```
  10.xxxx/...
  ```
- Normalized on read and write

## URL

- Stored in standard `URL` field (top-level CSL-JSON field)
- Format: string containing a valid URL
- Example:
  ```json
  "URL": "https://example.com/article"
  ```
- Primary URL for the reference (additional URLs can be stored in `custom.additional_urls`)

## PMID

- Stored in standard `PMID` field (top-level CSL-JSON field per CSL 1.0.2 spec)
- Format: string containing numeric PMID
- Example:
  ```json
  "PMID": "12345678"
  ```

## PMCID

- Stored in standard `PMCID` field (top-level CSL-JSON field)
- Format: string containing PMCID (with or without "PMC" prefix)
- Normalized to include "PMC" prefix on read and write
- Example:
  ```json
  "PMCID": "PMC12345678"
  ```

## Keyword

`keyword` (top-level CSL-JSON field) has one form on every path (#153). CSL-JSON gives it as a single
string, and other tools write either that string or an array, so both are read; the library file and
every output use the string, which is what citeproc and pandoc read.

| | Form |
|---|---|
| Library file, `export`, any JSON/YAML output of a CSL-JSON item, items given to citeproc (`cite`) | String, keywords joined with `"; "` |
| In memory | Array of strings |
| `edit` buffer | List (an editing view); the string form is accepted as well |

```json
"keyword": "machine learning; Diabetes Mellitus, Type 2"
```

**Accepted** wherever a CSL-JSON item comes in (library file, `add` JSON/stdin, records fetched by
DOI/PMID/ISBN, `update` JSON, `edit`):
- A string: keywords separated by `;`. A comma is part of a keyword (`Diabetes Mellitus, Type 2`); a
  string written with commas only (`"a, b"`) is one keyword and is written back unchanged
- An array of strings: each element is a keyword. An element holding `;` is split as well, because the
  stored string could not keep it as one
- Surrounding spaces are trimmed and empty keywords dropped. No keyword left (`""`, `[]`) means no field
- Anything else (number, object, an array with a non-string, `null` outside `update`) is an error naming
  the item and the field. It is never dropped: the next save rewrites the whole file, so a value dropped
  on read would be lost. In `update`, `null` removes the field

An array in an existing library file is therefore kept, and written back as the string on the next save.

`update --set` takes the string form too: `keyword=a; b` replaces, `keyword=` removes the field, and
`keyword+=`/`keyword-=` add or remove one or more `;`-separated keywords. Each field has one separator for
every operator (#153): `custom.tags` is separated by commas with `=`, `+=` and `-=` (`custom.tags+=a,b` adds two
tags). `custom.additional_urls` is separated by commas with `=`, but `+=`/`-=` take one URL, as a URL may hold
a comma.

BibTeX, RIS and NBIB imports use their own separators: see `spec/features/add.md`.
See: `src/core/csl-json/keyword.ts`, `KeywordSchema` in `src/core/csl-json/types.ts`

## arXiv ID

- Stored in `custom.arxiv_id` field
- Format: string containing arXiv identifier (e.g. `"2301.13867"`, `"2301.13867v2"`)
- Version suffixes are preserved as-is
- Example:
  ```json
  "custom": {
    "arxiv_id": "2301.13867v2"
  }
  ```
- When a journal DOI is available, `DOI` field holds the journal DOI; arXiv ID is stored separately in `custom.arxiv_id`
- When no journal DOI exists, `DOI` field holds the arXiv DOI (`10.48550/arXiv.<id>`)
- `URL` field is set to `https://arxiv.org/abs/<id>` for quick access

## Custom Metadata

- Stored in `custom` field as an object
- Contains reference-manager-specific metadata
- Structure:
  ```json
  "custom": {
    "uuid": "123e4567-e89b-12d3-a456-426614174000",
    "timestamp": "2024-01-01T00:00:00.000Z",
    "additional_urls": [
      "https://example.com/resource1",
      "https://example.com/resource2"
    ],
    "tags": ["review", "important", "to-read"],
    "arxiv_id": "2301.13867",
    "attachments": {
      "directory": "Smith-2024-PMID12345678-123e4567",
      "files": [
        { "filename": "fulltext.pdf", "role": "fulltext" },
        { "filename": "fulltext.md", "role": "fulltext" }
      ]
    },
    "check": {
      "checked_at": "2024-06-01T00:00:00.000Z",
      "status": "ok",
      "findings": []
    }
  }
  ```
- Fields:
  - `uuid`: Internal stable identifier (required, auto-generated)
  - `timestamp`: ISO 8601 timestamp when reference was added (required, auto-generated)
  - `additional_urls`: Optional array of additional URLs (optional)
  - `tags`: User-defined tags for categorization and search (optional, array of strings)
  - `arxiv_id`: arXiv identifier (optional, e.g. `"2301.13867"`)
  - `eric_id`: ERIC identifier (optional, e.g. `"EJ1234567"`)
  - `scopus_id`: Scopus identifier (optional, e.g. `"2-s2.0-85123456789"`)
  - `attachments`: Attachment metadata (optional, see `attachments.md`)
    - `directory`: Directory name relative to attachments base
    - `files`: Array of `{ filename, role, label? }` objects
  - `check`: Check result data (optional, see `check.md`)
    - `checked_at`: ISO 8601 timestamp of last check
    - `identifiers`: The `DOI` and `PMID` that the check was about (absent if saved by 0.39.0 or before)
    - `status`: Check status (`"ok"`, `"unverified"`, or the type of the most severe finding, such as `"retracted"`)
    - `findings`: Array of `{ type, message, details?, sources?, kept_from? }`
    - `notices`: Corrections and the like, which leave `status` as it is (absent if there are none): array of `{ type, message, doi?, date? }`
    - `unverified`: What could not be checked and why (absent if all was): array of `{ parts, reason, message, source?, agency?, service?, error? }` (no `source` for `check_failed`)
- All typed fields are optional and validated by zod schema
- Unknown fields are preserved (passthrough) for external tool compatibility

## Tags

- Stored in `custom.tags` field
- Format: array of strings (stored as JSON array, not semicolon-separated like `keyword`)
- Example:
  ```json
  "custom": {
    "tags": ["review", "important", "RNA-seq"]
  }
  ```
- Search: Use `tag:` prefix or include in multi-field search (see `search.md`)
- No tag left removes the field: `update` (`--set custom.tags=`, `-=` of the last tag, `[]` in a JSON
  file), `edit` (deleting the tags) and `check --fix` do not store `[]` (#157)
