/**
 * Merge what `ref check` has recorded in `custom.check` (ADR-019, section 3). It can be had again by
 * another check, so it is never a conflict: the later one is taken.
 */

import { isPlainObject } from "../../utils/object.js";
import type { CheckFindingRecord, MergeSide } from "./types.js";

export const CHECK_FIELD = "custom.check";

type Records = Record<MergeSide, unknown>;

const timeOf = (record: unknown): number => {
  const time = isPlainObject(record) ? Date.parse(String(record.checked_at)) : Number.NaN;
  return Number.isNaN(time) ? Number.NEGATIVE_INFINITY : time;
};

/** The side with the later record, or the only one that has any; the library if none is later */
export function chooseCheck({ library, copy }: Records): MergeSide {
  if (library === undefined) return "copy";
  return copy !== undefined && timeOf(copy) > timeOf(library) ? "copy" : "library";
}

function findingsOf(record: unknown): CheckFindingRecord[] {
  if (!isPlainObject(record) || !Array.isArray(record.findings)) return [];
  return record.findings.filter(isPlainObject) as unknown as CheckFindingRecord[];
}

/** The notice of a retraction, or the new version */
function doiOf({ details }: CheckFindingRecord): string | undefined {
  const doi = details?.retraction_doi ?? details?.new_doi;
  return typeof doi === "string" ? doi.toLowerCase() : undefined;
}

function isSameFinding(a: CheckFindingRecord, b: CheckFindingRecord): boolean {
  const [doiOfA, doiOfB] = [doiOf(a), doiOf(b)];
  if (a.type !== b.type) return false;
  // PubMed's has none, and tells of the same as Crossref's
  if (doiOfA === undefined || doiOfB === undefined)
    return doiOfA !== doiOfB || a.message === b.message;
  return doiOfA === doiOfB;
}

/**
 * Findings, such as a retraction, of the record that is not taken and that the other one does not have.
 * Not those about the metadata: they are gone once somebody has corrected it.
 */
export function findDroppedFindings(dropped: unknown, taken: unknown): CheckFindingRecord[] {
  const known = findingsOf(taken);
  return findingsOf(dropped).filter(
    (finding) =>
      !String(finding.type).startsWith("metadata_") &&
      !known.some((other) => isSameFinding(finding, other))
  );
}
