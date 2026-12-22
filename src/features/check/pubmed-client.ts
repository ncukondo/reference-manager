import { contactAddress } from "../import/contact.js";
import { getRateLimiter } from "../import/rate-limiter.js";
import { REQUEST_TIMEOUT_MS, isRecord, isTimeout, requestError } from "../import/request.js";

const PUBMED_ESUMMARY_BASE = "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi";

export type PubmedResult =
  | { success: true; isRetracted: boolean; hasConcern: boolean }
  | {
      success: false;
      error: string;
      /** `invalid_identifier`: not a PMID, so PubMed was not asked */
      reason: "not_found" | "invalid_identifier" | "timeout" | "fetch_error";
    };

const PMID_PATTERN = /^[1-9]\d*$/;

/** What esummary says in place of the record of a PMID that does not exist */
const NO_SUCH_PMID = "cannot get document summary";

/**
 * Build PubMed E-utilities esummary URL.
 */
function buildEsummaryUrl(pmid: string, config?: { email?: string; apiKey?: string }): string {
  const url = new URL(PUBMED_ESUMMARY_BASE);
  url.searchParams.set("db", "pubmed");
  url.searchParams.set("id", pmid);
  url.searchParams.set("retmode", "json");
  const email = contactAddress({ email: config?.email });
  if (email) {
    url.searchParams.set("email", email);
  }
  if (config?.apiKey) {
    url.searchParams.set("api_key", config.apiKey);
  }
  return url.toString();
}

/**
 * Query PubMed E-utilities for publication status of a PMID.
 *
 * @param pmid - The PubMed ID to query
 * @param config - Optional PubMed config (email, apiKey)
 * @returns PubMed result with retraction status
 */
export async function queryPubmed(
  pmid: string,
  config?: { email?: string; apiKey?: string }
): Promise<PubmedResult> {
  if (!PMID_PATTERN.test(pmid)) {
    return {
      success: false,
      error: `"${pmid}" is not a PMID (a number such as 12345678)`,
      reason: "invalid_identifier",
    };
  }

  const rateLimiterConfig = config?.apiKey ? { pubmedApiKey: config.apiKey } : {};
  const rateLimiter = getRateLimiter("pubmed", rateLimiterConfig);
  await rateLimiter.acquire();

  try {
    const url = buildEsummaryUrl(pmid, config);
    const response = await fetch(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });

    if (!response.ok) {
      return {
        success: false,
        error: `PubMed API returned ${response.status} ${response.statusText}`.trimEnd(),
        reason: "fetch_error",
      };
    }

    const data = (await response.json()) as unknown;
    const resultObj = isRecord(data) ? data.result : undefined;
    const articleData = isRecord(resultObj) ? resultObj[pmid] : undefined;

    if (!isRecord(articleData)) {
      return {
        success: false,
        error: `PubMed API returned no record for PMID ${pmid}`,
        reason: "fetch_error",
      };
    }
    if (articleData.error !== undefined) {
      return {
        success: false,
        error: `PubMed API returned an error for PMID ${pmid}: ${String(articleData.error)}`,
        reason: articleData.error === NO_SUCH_PMID ? "not_found" : "fetch_error",
      };
    }

    const pubTypes = articleData.pubtype;
    if (!Array.isArray(pubTypes) || !pubTypes.every((type) => typeof type === "string")) {
      return {
        success: false,
        error: `PubMed API returned a record without publication types for PMID ${pmid}`,
        reason: "fetch_error",
      };
    }
    const isRetracted = pubTypes.some(
      (t) => t === "Retracted Publication" || t === "Retraction of Publication"
    );
    const hasConcern = pubTypes.some((t) => t === "Expression of Concern");

    return { success: true, isRetracted, hasConcern };
  } catch (error) {
    return {
      success: false,
      error: requestError("PubMed", `PMID ${pmid}`, error),
      reason: isTimeout(error) ? "timeout" : "fetch_error",
    };
  }
}
