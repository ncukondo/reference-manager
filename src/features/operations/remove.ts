import type { CslItem } from "../../core/csl-json/types.js";
import type { ILibrary, IdentifierType } from "../../core/library-interface.js";
import { type AttachmentCleanupResult, cleanUpAttachments } from "../attachments/cleanup.js";
import type { FulltextType } from "../fulltext/index.js";
import { extensionToFormat, findFulltextFiles } from "./fulltext-adapter/index.js";

/**
 * Options for removeReference operation
 */
export interface RemoveOperationOptions {
  /** Reference ID or UUID */
  identifier: string;
  /** Identifier type: 'id' (default), 'uuid', 'doi', 'pmid', or 'isbn' */
  idType?: IdentifierType;
  /** Base directory for attachments. Without it, attachments are neither deleted nor reported */
  attachmentsDirectory?: string;
  /** Delete the attached files, whatever their role (default: keep and report them) */
  deleteAttachments?: boolean;
}

/**
 * Result of removeReference operation
 */
export interface RemoveResult {
  /** Whether the reference was removed */
  removed: boolean;
  /** The removed item (if found and removal succeeded) */
  removedItem?: CslItem;
  /** Deleted and remaining attachment files (only if there were any on disk) */
  attachments?: AttachmentCleanupResult;
}

/**
 * Get fulltext attachment types from a CSL item.
 */
export function getFulltextAttachmentTypes(item: CslItem): FulltextType[] {
  const types: FulltextType[] = [];

  // Check attachments structure
  const attachments = item.custom?.attachments;
  const fulltextFiles = findFulltextFiles(attachments);
  for (const file of fulltextFiles) {
    const ext = file.filename.split(".").pop()?.toLowerCase();
    const format = ext ? extensionToFormat(ext) : undefined;
    if (format && !types.includes(format)) {
      types.push(format);
    }
  }

  return types;
}

/**
 * Remove a reference from the library, save, and then delete or report its attachments.
 *
 * Works on the files itself, so the result is the same whether `library` is local or a client of
 * the HTTP server (which listens on this machine only).
 *
 * @param library - The library to remove from
 * @param options - Remove options including identifier and lookup method
 * @returns Result indicating success, the removed item and what became of its attachments
 */
export async function removeReference(
  library: ILibrary,
  options: RemoveOperationOptions
): Promise<RemoveResult> {
  const { identifier, idType = "id", attachmentsDirectory, deleteAttachments = false } = options;

  const { removed, removedItem } = await library.remove(identifier, { idType });
  if (!removed) {
    return { removed: false };
  }

  // Files cannot be brought back, so they are touched only once the removal is on disk
  await library.save();

  if (!removedItem) {
    return { removed: true };
  }
  const attachments =
    attachmentsDirectory !== undefined
      ? await cleanUpAttachments(removedItem, {
          attachmentsDirectory,
          deleteFiles: deleteAttachments,
          getOtherItems: () => library.getAll(),
        })
      : undefined;
  return { removed: true, removedItem, ...(attachments && { attachments }) };
}
