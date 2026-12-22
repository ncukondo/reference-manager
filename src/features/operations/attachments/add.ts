/**
 * Attachment add operation
 */

import { lstat, rename, rmdir, stat, unlink } from "node:fs/promises";
import { extname, join } from "node:path";
import type { CslItem } from "../../../core/csl-json/types.js";
import type { FileSteps, IdentifierType, LibraryAccess } from "../../../core/library-interface.js";
import { generateDirectoryName } from "../../attachments/directory.js";
import {
  FilesNotAnsweringError,
  TimeLimit,
  copyIntoFolder,
  isSameFile,
  renameIfFree,
} from "../../attachments/file-steps.js";
import { generateFilename } from "../../attachments/filename.js";
import {
  type AttachmentFile,
  type Attachments,
  checkFulltext,
  findFulltextOfFormat,
  getExtension,
} from "../../attachments/types.js";
import {
  type AttachmentsChange,
  type AttachmentsOutcome,
  describeAttachmentsProblem,
  updateAttachments,
} from "./save.js";

/**
 * Options for addAttachment operation
 */
export interface AddAttachmentOptions {
  /** Reference identifier (id or uuid) */
  identifier: string;
  /** Path to the file to attach */
  filePath: string;
  /** Role for the attachment */
  role: string;
  /** Human-readable label (optional) */
  label?: string;
  /** Move file instead of copy */
  move?: boolean;
  /** Force overwrite existing file */
  force?: boolean;
  /** Identifier type */
  idType?: IdentifierType;
  /** Base directory for attachments */
  attachmentsDirectory: string;
  /** Extension of the recorded name (without dot); by default that of `filePath` */
  extension?: string;
}

/**
 * Result of addAttachment operation
 */
export interface AddAttachmentResult {
  success: boolean;
  filename?: string;
  directory?: string;
  overwritten?: boolean;
  existingFile?: string;
  requiresConfirmation?: boolean;
  /** The file of that name is in the folder, but the reference does not record it */
  isUnrecorded?: boolean;
  /** Something the user should know about a success */
  warning?: string;
  error?: string;
}

/**
 * Reference with attachment-related fields
 */
interface ReferenceForAttachments {
  id: string;
  PMID?: string;
  custom?: {
    uuid?: string;
    attachments?: Attachments;
  };
}

/**
 * Check if source file exists
 */
async function checkSourceFile(filePath: string): Promise<string | null> {
  try {
    await stat(filePath);
    return null;
  } catch {
    return `Source file not found: ${filePath}`;
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch {
    return false;
  }
}

const reasonOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * Validate fulltext constraints: those of every command that records a fulltext (`checkFulltext`).
 * An entry of the same name counts here too: it is replaced only with `--force`.
 */
function validateFulltextConstraint(
  existingFiles: AttachmentFile[],
  newFile: AttachmentFile
): string | null {
  if (newFile.role !== "fulltext") {
    return null;
  }

  const problem = checkFulltext(existingFiles, newFile.filename);
  if (problem?.kind === "format") {
    return "A fulltext is a PDF or Markdown file (.pdf, .md). Attach other files with another role, such as --role supplement";
  }
  const sameName = existingFiles.some(
    (f) => f.role === "fulltext" && f.filename === newFile.filename
  );
  if (problem?.kind === "taken" || sameName) {
    const format = getExtension(newFile.filename).toUpperCase();
    return `A fulltext ${format} already exists. Use --force to overwrite.`;
  }

  return null;
}

/**
 * Check if file with same name already exists
 */
function findExistingFile(files: AttachmentFile[], filename: string): AttachmentFile | undefined {
  return files.find((f) => f.filename === filename);
}

/**
 * Build updated files list
 */
function buildUpdatedFiles(
  existingFiles: AttachmentFile[],
  newFile: AttachmentFile,
  existingFile: AttachmentFile | undefined
): AttachmentFile[] {
  if (existingFile) {
    return existingFiles.map((f) => (f.filename === newFile.filename ? newFile : f));
  }
  return [...existingFiles, newFile];
}

/** Whether the list as it was read allows the new file. */
function checkRecordedFiles(
  existingFiles: AttachmentFile[],
  newFile: AttachmentFile,
  existingFile: AttachmentFile | undefined,
  force: boolean
): AddAttachmentResult | undefined {
  // Validate fulltext constraints first (provides better error messages)
  if (!existingFile || !force) {
    const constraintError = validateFulltextConstraint(existingFiles, newFile);
    if (constraintError) {
      return { success: false, error: constraintError };
    }
  }
  // Check if file with same name exists (non-fulltext case)
  if (existingFile && !force) {
    return { success: false, existingFile: newFile.filename, requiresConfirmation: true };
  }
  return undefined;
}

/**
 * The name the new file is recorded under: `{role}[-{label}].{ext}`, with the extension in lower case
 * (`.markdown` as `.md` for a fulltext, as `fulltext attach` names it). With `force`, a fulltext of the
 * format recorded under another name (`Fulltext.pdf`, `fulltext-v2.pdf`) is replaced under that name.
 */
function recordedName(
  { filePath, role, label, extension }: AddAttachmentOptions,
  existingFiles: AttachmentFile[],
  force: boolean
): string {
  const ext = (extension ?? extname(filePath).slice(1)).toLowerCase();
  const isFulltext = role === "fulltext";
  const filename = generateFilename(role, isFulltext && ext === "markdown" ? "md" : ext, label);
  if (!force || !isFulltext || findExistingFile(existingFiles, filename)) return filename;
  return findFulltextOfFormat(existingFiles, filename)?.filename ?? filename;
}

/**
 * Add an attachment to a reference
 */
export async function addAttachment(
  library: LibraryAccess,
  options: AddAttachmentOptions
): Promise<AddAttachmentResult> {
  const {
    identifier,
    filePath,
    role,
    label,
    move = false,
    force = false,
    idType = "id",
    attachmentsDirectory,
  } = options;

  // Find reference
  const item = await library.find(identifier, { idType });
  if (!item) {
    return { success: false, error: `Reference '${identifier}' not found` };
  }

  // Check UUID
  const uuid = item.custom?.uuid;
  if (!uuid) {
    return { success: false, error: "Reference has no UUID. Cannot create attachment directory." };
  }

  // Check source file exists
  const sourceError = await checkSourceFile(filePath);
  if (sourceError) {
    return { success: false, error: sourceError };
  }

  // Get existing attachments
  const existingAttachments = item.custom?.attachments;
  const existingFiles = existingAttachments?.files ?? [];

  const filename = recordedName(options, existingFiles, force);

  // Create new attachment file entry
  const newFile: AttachmentFile = {
    filename,
    role,
    ...(label && { label }),
  };

  // Check if file with same name exists
  const existingFile = findExistingFile(existingFiles, filename);

  const refusal = checkRecordedFiles(existingFiles, newFile, existingFile, force);
  if (refusal) return refusal;

  const ref = item as ReferenceForAttachments;
  const directory =
    existingAttachments?.directory ??
    generateDirectoryName(ref as Parameters<typeof generateDirectoryName>[0]);
  const folder = join(attachmentsDirectory, directory);
  const destPath = join(folder, filename);

  // An unrecorded file of that name, perhaps put there by hand, is replaced only with --force
  const isDestinationTaken = !existingFile && (await exists(destPath));
  if (isDestinationTaken && !force) {
    return {
      success: false,
      existingFile: filename,
      requiresConfirmation: true,
      isUnrecorded: true,
    };
  }

  return placeFile(library, item, {
    identifier,
    newFile,
    directory,
    folder,
    sourcePath: filePath,
    move,
    isReplacing: existingFile !== undefined || isDestinationTaken,
  });
}

interface Placement {
  identifier: string;
  newFile: AttachmentFile;
  /** Relative to the attachments directory */
  directory: string;
  /** Absolute path of the folder */
  folder: string;
  sourcePath: string;
  move: boolean;
  /** A file of that name is there: it is replaced */
  isReplacing: boolean;
}

/**
 * Copy the file into the folder, record it, and put it in place, in the order of ADR-018, section 4:
 * whatever fails, no file is lost, and no reference is left without its file.
 *
 * - Add: copy to a temporary name; under the lock check the list, rename, save. If saving fails, the
 *   new file is removed again
 * - Replace: copy to a temporary name; under the lock save, then rename over the old file. If that
 *   fails, the old file stays, and the new one is kept beside it
 * - `--move`: the source is deleted last, after the save and the rename, and never if it is the
 *   destination file itself
 */
async function placeFile(
  library: LibraryAccess,
  item: CslItem,
  placement: Placement
): Promise<AddAttachmentResult> {
  const { identifier, newFile, directory, folder, sourcePath, isReplacing } = placement;
  const destPath = join(folder, newFile.filename);
  const isSourceTheDestination = await isSameFile(sourcePath, destPath);
  const wasFolderThere = await exists(folder);

  let copy: string;
  try {
    copy = await copyIntoFolder(sourcePath, folder);
  } catch (error) {
    return { success: false, error: `Failed to copy file: ${reasonOf(error)}` };
  }

  const limit = new TimeLimit(folder);
  const steps = isReplacing
    ? replacingSteps(limit, copy, destPath)
    : addingSteps(limit, copy, destPath);
  let saved: AttachmentsOutcome<{ overwritten: boolean } | string>;
  try {
    saved = await updateAttachments(
      library,
      item,
      (current) => addToList(current, newFile, directory),
      steps
    );
  } catch (error) {
    // After a time-out, no more files are touched
    if (limit.hasTimedOut) return { success: false, error: describeTimeOut(limit, copy, destPath) };
    await removeCopy(copy, folder, wasFolderThere);
    if (!(error instanceof AttachmentFileError)) throw error;
    if (codeOf(error.cause) === "EEXIST") {
      return {
        success: false,
        existingFile: newFile.filename,
        requiresConfirmation: true,
        isUnrecorded: true,
      };
    }
    return { success: false, error: error.message };
  }
  if (limit.hasTimedOut) return { success: false, error: describeTimeOut(limit, copy, destPath) };

  const outcome = saved.problem ? describeAttachmentsProblem(identifier, saved) : saved.result;
  if (typeof outcome === "string") {
    await removeCopy(copy, folder, wasFolderThere);
    const sentence = outcome.endsWith(".") ? outcome : `${outcome}.`;
    return { success: false, error: `${sentence} Nothing was added.` };
  }
  return finishPlacing(placement, steps.replaceError(), {
    copy,
    destPath,
    isSourceTheDestination,
    // Also a file that was not recorded
    overwritten: outcome.overwritten || isReplacing,
  });
}

/** After the save: report a failed replacement, or delete the source of --move. */
async function finishPlacing(
  { newFile, directory, sourcePath, move }: Placement,
  replaceError: unknown,
  placed: { copy: string; destPath: string; isSourceTheDestination: boolean; overwritten: boolean }
): Promise<AddAttachmentResult> {
  const { copy, destPath } = placed;
  if (replaceError !== undefined) {
    const kept = await keepBeside(copy, destPath);
    return {
      success: false,
      error: `Cannot replace ${destPath}: ${reasonOf(replaceError)}. The old file stays; the new one is at ${kept}`,
    };
  }
  const result = { success: true, filename: newFile.filename, directory };
  const added = { ...result, overwritten: placed.overwritten };
  if (move && !placed.isSourceTheDestination) {
    try {
      await unlink(sourcePath);
    } catch (error) {
      if (codeOf(error) !== "ENOENT") {
        return {
          ...added,
          warning: `The source ${sourcePath} was not deleted: ${reasonOf(error)}`,
        };
      }
    }
  }
  return added;
}

/** A failed file operation, to be reported without a stack trace. */
class AttachmentFileError extends Error {}

const codeOf = (error: unknown) => (error as NodeJS.ErrnoException | undefined)?.code;

const isRecorded = (outcome: AttachmentsOutcome<{ overwritten: boolean } | string>) =>
  !outcome.problem && typeof outcome.result !== "string";

interface PlacingSteps extends FileSteps<AttachmentsOutcome<{ overwritten: boolean } | string>> {
  /** Why the rename over the old file failed, if it did */
  replaceError(): unknown;
}

/** Add: rename the copy to its name before the save, and back if it is not saved. */
function addingSteps(limit: TimeLimit, copy: string, destPath: string): PlacingSteps {
  let isPlaced = false;
  const takeBack = async () => {
    if (!isPlaced) return;
    await limit.run(() => rename(destPath, copy));
    isPlaced = false;
  };
  return {
    beforeSave: async (outcome) => {
      if (!isRecorded(outcome)) return;
      try {
        await limit.run(() => renameIfFree(copy, destPath));
      } catch (error) {
        if (error instanceof FilesNotAnsweringError) throw error;
        throw new AttachmentFileError(`Cannot put the file in place: ${reasonOf(error)}`, {
          cause: error,
        });
      }
      isPlaced = true;
    },
    undo: takeBack,
    // A later run of the change may have refused it
    afterSave: async (outcome) => {
      if (!isRecorded(outcome)) await takeBack();
    },
    replaceError: () => undefined,
  };
}

/** Replace: rename the copy over the old file after the save. */
function replacingSteps(limit: TimeLimit, copy: string, destPath: string): PlacingSteps {
  let failure: unknown;
  return {
    afterSave: async (outcome) => {
      if (!isRecorded(outcome)) return;
      try {
        await limit.run(() => rename(copy, destPath));
      } catch (error) {
        if (error instanceof FilesNotAnsweringError) throw error;
        failure = error;
      }
    },
    replaceError: () => failure,
  };
}

function describeTimeOut(limit: TimeLimit, copy: string, destPath: string): string {
  return `${limit.createError().message}. The new file is ${destPath} or ${copy}`;
}

/** Remove a copy that is not recorded, and the folder if it was created for it and is empty. */
async function removeCopy(copy: string, folder: string, wasFolderThere: boolean): Promise<void> {
  await unlink(copy).catch(() => {});
  if (!wasFolderThere) await rmdir(folder).catch(() => {});
}

/**
 * Give a new file that could not replace the old one a name of its own beside it. The temporary name
 * would be deleted by `attach sync` after a day.
 * @returns Where the file is
 */
async function keepBeside(copy: string, destPath: string): Promise<string> {
  const extension = extname(destPath);
  const stem = destPath.slice(0, destPath.length - extension.length);
  for (let n = 1; n <= 9; n++) {
    const name = `${stem}.new${n > 1 ? `-${n}` : ""}${extension}`;
    try {
      await renameIfFree(copy, name);
      return name;
    } catch {
      // Taken, or the folder refuses renames now
    }
  }
  return copy;
}

/**
 * Add the new file to the current list, or replace the entry of the same name.
 * @returns The reason as a string if the file cannot be recorded
 */
function addToList(
  current: Attachments | undefined,
  newFile: AttachmentFile,
  directory: string
): AttachmentsChange<{ overwritten: boolean } | string> {
  if (current && current.directory !== directory) {
    return { attachments: current, result: `The attachments are in ${current.directory} now` };
  }
  const files = current?.files ?? [];
  const existingFile = findExistingFile(files, newFile.filename);
  // A fulltext of this format may have been added meanwhile, under another name
  const constraintError = existingFile ? null : validateFulltextConstraint(files, newFile);
  if (constraintError) {
    return { attachments: current, result: constraintError.replace(/\. Use --force.*$/, "") };
  }
  return {
    attachments: { ...current, directory, files: buildUpdatedFiles(files, newFile, existingFile) },
    result: { overwritten: !!existingFile },
  };
}
