/**
 * Merge two versions of a library, such as the library and a conflict copy of a sync client, from their
 * common ancestor (ADR-019).
 */

export type {
  AddedReference,
  AttachmentDifference,
  CheckChoice,
  CheckFindingRecord,
  CheckNoticeRecord,
  DroppedValue,
  FieldConflict,
  FilledValue,
  KeptAttachment,
  KeptElement,
  KeptReference,
  LibraryVersion,
  LikelyDuplicate,
  MergeDecision,
  MergedReference,
  MergeOptions,
  MergeResult,
  MergeSide,
  OtherStates,
  RenamedReference,
  SuccessorProblem,
  UpdatedReference,
} from "./types.js";

export { hasDrops, mergeLibraries, openConflicts } from "./merge-libraries.js";
export { IdTakenTwiceError, RepeatedIdentifierError } from "./match.js";
