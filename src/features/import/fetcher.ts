/**
 * Fetcher module for PMID and DOI metadata retrieval
 *
 * - PMID: Uses PMC Citation Exporter API (returns CSL-JSON directly)
 * - DOI: Uses citation-js plugin-doi (Cite.async)
 */

import { util, Cite, logger } from "@citation-js/core";
import "@citation-js/plugin-doi";
import "@citation-js/plugin-isbn";
import { type CslItem, FetchedCslItemSchema } from "../../core/csl-json/types.js";
import { toCslItemError } from "../../core/csl-json/validator.js";
import {
  type ContactOptions,
  type ContactService,
  buildUserAgent,
  contactAddress,
  serviceOfUrl,
  withContactHint,
} from "./contact.js";
import { ARXIV_ID_PATTERN } from "./detector.js";
import { getRateLimiter } from "./rate-limiter.js";

export { buildUserAgent, type ContactOptions } from "./contact.js";

/**
 * The service of the last request citation-js sent, when its limit depends on a contact address.
 *
 * citation-js does not say in its errors which URL failed, and the ISBN plugin asks Google Books, then
 * Open Library. Its logger keeps every request as `[scope, [method, url, options]]`.
 */
function lastCitationJsService(): ContactService | undefined {
  const log = (logger as { _log?: unknown } | undefined)?._log;
  if (!Array.isArray(log)) return undefined;
  for (let index = log.length - 1; index >= 0; index--) {
    const entry = log[index];
    if (
      Array.isArray(entry) &&
      /^(GET|POST)$/.test(String(entry[0])) &&
      typeof entry[1] === "string"
    ) {
      return serviceOfUrl(entry[1]);
    }
  }
  return undefined;
}

/** PMC Citation Exporter API base URL */
const PMC_API_BASE = "https://pmc.ncbi.nlm.nih.gov/api/ctxp/v1/pubmed/";

/** Default timeout for API requests (10 seconds) */
const DEFAULT_TIMEOUT_MS = 10000;

/** DOI pattern for validation */
const DOI_PATTERN = /^10\.\d{4,}(?:\.\d+)*\/\S+$/;

/**
 * PubMed configuration for API requests
 */
export interface PubmedConfig {
  email?: string;
  apiKey?: string;
}

/**
 * Categorized failure reasons for JSON output
 */
export type FailureReason =
  | "not_found"
  | "fetch_error"
  | "parse_error"
  | "validation_error"
  | "unknown";

/**
 * Result of fetching a single identifier
 */
export type FetchResult =
  | { success: true; item: CslItem }
  | { success: false; error: string; reason: FailureReason };

/**
 * Result of fetching a PMID (includes pmid for tracking)
 */
export type PmidFetchResult =
  | { pmid: string; success: true; item: CslItem }
  | { pmid: string; success: false; error: string; reason: FailureReason };

/**
 * Results of fetching multiple PMIDs
 */
export type FetchResults = PmidFetchResult[];

/**
 * Build PMC API URL with query parameters
 */
function buildPmcUrl(pmids: string[], config: PubmedConfig): string {
  const url = new URL(PMC_API_BASE);
  url.searchParams.set("format", "csl");

  // Add each PMID as separate id parameter
  for (const pmid of pmids) {
    url.searchParams.append("id", pmid);
  }

  const email = contactAddress({ email: config.email });
  if (email) {
    url.searchParams.set("email", email);
  }
  if (config.apiKey) {
    url.searchParams.set("api_key", config.apiKey);
  }

  return url.toString();
}

/**
 * Extract PMID from CSL-JSON item id field
 * PMC API returns id like "pmid:12345678"
 */
function extractPmidFromId(id: string | undefined): string | undefined {
  if (!id) return undefined;
  const match = id.match(/^pmid:(\d+)$/);
  return match?.[1];
}

/**
 * Fetch metadata for multiple PMIDs from PMC Citation Exporter API
 *
 * Uses batch API endpoint: /api/ctxp/v1/pubmed/?format=csl&id=1&id=2
 */

/**
 * Parse raw API items and build maps of found items and validation errors
 */
function parseRawItems(rawItems: unknown[]): {
  foundItems: Map<string, CslItem>;
  validationErrors: Map<string, string>;
} {
  const foundItems = new Map<string, CslItem>();
  const validationErrors = new Map<string, string>();

  for (const rawItem of rawItems) {
    const parseResult = FetchedCslItemSchema.safeParse(rawItem);
    if (parseResult.success) {
      const pmid = extractPmidFromId(parseResult.data.id);
      if (pmid) {
        foundItems.set(pmid, parseResult.data);
      }
    } else {
      // Try to extract pmid even from invalid data for error reporting
      const maybeId = (rawItem as { id?: string })?.id;
      const pmid = extractPmidFromId(maybeId);
      if (pmid) {
        const heading = `Invalid CSL-JSON data for PMID ${pmid}`;
        validationErrors.set(pmid, toCslItemError(rawItem, parseResult.error, { heading }).message);
      }
    }
  }

  return { foundItems, validationErrors };
}

/**
 * Build fetch result for a single PMID
 */
function buildPmidResult(
  pmid: string,
  foundItems: Map<string, CslItem>,
  validationErrors: Map<string, string>
): PmidFetchResult {
  const item = foundItems.get(pmid);
  if (item) {
    return { pmid, success: true as const, item };
  }
  const validationError = validationErrors.get(pmid);
  if (validationError) {
    return {
      pmid,
      success: false as const,
      error: validationError,
      reason: "validation_error",
    };
  }
  return {
    pmid,
    success: false as const,
    error: `PMID ${pmid} not found`,
    reason: "not_found",
  };
}

export async function fetchPmids(pmids: string[], config: PubmedConfig): Promise<FetchResults> {
  // Return empty array for empty input
  if (pmids.length === 0) {
    return [];
  }

  // Apply rate limiting
  const rateLimiterConfig = config.apiKey ? { pubmedApiKey: config.apiKey } : {};
  const rateLimiter = getRateLimiter("pubmed", rateLimiterConfig);
  await rateLimiter.acquire();

  const url = buildPmcUrl(pmids, config);

  try {
    const response = await fetch(url, {
      method: "GET",
      signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
    });

    if (!response.ok) {
      // Return error for all PMIDs
      const errorMsg = `HTTP ${response.status}: ${response.statusText}`;
      return pmids.map((pmid) => ({
        pmid,
        success: false as const,
        error: errorMsg,
        reason: "fetch_error",
      }));
    }

    const data = await response.json();

    // Normalize response to array
    const rawItems: unknown[] = Array.isArray(data) ? data : [data];

    // Parse raw items and build results
    const { foundItems, validationErrors } = parseRawItems(rawItems);

    // Build results for each requested PMID
    return pmids.map((pmid) => buildPmidResult(pmid, foundItems, validationErrors));
  } catch (error) {
    const errorMsg = error instanceof Error ? error.message : String(error);
    return pmids.map((pmid) => ({
      pmid,
      success: false as const,
      error: errorMsg,
      reason: "fetch_error",
    }));
  }
}

/** Crossref REST API base URL */
const CROSSREF_API_BASE = "https://api.crossref.org/works/";

/** doi.org's lookup of the registration agency (RA) that holds a DOI */
const DOI_RA_BASE = "https://doi.org/doiRA/";

/** JaLC (Japan Link Center) REST API, one DOI's record */
const JALC_API_BASE = "https://api.japanlinkcenter.org/dois/";

/** A DOI as a URL path: its `/` kept, anything else that is not safe in a path escaped */
function doiPath(doi: string): string {
  return doi.split("/").map(encodeURIComponent).join("/");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

/** Fields that services send as lists, where CSL-JSON holds one string: the first is kept */
const LIST_FIELDS = ["title", "container-title", "container-title-short", "ISSN", "ISBN"];

/** Types whose `number` is the issue number */
const PERIODICAL_ARTICLE_TYPES = new Set([
  "article-journal",
  "article-magazine",
  "article-newspaper",
]);

/** Fields that only an article in a periodical has */
const CONTAINER_FIELDS = ["container-title", "volume", "issue", "number", "page"];

/**
 * The type of a record that has none (JaLC's records at doi.org, #118): an article when it names where
 * it appeared, a book when it has an ISBN, else a generic document.
 */
function inferDoiType(record: Record<string, unknown>): string {
  if (CONTAINER_FIELDS.some((key) => record[key] !== undefined && record[key] !== "")) {
    return "article-journal";
  }
  if (record.ISBN !== undefined) return "book";
  return "document";
}

/**
 * Bring a DOI record from any source (doi.org, Crossref REST API, JaLC REST API) to what the schema
 * accepts, before it is validated. See spec/features/add.md "DOI Records".
 */
function normalizeDoiRecord(record: Record<string, unknown>, doi: string): Record<string, unknown> {
  const result = { ...record };

  for (const key of LIST_FIELDS) {
    const value = result[key];
    if (!Array.isArray(value)) continue;
    if (value[0] === undefined) delete result[key];
    else result[key] = value[0];
  }

  if (!nonEmptyString(result.id)) {
    result.id = nonEmptyString(result.DOI) ?? doi;
  }

  if (!nonEmptyString(result.type)) {
    result.type = inferDoiType(result);
  }

  // JaLC (and older Crossref records) name the issue `number`
  const number = result.number;
  if (
    PERIODICAL_ARTICLE_TYPES.has(result.type as string) &&
    result.issue === undefined &&
    (typeof number === "string" || typeof number === "number")
  ) {
    const { number: _number, ...withoutNumber } = result;
    return { ...withoutNumber, issue: String(number) };
  }

  return result;
}

/** Validate a normalized record; the error lists each problem with its field */
function validateFetchedItem(raw: unknown, heading: string, id?: string): FetchResult {
  const parseResult = FetchedCslItemSchema.safeParse(raw);
  if (!parseResult.success) {
    return {
      success: false,
      error: toCslItemError(raw, parseResult.error, { heading, ...(id !== undefined && { id }) })
        .message,
      reason: "validation_error",
    };
  }
  return { success: true, item: parseResult.data };
}

function validateDoiRecord(record: Record<string, unknown>, doi: string): FetchResult {
  return validateFetchedItem(
    normalizeDoiRecord(record, doi),
    `Invalid CSL-JSON data for DOI ${doi}`,
    doi
  );
}

/**
 * Crossref's work types, named as CSL names them (citation-js does the same for doi.org's records).
 */
const CROSSREF_TYPES: Record<string, string> = {
  "journal-article": "article-journal",
  "book-chapter": "chapter",
  "book-part": "chapter",
  "book-section": "chapter",
  monograph: "book",
  "edited-book": "book",
  "reference-book": "book",
  "reference-entry": "entry",
  "posted-content": "manuscript",
  "proceedings-article": "paper-conference",
  dissertation: "thesis",
};

/**
 * Turn a Crossref REST API record into CSL-JSON: Crossref's type names become CSL's; the rest is the
 * normalization of every DOI record.
 */
function crossrefToCsl(message: Record<string, unknown>): Record<string, unknown> {
  const type = message.type;
  if (typeof type !== "string") return message;
  const mapped =
    type === "posted-content" && message.subtype === "preprint" ? "article" : CROSSREF_TYPES[type];
  return mapped ? { ...message, type: mapped } : message;
}

/** The Crossref limiter, which DOI lookups at doi.org and the Crossref REST API wait for */
function crossrefLimiter(contact: ContactOptions) {
  return getRateLimiter("crossref", contactAddress(contact) ? { crossrefContact: true } : {});
}

/**
 * Fetch DOI metadata via Crossref REST API (fallback)
 *
 * Used when doi.org content negotiation fails for a Crossref DOI (e.g. doi.org returns 500).
 * The REST API returns Crossref JSON which is close to CSL-JSON.
 */
async function fetchDoiViaCrossrefApi(doi: string, contact: ContactOptions): Promise<FetchResult> {
  try {
    await crossrefLimiter(contact).acquire();
    const url = `${CROSSREF_API_BASE}${encodeURIComponent(doi)}`;
    const response = await fetch(url, {
      headers: {
        "User-Agent": buildUserAgent(contact.email),
      },
      signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
    });

    if (!response.ok) {
      return {
        success: false,
        error: withContactHint(
          `Crossref API responded with status ${response.status} for DOI ${doi}`,
          "crossref",
          response.status,
          contact
        ),
        reason: response.status === 404 ? "not_found" : "fetch_error",
      };
    }

    const data = (await response.json()) as { message?: Record<string, unknown> };
    if (!data.message) {
      return {
        success: false,
        error: `No data returned from Crossref API for DOI ${doi}`,
        reason: "not_found",
      };
    }

    return validateDoiRecord(crossrefToCsl(data.message), doi);
  } catch (error) {
    const errorMsg = error instanceof Error ? error.message : String(error);
    return {
      success: false,
      error: errorMsg,
      reason: "fetch_error",
    };
  }
}

/** One element of a JaLC list, in the record's language when there is one */
function pickByLanguage(
  list: unknown,
  language: string | undefined
): Record<string, unknown> | undefined {
  const entries = Array.isArray(list) ? list.filter(isRecord) : [];
  return entries.find((entry) => entry.lang === language) ?? entries[0];
}

/** JaLC's content types, named as CSL names them */
const JALC_TYPES: Record<string, string> = {
  JA: "article-journal",
  BK: "book",
  RD: "dataset",
};

function jalcAuthors(creators: unknown, language: string | undefined): CslItem["author"] {
  if (!Array.isArray(creators)) return undefined;
  const authors = creators.filter(isRecord).flatMap((creator) => {
    const name = pickByLanguage(creator.names, language);
    const family = nonEmptyString(name?.last_name);
    if (!family) return [];
    const given = nonEmptyString(name?.first_name);
    return [given ? { family, given } : { family }];
  });
  return authors.length > 0 ? authors : undefined;
}

function jalcIssued(date: unknown): CslItem["issued"] {
  if (!isRecord(date)) return undefined;
  const parts = [date.publication_year, date.publication_month, date.publication_day]
    .map((part) => Number.parseInt(String(part ?? ""), 10))
    .filter((_part, index, all) => all.slice(0, index + 1).every((p) => Number.isFinite(p)));
  return parts.length > 0 ? { "date-parts": [parts] } : undefined;
}

/**
 * Turn a JaLC REST API record into CSL-JSON. Titles, names, journal and publisher are taken in the
 * record's language (`content_language`), else the first given.
 */
function jalcToCsl(data: Record<string, unknown>, doi: string): Record<string, unknown> {
  const language = nonEmptyString(data.content_language);
  const titleEntry = pickByLanguage(data.title_list, language);
  const title = nonEmptyString(titleEntry?.title);
  const subtitle = nonEmptyString(titleEntry?.subtitle);
  const journals = Array.isArray(data.journal_title_name_list)
    ? data.journal_title_name_list.filter((entry) => isRecord(entry) && entry.type === "full")
    : [];
  const issn = Array.isArray(data.journal_id_list)
    ? data.journal_id_list.find((entry) => isRecord(entry) && entry.type === "ISSN")
    : undefined;
  const firstPage = nonEmptyString(data.first_page);
  const lastPage = nonEmptyString(data.last_page);
  const recordDoi = nonEmptyString(data.doi) ?? doi;

  const record: Record<string, unknown> = {
    id: recordDoi,
    type: JALC_TYPES[String(data.content_type)],
    title: title && subtitle ? `${title} : ${subtitle}` : title,
    author: jalcAuthors(data.creator_list, language),
    "container-title": nonEmptyString(pickByLanguage(journals, language)?.journal_title_name),
    publisher: nonEmptyString(pickByLanguage(data.publisher_list, language)?.publisher_name),
    issued: jalcIssued(data.publication_date),
    volume: nonEmptyString(data.volume),
    issue: nonEmptyString(data.issue),
    page: firstPage && lastPage && lastPage !== firstPage ? `${firstPage}-${lastPage}` : firstPage,
    ISSN: isRecord(issn) ? nonEmptyString(issn.journal_id) : undefined,
    DOI: recordDoi,
    URL: `https://doi.org/${recordDoi}`,
    language,
  };
  for (const key of Object.keys(record)) {
    if (record[key] === undefined) delete record[key];
  }
  return record;
}

/**
 * Fetch DOI metadata via the JaLC REST API (fallback for DOIs registered with JaLC, which Crossref
 * does not hold). JaLC asks for no contact address: none is sent.
 */
async function fetchDoiViaJalcApi(doi: string): Promise<FetchResult> {
  try {
    await getRateLimiter("jalc", {}).acquire();
    const response = await fetch(`${JALC_API_BASE}${doiPath(doi)}`, {
      headers: { "User-Agent": buildUserAgent() },
      signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
    });

    if (!response.ok) {
      return {
        success: false,
        error: `JaLC API responded with status ${response.status} for DOI ${doi}`,
        reason: response.status === 404 ? "not_found" : "fetch_error",
      };
    }

    const body = (await response.json()) as { data?: unknown } | null;
    if (!isRecord(body?.data)) {
      return {
        success: false,
        error: `No data returned from JaLC API for DOI ${doi}`,
        reason: "not_found",
      };
    }

    return validateDoiRecord(jalcToCsl(body.data, doi), doi);
  } catch (error) {
    const errorMsg = error instanceof Error ? error.message : String(error);
    return { success: false, error: errorMsg, reason: "fetch_error" };
  }
}

/** What doi.org says of a DOI's registration agency: its name, why it has none, or nothing */
type DoiRaAnswer = { ra: string } | { status: string } | Record<string, never>;

/**
 * Ask doi.org which registration agency holds a DOI. It asks for no contact address: none is sent.
 * Any failure is no answer.
 */
async function fetchDoiRa(doi: string): Promise<DoiRaAnswer> {
  try {
    await getRateLimiter("doiorg", {}).acquire();
    const response = await fetch(`${DOI_RA_BASE}${doiPath(doi)}`, {
      headers: { "User-Agent": buildUserAgent() },
      signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
    });
    if (!response.ok) return {};
    const data = (await response.json()) as unknown;
    const entry = Array.isArray(data) ? data[0] : undefined;
    if (!isRecord(entry)) return {};
    const ra = nonEmptyString(entry.RA);
    if (ra) return { ra };
    const status = nonEmptyString(entry.status);
    return status ? { status } : {};
  } catch {
    return {};
  }
}

/**
 * When doi.org's record could not be had or used: ask the DOI's registration agency's own API.
 * Crossref when doi.org does not tell the agency, as before.
 */
async function fetchDoiFromAgency(
  doi: string,
  contact: ContactOptions,
  contentNegotiationError: unknown
): Promise<FetchResult> {
  const answer = await fetchDoiRa(doi);

  if ("status" in answer) {
    return {
      success: false,
      error: `DOI ${doi} is not registered (doi.org: ${answer.status})`,
      reason: "not_found",
    };
  }

  const ra = "ra" in answer ? answer.ra : undefined;
  switch (ra?.toLowerCase()) {
    case undefined:
    case "crossref":
      return fetchDoiViaCrossrefApi(doi, contact);
    case "jalc":
      return fetchDoiViaJalcApi(doi);
    default: {
      const cause =
        contentNegotiationError === undefined
          ? "invalid record"
          : contentNegotiationError instanceof Error
            ? contentNegotiationError.message
            : String(contentNegotiationError);
      return {
        success: false,
        error: `doi.org could not return metadata for DOI ${doi} (registered with ${ra}): ${cause}`,
        reason: "fetch_error",
      };
    }
  }
}

/**
 * Fetch metadata for a DOI
 *
 * Asks doi.org by content negotiation (citation-js plugin-doi). When that fails, or its record is
 * invalid even once normalized, asks the API of the DOI's registration agency: Crossref REST API or
 * JaLC REST API. See spec/features/add.md "DOI Records".
 */
export async function fetchDoi(doi: string, contact: ContactOptions = {}): Promise<FetchResult> {
  // Validate DOI format
  if (!DOI_PATTERN.test(doi)) {
    return {
      success: false,
      error: `Invalid DOI format: ${doi}`,
      reason: "validation_error",
    };
  }

  let invalidRecord: FetchResult | undefined;
  let contentNegotiationError: unknown;
  try {
    // doi.org hands a Crossref DOI's request on to Crossref
    await crossrefLimiter(contact).acquire();
    // citation-js keeps one User-Agent for all its requests: set it for this one
    util.setUserAgent(buildUserAgent(contact.email));
    const cite = await Cite.async(doi);
    const rawItems = cite.get({ format: "real", type: "json" });

    if (!rawItems || !Array.isArray(rawItems) || rawItems.length === 0) {
      return {
        success: false,
        error: `No data returned for DOI ${doi}`,
        reason: "not_found",
      };
    }

    const result = isRecord(rawItems[0])
      ? validateDoiRecord(rawItems[0], doi)
      : validateFetchedItem(rawItems[0], `Invalid CSL-JSON data for DOI ${doi}`, doi);
    if (result.success) return result;
    invalidRecord = result;
  } catch (error) {
    contentNegotiationError = error;
  }

  const fallback = await fetchDoiFromAgency(doi, contact, contentNegotiationError);
  // doi.org did answer: its record's problems say more than the fallback's failure
  if (!fallback.success && invalidRecord) return invalidRecord;
  return fallback;
}

/** ISBN-10 pattern: 9 digits + (digit or X) */
const ISBN10_PATTERN = /^\d{9}[\dX]$/;

/** ISBN-13 pattern: 13 digits */
const ISBN13_PATTERN = /^\d{13}$/;

/**
 * Fetch metadata for an ISBN using Google Books API via citation-js
 *
 * @param isbn - Normalized ISBN (10 or 13 digits, no hyphens)
 * @returns FetchResult with CSL-JSON item or error
 */
export async function fetchIsbn(isbn: string, contact: ContactOptions = {}): Promise<FetchResult> {
  // Validate ISBN format
  if (!ISBN10_PATTERN.test(isbn) && !ISBN13_PATTERN.test(isbn)) {
    return {
      success: false,
      error: `Invalid ISBN format: ${isbn}`,
      reason: "validation_error",
    };
  }

  // Apply rate limiting (google books - daily limit so we use a generic limiter)
  const rateLimiter = getRateLimiter("isbn", {});
  await rateLimiter.acquire();

  try {
    // citation-js keeps one User-Agent for all its requests: set it for this one
    util.setUserAgent(buildUserAgent(contact.email));
    // Use citation-js Cite.async for ISBN resolution (Google Books, then Open Library)
    const cite = await Cite.async(isbn);
    const rawItems = cite.get({ format: "real", type: "json" });

    if (!rawItems || !Array.isArray(rawItems) || rawItems.length === 0) {
      return {
        success: false,
        error: `No data returned for ISBN ${isbn}`,
        reason: "not_found",
      };
    }

    return validateFetchedItem(rawItems[0], `Invalid CSL-JSON data for ISBN ${isbn}`);
  } catch (error) {
    const errorMsg = error instanceof Error ? error.message : String(error);
    const status = (error as { status?: unknown } | null)?.status;
    return {
      success: false,
      error: withContactHint(errorMsg, lastCitationJsService(), status, contact),
      reason: "fetch_error",
    };
  }
}

/** arXiv Atom API base URL */
const ARXIV_API_BASE = "https://export.arxiv.org/api/query";

/**
 * Extract text content from an XML element using regex.
 * Returns empty string if not found.
 */
function extractXmlText(xml: string, tagName: string): string {
  const regex = new RegExp(`<${tagName}[^>]*>([\\s\\S]*?)</${tagName}>`);
  const match = regex.exec(xml);
  return match?.[1]?.trim() ?? "";
}

/**
 * Extract all author names from arXiv Atom XML entry.
 */
function extractAuthors(entryXml: string): { literal: string }[] {
  const authors: { literal: string }[] = [];
  const matches = entryXml.matchAll(/<author>[\s\S]*?<name>([^<]+)<\/name>[\s\S]*?<\/author>/g);
  for (const match of matches) {
    const name = match[1]?.trim();
    if (name) {
      authors.push({ literal: name });
    }
  }
  return authors;
}

/**
 * Extract journal DOI from arxiv:doi element.
 */
function extractJournalDoi(entryXml: string): string | undefined {
  const match = /<arxiv:doi[^>]*>([^<]+)<\/arxiv:doi>/.exec(entryXml);
  return match?.[1]?.trim();
}

/**
 * Parse ISO date string to CSL date-parts.
 */
function parseIssuedDate(dateStr: string): { "date-parts": number[][] } | undefined {
  if (!dateStr) return undefined;
  const date = new Date(dateStr);
  if (Number.isNaN(date.getTime())) return undefined;
  return {
    "date-parts": [[date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate()]],
  };
}

/**
 * Fetch arXiv metadata by arXiv ID using the Atom API.
 *
 * @param arxivId - Normalized arXiv ID (e.g., "2301.13867" or "2301.13867v2")
 * @returns FetchResult with CSL-JSON item on success
 */
export async function fetchArxiv(arxivId: string): Promise<FetchResult> {
  // Validate arXiv ID format
  if (!ARXIV_ID_PATTERN.test(arxivId)) {
    return {
      success: false,
      error: `Invalid arXiv ID format: ${arxivId}`,
      reason: "validation_error",
    };
  }

  // Apply rate limiting
  const rateLimiter = getRateLimiter("arxiv", {});
  await rateLimiter.acquire();

  try {
    const url = `${ARXIV_API_BASE}?id_list=${encodeURIComponent(arxivId)}`;
    const response = await fetch(url, {
      signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
    });

    if (!response.ok) {
      return {
        success: false,
        error: `arXiv API returned status ${response.status}`,
        reason: "fetch_error",
      };
    }

    const xml = await response.text();

    // Check if entry exists
    const entryMatch = /<entry>([\s\S]*?)<\/entry>/.exec(xml);
    if (!entryMatch) {
      return {
        success: false,
        error: `No results found for arXiv ID ${arxivId}`,
        reason: "not_found",
      };
    }

    const entryXml = entryMatch[1] ?? "";

    // Extract metadata
    const title = extractXmlText(entryXml, "title");
    const summary = extractXmlText(entryXml, "summary");
    const published = extractXmlText(entryXml, "published");
    const authors = extractAuthors(entryXml);
    const journalDoi = extractJournalDoi(entryXml);

    // Build DOI: prefer journal DOI, fall back to arXiv DOI
    const baseId = arxivId.replace(/v\d+$/, "");
    const doi = journalDoi ?? `10.48550/arXiv.${baseId}`;

    // Build CSL-JSON item
    const item: CslItem = {
      id: "",
      type: "article",
      title,
      author: authors,
      abstract: summary || undefined,
      issued: parseIssuedDate(published),
      DOI: doi,
      URL: `https://arxiv.org/abs/${arxivId}`,
      custom: {
        arxiv_id: arxivId,
      },
    };

    return validateFetchedItem(item, `Invalid CSL-JSON data for arXiv ${arxivId}`);
  } catch (error) {
    const errorMsg = error instanceof Error ? error.message : String(error);
    return {
      success: false,
      error: errorMsg,
      reason: "fetch_error",
    };
  }
}
