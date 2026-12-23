/**
 * Merge two versions of a library, such as the library and a conflict copy of a sync client, from their
 * common ancestor (ADR-019).
 */

export type {
  AddedReference,
  AttachmentDifference,
  FieldConflict,
  KeptAttachment,
  KeptReference,
  LibraryVersion,
  LikelyDuplicate,
  MergedReference,
  MergeOptions,
  MergeResult,
  MergeSide,
  RenamedReference,
  SuccessorProblem,
  UncertainChange,
  UpdatedReference,
} from "./types.js";

export { mergeLibraries, openConflicts } from "./merge-libraries.js";
export { IdTakenTwiceError, RepeatedIdentifierError } from "./match.js";
