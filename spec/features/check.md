# Check Command

## Purpose

Detect status changes for references in the library by querying external sources (Crossref, PubMed). Catches retractions, withdrawals, removals, expressions of concern, and preprint-to-published version changes.

## Syntax

```bash
reference-manager check [ids...] [options]
```

Multiple IDs can be specified (same as `cite`, `export`):

```bash
ref check Smith-2024 Jones-2023 preprint-2023a
```

## Options

| Flag | Short | Description |
|------|-------|-------------|
| `--all` | | Check all references in library |
| `--search <query>` | | Check references matching search query |
| `--uuid` | | Interpret identifiers as UUIDs |
| `--output <format>` | `-o` | Output format: `text` (default) / `json` |
| `--full` | | Include full details in JSON output |
| `--no-save` | | Report only, do not save results to library |
| `--fix` | | Interactive repair (TTY only) |
| `--days <n>` | | Skip references checked within n days (default: 7) |
| `--no-metadata` | | Skip metadata comparison (compared by default; there is no `--metadata`) |

**Selection modes** (mutually exclusive): `[ids...]`, `--all`, `--search`

Interactive selection if identifier omitted (TTY only, same as `remove`/`cite`).

## Detection Targets

Most severe first; `retracted`, `withdrawn` and `removed` are equally severe:

| Type | Key | Description |
|------|-----|-------------|
| Retraction | `retracted` | Article has been retracted |
| Withdrawal | `withdrawn` | Article has been withdrawn |
| Removal | `removed` | Publisher has removed the article |
| Partial retraction | `partially_retracted` | Part of the article has been retracted |
| Expression of Concern | `concern` | Publisher issued an expression of concern |
| Version change | `version_changed` | Preprint has a published version, or a work has a new version or edition (new DOI available) |
| Metadata mismatch | `metadata_mismatch` | Local metadata significantly differs from remote (likely wrong registration) |
| Metadata outdated | `metadata_outdated` | Remote metadata has been updated since import |

## External API Strategy

| Source | Condition | Information |
|--------|-----------|-------------|
| **Crossref REST API** (`/works/{DOI}`) | DOI present | `updated-by` field (retraction, correction, version); `relation` (published version of a preprint); full metadata for comparison |
| **PubMed E-utilities** | PMID present | Whether the article is retracted |
| **JaLC REST API** (`/dois/{DOI}`) | DOI of JaLC | Metadata for comparison, in all its languages |
| **doi.org** content negotiation (CSL-JSON) | DOI of any other agency than Crossref and JaLC | Metadata for comparison |

- DOI present → Crossref (primary)
- PMID only → PubMed
- Both present → Crossref + PubMed

References with neither DOI nor PMID are skipped (reported as `skipped` in output).

Every request has a 10-second limit, as in `spec/features/add.md`.

### What Could Not Be Verified

A reference is `ok` only if every source that should know it has answered (#192). Otherwise the result has
`unverified`: for each source, what it did not check (`parts`: `metadata`, `updates`) and why (`reason`).

| Situation | `reason` | Asked again |
|-----------|----------|-------|
| Crossref 404; doi.org's doiRA names another agency (JaLC, DataCite, ...) | `other_agency`, with `agency`, for the `updates` | after `--days` |
| The record of that agency has nothing that could be compared | the same entry, also for the `metadata` | after `--days` |
| JaLC or doi.org has no record of it to give: 404, 406, or an answer that is not JSON, such as a page | `no_record` for the `metadata`, with `source: "agency"`, `agency`, `service` and `error`, beside `other_agency` | after `--days` |
| JaLC or doi.org fails: 429, 5xx or another error status, a timeout, a network error, JSON without a usable record | `service_failed` for the `metadata`, with `source: "agency"`, `agency` and `service` (`"jalc"` or `"doi.org"`), beside `other_agency` | on the next run |
| Crossref 404; doiRA says that the DOI is not registered | `not_found` | after `--days` |
| PubMed has no such PMID, or no record to compare the metadata with | `not_found` | after `--days` |
| The PMID is malformed (not digits only): PubMed is not asked | `invalid_identifier` | after `--days` |
| Crossref 404, but doiRA names Crossref | `service_failed`, `service: "crossref"` | on the next run |
| Crossref 404, and doiRA does not tell the agency | `service_failed`, `service: "doi.org"` | on the next run |
| Another HTTP error, a network error, a timeout, an answer without a usable record | `service_failed`, with `service` and `error` | on the next run |
| The check itself threw | `check_failed`, with `error` | on the next run |

- **Status**: `warning` if there are findings, with `unverified` beside them: a retraction found in PubMed
  is reported even if Crossref failed or does not cover the DOI. Without findings `unverified`, even if the
  other source found nothing wrong
- **Saved**: always, with the reasons. A saved check with a `service_failed` or `check_failed` entry is never
  a reason to skip the reference: the next run asks again, however recent it is. The other reasons are what
  another try cannot change, so `--days` applies. A failure that lasts, such as a Crossref record without
  fields to compare, is asked about on every run
- A DOI of another agency is never `ok`: Crossref alone publishes the updates. Its metadata is compared with the record
  of the agency (see Records of Other Agencies), and the message of `other_agency` says what came of it
- doiRA is asked only after a Crossref 404
- A usable record: from Crossref a DOI or a field to compare, and well-formed `updated-by` and `relation`; from PubMed's
  esummary a list `pubtype`. Of a record that is usable in part, only the rest is unverified (`parts`), and
  the updates that can be read are reported
- After a timeout of PubMed's esummary, the record to compare the metadata with is not asked for
- `--fix` offers nothing for `unverified`

See: `src/features/check/checker.ts`, `src/features/check/unverified.ts`

### What Is Kept of the Previous Check

A new result replaces the saved one, except for the findings that it could neither confirm nor refute: a
stored retraction must not go because a service was down, nor behind a lesser finding of another source.

- Each finding has `sources`: the sources that found it, with the DOI or PMID each was asked about
  (`{ "crossref": "10.1234/x" }`). `agency` is the agency of a DOI that Crossref does not hold, for `metadata_*` only
- A finding stays for the sources that did not answer this time about its part (`updates`; `metadata` for
  `metadata_*`): they failed, did not know the reference (`other_agency`, `not_found`,
  `invalid_identifier`), or were not asked (`--no-metadata`)
- It goes for a source that answered. What that source finds now is in the new result; if it finds
  nothing, nothing is left. `metadata_*` goes with any comparison of the metadata, as only one source
  makes it
- It also goes if the reference now has another DOI or PMID than the source was asked about: it was
  about another work. If the DOI or PMID was removed, it goes once every source that the reference still has
  answers about the part, and stays until then
- DOIs are compared as text, except for case: one rewritten from a URL to the bare DOI counts as another one
- Found by one source now and kept for the other, a finding is one entry with both `sources` and without
  `kept_from`. Its text is Crossref's, which has the details; once only PubMed stands for it, PubMed's
- **Saved by 0.39.0 or before** (no `sources`): it is not known who found it. It stays until, about its
  part, at least one source has answered and none has failed. So it also goes if one source answers and the other does not know
  the reference, and stays if the DOI is corrected to one that Crossref does not cover and there is no PMID
- A kept finding has `kept_from` (JSON output: `keptFrom`), the `checked_at` of the check that found it; the text output
  says `Kept from the check of <date>`. The result is a `warning`, and `--fix` offers its fixes
- `status` in `custom.check` is the type of the most severe finding, new or kept, in the order of
  Detection Targets
- Notices stay while Crossref does not answer about updates, unless the DOI or PMID has changed. They have no
  `kept_from`
- Only findings and notices are kept. An earlier `ok` is not: a failure after it is saved as `unverified`
- A check with `--no-metadata` also keeps the entry of a failed comparison of the metadata, so that the next
  run asks again
- **Versions**: `metadata_*` found with the record of an agency is saved with `agency` and `agency_fields` in its details, not
  `updated_fields`. 0.41.0 does not compare such a DOI: it keeps the finding, and its `--fix` answers `No fields to update`. With
  `updated_fields` it would take these fields from doi.org in the main language of the record, and so replace an
  English title by the Japanese one. A finding that an earlier version saved for such a DOI goes with the next comparison
- **Changed while the check ran**: if the reference has another DOI or PMID when the results are saved, the
  result is not saved and is listed in `notSaved`. If another check has been saved meanwhile, all its findings stay;
  if this result has none of their type, `notSaved` names the types, as the output does not show them

See: `src/features/check/saved-check.ts`

### Crossref Update Types

Crossref links a work and the notice about it in both records (#199):

- `updated-by`, in the record of the work: its updates, each with the DOI of the notice
- `update-to`, in the record of the notice: the works that it is about. An entry for another DOI is ignored, so a
  retraction notice in the library is not reported as retracted
- A work can also be updated under its own DOI, which Crossref discourages. Then `update-to` names the DOI of the
  record itself (compared without regard to case and notation), and is read like `updated-by`
- An `update-to` entry without a readable DOI (missing, `n/a`, with an encoded slash, ...) is unreadable: it is not
  known whom it is about

```json
{
  "updated-by": [{
    "type": "retraction",
    "DOI": "10.1234/retraction-notice",
    "label": "Retraction",
    "source": "publisher",
    "updated": { "date-parts": [[2024, 6, 1]] }
  }]
}
```

Types are compared without regard to case, `_`, `-` and spaces. The 12 documented ones:

| Update type | Result |
|-------------|--------|
| `retraction` | finding `retracted` |
| `withdrawal` | finding `withdrawn` |
| `removal` | finding `removed` |
| `partial_retraction` | finding `partially_retracted` |
| `expression_of_concern` | finding `concern` |
| `new_version`, `new_edition` | finding `version_changed`; notice if under the same DOI, as there is no other work to go to |
| `addendum`, `clarification`, `correction`, `corrigendum`, `erratum` | notice |
| any other | notice, which names the type |

A **notice** is worth knowing, but no problem of the reference: citing a corrected article is right. So it
neither changes the status (`ok` stays `ok`) nor counts as a warning, which would hide the real ones: corrections
are far more common than retractions. It is shown under the reference, counted in the summary, and in the JSON
output and `custom.check` as `notices`.

An unknown type is a notice even if its name speaks of a retraction, such as `retraction_and_replacement`.

The same type and DOI from the publisher and from Retraction Watch, or in both fields, is one update, with the
most precise of the dates. A date is shown as far as it is known: `on 2024-06-01`, `in 2024`.

**Published version of a preprint**: the record of a preprint names it in a relation, not as an update:
`"relation": { "is-preprint-of": [{ "id-type": "doi", "id": "10.5678/published" }] }`. It is a finding
`version_changed`. Other relations, such as `has-preprint`, are ignored, and so are published versions without a DOI. An entry
without `id-type` is read if its `id` has the form of a DOI, and is unreadable otherwise. The published version is
reported at every check, also when the preprint is already marked as superseded by it.

Sources: Crossref's [list of types](https://www.crossref.org/documentation/crossmark/participating-in-crossmark/),
[direction of the fields](https://www.crossref.org/documentation/retrieve-metadata/retraction-watch/),
[relations of preprints](https://www.crossref.org/documentation/schema-library/markup-guide-record-types/posted-content-includes-preprints/).

**Note**: The Crossref REST API is queried directly, as citation-js does not expose these fields.

See: `src/features/check/crossref-client.ts`, `src/features/check/crossref-updates.ts`

### PubMed Publication Types

Only `Retracted Publication` is a finding (`retracted`). According to NLM's
[description of the types](https://www.nlm.nih.gov/mesh/pubtypes.html) and its
[policy on errata and retractions](https://www.nlm.nih.gov/bsd/policy/errata.html), `Retraction of Publication`
(now `Retraction Notice`) and `Expression of Concern` are the types of the notice, not of the article that it is about.

- **A reference with only a PMID is not checked for expressions of concern**: the publication types of the article
  do not tell. With a DOI, Crossref tells
- NLM uses `Retracted Publication` also for an article retracted in part. So one that Crossref calls partially
  retracted can have both findings, and is then `[RETRACTED]`

### Metadata Comparison (enabled by default)

Unless `--no-metadata` is given, the checker compares local metadata against remote records from the same Crossref/PubMed response used for status checks (no additional API call).

#### Compared Fields

| Category | Fields | Role |
|----------|--------|------|
| Identity | `title`, `author`, `container-title`, `type` | Determines mismatch vs outdated |
| Publication | `page`, `volume`, `issue`, `issued` | Always classified as outdated |
| Excluded | `custom`, `id`, `abstract`, `score` | Not compared |

A field that only the local reference has is no difference, and is not counted: `--fix` and `ref update` take values from the
remote record, so they could do nothing about it. A field that is missing or blank locally is a real difference.

#### Differences Only in Notation

About three quarters of the references of a large library differ from the remote record only in how the same data is
written, and real updates were lost among them (#209). So such a difference is **no finding**: a reference without another difference is
`ok`. When in doubt, a difference is real.

| Field | Only notation | Real differences, for example |
|-------|---------------|-------------------------------|
| `title`, `container-title`, names | Case; kinds of hyphens and dashes, quotation marks and spaces; Unicode form (NFKC), invisible characters; HTML entities; tags such as `<i>`, `<sub>`, `<jats:italic>`, `<mml:mi>` and the spaces around them; spaces next to punctuation, or next to kana or kanji; the wave dash U+301C and the fullwidth tilde U+FF5E; punctuation at the end | Accents (`Müller`, `Muller`); a missing hyphen; a space between two letters; `and` and `&` in a title; `Part I` and `Part II`; a superscript number after a digit (`10²`, `10<sup>2</sup>`) and the same digits without it (`102`); a long vowel mark (`コンピュータ`, `コンピューター`), old forms of characters (`學`, `学`), a middle dot |
| `container-title` | One abbreviates the other: each word of the short one begins a word of the long one, in order, and only words such as "of", "the" and "and" are left out. `&` is "and". Only one has a subtitle or the place of publication, as the NLM adds them (see below), or `™` or `®` at the end | `Journal A` and `Journal A: Section B`; other text in both parentheses; `J Clin Med` and `J Clin Medicine Res`; `Natl` and `National`; the exceptions below |
| `author` | An initial and the name (`Megan J`, `M. J.`, `MJ`); dots after initials; hyphen or space in a given name; the initials after the family name in one field (`Good T.L.` as `family` or `literal`, and `Good`, `Thomas Lee`) | Another number or order of authors; a missing given name or middle initial; `Meg` and `Megan` |
| `issued` | One is the other with less detail (`2016-7`, `2016-7-1`); the dates of the electronic and the printed version (see below) | Another year, month or day |
| `page` | Case; a last page that is written short (`123-9`, `S12-19`); spaces around the dash; one page as a range (`1`, `1-1`); the remote record has only the first page (`581-587` locally, `581` remotely) | `e123` and `123`; `123` locally and `123-129` remotely |
| `volume`, `issue` | Case; the label (`Volume 13`, `No. 3`, `第61巻`, `22号`); leading zeros | `13` and `31`; `1` and `1-2` |
| `type` | None | |

**Two dates of one version**: the dates of the electronic and the printed version are often a year apart. Dates are taken for
these if the years differ by at most one, and it is certain that the references are of the same place: both have the volume, and it is the same;
both have the page or the issue, and it is the same; neither page nor issue is a real difference; and the journal titles are the same,
if both have one. Known limit: a wrong year that is off by one is hidden, too, as it cannot be told apart.

**Text in parentheses** at the end of only one title is ignored if it is one of a short list of places that the NLM uses, alone or with
its region or a year (`(Basel)`, `(Hoboken, N.J.)`, `(Phila Pa 1976)`). Everything else can name another journal and is a real
difference: `(British Volume)`, `(Section A)`, `(1985)`, `(Online)`, and a place that is not in the list. The list leaves out
places that tell two journals apart, as in `Biochemistry (Moscow)`. See `PLACES` in the source.

**Subtitles**: the NLM writes them after a colon with a space before it. One is ignored if it has the word "journal", "official",
"publication" or "organ" (`Example medicine : official journal of ...`), or is the acronym of the title (`: JAMIA`). Any
other text can be a part or another journal: `: Section D`, `: B`, `Circulation : Heart Failure`, `: theory and practice`.

**Single letters** in a journal title are only the same letter, as they can name a series (`Physical Review A` is not
`Physical Review Applied`), except these:

| Letter | Word | Where |
|--------|------|-------|
| `J` | Journal | anywhere |
| `Q` | Quarterly | before "Journal", or at the end |
| `Z` | Zeitschrift | at the beginning |
| `R` | Royal | before "Society", "College", "Academy" |
| `N` | New | before "England", "Zealand", "York"; `Z` and `Y` after it |
| `N` | North | before "America(n)" |
| `S`, `E`, `W` | South, East, West | before "Africa(n)" |
| `U S` | United States | together |

Not taken for an abbreviation of a journal title, as several journals can be meant and there is no list of journals:

- An acronym (`BMJ`, `J A P`): Journal of Applied Physics, Physiology, Psychology, ...
- A title of one word: `Cancer` and `Cancers`, `Age` and `Ageing` are different journals, and titles of one word are not abbreviated
- Words that differ only in a plural (`s`, `es`) or one letter at the end, if nothing else but a single letter such as `J` is shortened: `Medical Science` and
  `Medical Sciences`. `Ment` for `Mental` is an abbreviation
- A word with digits, or in Chinese, Japanese or Korean, which must be equal

Known limits, as there is no list of journals: a short stem fits several words, so `J Phys` is taken for both Journal of
Physics and Journal of Physiology, and `Medical Care` for Medical Careers. A superscript in MathML (`<mml:msup>`), or
one that is more than a number (`10<sup>2,3</sup>`, `10<sup><i>2</i></sup>`), is read like plain digits. An article number with a hyphen (`12-345`) is read as a range, so
`12` remotely is its first page. A capital after a name is an initial, also in `Study Group A`.

Their number is told once for the run, in the text output after the summary and in the JSON output (`notationDifferences`).
It also counts such differences of references that have findings. They are not saved.

See: `src/features/check/notation.ts`

#### Records of Other Agencies

For a DOI that Crossref does not hold, the record of its agency is compared (#194): one more request, after the one to doiRA, and
none with `--no-metadata`. JaLC's own API is asked for its DOIs, as doi.org gives only one language of them. Such a
record can have the title, the authors and the journal in several languages, or not in that of the reference, so:

- **Language**: a value is Japanese if it has kana or kanji. `lang` and `content_language` are not read, as they are often missing
  or wrong. Only values of the same language are compared, for each of the three fields by itself. Of several
  values of that language, one that is the same is enough. A value that the reference lacks is taken in the language of its title
  (else its journal, else its authors)
- **Not compared**: a field that the record does not have in that language is no difference. The result names it in `notCompared`
  with the `reason`: `only_in_japanese`, `not_in_japanese`, or `no_full_title` (of the journal)
- **Title**: with its subtitle. If the record has a subtitle only in another language, the title of the reference may have
  one after a colon or a dash
- **Authors**: if both have the same number, each is compared in the language that it has in the reference, and all are left out if one
  has no name in it. Otherwise the lists of one language are compared: a Japanese one can have authors without a Japanese
  name, but one that is not Japanese must be complete. A name in one field that is the same as one in two fields (`Ann
  Sample`, as `ref add` stores the authors of arXiv, `見本太郎`) differs only in notation
- **Journal**: the full titles (`type: "full"`). Abbreviations, earlier titles (`before`), entries without a type and each side of
  ` = ` can only be the same, and are never offered as the new value
- **Pages**: the pages or the article number
- **Date**: not compared if the record or the reference is a `dataset` or `software`: a DOI for all versions has the date of the
  newest one
- **Type**: not compared, as the types of the agencies are coarser than those of CSL: JaLC has one for all articles and one for
  all books, and DataCite's `article` can be a thesis
- Volume, issue, pages and date are compared in any language, with the notation rules above

**Mismatch**: a title or authors that could be compared decide as below. If both have one author, the name can be in another
spelling: a Japanese one with one other character (`髙橋`, `高橋`), or another romanization (`Omihon` and `Ohmihon`, `si` and
`shi`). That alone is no mismatch if the title is the same, or no other field that both have differs. If neither could, the reference is a `metadata_mismatch`
only if at least two of journal, year (by more than one), volume and pages differ, and none of them is the same. A journal
that differs, but has a similar Japanese name (from 0.5, see below), counts for neither: it can be the same in old characters
(`醫學`, `医学`) or another one (`内科`, `外科`), which only the other fields tell. So a wrong registration is found, but never
from the language alone.

`--fix` asks for the record again and takes the values in the same way, so an English title is never replaced by the
Japanese one or the reverse. If they are not those that were shown, nothing is written.

Known limits:
- Chinese is taken for Japanese
- The record of arXiv has the year of the first version, so a reference with the year of a later one has a difference
- `Data from: ` at the beginning of the title of a dataset is a difference if only one has it

See: `src/features/check/agency-record.ts`, `src/features/check/agency-comparator.ts`

#### Classification Logic

The checker distinguishes two types of metadata drift:

1. **`metadata_mismatch`** — Identity fields differ significantly. Indicates the reference may have been registered with incorrect metadata (e.g., wrong DOI, manual entry error).

2. **`metadata_outdated`** — Only publication fields differ, or identity fields have minor changes. Indicates the remote record has been updated since import (e.g., preprint → published, page numbers added).

**Title similarity** (word-level, after normalization):
- Jaccard similarity = |A∩B| / |A∪B|
- Containment coefficient = |A∩B| / min(|A|, |B|)
- Title is "similar" if: Jaccard ≥ 0.5 OR Containment ≥ 0.8

**Japanese titles** have no spaces between words, so two of them are also compared by their characters: by the share that they have in
common in the same order, 2 × common / (length of both), without the long vowel mark, punctuation, hiragana and words of any title
such as `研究`. A word in other letters counts as one character.
- From 0.65, or if one is a part of the other (at least 3 characters), they are similar
- From 0.5 they are similar only if no other field that both have differs (journal, volume, issue, pages, date). In a short title
  an old form of two characters is as much as another subject (`看護教育` and `栄養教育`), which only the other fields tell
- There is no table of old forms

**Author similarity** (overlap of family names, and of whole names of organizations):
- Overlap = |local_families ∩ remote_families| / |local_families|
- Asymmetric: measures how many local authors appear in remote record
- Author is "similar" if: overlap ≥ 0.5
- Skipped if either side has no authors

**Organizations** (#187): Crossref gives one as `name`, which is compared with and shown like a `literal`. It equals
the same name stored as a `family` name without a given name. Names are read as when a reference is added (`add.md`,
Organizations): an entry with a `family` name is a person, also if it has a `name`. A list with one author without a
name (`[{}]`), stored by an earlier version, is compared as no author (#205).

Entities and tags are left out of the words. A name with its initials in one field (`Good T.L.`) counts as the family name
if the first initial is the same, too. A title, or authors, that differ only in notation never make a mismatch.

**Overall classification**, of the real differences only:
- Title mismatched OR author mismatched → `metadata_mismatch`
- Fields differ but title and author are similar → `metadata_outdated`
- No real differences → no finding

Errs on the side of `metadata_mismatch` (safer: warns the user rather than treating wrong data as merely outdated).

### Rate Limiting

The rate limiters and their limits are those of `ref add`: see `spec/features/add.md`, Rate Limiting.

### Refused Requests

A run over thousands of references takes long, and a service refuses some of its requests (#210). So a request that
is answered with 429 or 503 is sent again:

- Up to 3 retries, for all requests of the checks: Crossref, PubMed (both the status and the record), JaLC and doi.org
  (doiRA and the records). Other errors and timeouts are not retried
- The wait is what `Retry-After` says (seconds or an HTTP date). Without it, or if it names no time to come, 1, 2 and 4
  seconds, each up to 25% longer at random. If it asks for more than 60 seconds, the request fails at once
- While one request waits, all others to the same service wait, too: the rate limiter is paused. A retry goes
  through the limiter like any request. Requests that were on their way when the pause began do not add their waits
  to it: without `Retry-After`, their wait counts from its beginning, and with it, the latest end applies
- A request that fails after its retries is `service_failed`, as before. The others wait after its last refusal, too: as
  `Retry-After` says, otherwise 4 seconds
- **Limit for a run**: a service that has refused at least 5 requests in succession is given up if it has answered
  nothing for 2 minutes, or if it asks for more than 60 seconds. Its other requests are then not sent, and
  are `service_failed` (`not sent, as Crossref kept refusing the requests before it`), so the next run asks again. An
  answer, also 404, starts the count again; a 5xx other than 503 and a timeout do not. So does a gap of 2 minutes
  without a refusal: a service that is asked rarely, such as doi.org, has not refused everything for that long. The other
  services are still asked
- Not for the requests of `--fix` and of `ref add`, which are sent once: there the user waits, and can repeat the command.
  A request of `--fix` waits for the rest of a pause from the checks, though, and says so in a terminal:
  `Waiting 20 s for Crossref, which refused requests`

See: `src/features/import/request-run.ts`

## Progress

While the checks run, one line on stderr is rewritten each second, and removed at the end:

```
Checking 1234/7783 (about 12 min left)
Checking 1234/7783 (waiting 20 s for Crossref)
```

- Only if stderr is a terminal that can rewrite a line (not `TERM=dumb`), and not with `--quiet` or
  `log_level = "silent"`. Otherwise nothing is written
- Of waits for several services, the one that ends last is shown
- Shown after 3 seconds, so that a short run shows nothing
- References that are skipped as checked recently are not counted
- stdout does not change, nor does `-o json`

See: `src/cli/progress-line.ts`

## Interrupting

Ctrl+C (or SIGTERM) during the checks keeps what they have found (#210):

- No request is sent any more, and those on their way, and waits for a service, are given up. A reference whose check was
  not complete counts as not checked, never as `service_failed`
- The results so far are saved in **one** write (none with `--no-save`) and reported, with the number of references
  that were not checked: `Stopped before the end: 6549 references were not checked`, `notChecked` in JSON (absent
  otherwise). The next run skips those that were saved, as `--days` says
- The exit code is 130 (143 for SIGTERM). If all references had been checked already, and only the saving was
  left, that is completed and the exit code is 0. `--fix` asks nothing after an interruption, and if there was something to
  ask, the exit code is 130, too
- A second Ctrl+C ends the process at once, also while the results are saved. The library file is then as before or
  completely saved (`write-safety.md`). A signal within 0.2 seconds of the first one is taken for the same, as `npx`
  passes on what the terminal has sent already. The saving starts only after this time: writing to a slow drive
  blocks the process, and only a signal without a handler ends it then
- A first Ctrl+C while the library is being written without an earlier one is noticed only when that is done
- If the reader of the output has ended, as in `ref check -o json | cat`, where it gets the Ctrl+C too, the report
  is lost without an error. The results are saved, and the exit code is 130
- If the results cannot be saved after an interruption, that is an error with exit code 1. It is written to stderr, also
  with `-o json`, as the reader of stdout may have ended
- Ctrl+C in the questions of `--fix`: see Answering

**Results are not saved at intervals**: each write makes a backup, and new backups push out older ones. `ref conflicts
merge` needs those to find the last state that two computers had in common (`conflict-copies.md`).

See: `src/cli/interruption.ts`, `src/features/operations/check.ts`

## Data Model

### Check Result Types

```typescript
type CheckStatus = "ok" | "retracted" | "withdrawn" | "removed" | "partially_retracted"
  | "concern" | "version_changed" | "metadata_mismatch" | "metadata_outdated";

interface CheckFinding {
  type: CheckStatus;
  message: string;
  details?: {
    retractionDoi?: string;   // the notice, also of a withdrawal, removal or expression of concern
    retractionDate?: string;
    newDoi?: string;
    updateType?: string;      // "new_version" | "new_edition"; absent for a published version
    updatedFields?: string[];
    agency?: string;          // whose record was compared; absent for Crossref and PubMed
    fieldDiffs?: Array<{
      field: string;
      local: string | null;
      remote: string | null;
    }>;
  };
  sources?: { crossref?: string; pubmed?: string; agency?: string };  // who found it, asked about which DOI / PMID
  keptFrom?: string;          // kept from an earlier check: when it was found
}

interface CheckNotice {
  type: string;               // Crossref's type: "correction", "erratum", ..., or an unknown one
  message: string;
  doi?: string;               // of the notice
  date?: string;
}

interface CheckResult {
  id: string;
  uuid: string;
  status: "ok" | "warning" | "unverified" | "skipped";
  findings: CheckFinding[];
  notationDiffs?: FieldDiff[]; // only another notation, as { field, local, remote }; JSON has their number instead
  notCompared?: NotCompared[]; // fields that the record of an agency lacks in this language, as { field, reason }
  notices?: CheckNotice[];    // corrections etc.; absent if there are none
  unverified?: Unverified[];  // absent if all was checked; see src/features/check/types.ts
  checkedAt: string;          // ISO 8601
  checkedSources: string[];   // the sources that answered: ["crossref", "pubmed"]; "agency" if the metadata was compared with its record
}
```

### Storage in `custom.check`

Check results are saved to `custom.check` by default:

```json
"custom": {
  "check": {
    "checked_at": "2026-02-15T10:00:00.000Z",
    "identifiers": { "DOI": "10.1234/smith" },
    "status": "retracted",
    "findings": [
      {
        "type": "retracted",
        "message": "This article was retracted on 2024-06-01",
        "details": { "retraction_doi": "10.1234/retraction" },
        "sources": { "crossref": "10.1234/smith" }
      }
    ]
  }
}
```

Metadata drift example (only `updated_fields` saved; full diffs in output only):

```json
"custom": {
  "check": {
    "checked_at": "2026-02-16T10:00:00.000Z",
    "identifiers": { "DOI": "10.1234/jones" },
    "status": "metadata_outdated",
    "findings": [
      {
        "type": "metadata_outdated",
        "message": "Remote metadata has been updated since import",
        "details": { "updated_fields": ["page", "volume", "issued"] },
        "sources": { "crossref": "10.1234/jones" }
      }
    ]
  }
}
```

Notices are saved as they are, beside `findings` (`status` is that of the most severe finding, or `ok`):

```json
"notices": [
  { "type": "correction", "message": "Correction published on 2024-06-01", "doi": "10.1234/correction", "date": "2024-06-01" }
]
```

A DOI of another agency (`status` is that of the finding if there is one). `not_compared` is absent if all fields that
the record has were compared:

```json
"custom": {
  "check": {
    "checked_at": "2026-12-23T10:00:00.000Z",
    "identifiers": { "DOI": "10.11307/example" },
    "status": "unverified",
    "findings": [],
    "not_compared": [{ "field": "title", "reason": "only_in_japanese" }],
    "unverified": [
      {
        "source": "crossref",
        "parts": ["updates"],
        "reason": "other_agency",
        "agency": "JaLC",
        "message": "Not covered by Crossref: updates such as retractions. The DOI is registered with another agency, JaLC. The metadata that could be compared is the same as in its record"
      }
    ]
  }
}
```

- Saved by default; use `--no-save` to skip saving
- `--days <n>` skips re-checking references whose `custom.check.checked_at` is within n days, unless a service failed in that check, or its
  `identifiers` (the DOI and PMID that it was about) are not those of the reference now. A check of 0.39.0 or before
  has no `identifiers`: only its age counts
- `custom.check` follows the passthrough convention (preserved by other operations)

## Output Formats

### Text Output (default)

```
[RETRACTED] Smith-2024
  This article was retracted on 2024-06-01
  Retraction notice: https://doi.org/10.1234/retraction

[WITHDRAWN] brown-2020
  This article was withdrawn on 2023-02-01
  Withdrawal notice: https://doi.org/10.1234/withdrawal

[VERSION] preprint-2023a
  Published version available: 10.5678/published
  New DOI: https://doi.org/10.5678/published

[MISMATCH] wrong-doi-2024
  title: "Wrong Title" → "Correct Title"
  author: no overlap with remote authors
  ⚠ Local metadata significantly differs from the remote record.
  → Run: ref update wrong-doi-2024

[OUTDATED] jones-2023
  page: (none) → "123-145"
  volume: (none) → "42"
  ℹ Remote metadata has been updated since import.
  → Run: ref update jones-2023

[UNVERIFIED] yamada-2022
  Not compared: title, author (the record has them only in Japanese)
  Not covered by Crossref: updates such as retractions. The DOI is registered with another agency, JaLC. The metadata that could be compared is the same as in its record

[UNVERIFIED] lee-2021
  Not checked with Crossref: metadata and updates such as retractions. Crossref API returned 503 Service Unavailable

[OK] tanaka-2024
  ℹ Correction published on 2024-06-01: https://doi.org/10.1234/correction

Summary: 8 checked, 1 retracted, 1 withdrawn, 1 mismatch, 1 outdated, 1 version changed, 2 unverified, 1 ok, 1 with notices
```

What could not be verified follows the findings of a reference that has some. `unverified` in the summary
counts the references with that status, not those with findings. `with notices` counts the references that
have notices, whatever their status.

If fields differ only in notation, a line after the summary has their number:

```
Not reported: 12 differences only in notation, in 5 references
```

### JSON Output

```json
{
  "results": [
    {
      "id": "Smith-2024",
      "uuid": "...",
      "status": "warning",
      "findings": [
        {
          "type": "retracted",
          "message": "This article was retracted on 2024-06-01",
          "details": { "retractionDoi": "10.1234/retraction" }
        }
      ],
      "checkedAt": "2026-02-15T10:00:00.000Z",
      "checkedSources": ["crossref"]
    },
    {
      "id": "jones-2023",
      "uuid": "...",
      "status": "warning",
      "findings": [
        {
          "type": "metadata_outdated",
          "message": "Remote metadata has been updated since import",
          "details": {
            "updatedFields": ["page", "volume"],
            "fieldDiffs": [
              { "field": "page", "local": null, "remote": "123-145" },
              { "field": "volume", "local": null, "remote": "42" }
            ]
          }
        }
      ],
      "checkedAt": "2026-02-16T10:00:00.000Z",
      "checkedSources": ["crossref"]
    }
  ],
  "summary": {
    "total": 5,
    "ok": 1,
    "warnings": 3,
    "unverified": 0,
    "skipped": 1,
    "notationDifferences": 12
  }
}
```

A result has `notationDifferences`, too: the number of its fields that differ only in notation, absent if there are none.

### Ids and UUIDs That Several References Have

Whatever references are checked, `check` also lists every id and uuid of the whole library that several
references have (#156). Other commands refuse them, as it is not certain which reference is meant
(`spec/core/data-model.md`). The text output ends with them, each with how to choose one or correct the
library file:

```
Not unique, so commands refuse them: 1 id, 1 uuid
  2 references have the id "smith-2024": "Title A" (uuid ...), "Title B" (uuid ...). Choose one by its uuid, as in `--uuid ...`. To tell them apart for good, give one of them another id: `ref update --uuid ... --set id=<new-id>`.
  2 references have the uuid "...": orig ("Title"), copy ("Title"). Choose one by its id instead: orig, copy. ...
```

The message is that of the commands that refuse them, without "so nothing was done": `check` itself does
not refuse anything. JSON has them in `repeated` (absent if there are none):
`{ "key": "id" | "uuid", "value", "references": [{ "id", "title"?, "uuid"? }], "message" }`, where a
reference has `uuid` only if the library file has one for it.
They do not change the exit code. See: `src/features/operations/check.ts`

## `--fix` Interactive Repair

When findings are detected, `--fix` presents actions interactively (TTY only):

### Retraction

```
[RETRACTED] Smith-2024
  Actions:
  1) Add tag "retracted"
  2) Add note with retraction details
  3) Remove from library
  4) Skip
```

A withdrawal and a removal have the same actions with their own words: the tags `withdrawn` and `removed`. For
a partial retraction (tag `partially-retracted`) removing the reference is not offered, as the rest of the
article stands. Notices have no actions.

### Version Change

```
[VERSION] preprint-2023a
  Actions:
  1) Add published version as a new record, supersede this one
  2) Update metadata from published version
  3) Add tag "has-published-version"
  4) Skip
```

For a new version or edition the labels say so, the tag is `has-new-version` or `has-new-edition`, and the
reason of the superseded reference is `other`, not `published_version`.

### Metadata Mismatch

```
[MISMATCH] wrong-doi-2024
  title: "Wrong Title" → "Correct Title"
  Actions:
  1) Update all changed fields from remote
  2) Skip
```

### Metadata Outdated

```
[OUTDATED] jones-2023
  page: (none) → "123-145"
  An update also changes how these are written:
    container-title: "Med. Teach." → "Medical Teacher"
  Actions:
  1) Update all changed fields from remote
  2) Skip
```

The update takes the whole remote record, also the fields that differ only in notation, as `ref update` does. The
question shows both kinds. Of a value longer than 200 characters it shows the part where the difference begins. A
finding kept from an earlier check comes without a comparison, so the fields that differ only in notation are not known: they
are neither shown nor changed. These fields alone are no finding, so `--fix` does not ask about them.

Default `--fix` behavior updates all changed fields at once. Individual field selection (`update_selected_fields`) is not available in the CLI.

Non-TTY: `--fix` exits with error.

### Answering

The findings are asked one after the other:

- Enter applies the chosen action and goes on to the next finding. It is ignored for a moment (0.6 s) after a
  question appears, and as long as the key is held, so that nobody answers a question unread. Slower Enters
  are taken as answers: a key that starts to repeat only after 0.6 s, or repeated presses with longer pauses
- Esc skips this finding only
- Ctrl-C ends `--fix`. This finding and those after it are left as they are, what was applied before stays, and
  the summary says so. The exit code is 0
- Ctrl-C while a fix is being applied (it may fetch metadata first) is not an answer to a question. It interrupts
  the command as anywhere else: exit code 130, and there may be no summary. What was applied before stays, and the
  fix itself is saved as a whole or not at all
- After a reference was removed, its other findings are not asked. If another process removed it, they count
  as `not applied` in the summary, as do fixes that failed
- A reference is asked about once, also if it was given twice (`ref check a a`)
- References with the same id are named with their titles, and with their uuids if the titles are the same, too

`duplicates --fix` handles the keys in the same way. See: `src/features/interactive/select-prompt.ts`

### Writing the Fixes

Each fix is one write, computed from the reference as it is then (ADR-018, section 3):

- Tags and notes are added to the current ones, as with `tags+=`
- Updated fields are written only if they still have the value they had at the check. Otherwise the reference
  is left alone: `Not applied: another command has changed title of <id> since the check`
- "Add published version as a new record, supersede this one" adds the record and marks the old one in one write
- Each fix starts from the reference as the fix before it has left it
- A fix whose value is refused (an invalid type, date or other value of the fetched metadata, see
  `spec/core/data-model.md`) is not applied: `Not applied: Cannot update with an invalid value:` and the
  reason. The other findings are still offered (#157)
- A fix that cannot be saved for another reason (for example, the lock is not free) ends `--fix`. The summary says that the fixes
  applied before were saved and the others were not (`No fix was saved.` if none was), and the command exits
  with 1
- A reference that is not certain (its uuid occurs twice) is left alone; the message names the references and
  how to tell them apart
- The reference of a result is found by its uuid, not by an id that another reference may have (#156). So is the
  reference that an action changes or removes, also if its id was changed while the question was open
- If the library file has no uuid for it, it is found by its id, and only if the title, DOI and PMID are still
  those that were shown. Otherwise it counts as removed: the id may belong to another reference now.
  See: `src/features/operations/shown-reference.ts`

`check` itself saves all results in one write, setting only `custom.check` of the current references. The
results of a reference that was removed or got another DOI or PMID since the check began, or of one that is not
certain, are not saved. The text
output lists them (`Not saved: the result of 1 reference`, then `  <id>: <reason>`); JSON has them in `notSaved`.
A result that was saved beside a finding of another check that it does not show is listed there, too, with the
types in `kept`; the text output has it under `Saved beside a finding of another check`.
The exit code stays 0: the check itself ran and its results are shown, and the reasons say what to do. Unlike
`--fix`, nothing the user chose was lost.

See: `src/features/check/fix-actions.ts`, `src/features/operations/user-changes.ts`

## Operation

```typescript
interface CheckOperationOptions {
  identifiers?: string[];
  idType?: IdentifierType;
  all?: boolean;
  searchQuery?: string;
  skipDays?: number;
  save?: boolean;
  metadata?: boolean;  // default: true
  stop?: AbortSignal;  // ends the checks; what they have found is saved and returned
  onProgress?: (progress: { checked: number; total: number; waiting?: { service: string; until: number } }) => void;
}

interface CheckOperationResult {
  results: CheckResult[];
  notChecked?: number;  // absent if the checks were not stopped before the end
  summary: {
    total: number;
    ok: number;
    warnings: number;
    unverified: number;
    skipped: number;
    notationDifferences: number;  // fields, not references
  };
}
```

Method of `OperationsLibrary`:

```typescript
check(options: CheckOperationOptions): Promise<CheckOperationResult>;
```

## Exit Codes

| Code | Meaning |
|------|---------|
| `0` | Success (all OK, or warnings or unverified references reported) |
| `1` | Error (invalid input, library not readable or writable) |
| `130`, `143` | Interrupted by Ctrl+C or SIGTERM before the end; the results so far are saved and reported |

**Note**: Warnings (retraction, version change) are NOT errors. Exit code 0 even when issues are found, or when a service failed: the output says so (`unverified`).

## Examples

```bash
# Check a single reference
ref check Smith-2024

# Check multiple references
ref check Smith-2024 Jones-2023 preprint-2023a

# Check by UUIDs
ref check --uuid 123e4567-e89b-12d3 987fcdeb-51a2-3456

# Check all references
ref check --all

# Check only unchecked or stale (>30 days)
ref check --all --days 30

# Report only, do not save
ref check --all --no-save

# JSON output
ref check --all -o json

# Interactive repair
ref check --all --fix

# Check search results
ref check --search "2024"

# Skip metadata comparison (retraction/concern/version only)
ref check --all --no-metadata
```

## Dependencies

- Crossref REST API (direct HTTP, no additional npm packages)
- PubMed E-utilities (existing infrastructure)
- JaLC REST API and doi.org content negotiation (direct HTTP, not through citation-js, which has no time limit)
- Rate limiter (`src/features/import/rate-limiter.ts`)
