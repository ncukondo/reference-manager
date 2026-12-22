/**
 * Attachment detach operation
 */

import { stat, unlink } from "node:fs/promises";
import { join } from "node:path";
import type { IdentifierType, LibraryAccess } from "../../../core/library-interface.js";
import { deleteDirectoryIfEmpty } from "../../attachments/directory-manager.js";
import type { AttachmentFile } from "../../attachments/types.js";
import { describeAttachmentsProblem, updateAttachments } from "./save.js";

/**
 * Options for detachAttachment operation
 */
export interface DetachAttachmentOptions {
  /** Reference identifier */
  identifier: string;
  /** Filename to detach */
  filename?: string;
  /** Detach by role instead of filename */
  role?: string;
  /** Detach all files of the role */
  all?: boolean;
  /** Delete file from disk */
  removeFiles?: boolean;
  /** Identifier type */
  idType?: IdentifierType;
  /** Base directory for attachments */
  attachmentsDirectory: string;
}

/**
 * Result of detachAttachment operation
 */
export interface DetachAttachmentResult {
  success: boolean;
  detached: string[];
  deleted: string[];
  directoryDeleted?: boolean;
  error?: string;
}

/**
 * Find files to detach
 */
function findFilesToDetach(
  files: AttachmentFile[],
  filename?: string,
  role?: string,
  all?: boolean
): AttachmentFile[] {
  if (filename) {
    const file = files.find((f) => f.filename === filename);
    return file ? [file] : [];
  }

  if (role && all) {
    return files.filter((f) => f.role === role);
  }

  return [];
}

/**
 * Delete files from disk
 */
async function deleteFiles(dirPath: string, filenames: string[]): Promise<string[]> {
  const deleted: string[] = [];

  for (const filename of filenames) {
    try {
      await unlink(join(dirPath, filename));
      deleted.push(filename);
    } catch {
      // Ignore errors (file might not exist on disk)
    }
  }

  return deleted;
}

/**
 * Try to delete directory if empty
 */
async function tryDeleteEmptyDirectory(dirPath: string): Promise<boolean> {
  try {
    await deleteDirectoryIfEmpty(dirPath);
    // Check if directory was actually deleted
    try {
      await stat(dirPath);
      return false;
    } catch {
      return true;
    }
  } catch {
    return false;
  }
}

/**
 * Build error result
 */
function errorResult(error: string): DetachAttachmentResult {
  return { success: false, detached: [], deleted: [], error };
}

/**
 * Detach an attachment from a reference
 */
export async function detachAttachment(
  library: LibraryAccess,
  options: DetachAttachmentOptions
): Promise<DetachAttachmentResult> {
  const {
    identifier,
    filename,
    role,
    all = false,
    removeFiles = false,
    idType = "id",
    attachmentsDirectory,
  } = options;

  // Validate options
  if (!filename && !role) {
    return errorResult("Either filename or role must be specified");
  }

  // Find reference
  const item = await library.find(identifier, { idType });
  if (!item) {
    return errorResult(`Reference '${identifier}' not found`);
  }

  // Get attachments
  const attachments = item.custom?.attachments;
  if (!attachments || attachments.files.length === 0) {
    return errorResult(`No attachments for reference '${identifier}'`);
  }

  // Find files to detach
  const filesToDetach = findFilesToDetach(attachments.files, filename, role, all);

  if (filesToDetach.length === 0) {
    if (filename) {
      return errorResult(`Attachment '${filename}' not found`);
    }
    return errorResult(`No ${role} attachments found`);
  }

  const detachedFilenames = filesToDetach.map((f) => f.filename);
  const dirPath = join(attachmentsDirectory, attachments.directory);

  // Remove the entries from the list as it is now: another command may have added others
  const saved = await updateAttachments(library, item, (current) => {
    const remaining = current?.files.filter((f) => !detachedFilenames.includes(f.filename)) ?? [];
    if (!current || remaining.length === current.files.length) {
      return { attachments: current, result: remaining.length };
    }
    const attachments = remaining.length > 0 ? { ...current, files: remaining } : undefined;
    return { attachments, result: remaining.length };
  });
  // If the reference was removed meanwhile, there is no entry left either. Files are deleted only
  // after the list no longer names them, so a refused change deletes nothing
  if (saved.problem === "ambiguous") {
    return errorResult(describeAttachmentsProblem(identifier, saved));
  }

  const deletedFiles = removeFiles ? await deleteFiles(dirPath, detachedFilenames) : [];

  // Try to delete directory if empty and files were deleted
  const directoryDeleted =
    removeFiles && !saved.result ? await tryDeleteEmptyDirectory(dirPath) : false;

  return {
    success: true,
    detached: detachedFilenames,
    deleted: deletedFiles,
    directoryDeleted,
  };
}
