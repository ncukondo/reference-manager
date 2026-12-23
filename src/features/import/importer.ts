/**
 * Importer orchestration module
 *
 * Coordinates format detection, parsing, and fetching to import references
 * from various input formats.
 */

import { existsSync, readFileSync } from "node:fs";
import type { UrlArchiveFormat, UrlConfig } from "../../config/schema.js";
import type { CslItem } from "../../core/csl-json/types.js";
import { CslItemSchema } from "../../core/csl-json/types.js";
import { toCslItemError } from "../../core/csl-json/validator.js";
import {
  cacheArxivResult,
  cacheDoiResult,
  cacheIsbnResult,
  cachePmidResult,
  getArxivFromCache,
  getDoiFromCache,
  getIsbnFromCache,
  getPmidFromCache,
} from "./cache.js";
import {
  detectByContent,
  detectByExtension,
  extractPubmedId,
  isArxiv,
  isDoi,
  isIsbn,
  isPmid,
  isUrl,
} from "./detector.js";
import type { InputFormat } from "./detector.js";
import { fetchArxiv, fetchDoi, fetchIsbn, fetchPmids } from "./fetcher.js";
import type { ContactOptions, FailureReason, PubmedConfig } from "./fetcher.js";
import { normalizeArxiv, normalizeDoi, normalizePmid, parseIsbnInput } from "./normalizer.js";
import { type ParseResult, type ParsedRecord, parseBibtex, parseNbib, parseRis } from "./parser.js";
import type { ArchiveResult } from "./url-archive.js";
import { fetchUrl, fetchUrls } from "./url-fetcher.js";

// Re-export FailureReason for external use
export type { FailureReason } from "./fetcher.js";

/**
 * URL-specific data returned alongside the CslItem for URL imports.
 */
export interface UrlImportData {
  fulltext: string;
  archive?: ArchiveResult | undefined;
  warnings: string[];
}

/**
 * Result of importing a single item
 */
export type ImportItemResult =
  | {
      success: true;
      item: CslItem;
      source: string;
      urlData?: UrlImportData | undefined;
      /** What the user should know about how the item was read */
      warnings?: string[];
    }
  | { success: false; error: string; source: string; reason: FailureReason };

/**
 * Result of an import operation
 */
export interface ImportResult {
  results: ImportItemResult[];
}

/**
 * Options for import operations
 */
export interface ImportOptions {
  pubmedConfig?: PubmedConfig;
  /** The user's contact address (`email` setting), for the services that ask for one (#162) */
  contactEmail?: string | undefined;
}

/**
 * Classified identifiers
 */
interface ClassifiedIdentifiers {
  pmids: string[];
  dois: string[];
  isbns: string[];
  arxivs: string[];
  unknowns: string[];
}

/**
 * Classify identifiers into PMIDs, DOIs, and unknowns
 */
function classifyIdentifiers(identifiers: string[]): ClassifiedIdentifiers {
  const pmids: string[] = [];
  const dois: string[] = [];
  const isbns: string[] = [];
  const arxivs: string[] = [];
  const unknowns: string[] = [];

  for (const id of identifiers) {
    if (isDoi(id)) {
      dois.push(normalizeDoi(id));
    } else if (isArxiv(id)) {
      arxivs.push(normalizeArxiv(id));
    } else if (isIsbn(id)) {
      isbns.push(parseIsbnInput(id));
    } else if (isPmid(id)) {
      pmids.push(normalizePmid(id));
    } else {
      unknowns.push(id);
    }
  }

  return { pmids, dois, isbns, arxivs, unknowns };
}

/**
 * Build error results for unknown identifiers
 */
function buildUnknownResults(unknowns: string[]): ImportItemResult[] {
  return unknowns.map((unknown) => ({
    success: false as const,
    error: `Cannot interpret '${unknown}' as identifier (not a valid PMID or DOI)`,
    source: unknown,
    reason: "validation_error" as const,
  }));
}

/**
 * Clear the id from a fetched item to force regeneration using author-year format
 * Identifiers (PMID, DOI, ISBN) from APIs may have non-standard IDs that should not be used
 */
function clearItemId(item: CslItem): CslItem {
  const { id: _ignored, ...rest } = item;
  return { ...rest, id: "" };
}

/**
 * Fetch PMIDs with cache support
 */
async function fetchPmidsWithCache(
  pmids: string[],
  pubmedConfig: PubmedConfig
): Promise<ImportItemResult[]> {
  const results: ImportItemResult[] = [];
  const pmidsToFetch: string[] = [];

  // Check cache first
  for (const pmid of pmids) {
    const cached = getPmidFromCache(pmid);
    if (cached) {
      results.push({ success: true, item: clearItemId(cached), source: pmid });
    } else {
      pmidsToFetch.push(pmid);
    }
  }

  // Fetch uncached PMIDs
  if (pmidsToFetch.length > 0) {
    const fetchResults = await fetchPmids(pmidsToFetch, pubmedConfig);
    for (const fetchResult of fetchResults) {
      if (fetchResult.success) {
        cachePmidResult(fetchResult.pmid, fetchResult.item);
        results.push({
          success: true,
          item: clearItemId(fetchResult.item),
          source: fetchResult.pmid,
        });
      } else {
        results.push({
          success: false,
          error: fetchResult.error,
          source: fetchResult.pmid,
          reason: fetchResult.reason,
        });
      }
    }
  }

  return results;
}

/**
 * Fetch DOIs with cache support
 */
async function fetchDoisWithCache(
  dois: string[],
  contact: ContactOptions
): Promise<ImportItemResult[]> {
  const results: ImportItemResult[] = [];

  for (const doi of dois) {
    const cached = getDoiFromCache(doi);
    if (cached) {
      results.push({ success: true, item: clearItemId(cached), source: doi });
      continue;
    }

    const fetchResult = await fetchDoi(doi, contact);
    if (fetchResult.success) {
      cacheDoiResult(doi, fetchResult.item);
      results.push({ success: true, item: clearItemId(fetchResult.item), source: doi });
    } else {
      results.push({
        success: false,
        error: fetchResult.error,
        source: doi,
        reason: fetchResult.reason,
      });
    }
  }

  return results;
}

/**
 * Fetch ISBNs with caching
 */
async function fetchIsbnsWithCache(
  isbns: string[],
  contact: ContactOptions
): Promise<ImportItemResult[]> {
  const results: ImportItemResult[] = [];

  for (const isbn of isbns) {
    const cached = getIsbnFromCache(isbn);
    if (cached) {
      results.push({ success: true, item: clearItemId(cached), source: isbn });
      continue;
    }

    const fetchResult = await fetchIsbn(isbn, contact);
    if (fetchResult.success) {
      cacheIsbnResult(isbn, fetchResult.item);
      results.push({ success: true, item: clearItemId(fetchResult.item), source: isbn });
    } else {
      results.push({
        success: false,
        error: fetchResult.error,
        source: isbn,
        reason: fetchResult.reason,
      });
    }
  }

  return results;
}

/**
 * Fetch arXiv IDs with cache support
 */
async function fetchArxivsWithCache(arxivIds: string[]): Promise<ImportItemResult[]> {
  const results: ImportItemResult[] = [];

  for (const arxivId of arxivIds) {
    const cached = getArxivFromCache(arxivId);
    if (cached) {
      results.push({ success: true, item: clearItemId(cached), source: arxivId });
      continue;
    }

    const fetchResult = await fetchArxiv(arxivId);
    if (fetchResult.success) {
      cacheArxivResult(arxivId, fetchResult.item);
      results.push({ success: true, item: clearItemId(fetchResult.item), source: arxivId });
    } else {
      results.push({
        success: false,
        error: fetchResult.error,
        source: arxivId,
        reason: fetchResult.reason,
      });
    }
  }

  return results;
}

/**
 * Parse JSON content and return import result
 */
function parseJsonContent(content: string): ImportResult {
  if (!content.trim()) {
    return noEntriesFound("CSL-JSON", "json");
  }

  try {
    const parsed = JSON.parse(content);
    const items: unknown[] = Array.isArray(parsed) ? parsed : [parsed];

    // `[]` is a well-formed document with no references, such as an export of an empty library
    if (items.length === 0) {
      return { results: [] };
    }

    const results: ImportItemResult[] = [];
    for (const item of items) {
      const parseResult = CslItemSchema.safeParse(item);
      if (parseResult.success) {
        results.push({ success: true, item: parseResult.data, source: "json" });
      } else {
        results.push({
          success: false,
          error: toCslItemError(item, parseResult.error, { heading: "Invalid CSL-JSON" }).message,
          source: "json",
          reason: "validation_error",
        });
      }
    }
    return { results };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      results: [
        {
          success: false,
          error: `Failed to parse JSON: ${message}`,
          source: "json",
          reason: "parse_error",
        },
      ],
    };
  }
}

/**
 * Fields that every converted entry gets, whether or not anything was read from it
 */
const FIELDS_OF_EVERY_ENTRY = new Set(["id", "type", "citation-key", "custom"]);

/**
 * Whether a converted entry has a field read from the input
 */
function hasReadableFields(item: CslItem): boolean {
  return Object.keys(item).some((key) => !FIELDS_OF_EVERY_ENTRY.has(key));
}

/**
 * Failure for content from which no entry could be read
 */
function noEntriesFound(label: string, source: string): ImportResult {
  return {
    results: [
      { success: false, error: `No ${label} entries found`, source, reason: "parse_error" },
    ],
  };
}

/**
 * Turn the result of a BibTeX, RIS or NBIB parser into an import result
 *
 * Content without entries, and each entry without a field that could be read, is a failure:
 * otherwise a file the parser cannot read (#152) would be reported as imported. A RIS or NBIB record
 * that could not be read is a failure of its own, and the others are imported (#190).
 */
function toImportResult(parseResult: ParseResult, label: string, source: string): ImportResult {
  const { records } = parseResult;
  if (!records && !parseResult.success) {
    return {
      results: [
        {
          success: false,
          error: parseResult.error ?? `Failed to parse ${label}`,
          source,
          reason: "parse_error",
        },
      ],
    };
  }

  const parsed: ParsedRecord[] =
    records ?? parseResult.items.map((item) => ({ item, warnings: [] }));
  if (parsed.length === 0) {
    return noEntriesFound(label, source);
  }

  return {
    results: parsed.map((record, index): ImportItemResult => {
      const entry = `${label} entry ${index + 1}`;
      const failure = (error: string): ImportItemResult => ({
        success: false,
        error,
        source,
        reason: "parse_error",
      });
      if ("error" in record) {
        return failure(`${entry}: ${record.error}`);
      }
      if (!hasReadableFields(record.item)) {
        return failure(`${entry} has no fields that could be read`);
      }
      const warnings = record.warnings.map((warning) => `${entry} ${warning}`);
      return {
        success: true,
        item: record.item,
        source,
        ...(warnings.length > 0 && { warnings }),
      };
    }),
  };
}

/**
 * Import references from content string
 *
 * @param content - The content to parse
 * @param format - The format of the content (or "auto" for detection)
 * @param options - Import options
 * @returns Import result with parsed items
 */
export async function importFromContent(
  content: string,
  format: InputFormat | "auto",
  _options: ImportOptions
): Promise<ImportResult> {
  // Determine the actual format
  let actualFormat: InputFormat;
  if (format === "auto") {
    actualFormat = detectByContent(content);
    if (actualFormat === "unknown") {
      return {
        results: [
          {
            success: false,
            error: "Cannot detect input format. Use --format to specify explicitly.",
            source: "content",
            reason: "validation_error",
          },
        ],
      };
    }
  } else {
    actualFormat = format;
  }

  // Parse based on format
  switch (actualFormat) {
    case "json":
      return parseJsonContent(content);
    case "bibtex":
      return toImportResult(parseBibtex(content), "BibTeX", "bibtex");
    case "ris":
      return toImportResult(parseRis(content), "RIS", "ris");
    case "nbib":
      return toImportResult(parseNbib(content), "NBIB", "nbib");
    default:
      return {
        results: [
          {
            success: false,
            error: `Unsupported format for content parsing: ${actualFormat}`,
            source: "content",
            reason: "validation_error",
          },
        ],
      };
  }
}

/**
 * Import references from identifier strings (PMID or DOI)
 *
 * @param identifiers - Array of identifier strings
 * @param options - Import options (requires pubmedConfig for PMID fetching)
 * @returns Import result with fetched items
 */
export async function importFromIdentifiers(
  identifiers: string[],
  options: ImportOptions
): Promise<ImportResult> {
  if (identifiers.length === 0) {
    return { results: [] };
  }

  // Classify identifiers
  const { pmids, dois, isbns, arxivs, unknowns } = classifyIdentifiers(identifiers);

  // Collect results
  const results: ImportItemResult[] = [];

  // Add errors for unknown identifiers
  results.push(...buildUnknownResults(unknowns));

  // Fetch PMIDs with cache
  const pmidResults = await fetchPmidsWithCache(pmids, options.pubmedConfig ?? {});
  results.push(...pmidResults);

  // The services that ask for a contact get the user's, when one is set
  const contact: ContactOptions =
    options.contactEmail !== undefined ? { email: options.contactEmail } : {};

  // Fetch DOIs with cache
  const doiResults = await fetchDoisWithCache(dois, contact);
  results.push(...doiResults);

  // Fetch ISBNs with cache
  const isbnResults = await fetchIsbnsWithCache(isbns, contact);
  results.push(...isbnResults);

  // Fetch arXiv IDs with cache
  const arxivResults = await fetchArxivsWithCache(arxivs);
  results.push(...arxivResults);

  return { results };
}

/**
 * Options for importFromInputs
 */
export interface ImportInputsOptions extends ImportOptions {
  /** Explicit format specification (default: auto) */
  format?: InputFormat | "auto";
  /** Content from stdin (if provided, processed before file/identifier inputs) */
  stdinContent?: string;
  /** URL import configuration (required for URL inputs) */
  urlConfig?: UrlConfig | undefined;
  /** Archive format override for URL imports */
  archiveFormat?: UrlArchiveFormat | undefined;
  /** Skip archive creation for URL imports */
  noArchive?: boolean | undefined;
}

/**
 * Unified entry point for importing references from file paths or identifiers
 *
 * Classifies inputs as files or identifiers:
 * - If path exists as file → read and parse
 * - If path does not exist → interpret as identifier (PMID/DOI)
 *
 * @param inputs - Array of file paths or identifier strings
 * @param options - Import options including format specification
 * @returns Import result with all parsed/fetched items
 */

/**
 * Check if input looks like a file path (has file-like extension)
 */
function looksLikeFilePath(input: string): boolean {
  const fileExtensions = [".json", ".bib", ".ris", ".txt", ".xml", ".yaml", ".yml"];
  const lowerInput = input.toLowerCase();
  return fileExtensions.some((ext) => lowerInput.endsWith(ext));
}

/**
 * Process a single file input
 */
async function processFile(
  filePath: string,
  options: ImportInputsOptions
): Promise<ImportItemResult[]> {
  try {
    const content = readFileSync(filePath, "utf-8");

    // Determine format
    let format: InputFormat | "auto";
    if (options.format && options.format !== "auto") {
      format = options.format;
    } else {
      // Try extension first
      const extFormat = detectByExtension(filePath);
      format = extFormat !== "unknown" ? extFormat : "auto";
    }

    const result = await importFromContent(content, format, options);

    // Update source to be the file path
    return result.results.map((r) => ({
      ...r,
      source: filePath,
    }));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return [
      {
        success: false,
        error: `Failed to read file: ${message}`,
        source: filePath,
        reason: "fetch_error",
      },
    ];
  }
}

/**
 * Process a single URL input
 */
async function processUrlInput(
  url: string,
  options: ImportInputsOptions
): Promise<ImportItemResult> {
  if (!options.urlConfig) {
    return {
      success: false,
      error: "URL import requires browser configuration. Set [url] section in config.",
      source: url,
      reason: "validation_error",
    };
  }

  try {
    const result = await fetchUrl(url, {
      urlConfig: options.urlConfig,
      archiveFormat: options.archiveFormat,
      noArchive: options.noArchive,
    });

    return {
      success: true,
      item: result.item,
      source: url,
      urlData: {
        fulltext: result.fulltext,
        archive: result.archive,
        warnings: result.warnings,
      },
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      success: false,
      error: message,
      source: url,
      reason: "fetch_error",
    };
  }
}

/**
 * Process multiple URL inputs, reusing a single browser instance.
 */
async function processUrlInputs(
  urls: string[],
  options: ImportInputsOptions
): Promise<ImportItemResult[]> {
  if (!options.urlConfig) {
    return urls.map((url) => ({
      success: false as const,
      error: "URL import requires browser configuration. Set [url] section in config.",
      source: url,
      reason: "validation_error" as const,
    }));
  }

  // Single URL: use the simple path (no batch overhead)
  if (urls.length === 1) {
    const url = urls[0];
    if (url) return [await processUrlInput(url, options)];
    return [];
  }

  // Multiple URLs: share a browser instance
  const fetchResults = await fetchUrls(urls, {
    urlConfig: options.urlConfig,
    archiveFormat: options.archiveFormat,
    noArchive: options.noArchive,
  });

  return urls.map((url) => {
    const result = fetchResults.get(url);
    if (!result) {
      return {
        success: false as const,
        error: "URL was not processed",
        source: url,
        reason: "fetch_error" as const,
      };
    }
    if (result instanceof Error) {
      return {
        success: false as const,
        error: result.message,
        source: url,
        reason: "fetch_error" as const,
      };
    }
    return {
      success: true as const,
      item: result.item,
      source: url,
      urlData: {
        fulltext: result.fulltext,
        archive: result.archive,
        warnings: result.warnings,
      },
    };
  });
}

/**
 * Process identifier inputs (PMID/DOI/ISBN/arXiv/URL)
 */
async function processIdentifiers(
  inputs: string[],
  options: ImportInputsOptions
): Promise<ImportItemResult[]> {
  const results: ImportItemResult[] = [];
  const validIdentifiers: string[] = [];
  const urlInputs: string[] = [];

  // Separate valid identifiers, URLs, and invalid inputs
  for (const input of inputs) {
    // Check for PubMed URL → treat as PMID
    const pubmedId = extractPubmedId(input);
    if (pubmedId !== null) {
      // PubMed URLs are treated as PMIDs via the standard pipeline
      validIdentifiers.push(pubmedId);
      continue;
    }

    // Check if it's a URL
    if (isUrl(input)) {
      urlInputs.push(input);
      continue;
    }

    // Check if it's a valid identifier
    const isValidPmid = isPmid(input);
    const isValidDoi = isDoi(input);
    const isValidIsbn = isIsbn(input);
    const isValidArxiv = isArxiv(input);

    if (isValidPmid || isValidDoi || isValidIsbn || isValidArxiv) {
      validIdentifiers.push(input);
    } else {
      // Not a valid identifier
      const hint = looksLikeFilePath(input)
        ? " Hint: If this is a file path, check that the file exists."
        : "";
      results.push({
        success: false,
        error: `Cannot interpret '${input}' as identifier (not a valid PMID, DOI, ISBN, or arXiv ID).${hint}`,
        source: input,
        reason: "validation_error",
      });
    }
  }

  // Fetch valid identifiers
  if (validIdentifiers.length > 0) {
    const fetchResult = await importFromIdentifiers(validIdentifiers, options);
    results.push(...fetchResult.results);
  }

  // Process URL inputs (reuse single browser for multiple URLs)
  if (urlInputs.length > 0) {
    const urlResults = await processUrlInputs(urlInputs, options);
    results.push(...urlResults);
  }

  return results;
}

export async function importFromInputs(
  inputs: string[],
  options: ImportInputsOptions
): Promise<ImportResult> {
  const allResults: ImportItemResult[] = [];

  // Process stdinContent if provided
  if (options.stdinContent?.trim()) {
    const stdinResults = await processStdinContent(options.stdinContent, options);
    allResults.push(...stdinResults);
  }

  // Process file/identifier inputs
  if (inputs.length > 0) {
    const identifiersToFetch: string[] = [];

    // Process each input
    for (const input of inputs) {
      if (existsSync(input)) {
        // Input is an existing file
        const fileResults = await processFile(input, options);
        allResults.push(...fileResults);
      } else {
        // Input does not exist as file - treat as potential identifier
        identifiersToFetch.push(input);
      }
    }

    // Process identifiers
    if (identifiersToFetch.length > 0) {
      const identifierResults = await processIdentifiers(identifiersToFetch, options);
      allResults.push(...identifierResults);
    }
  }

  return { results: allResults };
}

/**
 * Process stdin content based on format detection
 * - For file formats (json/bibtex/ris): parse directly
 * - For identifier formats (pmid/doi) or auto with identifiers: split and process
 */
async function processStdinContent(
  content: string,
  options: ImportInputsOptions
): Promise<ImportItemResult[]> {
  const format = options.format || "auto";

  // If explicit file format specified, parse as content
  if (format === "json" || format === "bibtex" || format === "ris" || format === "nbib") {
    const result = await importFromContent(content, format, options);
    return result.results.map((r) => ({
      ...r,
      source: r.source === "content" ? "stdin" : r.source,
    }));
  }

  // If explicit identifier format, split and process
  if (format === "pmid" || format === "doi" || format === "isbn" || format === "arxiv") {
    const identifiers = content.split(/\s+/).filter((s) => s.length > 0);
    return processIdentifiers(identifiers, options);
  }

  // Auto-detect format from content
  const detectedFormat = detectByContent(content);

  if (
    detectedFormat === "json" ||
    detectedFormat === "bibtex" ||
    detectedFormat === "ris" ||
    detectedFormat === "nbib"
  ) {
    // File format detected - parse as content
    const result = await importFromContent(content, detectedFormat, options);
    return result.results.map((r) => ({
      ...r,
      source: r.source === "content" ? "stdin" : r.source,
    }));
  }

  // Not a file format - treat as whitespace-separated identifiers
  const identifiers = content.split(/\s+/).filter((s) => s.length > 0);
  if (identifiers.length === 0) {
    return [];
  }

  return processIdentifiers(identifiers, options);
}
