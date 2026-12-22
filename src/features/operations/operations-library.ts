/**
 * OperationsLibrary class
 *
 * What CLI commands work with: wraps a `Library`, passes on its methods, and implements high-level
 * operations (search, list, cite, import) using operation functions.
 */

import type { CitationConfig } from "../../config/schema.js";
import type { CslItem } from "../../core/csl-json/types.js";
import type { FileSteps, FindOptions, LibraryDraft } from "../../core/library-interface.js";
import type { Library } from "../../core/library.js";
import type { AddReferencesOptions, AddReferencesResult } from "./add.js";
import type {
  AddAttachmentOptions,
  AddAttachmentResult,
  DetachAttachmentOptions,
  DetachAttachmentResult,
  GetAttachmentOptions,
  GetAttachmentResult,
  ListAttachmentsOptions,
  ListAttachmentsResult,
  OpenAttachmentOptions,
  OpenAttachmentResult,
  SyncAttachmentOptions,
  SyncAttachmentResult,
} from "./attachments/index.js";
import type { CheckOperationOptions, CheckOperationResult } from "./check.js";
import type { CiteOperationOptions, CiteResult } from "./cite.js";
import type { ListOptions, ListResult } from "./list.js";
import type { SearchOperationOptions, SearchResult } from "./search.js";

/** Options for import operation: the same as for add */
export type ImportOptions = AddReferencesOptions;

/** Result of import operation */
export type ImportResult = AddReferencesResult;

/**
 * OperationsLibrary wraps a `Library`. CLI commands work with it.
 */
export class OperationsLibrary {
  constructor(
    private readonly library: Library,
    private readonly citationConfig?: CitationConfig
  ) {}

  // Library delegation

  find(identifier: string, options?: FindOptions): Promise<CslItem | undefined> {
    return this.library.find(identifier, options);
  }

  getAll(): Promise<CslItem[]> {
    return this.library.getAll();
  }

  write<T>(change: (draft: LibraryDraft) => T, steps?: FileSteps<T>): Promise<T> {
    return this.library.write(change, steps);
  }

  // High-level operations

  async search(options: SearchOperationOptions): Promise<SearchResult> {
    const { searchReferences } = await import("./search.js");
    return searchReferences(this.library, options);
  }

  async list(options?: ListOptions): Promise<ListResult> {
    const { listReferences } = await import("./list.js");
    return listReferences(this.library, options ?? {});
  }

  async cite(options: CiteOperationOptions): Promise<CiteResult> {
    const { citeReferences } = await import("./cite.js");
    // Merge citation config defaults with explicit options
    const defaultStyle = options.defaultStyle ?? this.citationConfig?.defaultStyle;
    const cslDirectory = options.cslDirectory ?? this.citationConfig?.cslDirectory;
    const mergedOptions: CiteOperationOptions = {
      ...options,
      ...(defaultStyle !== undefined && { defaultStyle }),
      ...(cslDirectory !== undefined && { cslDirectory }),
    };
    return citeReferences(this.library, mergedOptions);
  }

  async import(inputs: string[], options?: ImportOptions): Promise<ImportResult> {
    const { addReferences } = await import("./add.js");
    return addReferences(inputs, this.library, options ?? {});
  }

  async check(options: CheckOperationOptions): Promise<CheckOperationResult> {
    const { checkReferences } = await import("./check.js");
    return checkReferences(this.library, options);
  }

  // Attachment operations

  async attachAdd(options: AddAttachmentOptions): Promise<AddAttachmentResult> {
    const { addAttachment } = await import("./attachments/index.js");
    return addAttachment(this.library, options);
  }

  async attachList(options: ListAttachmentsOptions): Promise<ListAttachmentsResult> {
    const { listAttachments } = await import("./attachments/index.js");
    return listAttachments(this.library, options);
  }

  async attachGet(options: GetAttachmentOptions): Promise<GetAttachmentResult> {
    const { getAttachment } = await import("./attachments/index.js");
    return getAttachment(this.library, options);
  }

  async attachDetach(options: DetachAttachmentOptions): Promise<DetachAttachmentResult> {
    const { detachAttachment } = await import("./attachments/index.js");
    return detachAttachment(this.library, options);
  }

  async attachSync(options: SyncAttachmentOptions): Promise<SyncAttachmentResult> {
    const { syncAttachments } = await import("./attachments/index.js");
    return syncAttachments(this.library, options);
  }

  async attachOpen(options: OpenAttachmentOptions): Promise<OpenAttachmentResult> {
    const { openAttachment } = await import("./attachments/index.js");
    return openAttachment(this.library, options);
  }
}
