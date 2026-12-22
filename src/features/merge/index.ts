/**
 * Merge two versions of a library, such as the library and a conflict copy of a sync client, from their
 * common ancestor (ADR-019).
 */

export type {
  AddedReference,
  AttachmentDifference,
  FieldConflict,
  KeptReference,
  LibraryVersion,
  LikelyDuplicate,
  MergedReference,
  MergeOptions,
  MergeResult,
  MergeSide,
  RenamedReference,
  UpdatedReference,
} from "./types.js";

export { mergeLibraries, openConflicts } from "./merge-libraries.js";
export { RepeatedIdentifierError } from "./match.js";
