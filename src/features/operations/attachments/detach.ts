/**
 * Attachment detach operation
 */

import { stat } from "node:fs/promises";
import { join } from "node:path";
import type { CslItem } from "../../../core/csl-json/types.js";
import type { IdentifierType, LibraryAccess } from "../../../core/library-interface.js";
import {
  type KeptAttachment,
  type UnverifiedAttachment,
  cleanUpAttachments,
} from "../../attachments/cleanup.js";
import type { AttachmentFile } from "../../attachments/types.js";
import { checkingTheCurrentLibrary } from "./current-library.js";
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
  /** Files beside the library file are never deleted */
  libraryPath?: string;
  /** Backups are never deleted */
  backupDirectory?: string;
}

/**
 * Result of detachAttachment operation
 */
export interface DetachAttachmentResult {
  success: boolean;
  detached: string[];
  deleted: string[];
  /** Detached files that were to be deleted and are still there, with the reason */
  kept?: KeptAttachment[];
  /** Detached files that were to be deleted and could not be confirmed, with the reason */
  unverified?: UnverifiedAttachment[];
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

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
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
  const { identifier, filename, role, all = false, removeFiles = false, idType = "id" } = options;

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
  if (!removeFiles) {
    return { success: true, detached: detachedFilenames, deleted: [] };
  }
  return {
    success: true,
    detached: detachedFilenames,
    ...(await deleteDetachedFiles(item, attachments.directory, filesToDetach, options, library)),
  };
}

/**
 * Delete detached files with the checks of `remove` (#137), against the library as it is now:
 * another command may have recorded a file of that name again meanwhile (ADR-018, section 4).
 */
async function deleteDetachedFiles(
  item: CslItem,
  directory: string,
  files: AttachmentFile[],
  { attachmentsDirectory, libraryPath = "", backupDirectory = "" }: DetachAttachmentOptions,
  library: LibraryAccess
): Promise<Pick<DetachAttachmentResult, "deleted" | "kept" | "unverified" | "directoryDeleted">> {
  const filenames = files.map((f) => f.filename);
  const detached = { ...item, custom: { ...item.custom, attachments: { directory, files } } };
  // The reference itself counts only if it records one of the files again
  const isLeftOut = (other: CslItem) =>
    isSameReference(other, item) &&
    !other.custom?.attachments?.files.some((f) => filenames.includes(f.filename));
  const result = await cleanUpAttachments(detached as CslItem, {
    locations: { attachmentsDirectory, libraryPath, backupDirectory },
    deleteFiles: true,
    ...checkingTheCurrentLibrary(library, isLeftOut),
  });
  const isDetached = (file: { filename: string }) => filenames.includes(file.filename);
  return {
    deleted: result?.deleted ?? [],
    kept: result?.kept.filter(isDetached) ?? [],
    unverified: result?.unverified.filter(isDetached) ?? [],
    directoryDeleted: !(await exists(join(attachmentsDirectory, directory))),
  };
}

function isSameReference(a: CslItem, b: CslItem): boolean {
  const uuid = b.custom?.uuid;
  return uuid ? a.custom?.uuid === uuid : a.id === b.id;
}
