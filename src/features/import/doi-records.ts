/**
 * DOI records from doi.org, the Crossref REST API and the JaLC REST API, brought to CSL-JSON before
 * they are validated (#118). No network: the fetcher sends the requests.
 *
 * See spec/features/add.md "DOI Records".
 */

import type { CslItem } from "../../core/csl-json/types.js";

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

/** Joins a subtitle to its title in records of Crossref and of other agencies */
export const SUBTITLE_SEPARATOR = ": ";

/**
 * Joins a subtitle to its title in records of JaLC: the separator JaLC itself uses in its records at
 * doi.org, so that a JaLC DOI gets the same title from doi.org and from the JaLC REST API.
 */
export const JALC_SUBTITLE_SEPARATOR = " : ";

/** Fields that services send as lists, where CSL-JSON holds one string: the first is kept */
const LIST_FIELDS = [
  "title",
  "subtitle",
  "original-title",
  "container-title",
  "container-title-short",
  "ISSN",
  "ISBN",
];

/** Types whose `number` is the issue number */
const PERIODICAL_ARTICLE_TYPES = new Set([
  "article-journal",
  "article-magazine",
  "article-newspaper",
]);

/** Fields that tell that a record without a type is an article in a periodical */
const CONTAINER_FIELDS = ["container-title", "volume", "page"];

/**
 * Crossref's work types that are not CSL types, named as CSL names them. A superset of what
 * citation-js maps for doi.org's records, applied to the records of every path: a Crossref DOI gets
 * the same type from doi.org and from the Crossref REST API.
 */
const CROSSREF_TYPES: Record<string, string> = {
  "journal-article": "article-journal",
  journal: "periodical",
  "journal-volume": "periodical",
  "journal-issue": "periodical",
  "book-chapter": "chapter",
  "book-part": "chapter",
  "book-section": "chapter",
  monograph: "book",
  "edited-book": "book",
  "reference-book": "book",
  "book-set": "book",
  "book-series": "book",
  "book-track": "book",
  proceedings: "book",
  "proceedings-series": "book",
  "proceedings-article": "paper-conference",
  "reference-entry": "entry",
  "report-component": "report",
  "report-series": "report",
  "posted-content": "manuscript",
  "peer-review": "review",
  dissertation: "thesis",
  database: "dataset",
  component: "document",
  grant: "document",
  other: "document",
};

/** The CSL type of a record's type, as citation-js names Crossref's posted content */
function cslType(record: Record<string, unknown>): string | undefined {
  const type = nonEmptyString(record.type);
  if (type === undefined) return undefined;
  if (type === "posted-content") {
    if (record.subtype === "preprint") return "article";
    if (record.subtype === "other" && String(record.member) === "31795") return "post-weblog";
  }
  return CROSSREF_TYPES[type] ?? type;
}

/**
 * The type of a record that has none (JaLC's records at doi.org): an article when it names a journal,
 * a volume or pages, a book when it has an ISBN, else a generic document. An issue or a `number` alone
 * does not make an article: a report has a number too.
 */
function inferType(record: Record<string, unknown>): string {
  if (CONTAINER_FIELDS.some((key) => record[key] !== undefined && record[key] !== "")) {
    return "article-journal";
  }
  if (record.ISBN !== undefined) return "book";
  return "document";
}

/** An ISSN written as NNNN-NNNN, as Crossref and JaLC write it; doi.org's JaLC records omit the hyphen */
function formatIssn(value: unknown): unknown {
  if (typeof value !== "string") return value;
  const match = /^(\d{4})-?(\d{3}[\dXx])$/.exec(value.trim());
  return match ? `${match[1]}-${match[2]?.toUpperCase()}` : value;
}

export interface NormalizeOptions {
  /** Joins a separate subtitle to the title (default: SUBTITLE_SEPARATOR) */
  subtitleSeparator?: string;
}

/** Lists where CSL-JSON holds one string: the first element */
function firstOfLists(record: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    if (!LIST_FIELDS.includes(key) || !Array.isArray(value)) result[key] = value;
    else if (value[0] !== undefined) result[key] = value[0];
  }
  return result;
}

/** CSL has no subtitle: it is joined to the title, unless the title already holds it */
function joinSubtitle(record: Record<string, unknown>, separator: string): void {
  const subtitle = nonEmptyString(record.subtitle);
  if (subtitle === undefined) return;
  const title = nonEmptyString(record.title);
  if (title === undefined) record.title = subtitle;
  else if (!title.includes(subtitle)) record.title = `${title}${separator}${subtitle}`;
  record.subtitle = undefined;
}

/** JaLC (and older Crossref records) name an article's issue `number` */
function issueFromNumber(record: Record<string, unknown>): void {
  const number = record.number;
  if (!PERIODICAL_ARTICLE_TYPES.has(record.type as string) || record.issue !== undefined) return;
  if (typeof number !== "string" && typeof number !== "number") return;
  record.issue = String(number);
  record.number = undefined;
}

/**
 * Bring a DOI record from any source (doi.org, Crossref REST API, JaLC REST API) to what the schema
 * accepts, before it is validated.
 */
export function normalizeDoiRecord(
  record: Record<string, unknown>,
  doi: string,
  { subtitleSeparator = SUBTITLE_SEPARATOR }: NormalizeOptions = {}
): Record<string, unknown> {
  const result = firstOfLists(record);
  joinSubtitle(result, subtitleSeparator);
  if (result.ISSN !== undefined) result.ISSN = formatIssn(result.ISSN);
  if (!nonEmptyString(result.id)) result.id = nonEmptyString(result.DOI) ?? doi;
  result.type = cslType(result) ?? inferType(result);
  issueFromNumber(result);
  return Object.fromEntries(Object.entries(result).filter(([, value]) => value !== undefined));
}

/** One element of a JaLC list, in the record's language when there is one */
function pickByLanguage(
  list: unknown,
  language: string | undefined
): Record<string, unknown> | undefined {
  const entries = Array.isArray(list) ? list.filter(isRecord) : [];
  return entries.find((entry) => entry.lang === language) ?? entries[0];
}

/** JaLC's content types, named as CSL names them; a book by its `book_classification` */
function jalcType(data: Record<string, unknown>): string | undefined {
  switch (data.content_type) {
    case "JA":
      return "article-journal";
    case "BK":
      // 02 report, 03 thesis; 01 books and 04 conference proceedings are books (CSL has no
      // proceedings type)
      if (data.book_classification === "02") return "report";
      if (data.book_classification === "03") return "thesis";
      return "book";
    case "RD":
      return "dataset";
    default:
      return undefined;
  }
}

function jalcAuthors(creators: unknown, language: string | undefined): CslItem["author"] {
  if (!Array.isArray(creators)) return undefined;
  const authors = creators.filter(isRecord).flatMap((creator): NonNullable<CslItem["author"]> => {
    const name = pickByLanguage(creator.names, language);
    const family = nonEmptyString(name?.last_name);
    const given = nonEmptyString(name?.first_name);
    if (!family) return given ? [{ literal: given }] : [];
    return [given ? { family, given } : { family }];
  });
  return authors.length > 0 ? authors : undefined;
}

function jalcIssued(date: unknown): CslItem["issued"] {
  if (!isRecord(date)) return undefined;
  const parts: number[] = [];
  for (const part of [date.publication_year, date.publication_month, date.publication_day]) {
    const value = Number.parseInt(String(part ?? ""), 10);
    if (!Number.isFinite(value)) break;
    parts.push(value);
  }
  return parts.length > 0 ? { "date-parts": [parts] } : undefined;
}

/** The ISSN of a JaLC record: the print one first, as doi.org lists them */
function jalcIssn(ids: unknown): string | undefined {
  const issns = Array.isArray(ids)
    ? ids.filter((entry) => isRecord(entry) && entry.type === "ISSN")
    : [];
  const print = issns.find((entry) => (entry as Record<string, unknown>).issn_type === "print");
  return nonEmptyString(((print ?? issns[0]) as Record<string, unknown> | undefined)?.journal_id);
}

/** The first ISBN of a JaLC record: its `isbn` (a string or a list), else `journal_id_list` */
function jalcIsbn(data: Record<string, unknown>): string | undefined {
  const values = Array.isArray(data.isbn) ? data.isbn : [data.isbn];
  for (const value of values) {
    const isbn = nonEmptyString(isRecord(value) ? value.isbn : value);
    if (isbn) return isbn;
  }
  const ids = Array.isArray(data.journal_id_list) ? data.journal_id_list : [];
  const entry = ids.find((id) => isRecord(id) && id.type === "ISBN");
  return isRecord(entry) ? nonEmptyString(entry.journal_id) : undefined;
}

/** Pages, else the article number, which stands in for pages (e-locator) */
function jalcPage(data: Record<string, unknown>): string | undefined {
  const firstPage = nonEmptyString(data.first_page);
  const lastPage = nonEmptyString(data.last_page);
  if (firstPage) {
    return lastPage && lastPage !== firstPage ? `${firstPage}-${lastPage}` : firstPage;
  }
  return nonEmptyString(data.article_number);
}

/**
 * Turn a JaLC REST API record (its `data`) into CSL-JSON, to be normalized with
 * JALC_SUBTITLE_SEPARATOR. Titles, names, journal and publisher are taken in the record's language
 * (`content_language`), else the first given.
 */
export function jalcToCsl(data: Record<string, unknown>, doi: string): Record<string, unknown> {
  const language = nonEmptyString(data.content_language);
  const titleEntry = pickByLanguage(data.title_list, language);
  const journals = Array.isArray(data.journal_title_name_list)
    ? data.journal_title_name_list.filter((entry) => isRecord(entry) && entry.type === "full")
    : [];
  const recordDoi = nonEmptyString(data.doi) ?? doi;

  const record: Record<string, unknown> = {
    id: recordDoi,
    type: jalcType(data),
    title: nonEmptyString(titleEntry?.title),
    subtitle: nonEmptyString(titleEntry?.subtitle),
    author: jalcAuthors(data.creator_list, language),
    "container-title": nonEmptyString(pickByLanguage(journals, language)?.journal_title_name),
    publisher: nonEmptyString(pickByLanguage(data.publisher_list, language)?.publisher_name),
    issued: jalcIssued(data.publication_date),
    volume: nonEmptyString(data.volume),
    issue: nonEmptyString(data.issue),
    page: jalcPage(data),
    ISSN: jalcIssn(data.journal_id_list),
    ISBN: jalcIsbn(data),
    DOI: recordDoi,
    URL: `https://doi.org/${recordDoi}`,
    language,
  };
  return Object.fromEntries(Object.entries(record).filter(([, value]) => value !== undefined));
}
