import { buildUserAgent, contactAddress } from "../import/contact.js";
import { getRateLimiter } from "../import/rate-limiter.js";
import { REQUEST_TIMEOUT_MS, isRecord, requestError } from "../import/request.js";

const CROSSREF_API_BASE = "https://api.crossref.org/works";

export interface CrossrefUpdateInfo {
  type: string;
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
  | { success: true; updates: CrossrefUpdateInfo[]; metadata?: RemoteMetadata }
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

/**
 * Query Crossref REST API for a DOI and extract update-to information.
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
    if (!isRecord(message)) {
      return {
        success: false,
        error: `Crossref API returned no record for DOI ${doi}`,
        reason: "fetch_error",
      };
    }

    const updateTo = (message["update-to"] ?? []) as Record<string, unknown>[];
    const updatedBy = (message["updated-by"] ?? []) as Record<string, unknown>[];
    const allEntries: CrossrefUpdateInfo[] = [...updateTo, ...updatedBy].map((e) => {
      const datePart = formatDateParts(e.updated);
      return {
        type: String(e.type ?? ""),
        ...(e.DOI ? { doi: String(e.DOI) } : {}),
        ...(e.label ? { label: String(e.label) } : {}),
        ...(datePart.date ? { date: datePart.date } : {}),
      };
    });

    const seen = new Set<string>();
    const updates = allEntries.filter((e) => {
      const key = `${e.type}:${e.doi ?? ""}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });

    const metadata = extractMetadata(message);

    return metadata ? { success: true, updates, metadata } : { success: true, updates };
  } catch (error) {
    return {
      success: false,
      error: requestError("Crossref", `DOI ${doi}`, error),
      reason: "fetch_error",
    };
  }
}
