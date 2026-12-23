/**
 * What a check could not verify (#192): see `Unverified`.
 */
import type { CheckPart, CheckResult, CheckSource, Unverified } from "./types.js";

const SOURCE_NAMES: Record<CheckSource, string> = { crossref: "Crossref", pubmed: "PubMed" };

function describeParts(parts: CheckPart[]): string {
  const names: Record<CheckPart, string> = {
    metadata: "metadata",
    updates: "updates such as retractions",
  };
  return parts.map((part) => names[part]).join(" and ");
}

function notChecked(source: CheckSource, parts: CheckPart[], why: string): string {
  return `Not checked with ${SOURCE_NAMES[source]}: ${describeParts(parts)}. ${why}`;
}

/** The parts that are checked: without `metadata`, updates only */
export function checkedParts(metadata: boolean): CheckPart[] {
  return metadata ? ["metadata", "updates"] : ["updates"];
}

export function otherAgency(parts: CheckPart[], agency: string): Unverified {
  const why = `The DOI is registered with another agency, ${agency}`;
  return {
    source: "crossref",
    parts,
    reason: "other_agency",
    agency,
    message: `Not covered by Crossref: ${describeParts(parts)}. ${why}`,
  };
}

export function notFound(source: CheckSource, parts: CheckPart[], why: string): Unverified {
  return { source, parts, reason: "not_found", message: notChecked(source, parts, why) };
}

export function invalidIdentifier(
  source: CheckSource,
  parts: CheckPart[],
  why: string
): Unverified {
  return { source, parts, reason: "invalid_identifier", message: notChecked(source, parts, why) };
}

export function serviceFailed(
  source: CheckSource,
  parts: CheckPart[],
  error: string,
  service: "crossref" | "doi.org" | "pubmed" = source
): Unverified {
  const message = notChecked(source, parts, error);
  return { source, parts, reason: "service_failed", service, error, message };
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
