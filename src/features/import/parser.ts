/**
 * Parser module for BibTeX and RIS formats
 *
 * Uses citation-js plugins for parsing:
 * - @citation-js/plugin-bibtex for BibTeX
 * - @citation-js/plugin-ris for RIS
 */

import { Cite, plugins } from "@citation-js/core";
import "@citation-js/plugin-bibtex";
import "@citation-js/plugin-ris";
import type { CslItem } from "../../core/csl-json/types.js";
import { cleanBibtexField } from "./bibtex-fields.js";
import { prepareBibtexKeywords, prepareRisKeywords, splitImportedKeywords } from "./keywords.js";

/**
 * Result of a parse operation
 */
export type ParseResult = {
  success: boolean;
  items: CslItem[];
  error?: string;
};

/**
 * Convert CRLF and CR line endings to LF
 *
 * Files exported on Windows, or by older Mac applications, use them. The tag parsers match whole
 * lines, so a line that kept its CR was not read at all.
 */
function normalizeLineEndings(content: string): string {
  return content.replace(/\r\n?/g, "\n");
}

/**
 * Parse BibTeX content to CSL-JSON
 *
 * @param content - BibTeX content string
 * @returns Parse result with CSL-JSON items
 */
export function parseBibtex(content: string): ParseResult {
  return parseWithCitationJs(content, "bibtex");
}

/**
 * Parse RIS content to CSL-JSON
 *
 * @param content - RIS content string
 * @returns Parse result with CSL-JSON items
 */
export function parseRis(content: string): ParseResult {
  return parseWithCitationJs(content, "ris");
}

/**
 * NBIB to RIS tag mapping
 *
 * Maps PubMed MEDLINE tags to RIS equivalents. Tags converted on their own are not listed:
 * `PMID` and `PMC` (set on the CSL-JSON item, because citation-js drops the RIS tags they could
 * become), `FAU` and `AU` (see `collectNbibAuthors`), `PT` (see `nbibRisType`) and `AID`/`LID`.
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
function parseNbibEntry(entry: string): NbibTag[] {
  const result: NbibTag[] = [];
  const lines = entry.split("\n");

  let currentTag = "";
  let currentValue = "";

  for (const line of lines) {
    // Check if line starts with a tag (2-4 uppercase letters followed by space(s) and dash)
    const tagMatch = line.match(/^([A-Z]{2,4})\s*-\s*(.*)$/);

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
 * Split NBIB content into its entries, leaving out blocks without a tag
 */
function splitNbibEntries(content: string): NbibTag[][] {
  const trimmed = normalizeLineEndings(content).trim();
  if (!trimmed) {
    return [];
  }

  // Entries are separated by blank lines (PMID- starts each entry)
  return trimmed
    .split(/\n\s*\n/)
    .map(parseNbibEntry)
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
  const pattern = new RegExp(`^(.+?)\\s*\\[${kind}\\]`);
  return valuesOf(tags, tag).flatMap((value) => {
    const id = pattern.exec(value)?.[1]?.trim();
    return id ? [id] : [];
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
 * Collect the authors of an entry, one name per author
 *
 * PubMed writes each author as `FAU` (full name) and `AU` (short form), and older records only `AU`.
 * An `AU` belongs to the first earlier `FAU` that has no `AU` yet and whose family name it starts
 * with; that author is named by the `FAU`. Any other `AU` is an author of its own, in its place.
 */
function collectNbibAuthors(tags: NbibTag[]): string[] {
  const authors: Array<{ full?: string; short?: string }> = [];

  for (const { tag, value } of tags) {
    if (value === "") {
      continue;
    }
    if (tag === "FAU") {
      authors.push({ full: value });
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
    return `SN  - ${value.replace(/\s*\((?:Print|Electronic|Linking)\)$/i, "")}`;
  }

  return `${risTag}  - ${value}`;
}

/**
 * Convert a single NBIB entry to one RIS record
 */
function convertNbibEntryToRis(tags: NbibTag[]): string {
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
 * Convert NBIB (PubMed MEDLINE) format to RIS format
 *
 * Each entry becomes one RIS record. The PMID and PMCID are not written: see `parseNbib`.
 *
 * @param content - NBIB content string
 * @returns RIS format string
 */
export function convertNbibToRis(content: string): string {
  return splitNbibEntries(content).map(convertNbibEntryToRis).join("\n\n");
}

/**
 * Parse NBIB (PubMed MEDLINE) content to CSL-JSON
 *
 * Converts NBIB to RIS format first, then parses with citation-js. The PMID and PMCID are then set
 * on the item read from the same entry: citation-js keeps no RIS tag they could become (#167).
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

  const result = parseRis(entries.map(convertNbibEntryToRis).join("\n\n"));
  if (!result.success) {
    return result;
  }

  return attachNbibIdentifiers(entries, result.items);
}

/**
 * Set the identifiers of each NBIB entry on the item citation-js read from it
 *
 * Each entry is one RIS record, so the items are in the order of the entries. Exported for tests.
 *
 * @param entries - Tags of each entry
 * @param items - Items read by citation-js from the RIS of these entries
 */
export function attachNbibIdentifiers(entries: NbibTag[][], items: CslItem[]): ParseResult {
  if (items.length !== entries.length) {
    return {
      success: false,
      items: [],
      error: `Failed to parse NBIB: ${entries.length} entries were read as ${items.length}`,
    };
  }

  return {
    success: true,
    items: items.map((item, index) => ({
      ...item,
      ...nbibIdentifiers(entries[index] ?? []),
    })),
  };
}

/**
 * Build the citation-js input: clean the raw BibTeX values (see `cleanBibtexField`) and prepare
 * the keywords (see `keywords.ts`)
 */
function prepareInput(content: string, format: string): unknown {
  if (format === "ris") {
    return prepareRisKeywords(content);
  }

  // Run only the first parsing step, which yields entries with their raw field values
  const entries = plugins.input.chainLink(content);
  if (Array.isArray(entries)) {
    for (const entry of entries) {
      const properties: Record<string, unknown> | undefined = entry?.properties;
      if (!properties) {
        continue;
      }
      for (const [field, value] of Object.entries(properties)) {
        properties[field] = cleanBibtexField(field, value);
      }
      if (typeof properties.keywords === "string") {
        properties.keywords = prepareBibtexKeywords(properties.keywords);
      }
    }
  }
  return entries;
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
 * Parse content using citation-js
 */
function parseWithCitationJs(content: string, format: string): ParseResult {
  const trimmed = normalizeLineEndings(content).trim();

  // Handle empty input
  if (!trimmed) {
    return { success: true, items: [] };
  }

  try {
    // Parse with citation-js (auto-detection works well for bibtex/ris)
    const cite = new Cite(prepareInput(trimmed, format));

    // Get CSL-JSON output
    const items = cite.get({ format: "real", type: "json" }) as CslItem[];

    // Handle case where parsing produces no results
    if (!items || items.length === 0) {
      // Check if input looks like valid format but has no entries
      if (isEmptyFormat(trimmed, format)) {
        return { success: true, items: [] };
      }

      return {
        success: false,
        items: [],
        error: `No valid ${format.toUpperCase()} entries found`,
      };
    }

    return { success: true, items: items.map(normalizeItem) };
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);

    // Check if this is truly empty content (comments only for bibtex)
    if (isEmptyFormat(trimmed, format)) {
      return { success: true, items: [] };
    }

    return {
      success: false,
      items: [],
      error: `Failed to parse ${format.toUpperCase()}: ${errorMessage}`,
    };
  }
}

/**
 * Check if content is "empty" for the given format
 * (e.g., only comments for BibTeX)
 */
function isEmptyFormat(content: string, format: string): boolean {
  if (format === "bibtex") {
    // BibTeX comments start with %
    const lines = content.split("\n");
    return lines.every((line) => {
      const trimmed = line.trim();
      return trimmed === "" || trimmed.startsWith("%");
    });
  }

  return false;
}
