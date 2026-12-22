import { buildUserAgent, contactAddress } from "../import/contact.js";
import { normalizeDoi } from "../import/normalizer.js";
import { getRateLimiter } from "../import/rate-limiter.js";
import { REQUEST_TIMEOUT_MS, isRecord, requestError } from "../import/request.js";

const CROSSREF_API_BASE = "https://api.crossref.org/works";

/** An update of the work itself */
export interface CrossrefUpdateInfo {
  /** As Crossref documents it, such as `expression_of_concern`: lower case, with underscores */
  type: string;
  /** The notice, or the new version */
  doi?: string;
  label?: string;
  date?: string;
}

export interface RemoteMetadata {
  title?: string;
  author?: Array<{ family?: string; given?: string }>;
  containerTitle?: string;
  type?: string;
  page?: string;
  volume?: string;
  issue?: string;
  issued?: { "date-parts"?: number[][] };
}

export type CrossrefResult =
  | {
      success: true;
      updates: CrossrefUpdateInfo[];
      /** The published versions that a preprint names; absent if there are none */
      publishedDois?: string[];
      /** Set if some updates could not be read: `updates` has only the others */
      updatesError?: string;
      /** Absent if the record has no field to compare */
      metadata?: RemoteMetadata;
    }
  /** `not_found`: Crossref does not hold the DOI, but another registration agency may */
  | { success: false; error: string; reason: "not_found" | "fetch_error" };

/**
 * Format date-parts from Crossref API response to ISO date string.
 */
function formatDateParts(updated: unknown): { date?: string } {
  if (!updated || typeof updated !== "object") return {};
  const dateParts = (updated as Record<string, unknown>)["date-parts"];
  if (!Array.isArray(dateParts) || dateParts.length === 0) return {};
  const parts = dateParts[0] as number[];
  if (!Array.isArray(parts) || parts.length === 0) return {};
  const [year, month, day] = parts;
  const m = String(month ?? 1).padStart(2, "0");
  const d = String(day ?? 1).padStart(2, "0");
  return { date: `${year}-${m}-${d}` };
}

/**
 * Extract comparable metadata fields from a Crossref message object.
 */
function extractMetadata(message: Record<string, unknown>): RemoteMetadata | undefined {
  const metadata: RemoteMetadata = {};

  // Title: array in Crossref, take first element
  const titleArr = message.title as string[] | undefined;
  const firstTitle = Array.isArray(titleArr) ? titleArr[0] : undefined;
  if (firstTitle) {
    metadata.title = firstTitle;
  }

  // Author
  const authorArr = message.author as Array<{ family?: string; given?: string }> | undefined;
  if (Array.isArray(authorArr) && authorArr.length > 0) {
    metadata.author = authorArr.map((a) => ({
      ...(a.family ? { family: a.family } : {}),
      ...(a.given ? { given: a.given } : {}),
    }));
  }

  // Container title: array in Crossref, take first
  const containerArr = message["container-title"] as string[] | undefined;
  const firstContainer = Array.isArray(containerArr) ? containerArr[0] : undefined;
  if (firstContainer) {
    metadata.containerTitle = firstContainer;
  }

  // Type
  if (typeof message.type === "string") {
    metadata.type = message.type;
  }

  // Page, volume, issue
  if (typeof message.page === "string") metadata.page = message.page;
  if (typeof message.volume === "string") metadata.volume = message.volume;
  if (typeof message.issue === "string") metadata.issue = message.issue;

  // Issued
  const issued = message.issued as { "date-parts"?: number[][] } | undefined;
  if (issued && Array.isArray(issued["date-parts"])) {
    metadata.issued = issued;
  }

  // Return undefined if no metadata fields were populated (prevents spurious diffs)
  if (Object.keys(metadata).length === 0) return undefined;

  return metadata;
}

/** One update of a Crossref message; undefined if it is not of the documented form */
function toUpdateInfo(entry: unknown): CrossrefUpdateInfo | undefined {
  if (!isRecord(entry) || typeof entry.type !== "string") return undefined;
  const type = entry.type
    .trim()
    .toLowerCase()
    .replace(/[-_\s]+/g, "_");
  if (!type) return undefined;
  return {
    type,
    ...(entry.DOI ? { doi: String(entry.DOI) } : {}),
    ...(entry.label ? { label: String(entry.label) } : {}),
    ...formatDateParts(entry.updated),
  };
}

/**
 * Extract the updates of the work of a Crossref message, without duplicates. Only `updated-by` names
 * them: `update-to` is in the record of a notice, and names the work that the notice is about (#199).
 * @returns `complete: false` if the field or an entry is not of the documented form
 */
function extractUpdates(message: Record<string, unknown>): {
  updates: CrossrefUpdateInfo[];
  complete: boolean;
} {
  const field = message["updated-by"] ?? [];
  const entries = Array.isArray(field) ? field.map(toUpdateInfo) : [];
  const updates = new Map<string, CrossrefUpdateInfo>();
  for (const update of entries) {
    const key = `${update?.type}:${update?.doi?.toLowerCase() ?? ""}`;
    if (update && !updates.has(key)) updates.set(key, update);
  }
  return {
    updates: [...updates.values()],
    complete: Array.isArray(field) && !entries.includes(undefined),
  };
}

/**
 * Extract the published versions of a preprint. Its record names them in a relation, not as updates.
 * @returns `complete: false` if the relation is not of the documented form
 */
function extractPublishedDois(message: Record<string, unknown>): {
  dois: string[];
  complete: boolean;
} {
  const relations = message.relation ?? {};
  if (!isRecord(relations)) return { dois: [], complete: false };
  const entries = [relations["is-preprint-of"] ?? []].flat();
  const dois = new Map<string, string>();
  let complete = true;
  for (const entry of entries) {
    const doi = isRecord(entry) && typeof entry.id === "string" ? normalizeDoi(entry.id) : "";
    if (!isRecord(entry) || !doi) complete = false;
    else if (entry["id-type"] === "doi" && !dois.has(doi.toLowerCase())) {
      dois.set(doi.toLowerCase(), doi);
    }
  }
  return { dois: [...dois.values()], complete };
}

function readRecord(
  doi: string,
  message: Record<string, unknown>,
  metadata: RemoteMetadata | undefined
): CrossrefResult {
  const { updates, complete } = extractUpdates(message);
  const published = extractPublishedDois(message);
  return {
    success: true,
    updates,
    ...(published.dois.length > 0 && { publishedDois: published.dois }),
    ...(!(complete && published.complete) && {
      updatesError: `Crossref API returned unreadable updates for DOI ${doi}`,
    }),
    ...(metadata && { metadata }),
  };
}

/**
 * Query Crossref REST API for a DOI and extract the updates of the work.
 *
 * @param doi - The DOI to query
 * @param config - Optional config with email for polite pool
 * @returns Crossref result with update information
 */
export async function queryCrossref(
  doi: string,
  config?: { email?: string }
): Promise<CrossrefResult> {
  const email = contactAddress({ email: config?.email });
  const rateLimiter = getRateLimiter("crossref", email ? { crossrefContact: true } : {});
  await rateLimiter.acquire();

  try {
    const url = new URL(`${CROSSREF_API_BASE}/${encodeURIComponent(doi)}`);
    if (email) {
      url.searchParams.set("mailto", email);
    }
    const response = await fetch(url.toString(), {
      headers: { "User-Agent": buildUserAgent(email) },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (!response.ok) {
      return {
        success: false,
        error: `Crossref API returned ${response.status} ${response.statusText}`.trimEnd(),
        reason: response.status === 404 ? "not_found" : "fetch_error",
      };
    }

    const data = (await response.json()) as unknown;
    const message = isRecord(data) ? data.message : undefined;
    const metadata = isRecord(message) ? extractMetadata(message) : undefined;
    const hasRecord = metadata || (isRecord(message) && typeof message.DOI === "string");
    if (!isRecord(message) || !hasRecord) {
      return {
        success: false,
        error: `Crossref API returned no record for DOI ${doi}`,
        reason: "fetch_error",
      };
    }

    return readRecord(doi, message, metadata);
  } catch (error) {
    return {
      success: false,
      error: requestError("Crossref", `DOI ${doi}`, error),
      reason: "fetch_error",
    };
  }
}
