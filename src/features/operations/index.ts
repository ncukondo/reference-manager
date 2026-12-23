/**
 * Operations module exports
 */

// OperationsLibrary class and its types
export {
  OperationsLibrary,
  type ImportOptions,
  type ImportResult,
} from "./operations-library.js";

// Re-export operation types for convenience
export type { SearchOperationOptions, SearchResult } from "./search.js";
export type { ListOptions, ListResult } from "./list.js";
export type { CheckOperationOptions, CheckOperationResult, CheckProgress } from "./check.js";
export type { CiteOperationOptions, CiteResult, CiteItemResult } from "./cite.js";
export type { AddReferencesOptions, AddReferencesResult } from "./add.js";

// Attachment operation types
export type {
  AddAttachmentOptions,
  AddAttachmentResult,
  ListAttachmentsOptions,
  ListAttachmentsResult,
  GetAttachmentOptions,
  GetAttachmentResult,
  DetachAttachmentOptions,
  DetachAttachmentResult,
  SyncAttachmentOptions,
  SyncAttachmentResult,
  OpenAttachmentOptions,
  OpenAttachmentResult,
} from "./attachments/index.js";

// JSON output types and formatters
export type {
  AddJsonOutput,
  RemoveJsonOutput,
  UpdateJsonOutput,
} from "./json-output.js";
export {
  formatAddJsonOutput,
  formatRemoveJsonOutput,
  formatUpdateJsonOutput,
} from "./json-output.js";
