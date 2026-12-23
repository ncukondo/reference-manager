/**
 * Types of the merge of two versions of a library (ADR-019, section 3).
 */

import type { CslItem } from "../../core/csl-json/types.js";
import type { DuplicateType } from "../duplicate/types.js";

/** The library, or the conflict copy that is merged into it */
export type MergeSide = "library" | "copy";

/**
 * What to do about a conflict: take the value of one side, or leave the whole reference as it is in the
 * library, without any change of the copy. That settles all conflicts of the reference.
 */
export type MergeDecision = MergeSide | "leave";

/** A version of the library: what `parseLibraryFile()` returns, for example */
export interface LibraryVersion {
  items: CslItem[];
  /** The uuids that are not in the file but were made up when it was read */
  generatedUuids?: { has(uuid: string): boolean };
}

/** A field that has different values on both sides, and neither is that of the common ancestor */
export interface FieldConflict {
  /** Of the reference in the library */
  uuid: string;
  id: string;
  /** A CSL field, or one key of `custom`, such as `custom.superseded_by` */
  field: string;
  /** Absent on a side that does not have the field */
  base?: unknown;
  library?: unknown;
  copy?: unknown;
  /**
   * Only one side differs from the common ancestor, but that need not be its change: the times of the
   * references say so, or an older backup has another value than the ancestor, so that the side may never
   * have had that of the ancestor
   */
  isUncertain?: true;
  /** The side whose reference was changed last. The clocks of two computers need not agree */
  later?: MergeSide;
  /** Whose value is taken. Absent as long as nobody has decided: the result has the library's */
  resolution?: MergeSide;
}

export interface MergeOptions {
  /**
   * What to do about a conflict; undefined leaves it open. It is asked at most once for each conflict, and not
   * about those of a reference after `leave`. It must give the same answer each time, and must not wait.
   */
  decide?: (conflict: Readonly<FieldConflict>) => MergeDecision | undefined;
  /** What other backups than the base say about a reference, by uuid */
  otherStates?: ReadonlyMap<string, OtherStates>;
}

/**
 * A reference in the backups that are older than the base, as far as it was not as in the base; undefined
 * for one that does not have it. A side that comes from one of these may not have seen the change to the
 * state in the base. If the base does not have the reference: its states in all other backups.
 */
export type OtherStates = readonly (CslItem | undefined)[];

/** A field, tag or attachment, of a reference that both sides have */
interface PartOfReference extends MergedReference {
  field: string;
  /** The tag, or the name of the file; absent for a whole field, and for the folder of the attachments */
  name?: string;
}

/** A value of one side that is not in the result */
export interface DroppedValue extends PartOfReference {
  droppedFrom: MergeSide;
  dropped: unknown;
  /** What the result has instead, from the other side. Absent if the other side does not have the field */
  taken?: unknown;
  /** Both sides had changed the field, or it is not certain that only one had: `decide` has chosen */
  isConflict?: true;
}

/** A value of the result that only one side has: nothing is dropped for it */
export interface FilledValue extends PartOfReference {
  missingFrom: MergeSide;
  taken: unknown;
  /** The other side does not have the field, perhaps as it has removed it, and `decide` has chosen this one */
  isConflict?: true;
}

/** A finding as `ref check` saves it in `custom.check` */
export interface CheckFindingRecord {
  type: string;
  message: string;
  details?: Record<string, unknown>;
  /** When it was found, if it is of an earlier check than the one that has it */
  kept_from?: string;
}

/** An update without effect on the result, such as a correction, as `ref check` saves it */
export interface CheckNoticeRecord {
  type: string;
  message: string;
  doi?: string;
}

/** Both sides have another `custom.check`, or only one has any: the later one is taken, without a conflict */
export interface CheckChoice extends MergedReference {
  takenFrom: MergeSide;
  taken: unknown;
  /** Absent if the other side has none */
  dropped?: unknown;
  /** In the one dropped and not in the one taken. Not those about metadata that has been corrected since */
  droppedFindings: CheckFindingRecord[];
  droppedNotices: CheckNoticeRecord[];
}

/** A tag or attachment that one side does not have. It may have removed it, or never had it: it stays */
export interface KeptElement extends MergedReference {
  field: "custom.tags" | "custom.attachments";
  /** The tag, or the name of the file */
  name: string;
  missingFrom: MergeSide;
}

export interface MergedReference {
  uuid: string;
  /** In the result */
  id: string;
}

export interface UpdatedReference extends MergedReference {
  /** Fields that differ from the library now. Only `custom.timestamp` if nothing else does */
  fields: string[];
  item: CslItem;
}

export interface AddedReference extends MergedReference {
  item: CslItem;
  /** A backup has it, but the common ancestor does not: it may have been removed from the library */
  wasInBackup?: true;
}

export interface RenamedReference extends MergedReference {
  /** Taken by another reference in the result */
  originalId: string;
}

export interface KeptReference extends MergedReference {
  /** The side that does not have the reference */
  removedFrom: MergeSide;
  /**
   * - `changed`: the other side changed it, so it stays, with the changes
   * - `unseen`: an older backup does not have it, or has it with other values, so the side may never have
   *   had it like this
   */
  reason: "changed" | "unseen";
}

export interface LikelyDuplicate extends MergedReference {
  type: DuplicateType;
  existing: MergedReference;
}

/** An attachment that both sides describe differently, such as by another label: the library's stays */
export interface AttachmentDifference extends MergedReference {
  filename: string;
  library: unknown;
  copy: unknown;
}

/** An attachment that one side removed and the other one described anew, so it stays */
export interface KeptAttachment extends MergedReference {
  filename: string;
  removedFrom: MergeSide;
}

/** A `custom.superseded_by` that led somewhere in the library or not at all, and does not lead there now */
export interface SuccessorProblem extends MergedReference {
  /** `missing`: the successor is not in the result; `cycle`: the successors lead back */
  type: "missing" | "cycle";
  /** The uuid in `custom.superseded_by` */
  successor: string;
}

export interface MergeResult {
  /** The merged references: those of the library in their order, then those added from the copy */
  items: CslItem[];
  updated: UpdatedReference[];
  /** From the copy, also those that the library removed and the copy changed */
  added: AddedReference[];
  /** Removed in the copy, and unchanged in the library */
  removed: MergedReference[];
  /** In the copy, unchanged since the common ancestor, but removed from the library: not added */
  omitted: MergedReference[];
  kept: KeptReference[];
  /** Added references that got another id. Mostly from the copy */
  renamed: RenamedReference[];
  /**
   * In the library only, and not in the common ancestor. They stay: they were added here, or, without
   * a common ancestor or with an old one, removed in the copy
   */
  onlyInLibrary: MergedReference[];
  duplicates: LikelyDuplicate[];
  attachmentDifferences: AttachmentDifference[];
  keptAttachments: KeptAttachment[];
  /** Those that the library did not have before */
  successorProblems: SuccessorProblem[];
  keptElements: KeptElement[];
  /** Every value of either side that is not in the result, except of conflicts that are not decided */
  droppedValues: DroppedValue[];
  /** Every value that only one side has, and that is in the result */
  filledValues: FilledValue[];
  checks: CheckChoice[];
  /** Both sides have the same, but `custom.timestamp` differs: the later one is taken */
  timeOnly: MergedReference[];
  /** The copy has another uuid or `created_at`: that of the library stays */
  otherIdentity: MergedReference[];
  /**
   * Those that `decide` has left as they are in the library. Their conflicts are resolved for the library, and
   * all that the copy has otherwise is in `droppedValues`, `filledValues` and `checks`
   */
  leftReferences: MergedReference[];
  /** All conflicts, decided or not */
  conflicts: FieldConflict[];
}
