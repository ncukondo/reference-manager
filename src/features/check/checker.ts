import type { CslItem } from "../../core/csl-json/types.js";
import type { RequestRun } from "../import/request-run.js";
import type { RemoteMetadata } from "./crossref-client.js";
import { localFieldsOf } from "./local-fields.js";
import type { MetadataComparisonResult } from "./metadata-comparator.js";
import type { PubmedResult } from "./pubmed-client.js";
import { PUBMED_MESSAGES } from "./types.js";
import type {
  CheckFinding,
  CheckNotice,
  CheckPart,
  CheckResult,
  CheckSource,
  FieldDiff,
  NotCompared,
  Unverified,
} from "./types.js";
import {
  type AgencyOutcome,
  agencyFailed,
  checkFailed,
  checkedParts,
  invalidIdentifier,
  notFound,
  otherAgency,
  serviceFailed,
} from "./unverified.js";

export interface CheckConfig {
  email?: string;
  pubmed?: { email?: string; apiKey?: string };
  metadata?: boolean;
  /** The run over many references that this check belongs to: refused requests are sent again */
  run?: RequestRun;
}

/** What one source says of a reference */
interface SourceResult {
  source: CheckSource;
  findings: CheckFinding[];
  notices?: CheckNotice[];
  notationDiffs?: FieldDiff[];
  notCompared?: NotCompared[];
  /** What the source should have checked, but did not */
  unverified: Unverified[];
  /** Whether it checked anything */
  answered: boolean;
}

/**
 * Check a single reference against external sources for status changes.
 *
 * It is `ok` only if every source that should know it has answered (#192).
 *
 * @param item - The CSL-JSON item to check
 * @param config - Optional config for API credentials
 * @returns Check result with findings, and with what could not be checked
 */
export async function checkReference(item: CslItem, config?: CheckConfig): Promise<CheckResult> {
  const reference = { id: item.id, uuid: item.custom?.uuid ?? "" };
  const checkedAt = new Date().toISOString();

  // Skip references with neither DOI nor PMID
  if (!item.DOI && !item.PMID) {
    return { ...reference, status: "skipped", findings: [], checkedAt, checkedSources: [] };
  }

  const results: SourceResult[] = [];
  if (item.DOI) results.push(...(await checkDoi(item, item.DOI, config)));
  if (item.PMID) results.push(await checkPubmed(item, item.PMID, config));

  const findings = mergeFindings(results, {
    crossref: item.DOI ?? "",
    pubmed: item.PMID ?? "",
    agency: item.DOI ?? "",
  });
  const notices = results.flatMap((result) => result.notices ?? []);
  const notationDiffs = results.flatMap((result) => result.notationDiffs ?? []);
  const notCompared = results.flatMap((result) => result.notCompared ?? []);
  const unverified = results.flatMap((result) => result.unverified);
  return {
    ...reference,
    status: findings.length > 0 ? "warning" : unverified.length > 0 ? "unverified" : "ok",
    findings,
    ...(notationDiffs.length > 0 && { notationDiffs }),
    ...(notCompared.length > 0 && { notCompared }),
    ...(notices.length > 0 && { notices }),
    ...(unverified.length > 0 && { unverified }),
    checkedAt,
    checkedSources: results.filter(({ answered }) => answered).map(({ source }) => source),
  };
}

/**
 * The findings of all sources, updates before metadata. Of the findings of one type from two sources,
 * the first is kept, and names both sources.
 */
function mergeFindings(results: SourceResult[], ids: Record<CheckSource, string>): CheckFinding[] {
  const findings: CheckFinding[] = [];
  for (const { source, findings: found } of results) {
    const known = [...findings];
    for (const finding of found) {
      const same = known.find(({ type }) => type === finding.type);
      if (same) same.sources = { ...same.sources, [source]: ids[source] };
      else findings.push({ ...finding, sources: { [source]: ids[source] } });
    }
  }
  const isMetadata = ({ type }: CheckFinding) =>
    type === "metadata_mismatch" || type === "metadata_outdated";
  return [...findings.filter((f) => !isMetadata(f)), ...findings.filter(isMetadata)];
}

/**
 * Check with Crossref: updates, and the metadata unless disabled. The metadata of a DOI of another agency
 * is compared with the record of that agency, which is a source of its own.
 */
async function checkDoi(item: CslItem, doi: string, config?: CheckConfig): Promise<SourceResult[]> {
  const { queryCrossref } = await import("./crossref-client.js");
  const crossrefConfig = config?.email ? { email: config.email } : undefined;
  const response = await queryCrossref(doi, crossrefConfig, config?.run);
  if (!response.success) {
    const parts = checkedParts(config?.metadata !== false);
    const unverified =
      response.reason === "not_found"
        ? await explainUnknownDoi(doi, parts, config?.run)
        : serviceFailed("crossref", parts, response.error);
    if (unverified.reason === "other_agency" && config?.metadata !== false) {
      return compareWithAgency(item, doi, unverified.agency, config?.run);
    }
    return [{ source: "crossref", findings: [], unverified: [unverified], answered: false }];
  }

  const { interpretUpdates } = await import("./crossref-updates.js");
  const result: SourceResult = {
    source: "crossref",
    ...interpretUpdates(response.updates, response.publishedDois),
    unverified: [],
    answered: true,
  };
  if (response.updatesError) {
    result.unverified.push(serviceFailed("crossref", ["updates"], response.updatesError));
  }
  if (config?.metadata !== false) {
    if (response.metadata) {
      await addMetadataComparison(result, item, response.metadata);
    } else {
      const error = `Crossref API returned no metadata for DOI ${doi}`;
      result.unverified.push(serviceFailed("crossref", ["metadata"], error));
    }
  }
  return [result];
}

/** Compare the metadata with the record of the agency. The updates stay unverified: only Crossref has them */
async function compareWithAgency(
  item: CslItem,
  doi: string,
  agency: string,
  run?: RequestRun
): Promise<SourceResult[]> {
  const result: SourceResult = { source: "agency", findings: [], unverified: [], answered: false };
  const withUpdates = (parts: CheckPart[], outcome?: AgencyOutcome): SourceResult[] => [
    {
      source: "crossref",
      findings: [],
      unverified: [otherAgency(parts, agency, outcome)],
      answered: false,
    },
    result,
  ];

  const { queryAgency } = await import("./agency-client.js");
  const answer = await queryAgency(agency, doi, run);
  if (!answer.success) {
    result.unverified.push(agencyFailed(agency, answer.service, answer.error, answer.isLasting));
    return withUpdates(["updates"]);
  }
  try {
    const { compareWithRecord } = await import("./agency-comparator.js");
    const comparison = compareWithRecord(item, answer.record);
    result.notCompared = comparison.notCompared;
    if (!comparison.isCompared) return withUpdates(["metadata", "updates"], "nothing_to_compare");

    result.answered = true;
    result.notationDiffs = comparison.notationDiffs;
    const finding = toMetadataFinding(comparison, agency);
    if (finding) result.findings.push(finding);
    const sameness = comparison.notCompared.length > 0 ? "partly_same" : "same";
    return withUpdates(["updates"], finding ? "different" : sameness);
  } catch (error) {
    result.unverified.push(checkFailed(["metadata"], error));
    return withUpdates(["updates"]);
  }
}

/** Why Crossref does not hold a DOI: doi.org knows its registration agency. */
async function explainUnknownDoi(
  doi: string,
  parts: CheckPart[],
  run?: RequestRun
): Promise<Unverified> {
  const { fetchDoiRa } = await import("../import/fetcher.js");
  const answer = await fetchDoiRa(doi, run);
  if ("notRegistered" in answer) {
    const why = `DOI ${doi} is not registered (doi.org: ${answer.notRegistered})`;
    return notFound("crossref", parts, why);
  }
  if ("noAnswer" in answer) {
    const error = `Crossref does not hold DOI ${doi}, and doi.org could not tell its registration agency (${answer.noAnswer})`;
    return serviceFailed("crossref", parts, error, "doi.org");
  }
  if (answer.ra.toLowerCase() === "crossref") {
    const error = `Crossref has no record of DOI ${doi}, although doi.org names Crossref as its agency`;
    return serviceFailed("crossref", parts, error);
  }
  return otherAgency(parts, answer.ra);
}

/** Compare the metadata and add the finding, and apart from it what differs only in notation. If that fails, the findings until now are kept. */
async function addMetadataComparison(
  result: SourceResult,
  item: CslItem,
  metadata: RemoteMetadata
): Promise<void> {
  try {
    const { compareMetadata } = await import("./metadata-comparator.js");
    const comparison = compareMetadata(localFieldsOf(item), metadata);
    const finding = toMetadataFinding(comparison);
    if (finding) result.findings.push(finding);
    result.notationDiffs = comparison.notationDiffs;
  } catch (error) {
    result.unverified.push(checkFailed(["metadata"], error));
  }
}

/**
 * The finding of a comparison; null if there is no real difference
 * @param agency - The agency whose record it was compared with, if it is not that of Crossref or PubMed
 */
function toMetadataFinding(
  comparison: MetadataComparisonResult,
  agency?: string
): CheckFinding | null {
  if (comparison.classification === "no_change") return null;

  const type = comparison.classification;
  const message =
    type === "metadata_mismatch"
      ? `Local metadata significantly differs from the ${agency ? `record of ${agency}` : "remote record"}`
      : agency
        ? `Local metadata differs from the record of ${agency}`
        : "Remote metadata has been updated since import";

  return {
    type,
    message,
    details: {
      updatedFields: comparison.changedFields,
      fieldDiffs: comparison.fieldDiffs,
      ...(agency !== undefined && { agency }),
    },
  };
}

/**
 * Convert a CslItem (from PubMed) to RemoteMetadata format for comparison.
 */
function cslItemToRemoteMetadata(item: CslItem): RemoteMetadata {
  const metadata: RemoteMetadata = {};
  if (item.title !== undefined) metadata.title = item.title;
  if (item.author !== undefined) {
    metadata.author = item.author as Array<{ family?: string; given?: string }>;
  }
  if (item["container-title"] !== undefined) metadata.containerTitle = item["container-title"];
  if (item.type !== undefined) metadata.type = item.type;
  if (item.page !== undefined) metadata.page = item.page;
  if (item.volume !== undefined) metadata.volume = item.volume;
  if (item.issue !== undefined) metadata.issue = item.issue;
  if (item.issued !== undefined) {
    metadata.issued = item.issued as { "date-parts"?: number[][] };
  }
  return metadata;
}

/**
 * Check with PubMed: updates, and the metadata if the reference has no DOI (Crossref compares it
 * otherwise).
 */
async function checkPubmed(
  item: CslItem,
  pmid: string,
  config?: CheckConfig
): Promise<SourceResult> {
  const { queryPubmed } = await import("./pubmed-client.js");
  const comparesMetadata = config?.metadata !== false && !item.DOI;
  const result: SourceResult = { source: "pubmed", findings: [], unverified: [], answered: false };

  const response = await queryPubmed(pmid, config?.pubmed, config?.run);
  if (response.success) {
    result.answered = true;
    if (response.isRetracted) {
      result.findings.push({ type: "retracted", message: PUBMED_MESSAGES.retracted });
    }
  } else if (response.reason === "fetch_error") {
    result.unverified.push(serviceFailed("pubmed", ["updates"], response.error));
  } else {
    // The metadata cannot be compared either, or PubMed would be waited for once more
    const parts = checkedParts(comparesMetadata);
    result.unverified.push(explainPubmedFailure(pmid, parts, response));
    return result;
  }

  if (comparesMetadata) await comparePubmedMetadata(result, item, pmid, config);
  return result;
}

/** Why nothing of a reference could be checked with PubMed */
function explainPubmedFailure(
  pmid: string,
  parts: CheckPart[],
  { reason, error }: Extract<PubmedResult, { success: false }>
): Unverified {
  if (reason === "not_found") {
    return notFound("pubmed", parts, `PubMed has no record of PMID ${pmid}`);
  }
  if (reason === "invalid_identifier") return invalidIdentifier("pubmed", parts, error);
  return serviceFailed("pubmed", parts, error);
}

/**
 * Fetch PubMed CSL-JSON and compare metadata for PMID-only references.
 */
async function comparePubmedMetadata(
  result: SourceResult,
  item: CslItem,
  pmid: string,
  config?: CheckConfig
): Promise<void> {
  const { fetchPmids } = await import("../import/fetcher.js");
  const [fetched] = await fetchPmids([pmid], config?.pubmed ?? {}, config?.run);
  if (fetched?.success) {
    result.answered = true;
    await addMetadataComparison(result, item, cslItemToRemoteMetadata(fetched.item));
    return;
  }
  const error = fetched?.error ?? `PubMed API returned no record for PMID ${pmid}`;
  result.unverified.push(
    fetched?.reason === "not_found"
      ? notFound("pubmed", ["metadata"], error)
      : serviceFailed("pubmed", ["metadata"], error)
  );
}
