/**
 * Attachment sync operation
 *
 * Synchronizes metadata with files on disk:
 * - Detects new files not in metadata
 * - Detects missing files (in metadata but not on disk)
 * - Detects files whose names changed only in letter case or Unicode form
 * - Detects names that the list records more than once
 * - Tells entries of the folder that cannot be read apart from missing files
 * - Infers role/label from filename pattern
 */

import { constants } from "node:fs";
import { copyFile, link, rename, stat, unlink } from "node:fs/promises";
import { join } from "node:path";
import type { CslItem } from "../../../core/csl-json/types.js";
import type { FileSteps, IdentifierType, LibraryAccess } from "../../../core/library-interface.js";
import { normalizePathForOutput } from "../../../utils/path.js";
import { describeProblem } from "../../attachments/cleanup.js";
import {
  FilesNotAnsweringError,
  TimeLimit,
  deleteStaleWorkingFiles,
  fileIdentity,
  isSameFile,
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
import { type ChangedName, findChangedNames, findSimilarFiles, nameKey } from "./changed-names.js";
import {
  type FolderContent,
  type UnreadableEntry,
  UnreadableFolderError,
  listFolder,
  readFolder,
} from "./folder-content.js";
import {
  type DifferingEntries,
  findRepeatedEntries,
  namesOfEntries,
  withOneEntryOf,
} from "./repeated-entries.js";
import { type AttachmentsOutcome, describeAttachmentsProblem, updateAttachments } from "./save.js";
import { type LeftOutFile, type SeenDifferences, limitToSeen } from "./seen.js";
import { TakenNames } from "./taken-names.js";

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
  /** Record the names that files have in the folder (`changedNames`). Default: the value of `yes` */
  correctNames?: boolean;
  /**
   * Keep one of the entries of a name that are equal in everything (`duplicateNames`). Default: true
   * with `yes` or `fix`
   */
  mergeEntries?: boolean;
  /** Identifier type */
  idType?: IdentifierType;
  /** Base directory for attachments */
  attachmentsDirectory: string;
  /** Override inferred roles for specific files (key: filename) */
  roleOverrides?: Record<string, { role: string; label?: string }>;
  /**
   * Rename files on disk (key: current filename, value: new filename). If a new name is taken in the
   * folder or in the list, nothing is changed
   */
  renames?: Record<string, string>;
  /**
   * What the caller saw before, such as the result of its dry run, from which it chose roles and names
   * or asked the user. Only these new files, missing files and changed names are changed; the others
   * are given as `leftOut`
   */
  seen?: SeenDifferences;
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
  /**
   * Recorded files whose names in the folder differ only in letter case or Unicode form. They are
   * neither new nor missing.
   */
  changedNames?: ChangedName[];
  /**
   * Files in the folder whose names differ from those of missing files only in letter case or Unicode
   * form, but that are not taken for the same files, as several entries or files fit.
   */
  similarFiles?: ChangedName[];
  /**
   * Entries of the folder that cannot be read, such as broken links. They are neither new nor missing,
   * and their entries in the list are kept.
   */
  unreadable?: UnreadableEntry[];
  /** Names that the list records more than once, with entries that are equal in everything */
  duplicateNames?: string[];
  /** Names that the list records more than once, with entries that differ. They are never changed */
  differingEntries?: DifferingEntries[];
  /** All names in the folder, also of folders: a new name must differ from them */
  folderNames?: string[];
  /** The folder, with forward slashes */
  directoryPath?: string;
  /**
   * With `seen`: what was to be changed, but is not as the caller saw it. It is left as it is, and
   * missing in the lists above. The next run finds it again
   */
  leftOut?: LeftOutFile[];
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
  /**
   * If names were corrected (`correctNames`): those that were. Another command may have corrected
   * the others meanwhile.
   */
  correctedNames?: ChangedName[];
  /** If equal entries were merged (`mergeEntries`): the names that have one entry now */
  mergedNames?: string[];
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
 * Find new files (on disk but not in metadata)
 */
function findNewFiles(diskFiles: string[], metadataFilenames: Set<string>): InferredFile[] {
  return diskFiles.filter((f) => !metadataFilenames.has(f)).map(inferFromFilename);
}

/**
 * Find missing files (in metadata but not on disk)
 */
function findMissingFiles(recorded: string[], present: Set<string>): string[] {
  return [...new Set(recorded)].filter((name) => !present.has(name));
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

/** The folder of the reference */
interface SyncFolder {
  dirPath: string;
  /** Its name in the list */
  directory: string;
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
  /** The names recorded when the list was changed; those of equal entries once */
  recorded: string[];
  /** The new files that are recorded, under the names they have in the folder */
  added: string[];
  /** The missing files whose entries are removed */
  removed: string[];
  /** The new files as they are recorded */
  addedFiles: AddedFile[];
  /** The entries that get the names of their files */
  corrected: ChangedName[];
  /** The names of which one entry is kept */
  merged: string[];
}

/**
 * The names that are still to be corrected in the list as it is now: another command may have done
 * it meanwhile.
 * @throws ChangedMeanwhileError if the list says something else now
 */
function stillToCorrect(changedNames: ChangedName[], recorded: string[]): ChangedName[] {
  return changedNames.filter(({ filename, recordedAs }) => {
    const [hasOld, hasNew] = [recorded.includes(recordedAs), recorded.includes(filename)];
    if (hasOld === hasNew) throw new ChangedMeanwhileError(recordedAs);
    return hasOld;
  });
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

/**
 * Check that the new names of files are not in the list as it is now, nor given twice.
 * Runs in the change of the list, as `checkFulltexts` does.
 * @throws ChangedMeanwhileError: sync has checked the names against the list that it read
 */
function checkNewNames(kept: AttachmentFile[], addedFiles: AddedFile[]): void {
  const taken = new TakenNames(kept.map((f) => f.filename));
  for (const { filename, renamedFrom } of addedFiles) {
    const other = renamedFrom && taken.find(filename, renamedFrom);
    if (other) throw new ChangedMeanwhileError(other);
    taken.add(filename);
  }
}

const codeOf = (error: unknown) => (error as NodeJS.ErrnoException | undefined)?.code;
const reasonOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** A link to the file, or a copy where links are not possible. */
async function duplicate(from: string, copy: string): Promise<void> {
  try {
    await link(from, copy);
  } catch {
    await copyFile(from, copy, constants.COPYFILE_EXCL);
  }
}

/**
 * The identity of a file (`fileIdentity`), for the checks of sync.
 * @throws NothingChangedError if the file cannot be checked
 */
async function identityOf(path: string, name: string): Promise<string | undefined> {
  try {
    return await fileIdentity(path);
  } catch (error) {
    throw new NothingChangedError(`Cannot check ${name}: ${describeProblem(error)}`, {
      cause: error,
    });
  }
}

/**
 * Without the lock: make each new name available under a temporary name (ADR-018, section 4).
 * The new names were free when sync looked (`findTakenName`). Only new files are renamed: every file
 * that gets a new name is recorded with it.
 *
 * @param prepared - Gets the renames, also those before one that fails
 * @throws NothingChangedError
 */
async function prepareRenames(
  { folder: { dirPath }, newFiles, renames }: SyncChanges,
  prepared: PreparedRename[]
): Promise<void> {
  for (const { filename: oldName } of newFiles) {
    const newName = renames[oldName];
    if (!newName) continue;
    const from = join(dirPath, oldName);
    const to = join(dirPath, newName);
    const identity = await identityOf(from, oldName);
    if (!identity) continue;
    // Only the case differs, on a drive that ignores it
    if (await isSameFile(from, to)) {
      prepared.push({ oldName, newName, from, to, identity });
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
}

/** Whether it is a file, or may be one: it cannot be read */
async function mayBeFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return true;
  }
}

/** The names in the folder, which may be gone */
async function listNames(dirPath: string, directory: string): Promise<string[]> {
  try {
    return (await listFolder(dirPath, directory)) ?? [];
  } catch (error) {
    if (error instanceof UnreadableFolderError) {
      throw new NothingChangedError(error.message, { cause: error });
    }
    throw error;
  }
}

/**
 * Under the lock: check that the names in the folder still say what sync saw. The names are compared
 * as the folder lists them: a file system that ignores case finds a file under other names too.
 */
async function checkNames(
  { dirPath, directory }: SyncFolder,
  prepared: PreparedRename[],
  plan: SyncPlan
): Promise<void> {
  const { added, removed, corrected } = plan;
  const touched = [...added, ...removed, ...corrected.map((c) => c.recordedAs)];
  if (touched.length === 0) return;
  const names = await listNames(dirPath, directory);
  const renamed = new Set(prepared.map((r) => r.oldName));
  const taken = new TakenNames(names);
  for (const { oldName, newName } of prepared) {
    const other = taken.find(newName, oldName);
    if (other) throw new ChangedMeanwhileError(other);
  }
  for (const name of added) {
    if (!renamed.has(name) && !names.includes(name)) throw new ChangedMeanwhileError(name);
  }
  for (const name of removed) {
    // A folder of that name is not the file
    if (names.includes(name) && (await mayBeFile(join(dirPath, name)))) {
      throw new ChangedMeanwhileError(name);
    }
  }
  const keys = new Set(touched.map(nameKey));
  const files: string[] = [];
  for (const name of names.filter((name) => keys.has(nameKey(name)))) {
    if (await mayBeFile(join(dirPath, name))) files.push(name);
  }
  checkChangedNames(findChangedNames(plan.recorded, files), plan);
}

/**
 * Check that the same files have changed names as before, given those found under the lock.
 * @throws ChangedMeanwhileError
 */
function checkChangedNames(changed: ChangedName[], plan: SyncPlan): void {
  const { added, removed, corrected } = plan;
  for (const { filename, recordedAs } of corrected) {
    if (!changed.some((c) => c.recordedAs === recordedAs && c.filename === filename)) {
      throw new ChangedMeanwhileError(recordedAs);
    }
  }
  for (const { filename, recordedAs } of changed) {
    if (removed.includes(recordedAs) || added.includes(filename)) {
      throw new ChangedMeanwhileError(recordedAs);
    }
  }
}

/**
 * Under the lock: check that the files are still those that sync saw. Another command may have
 * recorded a new file, put another file in its place, deleted it, or put a missing file back.
 */
async function checkUnchanged(
  folder: SyncFolder,
  prepared: PreparedRename[],
  plan: SyncPlan
): Promise<void> {
  for (const r of prepared) {
    if (plan.recorded.includes(r.oldName) || (await identityOf(r.from, r.oldName)) !== r.identity) {
      throw new ChangedMeanwhileError(r.oldName);
    }
  }
  await checkNames(folder, prepared, plan);
}

/**
 * Under the lock: create the new names before the save, only if they are free, and remove the old
 * names after it. A name that differs only in case is renamed. Whatever fails, the file exists
 * under the name that the library records.
 */
function renamingSteps(
  folder: SyncFolder,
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
      await limit.run(() => checkUnchanged(folder, prepared, outcome.result));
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
  folder: SyncFolder;
  /** What sync found in the folder */
  content: FolderContent;
  attachments: Attachments;
  newFiles: InferredFile[];
  missingFiles: string[];
  /** The names to correct in the list; absent if not asked for */
  namesToCorrect: ChangedName[] | undefined;
  /** The names of which one entry is kept, if the entries are equal; absent if not asked for */
  namesToMerge: string[] | undefined;
  shouldApplyNew: boolean;
  shouldApplyFix: boolean;
  roleOverrides: Record<string, { role: string; label?: string }> | undefined;
  renames: Record<string, string>;
}

/**
 * Without the lock: whether the new names are free in the folder and in the list, as sync read them.
 * @returns The error for the user if one is taken
 */
function findTakenName(changes: SyncChanges): string | undefined {
  const { attachments, content, missingFiles, newFiles, renames, shouldApplyFix } = changes;
  const taken = new TakenNames(content.names);
  for (const { filename } of attachments.files ?? []) {
    if (!shouldApplyFix || !missingFiles.includes(filename)) taken.add(filename);
  }
  for (const { filename } of newFiles) {
    const newName = renames[filename];
    if (!newName) continue;
    if (taken.find(newName, filename) !== undefined) {
      return `Cannot rename ${filename} → ${newName}: the name is taken now. Nothing was changed: run the command again`;
    }
    taken.add(newName);
  }
  return undefined;
}

/** The current list with the changes. Runs again whenever the change of the list does. */
function changeList(
  base: Attachments,
  changes: SyncChanges,
  appliedRenames: Record<string, string>
): { files: AttachmentFile[]; plan: SyncPlan } {
  const { newFiles, missingFiles, namesToCorrect = [], namesToMerge = [], roleOverrides } = changes;
  const recorded = namesOfEntries(base.files);
  const corrected = stillToCorrect(namesToCorrect, recorded);
  const newNames = new Map(corrected.map((c) => [c.recordedAs, c.filename]));
  const added = changes.shouldApplyNew
    ? newFiles.filter((f) => !recorded.includes(f.filename))
    : [];
  const addedFiles = added.map((f) => recordedAs(f, roleOverrides, appliedRenames));
  const removed = changes.shouldApplyFix
    ? missingFiles.filter((name) => recorded.includes(name))
    : [];
  const remaining = base.files.filter((f) => !removed.includes(f.filename));
  // Another command may have changed one of the entries meanwhile
  const merged = findRepeatedEntries(remaining).equal.filter((name) => namesToMerge.includes(name));
  const kept = withOneEntryOf(remaining, merged).map((f) => ({
    ...f,
    filename: newNames.get(f.filename) ?? f.filename,
  }));
  const readNames = new Set([
    ...(changes.attachments.files ?? []).map((f) => f.filename),
    ...namesToCorrect.map((c) => c.filename),
  ]);
  checkFulltexts(kept, addedFiles, readNames);
  checkNewNames(kept, addedFiles);
  return {
    files: [...kept, ...addedFiles.map(({ renamedFrom: _, ...entry }) => entry)],
    plan: {
      recorded,
      added: added.map((f) => f.filename),
      removed,
      addedFiles,
      corrected,
      merged,
    },
  };
}

/**
 * Rename the files and change the list.
 * @returns What was changed, of what was asked for, or the error for the user if nothing was
 */
async function applySync(
  library: LibraryAccess,
  item: CslItem,
  changes: SyncChanges
): Promise<
  | { error: string }
  | Pick<SyncAttachmentResult, "addedFiles" | "removedFiles" | "correctedNames" | "mergedNames">
> {
  const { identifier, folder, attachments, shouldApplyNew } = changes;
  const { dirPath } = folder;
  const takenName = shouldApplyNew ? findTakenName(changes) : undefined;
  if (takenName) return { error: takenName };
  const prepared: PreparedRename[] = [];
  const limit = new TimeLimit(dirPath);

  // Change the list as it is now: another command may have changed it since it was read
  let saved: AttachmentsOutcome<SyncPlan>;
  try {
    if (shouldApplyNew) await prepareRenames(changes, prepared);
    const appliedRenames = Object.fromEntries(prepared.map((r) => [r.oldName, r.newName]));
    saved = await updateAttachments(
      library,
      item,
      (current) => {
        const base = current ?? { ...attachments, files: [] };
        const { files, plan } = changeList(base, changes, appliedRenames);
        return { attachments: { ...base, files }, result: plan };
      },
      renamingSteps(folder, prepared, limit)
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
  const { addedFiles, removed, corrected, merged } = saved.result;
  return {
    addedFiles,
    ...(changes.shouldApplyFix && { removedFiles: removed }),
    ...(changes.namesToCorrect && { correctedNames: corrected }),
    ...(changes.namesToMerge && { mergedNames: merged }),
  };
}

/**
 * Compare the list with the folder. A file whose name changed only in case or Unicode form is neither
 * new nor missing, nor is an entry of the folder that cannot be read.
 */
function findDifferences(
  metadataFiles: AttachmentFile[],
  { files, unreadable, names }: FolderContent
): Required<
  Pick<
    SyncAttachmentResult,
    | "newFiles"
    | "missingFiles"
    | "changedNames"
    | "similarFiles"
    | "unreadable"
    | "duplicateNames"
    | "differingEntries"
    | "folderNames"
  >
> {
  const recorded = namesOfEntries(metadataFiles);
  const { equal, differing } = findRepeatedEntries(metadataFiles);
  // An unreadable entry may be the file of a name that differs only in case, too
  const present = [...files, ...unreadable.map((u) => u.filename)];
  // Also if several entries fit: none of them can be said to have no file
  const unassigned = new Set(
    unreadable
      .map((u) => u.filename)
      .filter((name) => !recorded.includes(name))
      .map(nameKey)
  );
  const sameFiles = findChangedNames(recorded, present);
  const known = new Set([...recorded, ...sameFiles.map((c) => c.filename)]);
  const missingFiles = findMissingFiles(
    recorded,
    new Set([
      ...present,
      ...sameFiles.map((c) => c.recordedAs),
      ...recorded.filter((name) => unassigned.has(nameKey(name))),
    ])
  );
  return {
    newFiles: findNewFiles(files, known),
    missingFiles,
    changedNames: sameFiles.filter((c) => files.includes(c.filename)),
    similarFiles: findSimilarFiles(missingFiles, present),
    unreadable,
    duplicateNames: equal,
    differingEntries: differing,
    folderNames: names,
  };
}

/** Read the folder, or say why it cannot be read. */
async function readFolderOf({
  dirPath,
  directory,
}: SyncFolder): Promise<FolderContent | { error: string }> {
  try {
    const content = await readFolder(dirPath, directory);
    return content ?? { error: `Attachments directory does not exist: ${directory}` };
  } catch (error) {
    if (error instanceof UnreadableFolderError) return { error: error.message };
    throw error;
  }
}

/** The files that the library file records now: this process keeps the list that it loaded */
async function readCurrentFiles(
  library: LibraryAccess,
  item: CslItem
): Promise<AttachmentFile[] | undefined> {
  return library.write((draft) => {
    const found = draft.findAgain(item);
    return found.item && (found.item.custom?.attachments?.files ?? []);
  });
}

/** The differences that sync may change, and those that it leaves out as the caller did not see them */
async function findChanges(
  library: LibraryAccess,
  item: CslItem,
  content: FolderContent,
  { yes = false, fix = false, correctNames = yes, seen, renames = {} }: SyncAttachmentOptions
) {
  const metadataFiles = item.custom?.attachments?.files ?? [];
  const differences = findDifferences(metadataFiles, content);
  if (!seen) return differences;
  const asked = { add: yes, remove: fix, correct: correctNames };
  const limit = (recordedFiles: AttachmentFile[]) =>
    limitToSeen(differences, seen, asked, { recordedFiles, renames }, content);
  const limited = limit(metadataFiles);
  if (limited.leftOut.length === 0) return { ...differences, ...limited };
  // Another command may have done it meanwhile
  const currentFiles = await readCurrentFiles(library, item);
  return { ...differences, ...limited, ...(currentFiles && limit(currentFiles)) };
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
    correctNames = yes,
    mergeEntries = yes || fix,
    idType = "id",
    attachmentsDirectory,
    roleOverrides,
    renames = {},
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

  const folder: SyncFolder = {
    dirPath: join(attachmentsDirectory, attachments.directory),
    directory: attachments.directory,
  };

  // Left by commands that were killed
  await deleteStaleWorkingFiles(folder.dirPath);

  // Get files from metadata and disk
  const metadataFiles = attachments.files || [];
  const content = await readFolderOf(folder);
  if ("error" in content) return errorResult(content.error);
  const differences = await findChanges(library, item, content, options);
  const { newFiles, missingFiles, changedNames, duplicateNames } = differences;

  // Determine if we should apply changes
  const shouldApplyNew = yes && newFiles.length > 0;
  const shouldApplyFix = fix && missingFiles.length > 0;
  const shouldCorrect = correctNames && changedNames.length > 0;
  const shouldMerge = mergeEntries && duplicateNames.length > 0;
  const shouldApply = [shouldApplyNew, shouldApplyFix, shouldCorrect, shouldMerge].includes(true);

  const done = shouldApply
    ? await applySync(library, item, {
        identifier,
        folder,
        content,
        attachments,
        newFiles,
        missingFiles,
        namesToCorrect: shouldCorrect ? changedNames : undefined,
        namesToMerge: shouldMerge ? duplicateNames : undefined,
        shouldApplyNew,
        shouldApplyFix,
        roleOverrides,
        renames,
      })
    : {};
  if ("error" in done) return errorResult(done.error);

  return {
    success: true,
    ...differences,
    directoryPath: normalizePathForOutput(folder.dirPath),
    applied: shouldApply,
    existingFiles: metadataFiles,
    ...done,
  };
}
