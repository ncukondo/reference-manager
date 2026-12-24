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
import {
  JALC_SUBTITLE_SEPARATOR,
  type NormalizeOptions,
  jalcToCsl,
  normalizeDoiRecord,
} from "./doi-records.js";
import { readOrganizations } from "./organizations.js";
import { getRateLimiter } from "./rate-limiter.js";
import type { RequestRun } from "./request-run.js";
import {
  REQUEST_TIMEOUT_MS,
  errorMessage,
  isRecord,
  isTimeout,
  requestError,
  sendRequest,
} from "./request.js";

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
    const parseResult = FetchedCslItemSchema.safeParse(readOrganizations(rawItem));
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
        const heading = `The record of PMID ${pmid} from PubMed is not valid CSL-JSON`;
        const error = toCslItemError(rawItem, parseResult.error, { heading, fixes: false });
        validationErrors.set(pmid, error.message);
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

/**
 * @param run - The run of `ref check` that the request belongs to
 */
export async function fetchPmids(
  pmids: string[],
  config: PubmedConfig,
  run?: RequestRun
): Promise<FetchResults> {
  // Return empty array for empty input
  if (pmids.length === 0) {
    return [];
  }

  const url = buildPmcUrl(pmids, config);

  try {
    const limits = config.apiKey ? { pubmedApiKey: config.apiKey } : {};
    const response = await sendRequest("pubmed", url, { method: "GET" }, { limits, run });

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
    return pmids.map((pmid) => ({
      pmid,
      success: false as const,
      error: requestError("PubMed", `PMID ${pmid}`, error),
      reason: "fetch_error",
    }));
  }
}

/** Crossref REST API base URL */
const CROSSREF_API_BASE = "https://api.crossref.org/works/";

/** doi.org's lookup of the registration agency (RA) that holds a DOI */
const DOI_ORG_BASE = "https://doi.org/";
const DOI_RA_BASE = "https://doi.org/doiRA/";

/** JaLC (Japan Link Center) REST API, one DOI's record */
const JALC_API_BASE = "https://api.japanlinkcenter.org/dois/";

/** A DOI as a URL path: its `/` kept, anything else that is not safe in a path escaped */
function doiPath(doi: string): string {
  return doi.split("/").map(encodeURIComponent).join("/");
}

/**
 * Validate a fetched record. The error says that the record came from the service, and lists each
 * problem with its field, without fixes: the user cannot repair the record before it is added.
 */
function validateFetchedItem(
  raw: unknown,
  subject: string,
  service: string,
  id?: string
): FetchResult {
  const parseResult = FetchedCslItemSchema.safeParse(readOrganizations(raw));
  if (!parseResult.success) {
    const heading = `The record of ${subject} from ${service} is not valid CSL-JSON`;
    return {
      success: false,
      error: toCslItemError(raw, parseResult.error, {
        heading,
        fixes: false,
        ...(id !== undefined && { id }),
      }).message,
      reason: "validation_error",
    };
  }
  return { success: true, item: parseResult.data };
}

function validateDoiRecord(
  record: unknown,
  doi: string,
  service: string,
  options?: NormalizeOptions
): FetchResult {
  const normalized = isRecord(record) ? normalizeDoiRecord(record, doi, options) : record;
  return validateFetchedItem(normalized, `DOI ${doi}`, service, doi);
}

/** The Crossref limiter, which DOI lookups at doi.org and the Crossref REST API wait for */
function crossrefLimiter(contact: ContactOptions) {
  return getRateLimiter("crossref", contactAddress(contact) ? { crossrefContact: true } : {});
}

/**
 * Fetch DOI metadata via Crossref REST API (fallback)
 *
 * Used when doi.org content negotiation fails for a Crossref DOI (e.g. doi.org returns 500), or for a
 * DOI whose agency doi.org did not tell; `note` then says why, after a failure.
 */
async function fetchDoiViaCrossrefApi(
  doi: string,
  contact: ContactOptions,
  note?: string
): Promise<FetchResult> {
  const withNote = (message: string) => (note ? `${message}; ${note}` : message);
  try {
    await crossrefLimiter(contact).acquire();
    const url = `${CROSSREF_API_BASE}${encodeURIComponent(doi)}`;
    const response = await fetch(url, {
      headers: {
        "User-Agent": buildUserAgent(contact.email),
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (!response.ok) {
      return {
        success: false,
        error: withContactHint(
          withNote(`Crossref API responded with status ${response.status} for DOI ${doi}`),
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
        error: withNote(`No data returned from Crossref API for DOI ${doi}`),
        reason: "not_found",
      };
    }

    return validateDoiRecord(data.message, doi, "the Crossref REST API");
  } catch (error) {
    return {
      success: false,
      error: withNote(requestError("Crossref REST API", `DOI ${doi}`, error)),
      reason: "fetch_error",
    };
  }
}

/** The record of a DOI as a service gives it, not validated */
export type RawRecordResult =
  | { success: true; record: Record<string, unknown> }
  | {
      success: false;
      error: string;
      reason: FailureReason;
      /** Set if the service has no such record, and another try would not help */
      isLasting?: boolean;
    };

/** Not found, and not in the format that was asked for */
const NO_RECORD_STATUSES = new Set([404, 406]);

/** An answer that is not JSON, such as a page in place of a record */
const notJson = (service: string, doi: string) =>
  `${service} returned no readable record for DOI ${doi} (the answer is not JSON)`;

/**
 * Ask the JaLC REST API for the record of a DOI, which has its entries in all languages. JaLC asks for no
 * contact address: none is sent.
 * @param run - The run of `ref check` that the request belongs to
 */
export async function fetchJalcRecord(doi: string, run?: RequestRun): Promise<RawRecordResult> {
  try {
    const response = await sendRequest(
      "jalc",
      `${JALC_API_BASE}${doiPath(doi)}`,
      { headers: { "User-Agent": buildUserAgent() } },
      { run }
    );

    if (!response.ok) {
      return {
        success: false,
        error: `JaLC API responded with status ${response.status} for DOI ${doi}`,
        reason: response.status === 404 ? "not_found" : "fetch_error",
        isLasting: NO_RECORD_STATUSES.has(response.status),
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
    return { success: true, record: body.data };
  } catch (error) {
    const isLasting = error instanceof SyntaxError;
    return {
      success: false,
      error: isLasting
        ? notJson("JaLC API", doi)
        : requestError("JaLC REST API", `DOI ${doi}`, error),
      reason: "fetch_error",
      isLasting,
    };
  }
}

/**
 * Fetch DOI metadata via the JaLC REST API (fallback for DOIs registered with JaLC, which Crossref
 * does not hold).
 */
async function fetchDoiViaJalcApi(doi: string): Promise<FetchResult> {
  const answer = await fetchJalcRecord(doi);
  if (!answer.success) return { success: false, error: answer.error, reason: answer.reason };
  return validateDoiRecord(jalcToCsl(answer.record, doi), doi, "the JaLC REST API", {
    subtitleSeparator: JALC_SUBTITLE_SEPARATOR,
  });
}

/**
 * Ask doi.org by content negotiation for the CSL-JSON of a DOI of another agency than Crossref, for `ref
 * check`: with the time limit and the run, which citation-js does not know. No contact address is sent.
 */
export async function fetchCslRecord(doi: string, run?: RequestRun): Promise<RawRecordResult> {
  try {
    const response = await sendRequest(
      "doiorg",
      `${DOI_ORG_BASE}${doiPath(doi)}`,
      {
        headers: {
          Accept: "application/vnd.citationstyles.csl+json",
          "User-Agent": buildUserAgent(),
        },
      },
      { run }
    );
    if (!response.ok) {
      return {
        success: false,
        error: `doi.org responded with status ${response.status} for the record of DOI ${doi}`,
        reason: response.status === 404 ? "not_found" : "fetch_error",
        isLasting: NO_RECORD_STATUSES.has(response.status),
      };
    }
    const record = (await response.json()) as unknown;
    if (isRecord(record)) return { success: true, record };
    return {
      success: false,
      error: `doi.org returned no readable record for DOI ${doi}`,
      reason: "parse_error",
    };
  } catch (error) {
    // Such as the page of the publisher in place of a record
    const isLasting = error instanceof SyntaxError;
    return {
      success: false,
      error: isLasting ? notJson("doi.org", doi) : requestError("doi.org", `DOI ${doi}`, error),
      reason: isLasting ? "parse_error" : "fetch_error",
      isLasting,
    };
  }
}

/** doiRA statuses that say the DOI is not registered; others (`Unknown`) tell nothing */
const NOT_REGISTERED_STATUSES = new Set(["DOI does not exist", "Invalid DOI"]);

/** Texts in place of an agency's name, in lower case */
const NOT_AN_AGENCY = new Set([
  "unknown",
  "none",
  "null",
  "undefined",
  "n/a",
  "not found",
  "error",
]);

/** Whether doiRA's `RA` can be a name: it has a letter and is not a placeholder */
function isAgencyName(ra: string): boolean {
  return /\p{L}/u.test(ra) && !NOT_AN_AGENCY.has(ra.toLowerCase());
}

/** What doi.org says of a DOI's registration agency */
export type DoiRaAnswer = { ra: string } | { notRegistered: string } | { noAnswer: string };

/**
 * Ask doi.org which registration agency holds a DOI. It asks for no contact address: none is sent.
 * @param run - The run of `ref check` that the request belongs to
 */
export async function fetchDoiRa(doi: string, run?: RequestRun): Promise<DoiRaAnswer> {
  try {
    const response = await sendRequest(
      "doiorg",
      `${DOI_RA_BASE}${doiPath(doi)}`,
      { headers: { "User-Agent": buildUserAgent() } },
      { run }
    );
    if (!response.ok) return { noAnswer: `status ${response.status}` };
    const data = (await response.json()) as unknown;
    const entry = Array.isArray(data) ? data[0] : undefined;
    const ra = isRecord(entry) && typeof entry.RA === "string" ? entry.RA.trim() : "";
    if (isAgencyName(ra)) return { ra };
    if (ra) return { noAnswer: `"${ra}"` };
    const status = isRecord(entry) && typeof entry.status === "string" ? entry.status.trim() : "";
    if (NOT_REGISTERED_STATUSES.has(status)) return { notRegistered: status };
    return { noAnswer: status ? `"${status}"` : "no agency in its answer" };
  } catch (error) {
    return {
      noAnswer: isTimeout(error)
        ? `no answer within ${REQUEST_TIMEOUT_MS / 1000} seconds`
        : errorMessage(error),
    };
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

  if ("notRegistered" in answer) {
    return {
      success: false,
      error: `DOI ${doi} is not registered (doi.org: ${answer.notRegistered})`,
      reason: "not_found",
    };
  }
  if ("noAnswer" in answer) {
    return fetchDoiViaCrossrefApi(
      doi,
      contact,
      `doi.org could not tell its registration agency (${answer.noAnswer})`
    );
  }

  switch (answer.ra.toLowerCase()) {
    case "crossref":
      return fetchDoiViaCrossrefApi(doi, contact);
    case "jalc":
      return fetchDoiViaJalcApi(doi);
    default: {
      const cause =
        contentNegotiationError === undefined
          ? "invalid record"
          : errorMessage(contentNegotiationError);
      return {
        success: false,
        error: `doi.org failed for ${answer.ra} DOI ${doi}: ${cause}`,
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
    // Before `get`, which drops a name without `family`, `given` and `literal`
    cite.data = cite.data.map(readOrganizations);
    const rawItems = cite.get({ format: "real", type: "json" });

    if (!rawItems || !Array.isArray(rawItems) || rawItems.length === 0) {
      return {
        success: false,
        error: `No data returned for DOI ${doi}`,
        reason: "not_found",
      };
    }

    const result = validateDoiRecord(rawItems[0], doi, "doi.org");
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

    return validateFetchedItem(rawItems[0], `ISBN ${isbn}`, "Google Books or Open Library");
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
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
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

    return validateFetchedItem(item, `arXiv ${arxivId}`, "the arXiv API");
  } catch (error) {
    const errorMsg = error instanceof Error ? error.message : String(error);
    return {
      success: false,
      error: errorMsg,
      reason: "fetch_error",
    };
  }
}
