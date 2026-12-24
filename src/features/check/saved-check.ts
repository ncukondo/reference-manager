/**
 * The result of a check as saved in `custom.check`, and what of the previous one stays when a source
 * did not answer (#192). See spec/features/check.md "What Is Kept of the Previous Check".
 */
import type { CslItem } from "../../core/csl-json/types.js";
import { mostSevereType } from "./finding-types.js";
import { PUBMED_MESSAGES } from "./types.js";
import type {
  CheckFinding,
  CheckNotice,
  CheckPart,
  CheckResult,
  CheckSource,
  FieldDiff,
  Unverified,
} from "./types.js";
import { agencyFailed, checkFailed, isWorthRetrying, serviceFailed } from "./unverified.js";

type SavedCheck = NonNullable<NonNullable<CslItem["custom"]>["check"]>;

/** What was checked: the reference as it was read, and whether its metadata was to be compared */
export interface CheckedReference {
  item: CslItem;
  metadata: boolean;
}

type Identifiers = { DOI?: unknown; PMID?: unknown };

const SOURCES: CheckSource[] = ["crossref", "pubmed", "agency"];

/**
 * The details of a finding as saved. The fields that differ from the record of an agency other than
 * Crossref have another name: `--fix` of 0.41.0 would take them from doi.org in the main language of the
 * record, and so replace an English title by the Japanese one. Without `updated_fields` it changes nothing.
 */
function toSavedDetails(details: NonNullable<CheckFinding["details"]>): Record<string, unknown> {
  const { updated_fields, ...saved } = mapKeys(details, toSnakeCase);
  if (updated_fields === undefined) return saved;
  return { ...saved, [details.agency ? "agency_fields" : "updated_fields"]: updated_fields };
}

/** Convert a check result to the custom.check field of the reference that has these identifiers. */
export function toSavedCheck(
  result: CheckResult,
  { DOI, PMID }: Pick<CslItem, "DOI" | "PMID">
): SavedCheck {
  return {
    checked_at: result.checkedAt,
    identifiers: { ...(DOI && { DOI }), ...(PMID && { PMID }) },
    status:
      result.status === "warning" ? (mostSevereType(result.findings) ?? "warning") : result.status,
    findings: result.findings.map((f) => ({
      type: f.type,
      message: f.message,
      ...(f.details ? { details: toSavedDetails(f.details) } : {}),
      ...(f.sources && { sources: f.sources }),
      ...(f.keptFrom !== undefined && { kept_from: f.keptFrom }),
    })),
    ...(result.notCompared && { not_compared: result.notCompared }),
    ...(result.notices && { notices: result.notices }),
    ...(result.unverified && { unverified: result.unverified }),
  };
}

/** Whether something failed in the saved check, so that it is no reason to skip the next one. */
export function hasSavedFailure(saved: SavedCheck): boolean {
  const { unverified } = saved;
  if (!Array.isArray(unverified)) return false;
  return isWorthRetrying({ unverified: unverified.filter(isObject) as never });
}

/** Whether two values of an identifier are the same, or both missing */
function isSameId(a: unknown, b: unknown): boolean {
  return String(a ?? "").toLowerCase() === String(b ?? "").toLowerCase();
}

/** Whether two states of a reference have the same DOI and PMID, i.e. are about the same work. */
export function hasSameIdentifiers(a: Identifiers, b: Identifiers): boolean {
  return isSameId(a.DOI, b.DOI) && isSameId(a.PMID, b.PMID);
}

/** Whether a saved check is known to be about another DOI or PMID than the reference has now. */
export function isAboutOtherWork(saved: SavedCheck, item: CslItem): boolean {
  return isObject(saved.identifiers) && !hasSameIdentifiers(saved.identifiers, item);
}

/**
 * Add to a result what the previous check says and this one could neither confirm nor refute: its
 * findings and notices, and a failed comparison of the metadata if this check did not compare it.
 */
export function withPreviousCheck(
  result: CheckResult,
  previous: SavedCheck | undefined,
  checked: CheckedReference
): CheckResult {
  if (!previous) return result;
  // Saved by another process while this check ran: its findings are not older than these answers
  const isConcurrent = previous.checked_at !== checked.item.custom?.check?.checked_at;

  let findings = result.findings;
  for (const saved of previous.findings) {
    const finding = fromSavedFinding(saved, previous.checked_at);
    const kept = isConcurrent ? finding : stillStanding(finding, result, checked);
    if (kept) findings = addKept(findings, kept, result, checked);
  }
  const notices = [...(result.notices ?? []), ...keptNotices(previous, result, checked)];
  const unverified = [...(result.unverified ?? []), ...metadataFailures(previous, checked)];
  return {
    ...result,
    status: findings.length > 0 ? "warning" : unverified.length > 0 ? "unverified" : "ok",
    findings,
    ...(notices.length > 0 && { notices }),
    ...(unverified.length > 0 && { unverified }),
  };
}

/** The notices of the previous check, if Crossref, which alone has them, did not answer about updates */
function keptNotices(
  previous: SavedCheck,
  result: CheckResult,
  checked: CheckedReference
): CheckNotice[] {
  const isAnswered = hasAnswered("crossref", "updates", result, checked);
  if (isAnswered || isAboutOtherWork(previous, checked.item)) return [];
  const keyOf = ({ type, doi }: CheckNotice) => `${type}:${doi?.toLowerCase() ?? ""}`;
  const known = new Set(result.notices?.map(keyOf));
  return readNotices(previous.notices).filter((notice) => !known.has(keyOf(notice)));
}

function readNotices(value: unknown): CheckNotice[] {
  if (!Array.isArray(value)) return [];
  return value.filter(isObject).flatMap(({ type, message, doi, date }) => {
    if (typeof type !== "string" || typeof message !== "string") return [];
    return [
      {
        type,
        message,
        ...(typeof doi === "string" && { doi }),
        ...(typeof date === "string" && { date }),
      },
    ];
  });
}

/**
 * Add a kept finding. If this check has one of the same type, they become one with the sources of both
 * and the text of Crossref, which has the details.
 */
function addKept(
  findings: CheckFinding[],
  kept: CheckFinding,
  result: CheckResult,
  checked: CheckedReference
): CheckFinding[] {
  // Those of this check come first, before those kept until now
  const found = findings.slice(0, result.findings.length).find(({ type }) => type === kept.type);
  if (!found) return [...findings, kept];
  const keptSources = kept.sources ?? possibleSources(kept, result, checked);
  const { message, details } = !found.sources?.crossref && keptSources.crossref ? kept : found;
  const merged: CheckFinding = {
    type: found.type,
    message,
    ...(details && { details }),
    sources: { ...keptSources, ...found.sources },
  };
  return findings.map((finding) => (finding === found ? merged : finding));
}

/** The sources that may have found what 0.39.0 or before saved, of those that did not answer now */
function possibleSources(
  finding: CheckFinding,
  result: CheckResult,
  checked: CheckedReference
): NonNullable<CheckFinding["sources"]> {
  const { DOI, PMID } = checked.item;
  const isOpen = (source: CheckSource) => !hasAnswered(source, partOf(finding), result, checked);
  const isFromPubmed = finding.message === PUBMED_MESSAGES[finding.type];
  return {
    ...(DOI && !isFromPubmed && isOpen("crossref") && { crossref: DOI }),
    ...(PMID && isOpen("pubmed") && { pubmed: PMID }),
  };
}

/** The failures to compare the metadata, for a check without it: they are still to be repeated */
function metadataFailures(
  previous: SavedCheck,
  { item, metadata }: CheckedReference
): Unverified[] {
  if (metadata || isAboutOtherWork(previous, item) || !Array.isArray(previous.unverified))
    return [];
  return previous.unverified
    .filter(isObject)
    .filter(({ parts }) => Array.isArray(parts) && parts.includes("metadata"))
    .flatMap(readMetadataFailure);
}

function readMetadataFailure(entry: Record<string, unknown>): Unverified[] {
  const error = String(entry.error ?? "unknown error");
  if (entry.reason === "check_failed") return [checkFailed(["metadata"], error)];
  if (entry.reason !== "service_failed") return [];
  if (entry.source === "agency") {
    const service = entry.service === "jalc" ? "jalc" : "doi.org";
    return [agencyFailed(String(entry.agency ?? "the agency"), service, error)];
  }
  const source = entry.source === "pubmed" ? "pubmed" : "crossref";
  const service = entry.service === "doi.org" ? "doi.org" : source;
  return [serviceFailed(source, ["metadata"], error, service)];
}

function partOf({ type }: Pick<CheckFinding, "type">): CheckPart {
  return type.startsWith("metadata_") ? "metadata" : "updates";
}

/** Whether a source answered about a part in this check. */
function hasAnswered(
  source: CheckSource,
  part: CheckPart,
  result: CheckResult,
  { item, metadata }: CheckedReference
): boolean {
  if (!result.checkedSources.includes(source)) return false;
  // The agency of a DOI that Crossref does not hold is asked for the metadata only
  if (source === "agency" && part === "updates") return false;
  // With a DOI, the metadata is compared with the record of Crossref or the agency only
  if (part === "metadata" && (!metadata || (source === "pubmed" && item.DOI))) return false;
  return !(result.unverified ?? []).some(
    (entry) => entry.parts.includes(part) && (!("source" in entry) || entry.source === source)
  );
}

/** A finding of the previous check with the sources that still stand for it; undefined if none does */
function stillStanding(
  finding: CheckFinding,
  result: CheckResult,
  checked: CheckedReference
): CheckFinding | undefined {
  const part = partOf(finding);
  const answered = SOURCES.filter((source) => hasAnswered(source, part, result, checked));

  // Only one source compares the metadata, and any comparison replaces the previous one
  if (part === "metadata" && answered.length > 0) return undefined;

  if (!finding.sources) {
    // Saved by 0.39.0 or before: any source may have found it
    const failed = (result.unverified ?? []).filter((entry) => entry.parts.includes(part));
    const isSettled = answered.length > 0 && !isWorthRetrying({ unverified: failed });
    return isSettled ? undefined : finding;
  }

  const { DOI, PMID } = checked.item;
  const current: Record<CheckSource, string | undefined> = {
    crossref: DOI,
    pubmed: PMID,
    agency: DOI,
  };
  // Of a source whose identifier was removed, which is not asked again, the others decide
  const isRemovedKept = !isAllAnswered(part, answered, result);
  const standing = Object.entries(finding.sources).filter(([name, id]) => {
    const source = name as CheckSource;
    if (answered.includes(source)) return false;
    return current[source] ? isSameId(current[source], id) : isRemovedKept;
  });
  return standing.length > 0 ? withSources(finding, Object.fromEntries(standing)) : undefined;
}

/** Whether every source that the reference has now answered about a part */
function isAllAnswered(part: CheckPart, answered: CheckSource[], result: CheckResult): boolean {
  return (
    answered.length > 0 && !(result.unverified ?? []).some(({ parts }) => parts.includes(part))
  );
}

/** A finding for some of its sources. Its text is that of Crossref if both had it */
function withSources(
  finding: CheckFinding,
  sources: NonNullable<CheckFinding["sources"]>
): CheckFinding {
  const pubmedMessage = PUBMED_MESSAGES[finding.type];
  if (!finding.sources?.crossref || sources.crossref || !pubmedMessage) {
    return { ...finding, sources };
  }
  const { details: _crossrefDetails, ...rest } = finding;
  return { ...rest, message: pubmedMessage, sources };
}

function fromSavedFinding(saved: SavedCheck["findings"][number], checkedAt: string): CheckFinding {
  const sources = readSources(saved.sources);
  return {
    type: saved.type as CheckFinding["type"],
    message: saved.message,
    ...(saved.details && { details: readDetails(saved.details) }),
    ...(sources && { sources }),
    keptFrom: typeof saved.kept_from === "string" ? saved.kept_from : checkedAt,
  };
}

function readSources(value: unknown): CheckFinding["sources"] {
  if (!isObject(value)) return undefined;
  const known = SOURCES.filter((source) => typeof value[source] === "string");
  if (known.length === 0) return undefined;
  return Object.fromEntries(known.map((source) => [source, value[source] as string]));
}

/** Without the lists that a hand-edited file has in another form, as they are shown entry by entry */
function readDetails(saved: Record<string, unknown>): NonNullable<CheckFinding["details"]> {
  const { fieldDiffs, agencyFields, agency, ...others } = mapKeys(saved, toCamelCase);
  const { updatedFields = agencyFields, ...details } = others;
  return {
    ...details,
    ...(typeof agency === "string" && { agency }),
    ...(Array.isArray(updatedFields) && { updatedFields }),
    ...(Array.isArray(fieldDiffs) &&
      fieldDiffs.every(isObject) && { fieldDiffs: fieldDiffs as unknown as FieldDiff[] }),
  } as NonNullable<CheckFinding["details"]>;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function mapKeys(
  record: Record<string, unknown>,
  convert: (key: string) => string
): Record<string, unknown> {
  return Object.fromEntries(Object.entries(record).map(([key, value]) => [convert(key), value]));
}

const toSnakeCase = (key: string) => key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
const toCamelCase = (key: string) =>
  key.replace(/_([a-z])/g, (_match, letter: string) => letter.toUpperCase());
