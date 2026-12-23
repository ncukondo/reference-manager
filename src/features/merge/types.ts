/**
 * Types of the merge of two versions of a library (ADR-019, section 3).
 */

import type { CslItem } from "../../core/csl-json/types.js";
import type { DuplicateType } from "../duplicate/types.js";

/** The library, or the conflict copy that is merged into it */
export type MergeSide = "library" | "copy";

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
   * Only one side differs from the common ancestor, but the times of the references say that this need
   * not be its change: the ancestor may be too new or too old for this reference
   */
  isUncertain?: true;
  /** The side whose reference was changed last. The clocks of two computers need not agree */
  later?: MergeSide;
  /** Whose value is taken. Absent as long as nobody has decided: the result has the library's */
  resolution?: MergeSide;
}

export interface MergeOptions {
  /**
   * Whose value to take for a conflict; undefined leaves it open. It is asked once for each conflict,
   * must give the same answer each time, and must not wait.
   */
  decide?: (conflict: Readonly<FieldConflict>) => MergeSide | undefined;
  /**
   * References, by uuid, as states between the base and the two sides have them, from which a side may
   * come as well as from the base. They tell of changes that a side may have undone: these are reported
   * in `uncertainChanges`.
   */
  laterStates?: ReadonlyMap<string, readonly CslItem[]>;
}

/** A change that was taken although the other side may have undone it */
export interface UncertainChange extends MergedReference {
  field: string;
  /** The side that has the change */
  from: MergeSide;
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
}

export interface RenamedReference extends MergedReference {
  /** Taken by another reference in the result */
  originalId: string;
}

export interface KeptReference extends MergedReference {
  /** The side that removed the reference. The other one changed it, so it stays, with the changes */
  removedFrom: MergeSide;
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
  uncertainChanges: UncertainChange[];
  /** All conflicts, decided or not */
  conflicts: FieldConflict[];
}
