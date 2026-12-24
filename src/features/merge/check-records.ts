/**
 * Merge what `ref check` has recorded in `custom.check` (ADR-019, section 3). It can be had again by
 * another check, so it is never a conflict: the later one is taken.
 */

import type { CslItem } from "../../core/csl-json/types.js";
import { isPlainObject } from "../../utils/object.js";
import { fieldsOf, isSameValue } from "./fields.js";
import type { CheckFindingRecord, CheckNoticeRecord, MergeSide } from "./types.js";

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

function listOf<T>(record: unknown, key: "findings" | "notices"): T[] {
  const list = isPlainObject(record) ? record[key] : undefined;
  return Array.isArray(list) ? (list.filter(isPlainObject) as T[]) : [];
}

const fold = (value: unknown) => (typeof value === "string" ? value.toLowerCase() : undefined);

/** The DOI and PMID that a record is about. Those saved by 0.39.0 or before do not tell */
function identifiersOf(record: unknown): Record<string, unknown> | undefined {
  const identifiers = isPlainObject(record) ? record.identifiers : undefined;
  return isPlainObject(identifiers) ? identifiers : undefined;
}

/**
 * Whether two checks were of the same work, as far as is known: what both have of DOI and PMID is the
 * same, and that is at least one.
 */
function areOfSameWork(a: unknown, b: unknown): boolean {
  const [ofA, ofB] = [identifiersOf(a), identifiersOf(b)];
  if (!ofA || !ofB) return true;
  const common = ["DOI", "PMID"].filter((key) => ofA[key] && ofB[key]);
  return common.length > 0 && common.every((key) => fold(ofA[key]) === fold(ofB[key]));
}

/** The notice of a retraction, or the new version */
const doiOf = ({ details }: CheckFindingRecord) =>
  fold(details?.retraction_doi ?? details?.new_doi);

function isSameFinding(a: CheckFindingRecord, b: CheckFindingRecord): boolean {
  const [doiOfA, doiOfB] = [doiOf(a), doiOf(b)];
  if (a.type !== b.type) return false;
  // PubMed's has none, and tells of the same as Crossref's
  if (doiOfA === undefined || doiOfB === undefined)
    return doiOfA !== doiOfB || a.message === b.message;
  return doiOfA === doiOfB;
}

const isSameNotice = (a: CheckNoticeRecord, b: CheckNoticeRecord) =>
  a.type === b.type && fold(a.doi) === fold(b.doi);

const isAboutMetadata = ({ type }: CheckFindingRecord) => String(type).startsWith("metadata_");

/** `agency_fields`: of a comparison with the record of another agency than Crossref (#194) */
const fieldsNamedBy = ({ details }: CheckFindingRecord): string[] => {
  const named = details?.updated_fields ?? details?.agency_fields;
  return Array.isArray(named) ? named.map(String) : [];
};

/** Whether another finding about the metadata replaces it: it is of a later comparison, or names all its fields */
function isReplacedBy(finding: CheckFindingRecord, later: CheckFindingRecord): boolean {
  if (!isAboutMetadata(later)) return false;
  const named = fieldsNamedBy(later);
  return (
    later.kept_from === undefined || fieldsNamedBy(finding).every((name) => named.includes(name))
  );
}

/**
 * Whether a finding about the metadata need not be told if the later check does not have it: all the fields that
 * it names, or without names any CSL field, are not in the result as they were, or the result has another DOI
 * or PMID. Otherwise the later check need not have compared them: with `--no-metadata`, which it does not
 * record, or as a service failed.
 */
function isCorrected(
  record: unknown,
  finding: CheckFindingRecord,
  { checked, merged }: { checked: CslItem; merged: CslItem }
): boolean {
  const { DOI, PMID } = merged;
  if (!areOfSameWork(record, { identifiers: { DOI, PMID } })) return true;
  const [before, after] = [fieldsOf(checked), fieldsOf(merged)];
  const isChanged = (field: string) => !isSameValue(field, before.get(field), after.get(field));
  const named = fieldsNamedBy(finding);
  if (named.length > 0) return named.every(isChanged);
  return [...new Set([...before.keys(), ...after.keys()])].some(
    (field) => field !== "id" && !field.startsWith("custom.") && isChanged(field)
  );
}

/**
 * What the record that is not taken has found, such as a retraction, and the other one does not have.
 *
 * @param records - `dropped` is absent if only one side has a record
 * @param items - The reference as the side of the dropped record has it, and in the result
 */
export function findDroppedFindings(
  { dropped, taken }: { dropped: unknown; taken: unknown },
  items: { checked: CslItem; merged: CslItem }
): { droppedFindings: CheckFindingRecord[]; droppedNotices: CheckNoticeRecord[] } {
  const isSameWork = areOfSameWork(dropped, taken);
  const known = {
    findings: isSameWork ? listOf<CheckFindingRecord>(taken, "findings") : [],
    notices: isSameWork ? listOf<CheckNoticeRecord>(taken, "notices") : [],
  };
  const isSettled = (finding: CheckFindingRecord) =>
    isAboutMetadata(finding)
      ? known.findings.some((other) => isReplacedBy(finding, other)) ||
        isCorrected(dropped, finding, items)
      : known.findings.some((other) => isSameFinding(finding, other));
  return {
    droppedFindings: listOf<CheckFindingRecord>(dropped, "findings").filter(
      (finding) => !isSettled(finding)
    ),
    droppedNotices: listOf<CheckNoticeRecord>(dropped, "notices").filter(
      (notice) => !known.notices.some((other) => isSameNotice(notice, other))
    ),
  };
}
