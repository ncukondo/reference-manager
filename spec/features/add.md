# Add Command

## Purpose

Add references to the library from multiple input formats.

## Syntax

```bash
reference-manager add [input...]
```

Where `input` can be:
- File path(s) - format detected by extension or content
- Identifier(s) - PMID, DOI, ISBN, or arXiv ID
- stdin - when no arguments provided

## Options

```
-i, --input <format>  Input format: json|bibtex|ris|pmid|doi|isbn|arxiv|auto (default: auto)
-f, --force           Skip duplicate detection
-o, --output <format> Output format: json|text (default: text)
--full                Include full CSL-JSON data in JSON output
--verbose             Show detailed error information (text mode only)
```

### JSON Output

See `spec/features/json-output.md` for JSON output schema and examples.

## Supported Formats

| Format | Extension | Auto-detection |
|--------|-----------|----------------|
| CSL-JSON | `.json` | Starts with `[` or `{` |
| BibTeX | `.bib` | Starts with `@` |
| RIS | `.ris` | Starts with `TY  -` |
| NBIB (MEDLINE) | `.nbib` | Starts with `PMID-` |
| PMID | - | Numeric only, or `PMID:` prefix |
| DOI | - | Starts with `10.` or DOI URL |
| ISBN | - | `ISBN:` prefix required (see below) |
| arXiv | - | `NNNN.NNNNN` pattern, `arXiv:` prefix, or arXiv URL (see below) |

### NBIB (PubMed MEDLINE) Format

NBIB is the tagged MEDLINE format exported from PubMed's "Send to: Citation manager" feature.

- Extension: `.nbib`
- Parsed using RIS parser (citation-js) with MEDLINE tag compatibility
- Auto-detected by `PMID-` prefix in content

**Note**: NBIB and RIS share similar tagged structure. Some MEDLINE-specific fields may not be fully preserved during conversion to CSL-JSON.

Each entry becomes one reference. A blank line ends an entry, and so does a second `PMID`, unless
it is empty or repeats the line above it (#187). So an entry that begins with an empty `PMID`, without a blank line
before it, is read as a part of the entry above:

| NBIB | CSL-JSON | Rule |
|------|----------|------|
| `PMID` | `PMID` | Set after citation-js, which drops every RIS tag it could become (#167). Duplicates are found by it |
| `PMC` | `PMCID` | As `PMID`. `MID` (NIHMS manuscript ID) has no CSL-JSON field and is not kept |
| `AID … [doi]`, else `LID … [doi]` | `DOI` | The space before `[doi]` is optional |
| `FAU`, `AU`, `CN` | `author` | One per person (#168) or organization (#187), see below |
| `PT` | `type` | The first `PT` with a known type (`Journal Article`, `Book`, ...), else `article-journal`. PubMed writes several per entry |
| `IS` | `ISSN` | The first, without `(Print)`, `(Electronic)` or `(Linking)` |
| `DP` | `issued` | Year only |
| `MH`, `OT` | `keyword` | See Keywords below |

**Authors**: PubMed writes each author as `FAU` (full name, "Smith, John A") followed by `AU` (short form,
"Smith JA"); records before 2002 have only `AU`. An `AU` belongs to the first earlier `FAU` that has no `AU`
yet and whose family name (before the comma; letter case and accents ignored, so "Müller, Jörg" and
"Muller J" match) starts it; that author is written once, with the
`FAU` name. An `AU` without such an `FAU` is an author of its own, in its place, as a literal name. An `FAU`
without `AU` is kept. `CN` (corporate name) is a literal name, in its place among the authors, also with a
comma or of one word. `AD` (affiliation) is not kept. See: `src/features/import/parser.ts`.

### Line Endings

Files and stdin in BibTeX, RIS and NBIB may use LF, CRLF (Windows) or CR line endings, also mixed. They are
read the same: the tag formats match whole lines, so a line that kept its CR would not be read (#152).

### Inputs With Nothing to Import

An input from which no reference can be read is a failure (`parse_error`), never an empty success:

| Input | Result |
|-------|--------|
| File without entries: empty, whitespace only, or BibTeX with only `%` comments | One failure: `No <format> entries found` |
| Stdin of that kind with `-i <format>`, when it is not only whitespace | One failure: `No <format> entries found` |
| BibTeX without an entry: only `@comment{...}` or `@string{...}`, or text of another format | One failure: `No valid BIBTEX entries found`, or `Failed to parse BIBTEX: ...` if the text holds an `@` that starts no entry |
| RIS or NBIB entry that cannot be converted, such as one with two `PY` | A failure for that entry: `<format> entry <n>: <reason>`; the other entries are added (#190) |
| BibTeX, RIS or NBIB entry with no field besides `id`, `type`, `citation-key` and `custom` | A failure for that entry: `<format> entry <n> has no fields that could be read`; the other entries are added |

These are no failure, and `ref add` exits with 0 after adding nothing:

| Input | Why |
|-------|-----|
| CSL-JSON `[]` | A well-formed document with no references, such as `ref export --all` of an empty library |
| Empty or whitespace-only stdin | No input: the CLI drops it before importing |

A CSL-JSON item is kept as written, even with only `id` and `type`: nothing was converted, so nothing was
lost. See: `src/features/import/importer.ts`.

### Keywords (BibTeX, RIS, NBIB)

Keywords are converted to the in-memory `keyword` array on import (see `spec/features/metadata.md`).

| Format | Separator | Commas inside a keyword |
|--------|-----------|-------------------------|
| BibTeX `keywords` | `,`; or `;` if the value has a `;` outside braces | Kept inside braces, and everywhere in a `;` list |
| RIS `KW` | One keyword per `KW` line, or per unindented line of a multi-line `KW` value (EndNote); see RIS below | Kept |
| NBIB `MH`, `OT` | One keyword per tag | Kept |

`;` separates in every format, because the library file joins keywords with it.

In every format (#159):
- **Entities** are decoded before the separators are looked for, so that the `;` of an entity does not
  separate (`R&amp;D`; in BibTeX it would also switch the whole list to `;`). Only keywords are decoded:
  - The named entities of HTML 4 (Latin-1 letters such as `&eacute;`, `&nbsp;`, Greek letters, dashes,
    quotes, symbols; 252 in all) and `&apos;`, and character references (`&#38;`, `&#x26;`)
  - What an entity decodes to is decoded again, up to four rounds in all: a double-encoded `&amp;amp;`
    gives `&`
  - A tab or line break (`&#9;`, `&#10;`, `&#13;`) becomes a space: in RIS it would end the line, and with
    it the field or the record
  - In BibTeX, a character that LaTeX reads as syntax is written escaped (`&#123;` as `\{`, `&#92;` as
    `\textbackslash{}`, also `}`, `$`, `%`, `#`, `_`, `~`, `^`), so it is read as that character: a bare
    `{` would make the whole file unreadable. A `\&` right before an entity is its `&` (`\&#123;`, `\&lt;`)
  - `&` with a name that is not in the table is not an entity and is left as written, so its `;` separates
    as on any other text: `AT&T;Verizon`, `R\&D; Innovation` and RIS `R&D;Innovation` are two keywords
  - A character reference that is not decoded (a surrogate such as `&#xD800;`, NUL or another control
    character, a code point beyond Unicode) keeps its digits but loses its `;` (`&#0;` gives `&#0`): it is
    always an entity, and the library cannot keep a `;` in a keyword
  - A `;` or `,` written as a character reference (`&#59;`, `&#44;`) is decoded too, and then separates
    where a written one would (`;` always; `,` in a BibTeX comma list)
- **Duplicates** are dropped within each reference, ignoring letter case and Unicode form (NFC); the first
  form is kept. PubMed often gives a term both as a MeSH heading and an author keyword (`MH  - Humans`,
  `OT  - humans`)
- **ASCII white space** (space, tab, line break) inside a keyword is collapsed to one space (in RIS before
  citation-js reads the line, which would end a value at `  - `). Other spaces are kept: an ideographic space
  (U+3000, `医療　安全`) or a no-break space (`&nbsp;`). In BibTeX, citation-js itself reads a raw no-break
  space as a space in every field, but not one written `~`, as which `&nbsp;` is written
- **MeSH headings** are kept as written, with `*` for a major topic and `/` for a qualifier
  (`*Diabetes Mellitus, Type 2/drug therapy`): nothing is lost, and a heading reads the same from RIS and NBIB

A BibTeX value wholly in one more pair of braces (`{{alpha, beta}}`) is one keyword unless it has a `;`
(`{{alpha; beta}}` is two): the braces protect it as they protect `{Diabetes Mellitus, Type 2}`.

### RIS Records

One record is one reference (#190). citation-js does not see a tag without a value, neither an empty `TY` nor the
usual `ER  -`, and merged such records; so the records are split before it, and each is converted on its own:

- A `TY` line starts a record, with or without a value. An `ER` line, or the next `TY`, ends it
- A malformed `TY` line starts a record too, so that it is not joined to the value above it, which merged two
  records silently. A line of a wrapped value must not be taken for one, so these count only:
  - `TY`, two spaces and `-`, whatever follows (`TY  -JOUR`)
  - Not indented, with other white space or none around the hyphen: with nothing else on the line but a type
    that citation-js knows, in capitals (`TY - BOOK`, `TY-JOUR`); or, with white space before the hyphen, any
    one word in capitals (`TY - FOO`, an unknown type) or nothing (`TY -`)
  - `TY - a review`, `TY-5` or an indented `TY - BOOK` stay text
- Tags after an `ER`, or before the first `TY`, are a record without a `TY` line: neither lost nor merged. Tags
  without a value and text without a tag (`Provider: ...`) there are ignored
- A record that cannot be converted, usually because a tag that may be given only once is repeated, fails with
  its number and the reason (`RIS entry 3: Failed to convert DA,PY to issued (PY given 2 times)`); the others are added
- A record with an empty or unknown type, or without a `TY` line, is read as `GEN` and added as `document`, with a
  warning that names it (`RIS entry 2 has an empty type (TY), imported as document`): below the added reference in
  text output, in its `warnings` in JSON. Tags with a value that citation-js does not read of this record are
  dropped, and named at the end of the warning (`... imported as document without IS, JA`). Which they are depends
  on its other tags: `IS` and `JA` are dropped if it has a `PY`, and read if it has none.
  Not named is a tag that loses to another one for the same field (`T1` and `TI`, `JO` and `T2`; `N2` and `AB` if
  there is a `PY`, else both are kept): as in a record of any type, citation-js keeps one of them
- `WEB` is read as `ELEC` (`webpage`): citation-js knows the type but reads no field of it

Entries are numbered from 1, in the order of the file, counting those that fail. An NBIB entry is one RIS record,
converted on its own too, so its identifiers stay with it. See: `src/features/import/ris-records.ts`.

### RIS Lines

- A line that starts with a tag (`XX  - `) starts a field. citation-js joins the other lines of a field to it
  with a space, so a wrapped `TI` or `AB` is read as one value
- In a `KW` field, a line without a tag is read by its indentation (#159):
  - not indented: a keyword of its own (EndNote writes one `KW` tag, then one keyword per line)
  - indented and right below a keyword: the rest of that keyword, joined to it with a space (a wrapped line)
- An `ID` tag gives the id; see Ids below

### BibTeX Format

BibTeX input is read as BibTeX, with citation-js's format given and not guessed, as for RIS. Text outside the
entries is ignored, and a file or `-i bibtex` input of another format has no entries: it fails.

### BibTeX Symbols

citation-js converts accents (`{\'e}`), escaped characters (`\&`, `\%`), dashes (`--`), `~`, math letters
(`$\alpha$`), font commands (to `<i>`, `<b>`) and removes braces, also doubled ones (`{{Title}}`). On top of
that (#159):
- `\,`, `\:`, `\>` and `\;` (LaTeX spaces) become a space and `\!` is removed, in every field but `doi` and
  `url`. In `keywords`, `\,` is therefore no separator
- In `doi` and `url`, which citation-js keeps verbatim, the backslash before `_ % & # $` is removed
  (`10.1000/a\_b` becomes `10.1000/a_b`)

Other commands are left to citation-js. See: `src/features/import/bibtex-fields.ts`.

### BibTeX Ideographic Spaces

U+3000 (`医療　安全`) is kept in every field, in names and in the key (#186). citation-js reads it as a space, so a
private-use character that the input does not hold stands in for it and is turned back after it. Exceptions, where
it is read as a space, no part of the value:
- Outside braces in a name without kanji and kana, and between the two parts of a Japanese name (see Names below)
- Around `and` and `,` in names, and around `and` in lists (`publisher`, `school`, `language`, ...), outside braces
- Next to an ASCII space in a name, and at the ends of a name
- Between a LaTeX command and its argument (`\url　{...}`), where it is dropped
- In dates (`year`, `date`, `month`, ...), and between the parts of an entry

See: `src/features/import/bibtex-spaces.ts`.

### Names (BibTeX, RIS)

Authors, editors and the other names (#187). citation-js reads a BibTeX name without a comma as "given family",
and one of several words in RIS as a literal; that is kept except as follows:

| Name | BibTeX | RIS |
|------|--------|-----|
| Organization | Wholly in braces, one more pair than the value (`{{UNESCO}}`, `{{A Group} and Doe, Jane}`): `literal` | Several words without a comma: `literal` |
| Japanese, without a comma, of two parts (`山田 太郎`) | `family` 山田, `given` 太郎 | The same |
| Without kanji and kana, with U+3000 (`John　Smith`) | Read as with a space: `given` John, `family` Smith | Read as with a space: `literal` "John Smith" |

- **Braces**: a braced part of a name protects that part only: `{van der Berg}, Jan` and `Jan {van der Berg}` are
  a person. Without braces, `World Health Organization` is one too (`family` Organization)
- **RIS organizations** of one word (`UNESCO`: `family`) or with a comma (`Ministry of Health, Labour and Welfare`:
  `family` and `given`) cannot be told from a person, and are read as one
- **Japanese names** are wholly in kanji and kana, the parts separated by white space (ASCII or U+3000). Japanese
  databases and authors write the family name first, against the rule of BibTeX; a list that follows that rule
  (`太郎 山田`) needs commas. An organization written so (`架空 学会`) is read as a person: in BibTeX, braces keep it
  a `literal`. Chinese names, and Korean ones in hanja (`毛 泽东`, `金 大中`), are read the same way. Parts in braces
  (`{山田} {太郎}`) are read as "given family", as by BibTeX. A name of one part or more than two, or
  with other characters (`山田　Taro`), is left to citation-js
- BibTeX output (`ref export -o bibtex`) writes a `literal` in braces, in `author` and `editor`, so that it is
  read back as one. Values are not escaped, as in the other fields: inner braces are lost, `--` becomes a dash and `~`
  a space, and an unbalanced brace, a single `$` or a backslash at the end makes the file unreadable. A `family` name
  with a space and without a given name is written without braces, and read back as "given family".
  Particles and suffixes are written too, with a space after every particle, also after one that ends in an
  apostrophe or a hyphen (`d' Aquino`, `Al- Sheikh`)
- White space at the ends of a name is no part of it

References in the library are not changed. An organization stored as a `family` name by an earlier version gets the
same id and is found as a duplicate by title, author and year. A name stored in another order (`family` 太郎, or
"Organization, World Health"), or a Japanese name stored as one `literal` or `family`, is not: the authors differ, so
only an identifier such as the DOI finds the duplicate. See: `src/features/import/names.ts`.

### Ids of Imported Entries

A BibTeX entry keeps its key as `id`, and a RIS record its `ID` tag. Any other entry (RIS without `ID`,
NBIB) gets an id generated as for DOI or PMID imports (`<Author>-<Year>`, `spec/core/data-model.md`), and
then the collision suffix. citation-js names entries without an id `temp_id_<digits>`; such an id is never
kept (#159). A BibTeX key or RIS `ID` of that form (an export of a library with old ones) is replaced by a
generated id too, and a BibTeX `citation-key` equal to it is dropped. References added before with a
`temp_id_` id keep it; `ref update <id> --set id=<new>` renames one.

### Keywords (CSL-JSON)

`keyword` may be the CSL-JSON string (`"a; b"`) or an array of strings; any other value fails the item.
The same rule applies to the library file and to records fetched by DOI, PMID or ISBN. See
`spec/features/metadata.md`.

### DOI Input Patterns

All recognized as DOI:
- `10.1000/xyz123`
- `https://doi.org/10.1000/xyz123`
- `http://dx.doi.org/10.1000/xyz123`

### ISBN Input Patterns

ISBN requires explicit prefix or `--input isbn` option:
- `ISBN:978-4-00-000000-0` (with prefix)
- `isbn:4000000000` (case-insensitive prefix)
- `9784000000000 --input isbn` (explicit format)

**Note**: Pure numeric strings are interpreted as PMID by default. Use `ISBN:` prefix or `--input isbn` for ISBNs.

Supported formats:
- ISBN-13: 13 digits (starting with 978 or 979)
- ISBN-10: 10 digits (last may be X for check digit)

### arXiv ID Input Patterns

All recognized as arXiv ID:
- `2301.13867` (bare ID)
- `2301.13867v2` (with version)
- `arXiv:2301.13867` (with prefix, case-insensitive)
- `https://arxiv.org/abs/2301.13867`
- `https://arxiv.org/pdf/2301.13867`
- `https://arxiv.org/html/2301.13867v2`

Normalized form: `2301.13867` or `2301.13867v2` (version preserved).

Pattern: `\d{4}\.\d{4,5}(v\d+)?` — does not conflict with PMID (no decimal point), DOI (starts with `10.`), or ISBN (requires prefix).

arXiv ID is stored in `custom.arxiv_id`. The `DOI` field receives the journal DOI if available from arXiv API, otherwise the arXiv DOI (`10.48550/arXiv.<id>`). See `spec/features/metadata.md` for details.

## Behavior

### Input Detection

1. Path exists as file → Read as file
2. Path does not exist → Interpret as identifier (PMID/DOI)

### Format Detection (auto mode)

- **Files**: Extension priority, then content-based
- **Identifiers**: `10.` prefix or DOI URL → DOI; `NNNN.NNNNN` pattern or arXiv URL → arXiv; `ISBN:` prefix → ISBN; numeric only → PMID

### Duplicate Detection

- Default: Reject if duplicate found (DOI, PMID, ISBN, arXiv ID, ERIC ID, Scopus ID, or Title+Author+Year match; see `spec/features/duplicate-detection.md`)
- `--force`: Skip duplicate check
- Items of one `add` are also compared with each other: an item that duplicates an earlier one of the same
  call is skipped and reported as its duplicate (`existingId` names the earlier one, and `inSameInput: true`
  in JSON or "added from the same input" in text says it was not in the library), as for a duplicate in
  the library (#156)

### ID Collision Handling

If generated ID already exists:
- Append suffix: `a`, `b`, ... `z`, `aa`, `ab`, ...

### UUID Collision Handling

An input that carries a `custom.uuid` (for example, an edited export of the library) keeps it unless the
library already has it. A taken uuid is replaced by a new one, so no two references share a uuid: commands
that change a reference read earlier could not tell them apart (`spec/features/write-safety.md`). The same
holds for every reference added to the library, also the published version that `check --fix` adds.

A reference that gets a new uuid (because its uuid is taken, or it has none) does not keep
`custom.attachments`: the folder belongs to the reference it was recorded for. A copy that kept it would
share the folder of the original, and `attach detach --remove-files` on the copy would delete the original's
files. Without `--force`, such a copy of a reference in the library is usually refused as a duplicate first
(`spec/features/duplicate-detection.md`).

## Exit Codes

| Code | Meaning |
|------|---------|
| `0` | Success (at least one added, or partial success) |
| `1` | Complete failure (none added) |

## Examples

```bash
# Add from file
reference-manager add paper.bib

# Add by PMID
reference-manager add 12345678

# Add by DOI
reference-manager add 10.1000/xyz

# Add by arXiv ID
reference-manager add 2301.13867
reference-manager add arXiv:2301.13867v2

# Multiple inputs
reference-manager add paper.json 12345678 10.1000/abc

# From stdin (file content)
cat refs.json | reference-manager add

# From stdin (identifiers)
echo "10.1038/nature12373" | reference-manager add           # DOI (auto-detect)
echo "12345678" | reference-manager add --input pmid         # PMID
echo "12345678 23456789" | reference-manager add -i pmid     # Multiple PMIDs
echo "ISBN:978-4-00-000000-0" | reference-manager add -i isbn  # ISBN

# Force add despite duplicates
reference-manager add --force paper.json

# JSON output
reference-manager add 12345678 -o json
reference-manager add 12345678 -o json --full
```

## DOI Records

`ref add <DOI>` asks doi.org by content negotiation (citation-js). Its CSL-JSON depends on the agency that
registered the DOI: JaLC's (J-STAGE) has no `type`, names the issue `number` and lists ISSNs (#118).

**Normalization**, applied to every DOI record (doi.org, Crossref REST API, JaLC REST API) before it is
validated, so that a DOI gives the same record whichever path answers:

| Field | Rule |
|-------|------|
| `type` of Crossref | Crossref's names that are not CSL types become CSL's on every path: `journal-article` → `article-journal`; `book-chapter`, `book-part`, `book-section` → `chapter`; `monograph`, `edited-book`, `reference-book`, `book-set`, `book-series`, `book-track`, `proceedings`, `proceedings-series` → `book`; `proceedings-article` → `paper-conference`; `reference-entry` → `entry`; `report-component`, `report-series` → `report`; `posted-content` → `manuscript` (`article` for a preprint, `post-weblog` for member 31795, as citation-js); `dissertation` → `thesis`; `peer-review` → `review`; `journal`, `journal-volume`, `journal-issue` → `periodical`; `database` → `dataset`; `component`, `grant`, `other` → `document`. citation-js maps a part of these for doi.org's records; the rest is done here |
| `type` missing | `article-journal` if any of `container-title`, `volume`, `page` is present; else `book` if `ISBN` is present; else `document`. An `issue` or `number` alone does not make an article (a report has a number) |
| `number` | Becomes `issue` for `article-journal`, `article-magazine`, `article-newspaper` without `issue`; other types keep it (a report number) |
| `title`, `subtitle`, `original-title`, `container-title`, `container-title-short`, `ISSN`, `ISBN` as lists | The first element. CSL holds one ISSN: the first is kept, which is the print ISSN at doi.org and is taken first from JaLC's records; the second (online) is dropped |
| `subtitle` | CSL has none: joined to the title with `: `, or ` : ` for JaLC's records (the separator JaLC uses in its records at doi.org, so a JaLC DOI gets the same title on both paths). Not joined when the title already holds it; then dropped |
| `ISSN` | Written `NNNN-NNNN` (doi.org's JaLC records omit the hyphen) |
| `id` missing | The DOI |
| `name` in name fields | An organization: see below |

Values are kept as fetched otherwise: Japanese titles and names (`family`/`given`) are saved unchanged.

**Organizations** (#205): Crossref gives one as `{"name": "World Health Organization"}`, which is not CSL and which
citation-js and the validation would drop. In `author`, `editor` and every other name field of CSL, it becomes a
`literal`, in its place in the list. Of such an entry only the name is kept, not `sequence` or `affiliation`. An entry
with a `family` name stays a person, also if it has a `name`. White space at the ends of the name is removed, and a
line break inside becomes a space. An entry without any name (`name` empty or not a string) is dropped, and the
others are kept. Other lists, such as `funder`, are left alone. The other
sources:

| Source | Organizations |
|--------|---------------|
| PubMed (PMC Citation Exporter) | `literal` is kept, and `name` is read as above |
| DOIs of other agencies at doi.org | The same |
| arXiv | Every author is a `literal` |
| JaLC REST API | A `last_name` is a `family` name; a creator with only a `first_name` is a `literal`. The `type` of a creator is not looked at |
| ISBN (Google Books, Open Library) | Not lost, but not told from persons: the services give each author as one text, which citation-js splits (`given` World Health, `family` Organization) |

`ref check --fix` fetches references in the same way, so it adds organizations that an earlier version lost. See:
`src/features/import/organizations.ts`.

**Fallback**, when content negotiation fails or its record is invalid even once normalized: doi.org's
`/doiRA/<DOI>` tells the registration agency, and its API is asked.

| doiRA answer | Next request |
|--------------|--------------|
| `RA: Crossref` | Crossref REST API (`api.crossref.org/works/<DOI>`) |
| `RA: JaLC` | JaLC REST API (`api.japanlinkcenter.org/dois/<DOI>`) |
| Another RA (DataCite, mEDRA, ...) | None: `doi.org failed for <RA> DOI <DOI>: <error>` |
| `status: DOI does not exist` or `Invalid DOI` | None: `DOI <DOI> is not registered (doi.org: <status>)`, `not_found` |
| `status: Unknown`, `RA: Unknown` or another placeholder, an error status, a timeout, no answer | Crossref REST API, as before; if it fails too, its error ends with `; doi.org could not tell its registration agency (<why>)` |

JaLC REST API records are mapped as follows; titles, names, journal and publisher are taken in the
record's `content_language`, else the first given:

| JaLC | CSL |
|------|-----|
| `content_type` JA / BK / RD | `article-journal` / `book` / `dataset`; others: inferred as above |
| `book_classification` of BK: 02 / 03 / 01, 04, other | `report` / `thesis` / `book` (04 is conference proceedings: CSL has no such type) |
| `title_list[].title`, `subtitle` | `title` (subtitle joined as above) |
| `creator_list[].names[]` `last_name`, `first_name` | `author[]` `family`, `given`; `literal` without a `last_name` |
| `journal_title_name_list[]` of type `full` | `container-title` |
| `publisher_list[].publisher_name` | `publisher` |
| `publication_date` | `issued` |
| `volume`, `issue` | `volume`, `issue` |
| `first_page`-`last_page` | `page` |
| `article_number` | `page` when there are no pages: the article number stands in for pages (e-locator), which every style prints; CSL's `number` would become the issue of an article |
| `journal_id_list[]` of type ISSN (print first) | `ISSN` |
| `isbn` (a string, a list, or entries with `isbn`), else `journal_id_list[]` of type ISBN | `ISBN` (the first) |
| `content_language` | `language` |

- At most 3 requests per DOI; a DOI doi.org answers for validly takes 1
- Every fallback request has a 10-second limit; a timeout or a failed request names the service and the
  DOI (`JaLC REST API did not answer within 10 seconds for DOI <DOI>`). Content negotiation through
  citation-js has no limit of its own (to do)
- When doi.org returned a record and the fallback fails, the record's validation error is reported: it
  says more than the fallback's failure
- A fetched record that is still invalid is the service's: the error says so and lists each problem,
  without a fix, which the user could not apply before the record is added (`The record of DOI <DOI>
  from doi.org is not valid CSL-JSON:` then `  - [<DOI>] title: expected string, received number`). The
  same for PMID (PubMed), ISBN (Google Books or Open Library) and arXiv. Text output lists the lines,
  where it cut the zod dump at `[` before

See: `src/features/import/fetcher.ts`, `src/features/import/doi-records.ts`

## Dependencies

- `@citation-js/plugin-bibtex`: BibTeX parsing
- `@citation-js/plugin-ris`: RIS parsing
- `@citation-js/plugin-doi`: DOI fetching
- `@citation-js/plugin-isbn`: ISBN fetching (Google Books API, Open Library)

PMID fetching uses PMC Citation Exporter API directly (see ADR-007).
arXiv fetching uses arXiv Atom API directly (`http://export.arxiv.org/api/query`).

## Contact Address

Some services ask clients to identify themselves with a contact address. The address is the user's own,
from the top-level `email` setting or `REFERENCE_MANAGER_EMAIL`. The general `EMAIL` variable is not read:
other programs use it, and an address set for them is not one the user chose to send (#162).

| Service | Gets `email` as | Why |
|---------|-----------------|-----|
| Crossref (DOI: doi.org content negotiation, REST API fallback) | `mailto:` in the User-Agent | Optional; puts requests in the polite pool (higher limits) and lets Crossref contact the user before blocking |
| doi.org registration agency lookup, JaLC REST API (DOI fallback, `ref check`), records of other agencies at doi.org (`ref check`) | Not sent | Not asked |
| Google Books, Open Library (ISBN, through citation-js) | `mailto:` in the User-Agent | Open Library asks frequent clients for a contact (higher limit). citation-js has one User-Agent for both |
| PMC Citation Exporter (PMID) | `email` query parameter, from `pubmed.email` (fallback: `email`) | Not asked; sent as before |
| arXiv | Not sent | Not asked |

- Without an address, requests carry none: the User-Agent is `reference-manager/<version> (<project URL>)`
- The source and the tests hold no real address; tests use `example.com`
- A blank address is no address on every path. A set `REFERENCE_MANAGER_EMAIL` wins even when empty, as
  the other variables do: `REFERENCE_MANAGER_EMAIL=` sends no address whatever the config says. A blank
  value in the config is unset, so a service's own address falls back to `email`
- No service requires an address, so there is no notice on every request. When Crossref or Open Library
  answers 429 (rate limited) or 403 (blocked) and no address is set, the error ends with a hint naming
  that service. Google Books, whose limit does not depend on a contact, gets none; nor does a failure
  whose service is not known (citation-js does not say which URL failed: its request log tells)
- Text output of `ref add` prints each hint once, whole, after the list of failures, which is cut to 80
  characters. JSON output keeps the hint at the end of `error`

See: `src/features/import/contact.ts`

## Rate Limiting

| API | Published limit | Sent at most |
|-----|-----------------|--------------|
| PubMed (no API key) | 3 req/sec | 2.7 req/sec |
| PubMed (with API key) | 10 req/sec | 9 req/sec |
| Crossref (DOI), no contact address (public pool) | 5 req/sec | 4.5 req/sec |
| Crossref (DOI), with `email` (polite pool) | 10 req/sec | 9 req/sec |
| doi.org registration agency lookup (DOI fallback) | none | 5 req/sec (as Crossref's public pool) |
| JaLC REST API (DOI fallback) | none | 1 req/sec |
| Google Books (ISBN) | 1,000 req/day | |
| arXiv | 1 req/3sec (see arXiv API ToS) | |

PubMed and Crossref get 10% less than they allow, because at the very limit some requests are refused (#210). This
concerns the commands that share these limiters: `ref add` (DOI and PMID) and `ref check`, also with `--fix`. `ref
fulltext` has limits of its own. Only `ref check` sends refused requests again (`check.md`, Refused Requests).

Crossref's limits are for DOI lookups. `ref add` sends them one at a time, within both pools' concurrency
limits (1 and 3); `ref check` checks several references at once and can exceed them (to do). Source:
Crossref REST API "Access and authentication".
