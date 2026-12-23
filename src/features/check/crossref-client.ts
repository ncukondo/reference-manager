import { doiKey as toDoiKey } from "../duplicate/detector.js";
import { buildUserAgent, contactAddress } from "../import/contact.js";
import { normalizeDoi } from "../import/normalizer.js";
import { readNameList } from "../import/organizations.js";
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
  /** `2024-06-01`, or as much as is known: `2024-06`, `2024` */
  date?: string;
  /** The work was updated under its own DOI, which is `doi` */
  isInPlace?: boolean;
}

export interface RemoteMetadata {
  title?: string;
  author?: Array<{ family?: string; given?: string; literal?: string }>;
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
 * Format date-parts from Crossref API response: an ISO date, or only the year, or the year and month, if
 * that is all there is.
 */
function formatDateParts(updated: unknown): { date?: string } {
  const dateParts = isRecord(updated) ? updated["date-parts"] : undefined;
  const parts: unknown[] =
    Array.isArray(dateParts) && Array.isArray(dateParts[0]) ? dateParts[0] : [];
  const missing = parts.findIndex((part) => !Number.isInteger(part));
  const known = parts.slice(0, missing < 0 ? 3 : Math.min(missing, 3));
  if (known.length === 0) return {};
  return { date: known.map((part) => String(part).padStart(2, "0")).join("-") };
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

  // Author: read as when a reference is added, an organization as a literal
  const authorArr = (Array.isArray(message.author) ? readNameList(message.author) : []) as Array<{
    family?: string;
    given?: string;
    literal?: string;
  }>;
  if (authorArr.length > 0) {
    metadata.author = authorArr.map((a) => ({
      ...(a.family ? { family: a.family } : {}),
      ...(a.given ? { given: a.given } : {}),
      ...(a.literal ? { literal: a.literal } : {}),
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

/** DOI to compare by */
const doiKey = (doi: string | undefined) => toDoiKey((doi ?? "").trim());

/** A DOI in its plain form; with an encoded slash it is not known which DOI is meant */
const DOI_PATTERN = /^10\.\d{4,}\/(?!.*%2f)\S+$/i;

/**
 * Extract the updates of the work of a Crossref message, without duplicates. `updated-by` names them.
 * `update-to` is in the record of a notice, and names the work that the notice is about: it counts only
 * if that is the work itself, updated under its own DOI (#199).
 * @param doi - The DOI that was asked for
 * @returns `complete: false` if a field or an entry is not of the documented form
 */
function extractUpdates(
  message: Record<string, unknown>,
  doi: string
): {
  updates: CrossrefUpdateInfo[];
  complete: boolean;
} {
  const own = new Set([doi, String(message.DOI ?? "")].map(doiKey).filter(Boolean));
  const fields = [message["updated-by"] ?? [], message["update-to"] ?? []];
  const [updatedBy = [], updateTo = []] = fields.map((f) => (Array.isArray(f) ? f : []));

  const inPlace = updateTo.flatMap((entry) => {
    const target = isRecord(entry) && typeof entry.DOI === "string" ? doiKey(entry.DOI) : "";
    if (own.has(target)) return [toUpdateInfo(entry)];
    // Of another work; without a readable DOI it is not known whom it is about
    return DOI_PATTERN.test(target) ? [] : [undefined];
  });
  const entries = [...updatedBy.map(toUpdateInfo), ...inPlace];

  const updates = new Map<string, CrossrefUpdateInfo>();
  for (const update of entries) {
    if (!update) continue;
    const key = `${update.type}:${doiKey(update.doi)}`;
    const isInPlace = update.doi !== undefined && own.has(doiKey(update.doi));
    const known = updates.get(key);
    // The first entry counts, with the most precise date of all
    const [date] = [known?.date ?? "", update.date ?? ""].sort((a, b) => b.length - a.length);
    updates.set(key, {
      ...update,
      ...known,
      ...(date && { date }),
      ...(isInPlace && { isInPlace }),
    });
  }
  return {
    updates: [...updates.values()],
    complete: fields.every(Array.isArray) && !entries.includes(undefined),
  };
}

/** The DOI of a related work; `other` if it has another identifier, undefined if it cannot be read */
function relatedDoi(entry: unknown): { doi: string } | "other" | undefined {
  if (!isRecord(entry) || typeof entry.id !== "string") return undefined;
  const doi = normalizeDoi(entry.id);
  const idType = entry["id-type"] ?? (DOI_PATTERN.test(doi) ? "doi" : undefined);
  if (!doi || typeof idType !== "string") return undefined;
  return idType.toLowerCase() === "doi" ? { doi } : "other";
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
  const entries = [relations["is-preprint-of"] ?? []].flat().map(relatedDoi);
  const dois = new Map<string, string>();
  for (const entry of entries) {
    if (typeof entry === "object" && !dois.has(doiKey(entry.doi))) {
      dois.set(doiKey(entry.doi), entry.doi);
    }
  }
  return { dois: [...dois.values()], complete: !entries.includes(undefined) };
}

function readRecord(
  doi: string,
  message: Record<string, unknown>,
  metadata: RemoteMetadata | undefined
): CrossrefResult {
  const { updates, complete } = extractUpdates(message, doi);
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
