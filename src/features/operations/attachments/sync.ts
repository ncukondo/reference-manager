/**
 * Attachment sync operation
 *
 * Synchronizes metadata with files on disk:
 * - Detects new files not in metadata
 * - Detects missing files (in metadata but not on disk)
 * - Infers role/label from filename pattern
 */

import { constants } from "node:fs";
import { copyFile, link, readdir, rename, stat, unlink } from "node:fs/promises";
import { join } from "node:path";
import type { CslItem } from "../../../core/csl-json/types.js";
import type { FileSteps, IdentifierType, LibraryAccess } from "../../../core/library-interface.js";
import {
  FilesNotAnsweringError,
  TimeLimit,
  deleteStaleWorkingFiles,
  fileIdentity,
  isSameFile,
  isWorkingName,
  renameIfFree,
  temporaryName,
} from "../../attachments/file-steps.js";
import { parseFilename } from "../../attachments/filename.js";
import {
  checkFulltext,
  findFulltextOfFormat,
  getExtension,
  isFulltextFormat,
  isFulltextName,
  isReservedRole,
} from "../../attachments/types.js";
import type { AttachmentFile, Attachments } from "../../attachments/types.js";
import { type AttachmentsOutcome, describeAttachmentsProblem, updateAttachments } from "./save.js";

/**
 * Options for syncAttachments operation
 */
export interface SyncAttachmentOptions {
  /** Reference identifier (id or uuid) */
  identifier: string;
  /** Apply changes (add new files to metadata) */
  yes?: boolean;
  /** Remove missing files from metadata */
  fix?: boolean;
  /** Identifier type */
  idType?: IdentifierType;
  /** Base directory for attachments */
  attachmentsDirectory: string;
  /** Override inferred roles for specific files (key: filename) */
  roleOverrides?: Record<string, { role: string; label?: string }>;
  /** Rename files on disk (key: current filename, value: new filename) */
  renames?: Record<string, string>;
}

/**
 * Inferred file from disk
 */
export interface InferredFile {
  filename: string;
  role: string;
  label?: string;
}

/**
 * A new file as it was recorded
 */
export interface AddedFile {
  /** The name recorded: the new name, if the file was renamed */
  filename: string;
  role: string;
  label?: string;
  /** The name the file had in the folder, if it was renamed */
  renamedFrom?: string;
}

/**
 * Result of syncAttachments operation
 */
export interface SyncAttachmentResult {
  success: boolean;
  /** Files on disk but not in metadata, with the role and label inferred from their names */
  newFiles: InferredFile[];
  /** Files in metadata but not on disk */
  missingFiles: string[];
  /** Whether changes were applied */
  applied: boolean;
  /** The files that the list recorded when sync read it */
  existingFiles?: AttachmentFile[];
  /** If changes were applied: the new files as they were recorded (none were, without `yes`) */
  addedFiles?: AddedFile[];
  /**
   * If missing files were removed (`fix`): those whose entries were removed. Another command may
   * have removed the others meanwhile. Without `fix`, the entries of missing files are kept.
   */
  removedFiles?: string[];
  error?: string;
}

/**
 * Create an error result
 */
function errorResult(error: string): SyncAttachmentResult {
  return { success: false, newFiles: [], missingFiles: [], applied: false, error };
}

/**
 * Suggest a role for a file based on context (existing files and file extension).
 *
 * This is a pure function with no side effects.
 * Returns a suggested role string or null if no suggestion.
 */
export function suggestRoleFromContext(
  filename: string,
  existingFiles: InferredFile[]
): string | null {
  const ext = filename.toLowerCase();

  // Data-like extensions always suggest supplement
  const dataExtensions = [".xlsx", ".csv", ".tsv", ".zip"];
  if (dataExtensions.some((de) => ext.endsWith(de)) || ext.endsWith(".tar.gz")) {
    return "supplement";
  }

  // PDF: suggest fulltext if there is no fulltext PDF, otherwise supplement
  if (ext.endsWith(".pdf")) {
    return findFulltextOfFormat(existingFiles, filename) ? "supplement" : "fulltext";
  }

  // Markdown or text with an unknown name: the user's notes. This tool writes a fulltext
  // Markdown as `fulltext.md`, which is named by the convention and gets no suggestion.
  if (ext.endsWith(".md") || ext.endsWith(".txt")) {
    return "notes";
  }

  return null;
}

/**
 * Infer role and label from filename. The role is matched in any case (`FULLTEXT.pdf`).
 *
 * Pattern matching:
 *   fulltext.{pdf,md} → fulltext (a file of another format is not a fulltext: other)
 *   supplement-{label}.ext → supplement, {label}
 *   notes-{label}.ext → notes, {label}
 *   draft-{label}.ext → draft, {label}
 *   other → other, basename (without extension)
 */
function inferFromFilename(filename: string): InferredFile {
  const parsed = parseFilename(filename);

  if (!parsed) {
    return { filename, role: "other", label: filename };
  }

  const { label } = parsed;
  const role = parsed.role.toLowerCase();

  // Check if role is reserved
  if (isReservedRole(role) && (role !== "fulltext" || isFulltextFormat(filename))) {
    return label ? { filename, role, label } : { filename, role };
  }

  // Unknown role pattern, or the name of a fulltext of another format - use "other" role with
  // full basename as label
  const basename = label ? `${parsed.role}-${label}` : parsed.role;
  return { filename, role: "other", label: basename };
}

/**
 * Get list of files on disk
 */
async function getFilesOnDisk(dirPath: string): Promise<string[]> {
  try {
    const entries = await readdir(dirPath);
    const files: string[] = [];

    // Files that are being added or deleted by another command
    for (const entry of entries.filter((name) => !isWorkingName(name))) {
      const entryPath = join(dirPath, entry);
      const stats = await stat(entryPath);
      if (stats.isFile()) {
        files.push(entry);
      }
    }

    // In the same order on every system; macOS may give the names in NFD
    return files.sort(compareNames);
  } catch {
    return [];
  }
}

/** By code unit of the names in NFC, then of the names as they are */
function compareNames(a: string, b: string): number {
  const [nfcA, nfcB] = [a.normalize("NFC"), b.normalize("NFC")];
  if (nfcA !== nfcB) return nfcA < nfcB ? -1 : 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Check if directory exists
 */
async function directoryExists(dirPath: string): Promise<boolean> {
  try {
    const stats = await stat(dirPath);
    return stats.isDirectory();
  } catch {
    return false;
  }
}

/**
 * Find new files (on disk but not in metadata)
 */
function findNewFiles(diskFiles: string[], metadataFilenames: Set<string>): InferredFile[] {
  return diskFiles.filter((f) => !metadataFilenames.has(f)).map(inferFromFilename);
}

/**
 * Find missing files (in metadata but not on disk)
 */
function findMissingFiles(metadataFiles: AttachmentFile[], diskFilenames: Set<string>): string[] {
  return metadataFiles.filter((f) => !diskFilenames.has(f.filename)).map((f) => f.filename);
}

/**
 * A new file as it is recorded: with the role given for it, else the one inferred from its name, and
 * under its new name if it is renamed
 */
function recordedAs(
  newFile: InferredFile,
  roleOverrides: Record<string, { role: string; label?: string }> | undefined,
  appliedRenames: Record<string, string>
): AddedFile {
  const override = roleOverrides?.[newFile.filename];
  const role = override?.role ?? newFile.role;
  const label = override ? override.label : newFile.label;
  const newName = appliedRenames[newFile.filename];
  return {
    filename: newName ?? newFile.filename,
    role,
    ...(label && { label }),
    ...(newName && { renamedFrom: newFile.filename }),
  };
}

/** A rename of `attach sync`, prepared without the lock. */
interface PreparedRename {
  oldName: string;
  newName: string;
  from: string;
  to: string;
  /** The file under the old name when the rename was prepared (`fileIdentity()`) */
  identity: string;
  /** A link or copy of the file under a temporary name; absent if only the case differs */
  copy?: string;
}

/** A check or a rename under the lock failed; nothing was changed. */
class NothingChangedError extends Error {}

/** A file changed after sync looked at the folder or the list; nothing was changed. */
class ChangedMeanwhileError extends NothingChangedError {
  constructor(name: string) {
    super(`${name} was changed meanwhile by another command`);
  }
}

/** What the change of the list does, for the checks under the lock. */
interface SyncPlan {
  /** The names recorded when the list was changed */
  recorded: Set<string>;
  /** The new files that are recorded, under the names they have in the folder */
  added: string[];
  /** The missing files whose entries are removed */
  removed: string[];
  /** The new files as they are recorded */
  addedFiles: AddedFile[];
}

/**
 * A list records one fulltext file of each format (PDF, Markdown; `checkFulltext`). A new file is not
 * recorded as the second, nor as a fulltext of another format: if the first was recorded after sync
 * read the list, the roles were chosen without it. Of two new ones, the one named `fulltext.<ext>` is
 * the fulltext, else the first.
 * Runs in the change of the list, so again whenever the change runs again under the lock.
 *
 * @param kept - The entries of the list that are kept
 * @param readNames - The names that the list recorded when sync read it
 * @throws NothingChangedError
 */
function checkFulltexts(
  kept: AttachmentFile[],
  addedFiles: AddedFile[],
  readNames: Set<string>
): void {
  const format = (name: string) => getExtension(name).toUpperCase();
  const cannot = (f: AddedFile) => `Cannot record ${f.renamedFrom ?? f.filename} as fulltext`;
  const fulltexts = addedFiles.filter((f) => f.role === "fulltext");
  for (const added of fulltexts) {
    const problem = checkFulltext(kept, added.filename);
    if (!problem) continue;
    if (problem.kind === "format") {
      throw new NothingChangedError(`${cannot(added)}: a fulltext is a PDF or Markdown file`);
    }
    const other = problem.fulltext;
    if (!readNames.has(other.filename)) throw new ChangedMeanwhileError(other.filename);
    throw new NothingChangedError(
      `${cannot(added)}: a fulltext ${format(added.filename)} is already recorded (${other.filename})`
    );
  }
  const byName = (f: AddedFile) => isFulltextName(f.renamedFrom ?? f.filename);
  const ranked = [...fulltexts.filter(byName), ...fulltexts.filter((f) => !byName(f))];
  const accepted: AddedFile[] = [];
  for (const added of ranked) {
    const first = findFulltextOfFormat(accepted, added.filename);
    if (first) {
      throw new NothingChangedError(
        `${cannot(added)}: ${first.renamedFrom ?? first.filename} is a fulltext ${format(added.filename)} too`
      );
    }
    accepted.push(added);
  }
}

const codeOf = (error: unknown) => (error as NodeJS.ErrnoException | undefined)?.code;
const reasonOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

/** A link to the file, or a copy where links are not possible. */
async function duplicate(from: string, copy: string): Promise<void> {
  try {
    await link(from, copy);
  } catch {
    await copyFile(from, copy, constants.COPYFILE_EXCL);
  }
}

/**
 * Without the lock: make each new name available under a temporary name (ADR-018, section 4).
 * Renames to a name that is taken are skipped.
 */
async function prepareRenames(
  dirPath: string,
  renames: Record<string, string>
): Promise<PreparedRename[]> {
  const prepared: PreparedRename[] = [];
  for (const [oldName, newName] of Object.entries(renames)) {
    const from = join(dirPath, oldName);
    const to = join(dirPath, newName);
    const identity = await fileIdentity(from);
    if (!identity) continue;
    // Only the case differs, on a drive that ignores it
    if (await isSameFile(from, to)) {
      prepared.push({ oldName, newName, from, to, identity });
      continue;
    }
    if (await exists(to)) {
      process.stderr.write(
        `Warning: Cannot rename ${oldName} → ${newName}: target already exists\n`
      );
      continue;
    }
    const copy = join(dirPath, temporaryName());
    try {
      await duplicate(from, copy);
      prepared.push({ oldName, newName, from, to, identity, copy });
    } catch (error) {
      await unlink(copy).catch(() => {});
      process.stderr.write(`Warning: Cannot rename ${oldName} → ${newName}: ${reasonOf(error)}\n`);
    }
  }
  return prepared;
}

/**
 * Under the lock: check that the files are still those that sync saw. Another command may have
 * recorded a new file, put another file in its place, deleted it, or put a missing file back.
 */
async function checkUnchanged(
  dirPath: string,
  prepared: PreparedRename[],
  plan: SyncPlan
): Promise<void> {
  for (const r of prepared) {
    if (plan.recorded.has(r.oldName) || (await fileIdentity(r.from)) !== r.identity) {
      throw new ChangedMeanwhileError(r.oldName);
    }
  }
  const renamed = new Set(prepared.map((r) => r.oldName));
  for (const name of plan.added.filter((name) => !renamed.has(name))) {
    if (!(await fileIdentity(join(dirPath, name)))) throw new ChangedMeanwhileError(name);
  }
  for (const name of plan.removed) {
    if (await fileIdentity(join(dirPath, name))) throw new ChangedMeanwhileError(name);
  }
}

/**
 * Under the lock: create the new names before the save, only if they are free, and remove the old
 * names after it. A name that differs only in case is renamed. Whatever fails, the file exists
 * under the name that the library records.
 */
function renamingSteps(
  dirPath: string,
  prepared: PreparedRename[],
  limit: TimeLimit
): FileSteps<AttachmentsOutcome<SyncPlan>> {
  const done: PreparedRename[] = [];
  const takeBack = async () => {
    while (done.length > 0) {
      const r = done.pop() as PreparedRename;
      await limit.run(() => rename(r.to, r.copy ?? r.from));
    }
  };
  return {
    beforeSave: async (outcome) => {
      if (outcome.problem) return;
      await limit.run(() => checkUnchanged(dirPath, prepared, outcome.result));
      for (const r of prepared) {
        try {
          await limit.run(() => (r.copy ? renameIfFree(r.copy, r.to) : rename(r.from, r.to)));
          done.push(r);
        } catch (error) {
          if (error instanceof FilesNotAnsweringError) throw error;
          await takeBack();
          const reason = codeOf(error) === "EEXIST" ? "the name is taken now" : reasonOf(error);
          throw new NothingChangedError(`Cannot rename ${r.oldName} → ${r.newName}: ${reason}`, {
            cause: error,
          });
        }
      }
    },
    undo: takeBack,
    afterSave: async (outcome) => {
      if (outcome.problem) return takeBack();
      for (const r of done.filter((r) => r.copy)) {
        await limit
          .run(() => unlink(r.from))
          .catch((error) => {
            if (error instanceof FilesNotAnsweringError) throw error;
            process.stderr.write(`Warning: Cannot remove ${r.oldName}: ${reasonOf(error)}\n`);
          });
      }
    },
  };
}

/** Remove the links or copies that were not used. */
async function removeCopies(prepared: PreparedRename[]): Promise<void> {
  for (const { copy } of prepared) {
    if (copy) await unlink(copy).catch(() => {});
  }
}

interface SyncChanges {
  identifier: string;
  dirPath: string;
  attachments: Attachments;
  newFiles: InferredFile[];
  missingFiles: string[];
  shouldApplyNew: boolean;
  shouldApplyFix: boolean;
  roleOverrides: Record<string, { role: string; label?: string }> | undefined;
  renames: Record<string, string> | undefined;
}

/**
 * Rename the files and change the list.
 * @returns The new files as they were recorded, or the error for the user if the changes were not made
 */
async function applySync(
  library: LibraryAccess,
  item: CslItem,
  changes: SyncChanges
): Promise<{ error: string } | { addedFiles: AddedFile[]; removedFiles: string[] }> {
  const { identifier, dirPath, attachments, newFiles, missingFiles, roleOverrides } = changes;
  const { shouldApplyNew, shouldApplyFix, renames } = changes;
  const prepared = shouldApplyNew && renames ? await prepareRenames(dirPath, renames) : [];
  const appliedRenames = Object.fromEntries(prepared.map((r) => [r.oldName, r.newName]));
  const readNames = new Set((attachments.files ?? []).map((f) => f.filename));
  const limit = new TimeLimit(dirPath);

  // Change the list as it is now: another command may have changed it since it was read
  let saved: AttachmentsOutcome<SyncPlan>;
  try {
    saved = await updateAttachments(
      library,
      item,
      (current) => {
        const base = current ?? { ...attachments, files: [] };
        const recorded = new Set(base.files.map((f) => f.filename));
        const added = shouldApplyNew ? newFiles.filter((f) => !recorded.has(f.filename)) : [];
        const addedFiles = added.map((f) => recordedAs(f, roleOverrides, appliedRenames));
        const removed = shouldApplyFix ? missingFiles.filter((name) => recorded.has(name)) : [];
        const kept = base.files.filter((f) => !removed.includes(f.filename));
        checkFulltexts(kept, addedFiles, readNames);
        const files = [...kept, ...addedFiles.map(({ renamedFrom: _, ...entry }) => entry)];
        const plan: SyncPlan = {
          recorded,
          added: added.map((f) => f.filename),
          removed,
          addedFiles,
        };
        return { attachments: { ...base, files }, result: plan };
      },
      renamingSteps(dirPath, prepared, limit)
    );
  } catch (error) {
    // After a time-out, no more files are touched
    if (limit.hasTimedOut) return { error: limit.createError().message };
    await removeCopies(prepared);
    if (error instanceof ChangedMeanwhileError) {
      return { error: `${error.message}. Nothing was changed: run the command again` };
    }
    if (error instanceof NothingChangedError) {
      return { error: `${error.message}. Nothing was changed` };
    }
    throw error;
  }
  if (limit.hasTimedOut) return { error: limit.createError().message };
  await removeCopies(prepared);
  if (saved.problem) return { error: describeAttachmentsProblem(identifier, saved) };
  return { addedFiles: saved.result.addedFiles, removedFiles: saved.result.removed };
}

/**
 * Synchronize attachments metadata with files on disk
 */
export async function syncAttachments(
  library: LibraryAccess,
  options: SyncAttachmentOptions
): Promise<SyncAttachmentResult> {
  const {
    identifier,
    yes = false,
    fix = false,
    idType = "id",
    attachmentsDirectory,
    roleOverrides,
    renames,
  } = options;

  // Find reference
  const item = await library.find(identifier, { idType });
  if (!item) {
    return errorResult(`Reference '${identifier}' not found`);
  }

  // Get attachments info
  const attachments = item.custom?.attachments;
  if (!attachments?.directory) {
    return errorResult(`No attachments for reference: ${identifier}`);
  }

  // Check directory exists
  const dirPath = join(attachmentsDirectory, attachments.directory);
  if (!(await directoryExists(dirPath))) {
    return errorResult(`Attachments directory does not exist: ${attachments.directory}`);
  }

  // Left by commands that were killed
  await deleteStaleWorkingFiles(dirPath);

  // Get files from metadata and disk
  const metadataFiles = attachments.files || [];
  const metadataFilenames = new Set(metadataFiles.map((f) => f.filename));
  const diskFiles = await getFilesOnDisk(dirPath);
  const diskFilenames = new Set(diskFiles);

  // Find differences
  const newFiles = findNewFiles(diskFiles, metadataFilenames);
  const missingFiles = findMissingFiles(metadataFiles, diskFilenames);

  // Determine if we should apply changes
  const shouldApplyNew = yes && newFiles.length > 0;
  const shouldApplyFix = fix && missingFiles.length > 0;
  const shouldApply = shouldApplyNew || shouldApplyFix;

  let addedFiles: AddedFile[] | undefined;
  let removedFiles: string[] | undefined;
  if (shouldApply) {
    const applied = await applySync(library, item, {
      identifier,
      dirPath,
      attachments,
      newFiles,
      missingFiles,
      shouldApplyNew,
      shouldApplyFix,
      roleOverrides,
      renames,
    });
    if ("error" in applied) return errorResult(applied.error);
    addedFiles = applied.addedFiles;
    if (shouldApplyFix) removedFiles = applied.removedFiles;
  }

  return {
    success: true,
    newFiles,
    missingFiles,
    applied: shouldApply,
    existingFiles: metadataFiles,
    ...(addedFiles && { addedFiles }),
    ...(removedFiles && { removedFiles }),
  };
}
