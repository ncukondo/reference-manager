/**
 * Fulltext detach operation
 *
 * Uses attachments system internally with role='fulltext'.
 */

import type { IdentifierType, LibraryAccess } from "../../../core/library-interface.js";
import type { AttachmentFile, Attachments } from "../../attachments/types.js";
import { detachAttachment } from "../attachments/detach.js";
import {
  type FulltextFormat,
  extensionToFormat,
  findFulltextFile,
  findFulltextFiles,
} from "../fulltext-adapter/index.js";

/**
 * Fulltext type (matches existing FulltextType for backward compatibility)
 */
export type FulltextType = FulltextFormat;

/**
 * Options for fulltextDetach operation
 */
export interface FulltextDetachOptions {
  /** Reference identifier (id or uuid) */
  identifier: string;
  /** Specific type to detach (pdf or markdown) */
  type?: FulltextType | undefined;
  /** Delete the file from disk */
  removeFiles?: boolean | undefined;
  /** Identifier type: 'id' (default), 'uuid', 'doi', 'pmid', or 'isbn' */
  idType?: IdentifierType | undefined;
  /** Directory for attachments (replaces fulltextDirectory) */
  fulltextDirectory: string;
}

/**
 * Result of fulltextDetach operation
 */
export interface FulltextDetachResult {
  success: boolean;
  detached?: FulltextType[];
  deleted?: FulltextType[];
  /** Each file detached; a list written by an earlier version may have two of a format */
  files?: DetachedFulltext[];
  error?: string;
}

/** A fulltext file that was detached */
export interface DetachedFulltext {
  type: FulltextType;
  filename: string;
  /** Whether the file was deleted too */
  deleted: boolean;
}

/**
 * Determine which files to detach based on type option
 */
function getFilesToDetach(
  attachments: Attachments | undefined,
  type: FulltextType | undefined
): AttachmentFile[] {
  if (type) {
    const file = findFulltextFile(attachments, type);
    return file ? [file] : [];
  }
  return findFulltextFiles(attachments);
}

/**
 * Perform detach operations for each file
 */
async function detachFiles(
  library: LibraryAccess,
  files: AttachmentFile[],
  identifier: string,
  removeFiles: boolean | undefined,
  idType: IdentifierType,
  fulltextDirectory: string
): Promise<DetachedFulltext[]> {
  const detached: DetachedFulltext[] = [];

  for (const file of files) {
    const result = await detachAttachment(library, {
      identifier,
      filename: file.filename,
      removeFiles: removeFiles ?? false,
      idType,
      attachmentsDirectory: fulltextDirectory,
    });

    if (result.success) {
      const ext = file.filename.split(".").pop() || "";
      const format = extensionToFormat(ext);
      if (format) {
        detached.push({
          type: format,
          filename: file.filename,
          deleted: result.deleted.length > 0,
        });
      }
    }
  }

  return detached;
}

/**
 * Build result from detach operations
 */
function buildResult(files: DetachedFulltext[], identifier: string): FulltextDetachResult {
  if (files.length === 0) {
    return { success: false, error: `Failed to detach fulltext from '${identifier}'` };
  }

  const detached = files.map((f) => f.type);
  const deleted = files.filter((f) => f.deleted).map((f) => f.type);
  const result: FulltextDetachResult = { success: true, detached, files };
  if (deleted.length > 0) {
    result.deleted = deleted;
  }
  return result;
}

/**
 * Detach fulltext file(s) from a reference.
 *
 * @param library - The library containing the reference
 * @param options - Detach options
 * @returns Result of the detach operation
 */
export async function fulltextDetach(
  library: LibraryAccess,
  options: FulltextDetachOptions
): Promise<FulltextDetachResult> {
  const { identifier, type, removeFiles, idType = "id", fulltextDirectory } = options;

  // Find reference first to check for fulltext files
  const item = await library.find(identifier, { idType });
  if (!item) {
    return { success: false, error: `Reference '${identifier}' not found` };
  }

  // Get attachments metadata
  const attachments = item.custom?.attachments;

  // Find fulltext files
  const fulltextFiles = findFulltextFiles(attachments);
  if (fulltextFiles.length === 0) {
    return { success: false, error: `No fulltext attached to '${identifier}'` };
  }

  // Determine which files to detach
  const filesToDetach = getFilesToDetach(attachments, type);

  if (filesToDetach.length === 0) {
    return { success: false, error: `No ${type} fulltext attached to '${identifier}'` };
  }

  // Perform detach operations
  const files = await detachFiles(
    library,
    filesToDetach,
    identifier,
    removeFiles,
    idType,
    fulltextDirectory
  );

  return buildResult(files, identifier);
}
