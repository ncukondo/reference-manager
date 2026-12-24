/**
 * Metadata comparator for classifying differences between local and remote metadata.
 */

import type { RemoteMetadata } from "./crossref-client.js";
import { isAuthorSimilar, isTitleSimilar } from "./metadata-similarity.js";
import {
  type AuthorName,
  isSameAuthors,
  isSameContainerTitle,
  isSameIssued,
  isSameNumber,
  isSamePage,
  isSameText,
  isWithinOneYear,
} from "./notation.js";
import type { FieldDiff } from "./types.js";

export interface MetadataComparisonResult {
  classification: "metadata_mismatch" | "metadata_outdated" | "no_change";
  /** The fields of `fieldDiffs` */
  changedFields: string[];
  /** Real differences */
  fieldDiffs: FieldDiff[];
  /** Fields that both have, written in another way */
  notationDiffs: FieldDiff[];
}

/**
 * Local item fields relevant for metadata comparison.
 */
export interface LocalMetadataFields {
  title?: string;
  author?: Array<{ family?: string; given?: string; literal?: string }>;
  "container-title"?: string;
  type?: string;
  page?: string;
  volume?: string;
  issue?: string;
  issued?: { "date-parts"?: number[][] };
}

/**
 * Map Crossref type to CSL type for comparison.
 */
const CROSSREF_TO_CSL_TYPE: Record<string, string> = {
  "journal-article": "article-journal",
  "book-chapter": "chapter",
  "proceedings-article": "paper-conference",
  "posted-content": "article",
  monograph: "book",
  "edited-book": "book",
  "reference-book": "book",
  report: "report",
  dataset: "dataset",
  dissertation: "thesis",
  "peer-review": "review",
  "book-part": "chapter",
  "reference-entry": "entry",
  component: "article",
};

function normalizeType(type: string | undefined, isCrossref: boolean): string | null {
  if (!type) return null;
  if (isCrossref) return CROSSREF_TO_CSL_TYPE[type] ?? type;
  return type;
}

function formatAuthors(
  authors: Array<{ family?: string; given?: string; literal?: string }> | undefined
): string | null {
  if (!authors || authors.length === 0) return null;
  // A list of one author without a name, stored by earlier versions, is like no author
  return (
    authors.map((a) => a.literal || [a.family, a.given].filter(Boolean).join(", ")).join("; ") ||
    null
  );
}

/** Year, month and day as far as they are known; Crossref gives `[[null]]` for no date */
function datePartsOf(issued: { "date-parts"?: number[][] } | undefined): number[] {
  const parts: (number | null)[] = issued?.["date-parts"]?.[0] ?? [];
  const missing = parts.findIndex((part) => part === null);
  return (missing < 0 ? parts : parts.slice(0, missing)) as number[];
}

function formatDateParts(issued: { "date-parts"?: number[][] } | undefined): string | null {
  return datePartsOf(issued).join("-") || null;
}

/** A field to compare: its two values as they are shown, and whether they differ only in notation */
interface FieldPair extends FieldDiff {
  isNotation: () => boolean;
}

/** A value to show; a blank one is like none */
const textOf = (value: string | undefined): string | null => (value?.trim() ? value : null);

/** The two values of a text field. `isSame` is called with both only if there are both */
function pairOf(
  field: string,
  local: string | undefined,
  remote: string | undefined,
  isSame: (local: string, remote: string) => boolean
): FieldPair {
  const values = { local: textOf(local), remote: textOf(remote) };
  return { field, ...values, isNotation: () => isSame(local ?? "", remote ?? "") };
}

/** Whether both have a value, and it is the same but for the notation */
const isSamePair = ({ local, remote, isNotation }: FieldPair): boolean =>
  local !== null && remote !== null && (local === remote || isNotation());

/** Whether the remote record has a value that is not that of the reference */
const isRealDifference = (pair: FieldPair): boolean => pair.remote !== null && !isSamePair(pair);

function pairFields(
  local: LocalMetadataFields,
  remote: RemoteMetadata,
  localAuthors: AuthorName[]
): FieldPair[] {
  const journal = pairOf(
    "container-title",
    local["container-title"],
    remote.containerTitle,
    isSameContainerTitle
  );
  const page = pairOf("page", local.page, remote.page, isSamePage);
  const volume = pairOf("volume", local.volume, remote.volume, (a, b) =>
    isSameNumber("volume", a, b)
  );
  const issue = pairOf("issue", local.issue, remote.issue, (a, b) => isSameNumber("issue", a, b));
  // Then the dates can be those of the electronic and the printed version
  const isSamePlace = () =>
    isSamePair(volume) &&
    [page, issue].some(isSamePair) &&
    ![page, issue].some(isRealDifference) &&
    (journal.local === null || !isRealDifference(journal));
  const dates = [datePartsOf(local.issued), datePartsOf(remote.issued)] as const;

  return [
    pairOf("title", local.title, remote.title, isSameText),
    {
      field: "author",
      local: formatAuthors(local.author),
      remote: formatAuthors(remote.author),
      isNotation: () => isSameAuthors(localAuthors, remote.author ?? []),
    },
    journal,
    {
      field: "type",
      local: normalizeType(local.type, false),
      remote: normalizeType(remote.type, true),
      isNotation: () => false,
    },
    page,
    volume,
    issue,
    {
      field: "issued",
      local: formatDateParts(local.issued),
      remote: formatDateParts(remote.issued),
      isNotation: () => isSameIssued(...dates) || (isWithinOneYear(...dates) && isSamePlace()),
    },
  ];
}

/**
 * Compare local metadata fields against remote (Crossref) metadata.
 * Classifies differences as metadata_mismatch, metadata_outdated, or no_change. Differences only in
 * notation are apart, and change nothing of this (#209).
 *
 * @param localAuthors - The authors of the reference as they are compared, if they are read in another
 *   way than they are stored
 */
export function compareMetadata(
  local: LocalMetadataFields,
  remote: RemoteMetadata,
  localAuthors: AuthorName[] = local.author ?? []
): MetadataComparisonResult {
  const fieldDiffs: FieldDiff[] = [];
  const notationDiffs: FieldDiff[] = [];
  for (const pair of pairFields(local, remote, localAuthors)) {
    const { isNotation: _isNotation, ...diff } = pair;
    // What the remote record lacks, it cannot correct
    if (diff.remote === null || diff.local === diff.remote) continue;
    (isRealDifference(pair) ? fieldDiffs : notationDiffs).push(diff);
  }
  const changedFields = fieldDiffs.map(({ field }) => field);
  const result = { changedFields, fieldDiffs, notationDiffs };
  if (fieldDiffs.length === 0) return { classification: "no_change", ...result };

  const isSimilar =
    (!changedFields.includes("title") || isTitleSimilar(local.title, remote.title)) &&
    (!changedFields.includes("author") || isAuthorSimilar(localAuthors, remote.author));
  return { classification: isSimilar ? "metadata_outdated" : "metadata_mismatch", ...result };
}
