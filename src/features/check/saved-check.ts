/**
 * The result of a check as saved in `custom.check`, and what of the previous one stays when a source
 * did not answer (#192). See spec/features/check.md "What Is Kept of the Previous Check".
 */
import type { CslItem } from "../../core/csl-json/types.js";
import type { CheckFinding, CheckPart, CheckResult, CheckSource } from "./types.js";
import { isWorthRetrying } from "./unverified.js";

type SavedCheck = NonNullable<NonNullable<CslItem["custom"]>["check"]>;

/** What was checked: the reference as it was read, and whether its metadata was to be compared */
export interface CheckedReference {
  item: CslItem;
  metadata: boolean;
}

const SOURCES: CheckSource[] = ["crossref", "pubmed"];

/** Most severe first */
const SEVERITY = [
  "retracted",
  "concern",
  "version_changed",
  "metadata_mismatch",
  "metadata_outdated",
];

/** The type of the most severe finding; undefined if there is none */
export function mostSevereType(findings: Pick<CheckFinding, "type">[]): string | undefined {
  const rank = (type: string) =>
    SEVERITY.includes(type) ? SEVERITY.indexOf(type) : SEVERITY.length;
  return findings.map(({ type }) => type).sort((a, b) => rank(a) - rank(b))[0];
}

/** Convert a check result to the custom.check field of a reference. */
export function toSavedCheck(result: CheckResult): SavedCheck {
  return {
    checked_at: result.checkedAt,
    status:
      result.status === "warning" ? (mostSevereType(result.findings) ?? "warning") : result.status,
    findings: result.findings.map((f) => ({
      type: f.type,
      message: f.message,
      ...(f.details ? { details: mapKeys(f.details, toSnakeCase) } : {}),
      ...(f.sources && { sources: f.sources }),
      ...(f.keptFrom !== undefined && { kept_from: f.keptFrom }),
    })),
    ...(result.unverified && { unverified: result.unverified }),
  };
}

/** Whether something failed in the saved check, so that it is no reason to skip the next one. */
export function hasSavedFailure(saved: SavedCheck): boolean {
  const { unverified } = saved;
  if (!Array.isArray(unverified)) return false;
  return isWorthRetrying({ unverified: unverified.filter(isObject) as never });
}

/**
 * Add to a result the findings of the previous check that this one could neither confirm nor refute.
 */
export function withPreviousFindings(
  result: CheckResult,
  previous: SavedCheck | undefined,
  checked: CheckedReference
): CheckResult {
  const kept = (previous?.findings ?? []).flatMap((saved) => {
    const finding = fromSavedFinding(saved, previous?.checked_at ?? "");
    return stillStanding(finding, result, checked) ?? [];
  });
  if (kept.length === 0) return result;
  return { ...result, status: "warning", findings: [...result.findings, ...kept] };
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
  // With a DOI, the metadata is compared with Crossref's record only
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

  const sources = Object.fromEntries(
    Object.entries(finding.sources).filter(
      ([source, id]) =>
        !answered.includes(source as CheckSource) &&
        !isFoundAgain(finding, source as CheckSource, result) &&
        isSameWork(source as CheckSource, id, checked.item)
    )
  );
  return Object.keys(sources).length > 0 ? { ...finding, sources } : undefined;
}

/** The source could be read in part only, but has the finding again */
function isFoundAgain({ type }: CheckFinding, source: CheckSource, result: CheckResult): boolean {
  return result.findings.some((finding) => finding.type === type && finding.sources?.[source]);
}

/** Whether the reference still has the identifier that the source was asked about, or none */
function isSameWork(source: CheckSource, id: string, item: CslItem): boolean {
  const current = source === "crossref" ? item.DOI : item.PMID;
  return !current || current.toLowerCase() === id.toLowerCase();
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
  const { fieldDiffs, updatedFields, ...details } = mapKeys(saved, toCamelCase);
  return {
    ...details,
    ...(Array.isArray(updatedFields) && { updatedFields }),
    ...(Array.isArray(fieldDiffs) && fieldDiffs.every(isObject) && { fieldDiffs }),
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
