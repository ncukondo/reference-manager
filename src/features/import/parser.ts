/**
 * Parser module for BibTeX and RIS formats
 *
 * Uses citation-js plugins for parsing:
 * - @citation-js/plugin-bibtex for BibTeX
 * - @citation-js/plugin-ris for RIS
 */

import { Cite, plugins } from "@citation-js/core";
import "@citation-js/plugin-bibtex";
import type { CslItem } from "../../core/csl-json/types.js";
import { cleanBibtexField } from "./bibtex-fields.js";
import {
  NAME_FIELDS,
  chooseStandIn,
  protectFieldSpaces,
  protectKeySpaces,
  restoreSpaces,
} from "./bibtex-spaces.js";
import { prepareBibtexKeywords, splitImportedKeywords } from "./keywords.js";
import { prepareBibtexNames, readMarkedNames, readRisNames } from "./names.js";
import { type RisRecord, countTags, formatRisRecord, splitRisRecords } from "./ris-records.js";
import {
  DEFAULT_RIS_TYPE,
  convertRis,
  resolveRisType,
  unreadTagsOfDefaultType,
} from "./ris-types.js";

/**
 * What was read from one record of a RIS or NBIB file: an item, with anything the user should know
 * about how it was read, or the reason why it could not be read
 */
export type ParsedRecord = { item: CslItem; warnings: string[] } | { error: string };

/**
 * Result of a parse operation
 */
export type ParseResult = {
  /** False if nothing could be read from content that is not empty */
  success: boolean;
  /** Every item that was read */
  items: CslItem[];
  error?: string;
  /** RIS and NBIB: the outcome of each record, in the order of the file (#190) */
  records?: ParsedRecord[];
};

/**
 * Convert CRLF and CR line endings to LF, and drop a byte order mark
 *
 * Files exported on Windows, or by older Mac applications, use them. The tag parsers match whole
 * lines, so a line that kept its CR was not read at all.
 */
function normalizeLineEndings(content: string): string {
  return content.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
}

/** citation-js types of a BibTeX file and of its entries: the format is given, never guessed */
const BIBTEX_FILE_TYPE = "@biblatex/text";
const BIBTEX_ENTRIES_TYPE = "@biblatex/entries+list";

/**
 * Parse BibTeX content to CSL-JSON
 *
 * @param content - BibTeX content string
 * @returns Parse result with CSL-JSON items
 */
export function parseBibtex(content: string): ParseResult {
  const trimmed = normalizeLineEndings(content).trim();
  if (isEmptyBibtex(trimmed)) {
    return { success: true, items: [] };
  }

  const standIn = chooseStandIn(trimmed);
  const organizationMark = chooseStandIn(trimmed, standIn);
  const restore = <T>(value: T): T => (standIn ? restoreSpaces(value, standIn) : value);
  try {
    const entries = prepareBibtex(trimmed, standIn, organizationMark);
    const cite = new Cite(entries, { forceType: BIBTEX_ENTRIES_TYPE });
    const items = restore(cite.get({ format: "real", type: "json" }) as CslItem[]).map((item) =>
      readMarkedNames(item, organizationMark)
    );
    if (items.length === 0) {
      return { success: false, items: [], error: "No valid BIBTEX entries found" };
    }
    return { success: true, items: items.map(normalizeItem) };
  } catch (error) {
    const text = restore(error instanceof Error ? error.message : String(error));
    const message = organizationMark ? text.replaceAll(organizationMark, "") : text;
    return { success: false, items: [], error: `Failed to parse BIBTEX: ${message}` };
  }
}

/**
 * Parse RIS content to CSL-JSON
 *
 * Each record is converted on its own, so that one that cannot be read does not affect the others.
 *
 * @param content - RIS content string
 * @returns Parse result with CSL-JSON items, and the outcome of each record
 */
export function parseRis(content: string): ParseResult {
  const normalized = normalizeLineEndings(content);
  if (!normalized.trim()) {
    return { success: true, items: [] };
  }

  const records = splitRisRecords(normalized);
  if (records.length === 0) {
    return { success: false, items: [], error: "No valid RIS entries found" };
  }
  return toParseResult(records.map(parseRisRecord));
}

/**
 * Combine the outcomes of the records of a file
 */
function toParseResult(records: ParsedRecord[]): ParseResult {
  const items = records.flatMap((record) => ("item" in record ? [record.item] : []));
  if (items.length > 0) {
    return { success: true, items, records };
  }
  const errors = records.flatMap((record) => ("error" in record ? [record.error] : []));
  return { success: false, items, error: errors.join("\n"), records };
}

/**
 * The type to read a record as, and a warning if that is not its own. The warning names the tags
 * that are dropped with that type.
 */
function chooseRisType(record: RisRecord): { type: string; warnings: string[] } {
  const known = record.type ? resolveRisType(record.type) : undefined;
  if (known) {
    return { type: known, warnings: [] };
  }
  const problem =
    record.type === undefined
      ? "no TY line"
      : record.type === ""
        ? "an empty type (TY)"
        : `the unknown type "${record.type}"`;
  const unread = unreadTagsOfDefaultType(new Set(countTags(record).keys()));
  const dropped = unread.length > 0 ? ` without ${unread.join(", ")}` : "";
  return {
    type: DEFAULT_RIS_TYPE,
    warnings: [`has ${problem}, imported as document${dropped}`],
  };
}

/**
 * Explain why citation-js could not convert a record: usually a tag that may be given only once
 * ("Failed to convert DA,PY to issued") is repeated
 */
function describeRisError(error: unknown, record: RisRecord): string {
  const message = error instanceof Error ? error.message : String(error);
  const tags = /^Failed to convert (\S+) to /.exec(message)?.[1]?.split(",") ?? [];
  const counts = countTags(record);
  const causes = tags.flatMap((tag) => {
    const count = counts.get(tag) ?? 0;
    return count > 1 ? [`${tag} given ${count} times`] : [];
  });
  return causes.length > 0 ? `${message} (${causes.join(", ")})` : message;
}

/**
 * Convert one RIS record
 */
function parseRisRecord(record: RisRecord): ParsedRecord {
  try {
    const { type, warnings } = chooseRisType(record);
    const items = convertRis(formatRisRecord(record, type));
    const [item] = items;
    if (!item || items.length !== 1) {
      return { error: `was read as ${items.length} references` };
    }
    return { item: normalizeItem(readRisNames(item)), warnings };
  } catch (error) {
    return { error: describeRisError(error, record) };
  }
}

/**
 * NBIB to RIS tag mapping
 *
 * Maps PubMed MEDLINE tags to RIS equivalents. Tags converted on their own are not listed:
 * `PMID` and `PMC` (set on the CSL-JSON item, because citation-js drops the RIS tags they could
 * become), `FAU`, `AU` and `CN` (see `collectNbibAuthors`), `PT` (see `nbibRisType`) and `AID`/`LID`.
 */
const NBIB_TO_RIS_TAG_MAP: Record<string, string> = {
  TI: "TI", // Title -> Title
  JT: "JO", // Journal Title -> Journal Name
  TA: "JA", // Title Abbreviation -> Journal Abbreviation
  AB: "AB", // Abstract -> Abstract
  VI: "VL", // Volume -> Volume
  IP: "IS", // Issue/Part -> Issue Number
  PG: "SP", // Pagination -> Start Page (includes range)
  DP: "PY", // Date of Publication -> Publication Year
  LA: "LA", // Language -> Language
  MH: "KW", // MeSH Headings -> Keywords
  OT: "KW", // Other Terms -> Keywords
  IS: "SN", // ISSN -> Serial Number
};

/**
 * Publication type mapping from NBIB to RIS
 */
const NBIB_PUBLICATION_TYPE_MAP: Record<string, string> = {
  "Journal Article": "JOUR",
  Review: "JOUR",
  Book: "BOOK",
  "Book Chapter": "CHAP",
  "Conference Paper": "CPAPER",
  Thesis: "THES",
  Report: "RPRT",
};

/** One tag of an NBIB entry, with its continuation lines joined */
export type NbibTag = { tag: string; value: string };

/**
 * Parse a single NBIB entry into tag-value pairs
 */
function parseNbibTags(entry: string): NbibTag[] {
  const result: NbibTag[] = [];
  const lines = entry.split("\n");

  let currentTag = "";
  let currentValue = "";

  for (const line of lines) {
    // Check if line starts with a tag (2-4 uppercase letters followed by space(s) and dash)
    const tagMatch = line.match(/^([A-Z]{2,4})\s*-(.*)$/s);

    if (tagMatch) {
      // Save previous tag-value pair
      if (currentTag) {
        result.push({ tag: currentTag, value: currentValue.trim() });
      }
      currentTag = tagMatch[1] ?? "";
      currentValue = tagMatch[2] ?? "";
    } else if (currentTag && line.match(/^\s+/)) {
      // Continuation line (starts with whitespace)
      currentValue += ` ${line.trim()}`;
    }
  }

  // Save the last tag-value pair
  if (currentTag) {
    result.push({ tag: currentTag, value: currentValue.trim() });
  }

  return result;
}

/**
 * Split tags that hold several entries without a blank line between: a second `PMID` starts one,
 * unless it is empty or repeats the line above it
 */
function splitAtPmids(tags: NbibTag[]): NbibTag[][] {
  const entries: NbibTag[][] = [[]];
  let pmid = "";
  let previous: NbibTag | undefined;
  for (const tag of tags) {
    if (tag.tag === "PMID" && tag.value !== "") {
      const isRepeated = previous?.tag === "PMID" && tag.value === pmid;
      if (pmid !== "" && !isRepeated) entries.push([]);
      pmid = tag.value;
    }
    entries.at(-1)?.push(tag);
    previous = tag;
  }
  return entries;
}

/**
 * Split NBIB content into its entries, leaving out blocks without a tag
 */
export function splitNbibEntries(content: string): NbibTag[][] {
  const trimmed = normalizeLineEndings(content).trim();
  if (!trimmed) {
    return [];
  }

  // Entries are separated by blank lines, and each has one PMID
  return trimmed
    .split(/\n\s*\n/)
    .flatMap((block) => splitAtPmids(parseNbibTags(block)))
    .filter((tags) => tags.length > 0);
}

/** Values of one tag, in the order of the entry */
function valuesOf(tags: NbibTag[], tag: string): string[] {
  return tags.filter((t) => t.tag === tag && t.value !== "").map((t) => t.value);
}

/**
 * Values of an `AID` or `LID` tag of one kind ("doi", "pii"), without the kind
 *
 * The space before the kind is optional ("10.1000/xyz[doi]"), as is anything after it.
 */
function articleIdsOf(tags: NbibTag[], tag: "AID" | "LID", kind: "doi" | "pii"): string[] {
  return valuesOf(tags, tag).flatMap((value) => {
    const end = value.indexOf(`[${kind}]`, 1);
    return end > 0 ? [value.slice(0, end).trim()] : [];
  });
}

/** A name compared without letter case and accents ("Müller" and "MULLER" are the same) */
function comparableName(name: string): string {
  return name.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

/**
 * Whether a short author name (`AU`, "Smith JA") belongs to a full one (`FAU`, "Smith, John A")
 *
 * The short name starts with the family name of the full one, ignoring letter case and accents.
 */
function isShortFormOf(short: string, full: string): boolean {
  const family = comparableName((full.split(",")[0] ?? "").trim());
  const name = comparableName(short);
  return family !== "" && (name === family || name.startsWith(`${family} `));
}

/**
 * What stands for the organization of each `CN` tag of an entry in RIS, which cannot tell it from a
 * person: a character that no name of the entry holds, and a number
 */
function organizationStandIns(tags: NbibTag[]): string[] {
  const organizations = valuesOf(tags, "CN");
  if (organizations.length === 0) {
    return [];
  }
  const mark = chooseStandIn([...valuesOf(tags, "FAU"), ...valuesOf(tags, "AU")].join("\n"));
  return organizations.map((_, index) => `${mark}${index}`);
}

/**
 * Collect the authors of an entry, one name per author
 *
 * PubMed writes each author as `FAU` (full name) and `AU` (short form), and older records only `AU`.
 * An `AU` belongs to the first earlier `FAU` that has no `AU` yet and whose family name it starts
 * with; that author is named by the `FAU`. Any other `AU` is an author of its own, in its place, and
 * so is every `CN`, given by its stand-in.
 */
function collectNbibAuthors(tags: NbibTag[]): string[] {
  const authors: Array<{ full?: string; short?: string }> = [];
  const organizations = organizationStandIns(tags).values();

  for (const { tag, value } of tags) {
    if (value === "") {
      continue;
    }
    if (tag === "FAU") {
      authors.push({ full: value });
    } else if (tag === "CN") {
      authors.push({ short: organizations.next().value ?? "" });
    } else if (tag === "AU") {
      const owner = authors.find(
        (author) =>
          author.full !== undefined &&
          author.short === undefined &&
          isShortFormOf(value, author.full)
      );
      if (owner) {
        owner.short = value;
      } else {
        authors.push({ short: value });
      }
    }
  }

  return authors.map((author) => author.full ?? author.short ?? "");
}

/**
 * RIS type of an entry: that of its first `PT` with a known type, or JOUR
 *
 * PubMed often writes several (`Journal Article`, `Research Support, Non-U.S. Gov't`, ...), and one
 * RIS `TY` each would start a record each.
 */
function nbibRisType(tags: NbibTag[]): string {
  for (const value of valuesOf(tags, "PT")) {
    const risType = NBIB_PUBLICATION_TYPE_MAP[value];
    if (risType) {
      return risType;
    }
  }
  return "JOUR";
}

/**
 * Convert a single NBIB tag-value pair to a RIS line
 * @returns RIS line or null if tag should be skipped
 */
function convertNbibTagToRisLine(tag: string, value: string): string | null {
  // Get mapped RIS tag
  const risTag = NBIB_TO_RIS_TAG_MAP[tag];
  if (!risTag) {
    return null; // Skip unmapped tags
  }

  // Handle publication year (extract year only)
  if (risTag === "PY") {
    const yearMatch = value.match(/^(\d{4})/);
    return yearMatch ? `PY  - ${yearMatch[1]}` : null;
  }

  // ISSN: drop the medium PubMed adds ("1234-5678 (Electronic)")
  if (risTag === "SN") {
    return `SN  - ${value.replace(/\((?:Print|Electronic|Linking)\)$/i, "").trimEnd()}`;
  }

  return `${risTag}  - ${value}`;
}

/**
 * Convert a single NBIB entry to one RIS record
 *
 * The PMID and PMCID are not written: see `parseNbib`.
 */
export function convertNbibEntryToRis(tags: NbibTag[]): string {
  const risLines = [`TY  - ${nbibRisType(tags)}`];

  for (const { tag, value } of tags) {
    const line = convertNbibTagToRisLine(tag, value);
    if (line) {
      risLines.push(line);
    }
  }

  for (const author of collectNbibAuthors(tags)) {
    risLines.push(`AU  - ${author}`);
  }

  // DOI from AID, else from LID (the location ID, which is the DOI of articles published ahead)
  const doi = articleIdsOf(tags, "AID", "doi")[0] ?? articleIdsOf(tags, "LID", "doi")[0];
  if (doi) {
    risLines.push(`DO  - ${doi}`);
  }

  // PII -> Custom Field 1
  for (const pii of articleIdsOf(tags, "AID", "pii")) {
    risLines.push(`C1  - ${pii}`);
  }

  risLines.push("ER  -");

  return risLines.join("\n");
}

/**
 * Identifiers of an NBIB entry that RIS cannot carry through citation-js
 */
function nbibIdentifiers(tags: NbibTag[]): Pick<CslItem, "PMID" | "PMCID"> {
  const identifiers: Pick<CslItem, "PMID" | "PMCID"> = {};

  const pmid = valuesOf(tags, "PMID")[0];
  if (pmid) {
    identifiers.PMID = pmid;
  }

  const pmc = valuesOf(tags, "PMC")[0];
  if (pmc) {
    identifiers.PMCID = /^\d+$/.test(pmc) ? `PMC${pmc}` : pmc;
  }

  return identifiers;
}

/**
 * Parse NBIB (PubMed MEDLINE) content to CSL-JSON
 *
 * Converts each entry to a RIS record first, then parses it with citation-js. The PMID and PMCID are
 * then set on the item read from it: citation-js keeps no RIS tag they could become (#167).
 *
 * @param content - NBIB content string
 * @returns Parse result with CSL-JSON items
 */
export function parseNbib(content: string): ParseResult {
  // Handle empty input
  if (!normalizeLineEndings(content).trim()) {
    return { success: true, items: [] };
  }

  const entries = splitNbibEntries(content);
  if (entries.length === 0) {
    return {
      success: false,
      items: [],
      error: "Failed to convert NBIB to RIS: No valid entries found",
    };
  }

  return toParseResult(entries.map(parseNbibEntry));
}

/** Turn the stand-ins of the organizations (`CN`) among the authors of an item into literals */
function setNbibOrganizations(item: CslItem, tags: NbibTag[]): CslItem {
  const organizations = valuesOf(tags, "CN");
  const names = new Map(
    organizationStandIns(tags).map((standIn, index) => [standIn, organizations[index]])
  );
  if (!item.author || names.size === 0) {
    return item;
  }
  const author = item.author.map((read) => {
    const literal = names.get(read.family ?? "");
    return literal === undefined ? read : { literal };
  });
  return { ...item, author };
}

/**
 * Convert one NBIB entry and set its identifiers on the item read from it
 *
 * Each entry is converted on its own, so the identifiers cannot end up on another one.
 */
function parseNbibEntry(tags: NbibTag[]): ParsedRecord {
  const records = splitRisRecords(convertNbibEntryToRis(tags));
  const [record] = records;
  if (!record || records.length !== 1) {
    return { error: `was read as ${records.length} records` };
  }
  const parsed = parseRisRecord(record);
  return "item" in parsed
    ? { ...parsed, item: { ...setNbibOrganizations(parsed.item, tags), ...nbibIdentifiers(tags) } }
    : parsed;
}

/**
 * Build the citation-js input: clean the raw BibTeX values (see `cleanBibtexField`), prepare the
 * keywords (see `keywords.ts`) and the names (see `names.ts`), and protect the ideographic spaces
 * (see `bibtex-spaces.ts`)
 */
function prepareBibtex(
  content: string,
  standIn: string | undefined,
  organizationMark: string | undefined
): unknown {
  // Run only the first parsing step, which yields entries with their raw field values
  const entries = plugins.input.data(
    standIn ? protectKeySpaces(content, standIn) : content,
    BIBTEX_FILE_TYPE
  ) as Array<{ properties: Record<string, unknown> }>;
  for (const { properties } of entries) {
    prepareBibtexFields(properties, standIn, organizationMark);
  }
  return entries;
}

/**
 * Prepare the raw field values of one BibTeX entry, in place
 */
function prepareBibtexFields(
  properties: Record<string, unknown>,
  standIn: string | undefined,
  organizationMark: string | undefined
): void {
  for (const [field, raw] of Object.entries(properties)) {
    let value = cleanBibtexField(field, raw);
    if (field === "keywords" && typeof value === "string") {
      value = prepareBibtexKeywords(value);
    } else if (NAME_FIELDS.has(field.toLowerCase()) && typeof value === "string") {
      value = prepareBibtexNames(value, organizationMark);
    }
    // Last, because keywords may hold the space as an entity
    properties[field] = standIn ? protectFieldSpaces(field, value, standIn) : value;
  }
}

/**
 * The id citation-js gives an entry that has none (`temp_id_` and random digits)
 */
const CITATION_JS_TEMP_ID = /^temp_id_\d+$/;

/**
 * Turn an item from citation-js into the in-memory form
 *
 * - The keyword string becomes the in-memory array
 * - A temporary id is cleared, so that `add` generates one as for other imports (#159). RIS and
 *   NBIB records have no id; a BibTeX key or a RIS `ID` is kept, unless it is such an id itself
 *   (an export of a library with old ones). A BibTeX `citation-key` equal to it goes with it
 */
function normalizeItem(item: Omit<CslItem, "keyword"> & { keyword?: unknown }): CslItem {
  const { keyword, ...rest } = item;
  const keywords = splitImportedKeywords(keyword);
  const withKeywords = (keywords ? { ...rest, keyword: keywords } : rest) as CslItem;

  if (typeof rest.id !== "string" || !CITATION_JS_TEMP_ID.test(rest.id)) {
    return withKeywords;
  }
  const { "citation-key": citationKey, ...others } = withKeywords;
  return {
    ...others,
    ...(citationKey !== undefined && citationKey !== rest.id
      ? { "citation-key": citationKey }
      : {}),
    id: "",
  } as CslItem;
}

/**
 * Whether BibTeX content is empty: only blank lines and comments, which start with %
 */
function isEmptyBibtex(content: string): boolean {
  return content.split("\n").every((line) => {
    const trimmed = line.trim();
    return trimmed === "" || trimmed.startsWith("%");
  });
}
