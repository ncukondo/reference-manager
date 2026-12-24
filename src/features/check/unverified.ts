/**
 * What a check could not verify (#192): see `Unverified`.
 */
import type { CheckPart, CheckResult, CheckSource, Unverified } from "./types.js";

const SOURCE_NAMES: Record<Exclude<CheckSource, "agency">, string> = {
  crossref: "Crossref",
  pubmed: "PubMed",
};
type NamedSource = keyof typeof SOURCE_NAMES;

function describeParts(parts: CheckPart[]): string {
  const names: Record<CheckPart, string> = {
    metadata: "metadata",
    updates: "updates such as retractions",
  };
  return parts.map((part) => names[part]).join(" and ");
}

function notChecked(source: NamedSource, parts: CheckPart[], why: string): string {
  return `Not checked with ${SOURCE_NAMES[source]}: ${describeParts(parts)}. ${why}`;
}

/** The parts that are checked: without `metadata`, updates only */
export function checkedParts(metadata: boolean): CheckPart[] {
  return metadata ? ["metadata", "updates"] : ["updates"];
}

/** What came of the comparison of the metadata with the record of the agency */
export type AgencyOutcome = "same" | "partly_same" | "different" | "nothing_to_compare";

const OUTCOMES: Record<AgencyOutcome, string> = {
  same: "The metadata is the same as in its record",
  partly_same: "The metadata that could be compared is the same as in its record",
  different: "The metadata was compared with its record",
  nothing_to_compare: "Its record has no metadata that could be compared",
};

/** @param outcome - Absent if the metadata was not compared, or that failed */
export function otherAgency(
  parts: CheckPart[],
  agency: string,
  outcome?: AgencyOutcome
): Unverified {
  const comparison = outcome ? `. ${OUTCOMES[outcome]}` : "";
  const why = `The DOI is registered with another agency, ${agency}${comparison}`;
  return {
    source: "crossref",
    parts,
    reason: "other_agency",
    agency,
    message: `Not covered by Crossref: ${describeParts(parts)}. ${why}`,
  };
}

export function notFound(source: NamedSource, parts: CheckPart[], why: string): Unverified {
  return { source, parts, reason: "not_found", message: notChecked(source, parts, why) };
}

export function invalidIdentifier(
  source: NamedSource,
  parts: CheckPart[],
  why: string
): Unverified {
  return { source, parts, reason: "invalid_identifier", message: notChecked(source, parts, why) };
}

export function serviceFailed(
  source: NamedSource,
  parts: CheckPart[],
  error: string,
  service: "crossref" | "doi.org" | "pubmed" = source
): Unverified {
  const message = notChecked(source, parts, error);
  return { source, parts, reason: "service_failed", service, error, message };
}

/**
 * The metadata was not compared, as the service that has the records of an agency failed, or has no record
 * to give (`isLasting`), so that another try would not help
 */
export function agencyFailed(
  agency: string,
  service: "doi.org" | "jalc",
  error: string,
  isLasting = false
): Unverified {
  const message = `Not compared with the record of ${agency}: metadata. ${error}`;
  return {
    source: "agency",
    parts: ["metadata"],
    reason: isLasting ? "no_record" : "service_failed",
    service,
    agency,
    error,
    message,
  };
}

/** The check threw */
export function checkFailed(parts: CheckPart[], thrown: unknown): Unverified {
  const error = thrown instanceof Error ? thrown.message : String(thrown);
  const message = `Not checked: ${describeParts(parts)}. The check failed: ${error}`;
  return { parts, reason: "check_failed", error, message };
}

/** Whether another try may verify more: a service, or the check itself, failed. */
export function isWorthRetrying({ unverified = [] }: Pick<CheckResult, "unverified">): boolean {
  return unverified.some(({ reason }) => reason === "service_failed" || reason === "check_failed");
}
