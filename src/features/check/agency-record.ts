/**
 * Reads the record of a DOI of another agency than Crossref (#194) with all its values: JaLC gives a
 * title, a name or a journal in several languages, and its `lang` is often missing or wrong, so none is
 * chosen here. No network. See spec/features/check.md "Records of Other Agencies".
 */
import {
  JALC_SUBTITLE_SEPARATOR,
  jalcIssued,
  jalcType,
  nonEmptyString,
  normalizeDoiRecord,
} from "../import/doi-records.js";
import { readNameList } from "../import/organizations.js";
import { isRecord } from "../import/request.js";
import type { AuthorName } from "./notation.js";

export interface AgencyTitle {
  /** With the subtitle, if there is one */
  value: string;
  /** Set if it has no subtitle, but the title in another language has one */
  lacksSubtitle?: true;
}

export interface AgencyRecord {
  titles: AgencyTitle[];
  /** For each author the names in all languages, at least one */
  authors: AuthorName[][];
  /** The full titles of the journal */
  journals: string[];
  /** Abbreviations, earlier titles and the like: they can only be the same as that of the reference */
  otherJournals: string[];
  /** The CSL type */
  type?: string;
  issued?: { "date-parts": number[][] };
  volume?: string;
  issue?: string;
  /** The pages, then the article number */
  pages: string[];
}

const recordsOf = (list: unknown): Record<string, unknown>[] =>
  Array.isArray(list) ? list.filter(isRecord) : [];

/** A text, or a number as one; undefined if it is blank */
const textOf = (value: unknown): string | undefined =>
  nonEmptyString(typeof value === "number" ? String(value) : value);

const textsOf = (values: unknown[]): string[] =>
  values.map(textOf).filter((text) => text !== undefined);

/** Whether there is a field to compare */
const hasMetadata = (record: AgencyRecord): boolean =>
  [record.titles, record.authors, record.journals, record.otherJournals, record.pages].some(
    (list) => list.length > 0
  ) || [record.issued, record.volume, record.issue].some((value) => value !== undefined);

/** The year, and the month and day as far as they are given; also from texts, or without the outer list */
function readIssued(value: unknown): AgencyRecord["issued"] {
  const dates = isRecord(value) ? value["date-parts"] : undefined;
  const first = Array.isArray(dates) ? (Array.isArray(dates[0]) ? dates[0] : dates) : [];
  const parts = first
    .slice(0, 3)
    .map((part: unknown) => (part === null || part === "" ? Number.NaN : Number(part)));
  const end = parts.findIndex((part) => !Number.isInteger(part) || part < 1);
  const known = end < 0 ? parts : parts.slice(0, end);
  return known.length > 0 ? { "date-parts": [known] } : undefined;
}

/** What is there of the simple fields */
function definedOf(fields: {
  type: string | undefined;
  issued: AgencyRecord["issued"];
  volume: string | undefined;
  issue: string | undefined;
}): Pick<AgencyRecord, "type" | "issued" | "volume" | "issue"> {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
}

/** The titles on both sides of ` = `, as in `<Japanese title> = <English title>` */
function sidesOf(title: string): string[] {
  const sides = textsOf(title.split(/\s+=\s+|\s*\uff1d\s*/));
  return sides.length > 1 ? sides : [];
}

function readJalcTitles(list: unknown): AgencyTitle[] {
  const titles = recordsOf(list).flatMap((entry) => {
    const [title, subtitle] = [textOf(entry.title), textOf(entry.subtitle)];
    if (!title) return subtitle ? [{ value: subtitle, subtitle }] : [];
    if (!subtitle || title.includes(subtitle)) return [{ value: title, subtitle }];
    return [{ value: `${title}${JALC_SUBTITLE_SEPARATOR}${subtitle}`, subtitle }];
  });
  const hasSubtitle = titles.some(({ subtitle }) => subtitle);
  return titles.map(({ value, subtitle }) => ({
    value,
    ...(hasSubtitle && !subtitle && { lacksSubtitle: true as const }),
  }));
}

function readJalcName(name: Record<string, unknown>): AuthorName[] {
  const [family, given] = [textOf(name.last_name), textOf(name.first_name)];
  if (!family) return given ? [{ literal: given }] : [];
  return [given ? { family, given } : { family }];
}

/** Read the `data` of the JaLC REST API; undefined if it has nothing to compare */
export function readJalcRecord(data: Record<string, unknown>): AgencyRecord | undefined {
  const journals = recordsOf(data.journal_title_name_list).flatMap((entry) => {
    const title = textOf(entry.journal_title_name);
    return title ? [{ title, isFull: entry.type === "full" }] : [];
  });
  const [firstPage, lastPage] = [textOf(data.first_page), textOf(data.last_page)];
  const pages =
    firstPage && lastPage && lastPage !== firstPage ? `${firstPage}-${lastPage}` : firstPage;

  const record: AgencyRecord = {
    titles: readJalcTitles(data.title_list),
    authors: recordsOf(data.creator_list)
      .map(({ names }) => recordsOf(names).flatMap(readJalcName))
      .filter((names) => names.length > 0),
    journals: journals.filter(({ isFull }) => isFull).map(({ title }) => title),
    otherJournals: [
      ...journals.filter(({ isFull }) => !isFull).map(({ title }) => title),
      ...journals.flatMap(({ title }) => sidesOf(title)),
    ],
    ...definedOf({
      type: jalcType(data),
      issued: readIssued(jalcIssued(data.publication_date)),
      volume: textOf(data.volume),
      issue: textOf(data.issue),
    }),
    pages: textsOf([pages, data.article_number]),
  };
  return hasMetadata(record) ? record : undefined;
}

/** Read the CSL-JSON of doi.org; undefined if it has nothing to compare */
export function readCslRecord(raw: Record<string, unknown>, doi: string): AgencyRecord | undefined {
  const csl = normalizeDoiRecord(raw, doi);
  const authors = (Array.isArray(csl.author) ? readNameList(csl.author) : [])
    .filter(isRecord)
    .flatMap((name): AuthorName[] => {
      const [family, given, literal] = [name.family, name.given, name.literal].map(textOf);
      if (literal) return [{ literal }];
      if (!family) return given ? [{ literal: given }] : [];
      return [given ? { family, given } : { family }];
    });
  const [journal] = textsOf([csl["container-title"]]);

  const record: AgencyRecord = {
    titles: textsOf([csl.title]).map((value) => ({ value })),
    authors: authors.map((name) => [name]),
    journals: journal ? [journal] : [],
    otherJournals: journal ? sidesOf(journal) : [],
    // Not the type that is made up for a record without one
    ...definedOf({
      type: textOf(raw.type) && textOf(csl.type),
      issued: readIssued(csl.issued),
      volume: textOf(csl.volume),
      issue: textOf(csl.issue),
    }),
    pages: textsOf([csl.page]),
  };
  return hasMetadata(record) ? record : undefined;
}
