/**
 * Attach CLI commands: open, add, list, get, detach, sync
 */

import path from "node:path";
import type { Config } from "../../config/schema.js";
import type { IdentifierType } from "../../core/library-interface.js";
import { Library } from "../../core/library.js";
import { generateFilename } from "../../features/attachments/filename.js";
import {
  type AttachmentFile,
  RESERVED_ROLES,
  checkFulltext,
  findFulltextOfFormat,
  getExtension,
  isFulltextName,
} from "../../features/attachments/types.js";
import type { Selection } from "../../features/interactive/selection-target.js";
import { differsOnlyInForm, nameKey } from "../../features/operations/attachments/changed-names.js";
import {
  type AddAttachmentResult,
  type DetachAttachmentResult,
  type GetAttachmentResult,
  type ListAttachmentsResult,
  type OpenAttachmentResult,
  type AddAttachmentOptions as OperationAddOptions,
  type DetachAttachmentOptions as OperationDetachOptions,
  type GetAttachmentOptions as OperationGetOptions,
  type ListAttachmentsOptions as OperationListOptions,
  type OpenAttachmentOptions as OperationOpenOptions,
  type SyncAttachmentOptions as OperationSyncOptions,
  type SyncAttachmentResult,
  addAttachment,
  detachAttachment,
  getAttachment,
  listAttachments,
  openAttachment,
  syncAttachments,
} from "../../features/operations/attachments/index.js";
import {
  type AddedFile,
  type InferredFile,
  suggestRoleFromContext,
} from "../../features/operations/attachments/sync.js";
import { TakenNames } from "../../features/operations/attachments/taken-names.js";
import { type ExecutionContext, createExecutionContext } from "../execution-context.js";
import {
  ExitCode,
  PromptCancelledError,
  asArgument,
  askChoice,
  askConfirmation,
  describeUnrecordedFile,
  exitCodeOf,
  isTTY,
  loadConfigWithOverrides,
  readIdentifierFromStdin,
  setExitCode,
  setExitCodeAfterSave,
} from "../helpers.js";
import { formatDifferingEntries } from "./attach-differing-entries.js";

// ============================================================================
// Options interfaces
// ============================================================================

/**
 * Options for attach open command
 */
export interface AttachOpenOptions {
  identifier: string;
  filename?: string;
  role?: string;
  print?: boolean;
  noSync?: boolean;
  idType?: IdentifierType;
  attachmentsDirectory: string;
}

/**
 * Options for attach add command
 */
export interface AttachAddOptions {
  identifier: string;
  filePath: string;
  role: string;
  label?: string;
  move?: boolean;
  force?: boolean;
  idType?: IdentifierType;
  attachmentsDirectory: string;
}

/**
 * Options for attach list command
 */
export interface AttachListOptions {
  identifier: string;
  role?: string;
  idType?: IdentifierType;
  attachmentsDirectory: string;
}

/**
 * Options for attach get command
 */
export interface AttachGetOptions {
  identifier: string;
  filename?: string;
  role?: string;
  stdout?: boolean;
  idType?: IdentifierType;
  attachmentsDirectory: string;
}

/**
 * Options for attach detach command
 */
export interface AttachDetachOptions {
  identifier: string;
  filename?: string;
  role?: string;
  all?: boolean;
  removeFiles?: boolean;
  idType?: IdentifierType;
  attachmentsDirectory: string;
  /** Files beside the library file and backups are never deleted */
  libraryPath?: string;
  backupDirectory?: string;
}

/**
 * Options for attach sync command
 */
export interface AttachSyncOptions {
  identifier: string;
  yes?: boolean;
  fix?: boolean;
  /** Record the names that files have in the folder. Default: the value of `yes` */
  correctNames?: boolean;
  /** Keep one of the equal entries of a name. Default: true with `yes` or `fix` */
  mergeEntries?: boolean;
  idType?: IdentifierType;
  attachmentsDirectory: string;
  roleOverrides?: Record<string, { role: string; label?: string }>;
  /** Skip file renaming (used in Step 6) */
  noRename?: boolean;
  /** Rename files on disk (key: current filename, value: new filename) */
  renames?: Record<string, string>;
  /** The result of the dry run from which roles and names were chosen: nothing else is changed */
  seen?: SyncAttachmentResult;
}

// Re-export result types
export type {
  AddAttachmentResult,
  DetachAttachmentResult,
  GetAttachmentResult,
  ListAttachmentsResult,
  OpenAttachmentResult,
  SyncAttachmentResult,
};

// ============================================================================
// Execute functions
// ============================================================================

/**
 * Execute attach open command
 */
export async function executeAttachOpen(
  options: AttachOpenOptions,
  context: ExecutionContext
): Promise<OpenAttachmentResult> {
  const operationOptions: OperationOpenOptions = {
    identifier: options.identifier,
    attachmentsDirectory: options.attachmentsDirectory,
    ...(options.filename !== undefined && { filename: options.filename }),
    ...(options.role !== undefined && { role: options.role }),
    ...(options.print !== undefined && { print: options.print }),
    ...(options.idType !== undefined && { idType: options.idType }),
  };

  return openAttachment(context.library, operationOptions);
}

/**
 * Execute attach add command
 */
export async function executeAttachAdd(
  options: AttachAddOptions,
  context: ExecutionContext
): Promise<AddAttachmentResult> {
  const operationOptions: OperationAddOptions = {
    identifier: options.identifier,
    filePath: options.filePath,
    role: options.role,
    attachmentsDirectory: options.attachmentsDirectory,
    ...(options.label !== undefined && { label: options.label }),
    ...(options.move !== undefined && { move: options.move }),
    ...(options.force !== undefined && { force: options.force }),
    ...(options.idType !== undefined && { idType: options.idType }),
  };

  return addAttachment(context.library, operationOptions);
}

/**
 * Execute attach list command
 */
export async function executeAttachList(
  options: AttachListOptions,
  context: ExecutionContext
): Promise<ListAttachmentsResult> {
  const operationOptions: OperationListOptions = {
    identifier: options.identifier,
    attachmentsDirectory: options.attachmentsDirectory,
    ...(options.role !== undefined && { role: options.role }),
    ...(options.idType !== undefined && { idType: options.idType }),
  };

  return listAttachments(context.library, operationOptions);
}

/**
 * Execute attach get command
 */
export async function executeAttachGet(
  options: AttachGetOptions,
  context: ExecutionContext
): Promise<GetAttachmentResult> {
  const operationOptions: OperationGetOptions = {
    identifier: options.identifier,
    attachmentsDirectory: options.attachmentsDirectory,
    ...(options.filename !== undefined && { filename: options.filename }),
    ...(options.role !== undefined && { role: options.role }),
    ...(options.stdout !== undefined && { stdout: options.stdout }),
    ...(options.idType !== undefined && { idType: options.idType }),
  };

  return getAttachment(context.library, operationOptions);
}

/**
 * Execute attach detach command
 */
export async function executeAttachDetach(
  options: AttachDetachOptions,
  context: ExecutionContext
): Promise<DetachAttachmentResult> {
  const operationOptions: OperationDetachOptions = {
    identifier: options.identifier,
    attachmentsDirectory: options.attachmentsDirectory,
    ...(options.filename !== undefined && { filename: options.filename }),
    ...(options.role !== undefined && { role: options.role }),
    ...(options.all !== undefined && { all: options.all }),
    ...(options.removeFiles !== undefined && { removeFiles: options.removeFiles }),
    ...(options.idType !== undefined && { idType: options.idType }),
    ...(options.libraryPath !== undefined && { libraryPath: options.libraryPath }),
    ...(options.backupDirectory !== undefined && { backupDirectory: options.backupDirectory }),
  };

  return detachAttachment(context.library, operationOptions);
}

/**
 * Execute attach sync command
 */
export async function executeAttachSync(
  options: AttachSyncOptions,
  context: ExecutionContext
): Promise<SyncAttachmentResult> {
  const operationOptions: OperationSyncOptions = {
    identifier: options.identifier,
    attachmentsDirectory: options.attachmentsDirectory,
    ...(options.yes !== undefined && { yes: options.yes }),
    ...(options.fix !== undefined && { fix: options.fix }),
    ...(options.correctNames !== undefined && { correctNames: options.correctNames }),
    ...(options.mergeEntries !== undefined && { mergeEntries: options.mergeEntries }),
    ...(options.idType !== undefined && { idType: options.idType }),
    ...(options.roleOverrides !== undefined && { roleOverrides: options.roleOverrides }),
    ...(options.renames !== undefined && { renames: options.renames }),
    ...(options.seen !== undefined && { seen: options.seen }),
  };

  return syncAttachments(context.library, operationOptions);
}

// ============================================================================
// Output formatting functions
// ============================================================================

/**
 * Format attach open output
 */
export function formatAttachOpenOutput(result: OpenAttachmentResult): string {
  if (!result.success) {
    return `Error: ${result.error}`;
  }

  if (result.directoryCreated) {
    return `Created and opened: ${result.path}`;
  }

  return `Opened: ${result.path}`;
}

/**
 * Format attach add output
 */
export function formatAttachAddOutput(result: AddAttachmentResult, identifier = "<id>"): string {
  if (result.requiresConfirmation) {
    return result.isUnrecorded
      ? describeUnrecordedFile(result.existingFile, identifier)
      : `File already exists: ${result.existingFile}\nUse --force to overwrite.`;
  }

  if (!result.success) {
    return `Error: ${result.error}`;
  }

  const added = result.overwritten
    ? `Added (overwritten): ${result.filename}`
    : `Added: ${result.filename}`;
  return result.warning ? `${added}\nWarning: ${result.warning}` : added;
}

/**
 * Format attach list output
 */
export function formatAttachListOutput(result: ListAttachmentsResult, identifier: string): string {
  if (!result.success) {
    return `Error: ${result.error}`;
  }

  if (result.files.length === 0) {
    return `No attachments for reference: ${identifier}`;
  }

  // Group files by role
  const grouped = new Map<string, AttachmentFile[]>();
  for (const file of result.files) {
    const existing = grouped.get(file.role) ?? [];
    existing.push(file);
    grouped.set(file.role, existing);
  }

  const lines: string[] = [];
  lines.push(`Attachments for ${identifier} (${result.directory}/):`);
  lines.push("");

  for (const [role, files] of grouped) {
    lines.push(`${role}:`);
    for (const file of files) {
      if (file.label) {
        lines.push(`  ${file.filename} - "${file.label}"`);
      } else {
        lines.push(`  ${file.filename}`);
      }
    }
    lines.push("");
  }

  return lines.join("\n").trimEnd();
}

/**
 * Format attach get output
 */
export function formatAttachGetOutput(result: GetAttachmentResult): string {
  if (!result.success) {
    return `Error: ${result.error}`;
  }

  if (result.content) {
    return result.content.toString();
  }

  return result.path ?? "";
}

/**
 * Format attach detach output
 */
export function formatAttachDetachOutput(result: DetachAttachmentResult): string {
  if (!result.success) {
    return `Error: ${result.error}`;
  }

  const lines: string[] = [];
  const notDeleted = [...(result.kept ?? []), ...(result.unverified ?? [])];
  for (const filename of result.detached) {
    const reason = notDeleted.find((file) => file.filename === filename)?.reason;
    if (result.deleted.includes(filename)) {
      lines.push(`Detached and deleted: ${filename}`);
    } else if (reason) {
      lines.push(`Detached: ${filename} (not deleted: ${reason})`);
    } else {
      lines.push(`Detached: ${filename}`);
    }
  }

  if (result.directoryDeleted) {
    lines.push("Directory removed.");
  }

  return lines.join("\n");
}

/**
 * Helper function to pluralize
 */
function pluralize(count: number, singular: string): string {
  return count > 1 ? `${singular}s` : singular;
}

/**
 * Format the new files as they were recorded: under their new names, with the roles applied
 */
function formatAddedFilesSection(addedFiles: AddedFile[], lines: string[]): void {
  const count = addedFiles.length;
  if (count === 0) return;

  lines.push(`Added ${count} ${pluralize(count, "file")}:`);
  for (const file of addedFiles) {
    const renamedPart = file.renamedFrom ? ` (renamed from ${file.renamedFrom})` : "";
    const labelPart = file.label ? `, label: "${file.label}"` : "";
    lines.push(`  ${file.filename}${renamedPart} → role: ${file.role}${labelPart}`);
  }
  lines.push("");
}

/**
 * What `attach sync` was asked to change: add the new files (`--yes`), remove the entries of the
 * missing ones (`--fix`)
 */
export interface SyncAsked {
  yes: boolean;
  fix: boolean;
}

/**
 * Format new files section
 * @param isAdded - Whether the sync added the new files
 */
function formatNewFilesSection(
  result: SyncAttachmentResult,
  isAdded: boolean,
  lines: string[]
): void {
  if (isAdded && result.addedFiles) {
    formatAddedFilesSection(result.addedFiles, lines);
    return;
  }

  const count = result.newFiles.length;
  if (count === 0) return;

  const verb = isAdded ? "Added" : "Found";
  const suffix = isAdded ? "" : " new";
  lines.push(`${verb} ${count}${suffix} ${pluralize(count, "file")}:`);

  for (const file of result.newFiles) {
    const labelPart = file.label ? `, label: "${file.label}"` : "";
    lines.push(`  ${file.filename} → role: ${file.role}${labelPart}`);
  }
  lines.push("");
}

/**
 * A note on a missing file if the folder has files whose names differ only in letter case or Unicode
 * form: they are not taken for the same file, but may be it
 */
function describeSimilarFiles(result: SyncAttachmentResult, missing: string): string {
  const similar = (result.similarFiles ?? [])
    .filter((s) => s.recordedAs === missing)
    .map((s) => s.filename);
  if (similar.length === 0) return "";
  const isRenamed = result.addedFiles?.some((f) => similar.includes(f.renamedFrom ?? ""));
  const names = `the folder ${isRenamed ? "had" : "has"} ${similar.join(", ")}`;
  const verb = similar.length > 1 ? "differ" : "differs";
  return ` (${names}, which ${verb} only in letter case or Unicode form)`;
}

/**
 * Format missing files section
 */
function formatMissingFilesSection(result: SyncAttachmentResult, lines: string[]): void {
  // After --fix: the entries that were removed. Otherwise the entries are kept
  const isRemoved = result.applied && result.removedFiles !== undefined;
  const files = isRemoved ? (result.removedFiles ?? []) : result.missingFiles;
  const count = files.length;
  if (count === 0) return;

  const header = isRemoved
    ? `Removed ${count} missing ${pluralize(count, "file")} from metadata:`
    : `Missing ${count} ${pluralize(count, "file")} (in metadata but not on disk):`;
  lines.push(header);

  for (const filename of files) {
    lines.push(`  ${filename}${describeSimilarFiles(result, filename)}`);
  }
  lines.push("");
}

/**
 * Format the recorded files whose names in the folder differ only in letter case or Unicode form
 */
function formatChangedNamesSection(result: SyncAttachmentResult, lines: string[]): void {
  const isCorrected = result.applied && result.correctedNames !== undefined;
  const names = (isCorrected ? result.correctedNames : result.changedNames) ?? [];
  const count = names.length;
  if (count === 0) return;

  lines.push(
    isCorrected
      ? `Updated ${count} ${pluralize(count, "name")} in metadata:`
      : `Changed ${count} ${pluralize(count, "name")} (only in letter case or Unicode form):`
  );
  for (const { filename, recordedAs } of names) {
    // Names that differ only in Unicode form look the same
    const note = differsOnlyInForm(recordedAs, filename) ? " (Unicode form)" : "";
    lines.push(`  ${recordedAs} → ${filename}${note}`);
  }
  lines.push("");
}

/** Format the names that the list records more than once, with equal entries */
function formatDuplicateNamesSection(result: SyncAttachmentResult, lines: string[]): void {
  const isMerged = result.applied && result.mergedNames !== undefined;
  const names = (isMerged ? result.mergedNames : result.duplicateNames) ?? [];
  // Entries of a missing file that --fix removed
  const shown = names.filter((name) => !result.removedFiles?.includes(name));
  const count = shown.length;
  if (count === 0) return;

  lines.push(
    isMerged
      ? `Kept one of the equal entries of ${count} ${pluralize(count, "file")} in metadata:`
      : `Recorded more than once, with equal entries: ${count} ${pluralize(count, "file")}`
  );
  lines.push(...shown.map((name) => `  ${name}`), "");
}

/** Entries of the folder that cannot be read, which sync leaves as they are */
function formatUnreadableSection(result: SyncAttachmentResult, lines: string[]): void {
  const unreadable = result.unreadable ?? [];
  if (unreadable.length > 0) {
    const count = unreadable.length;
    lines.push(`Cannot read ${count} ${count > 1 ? "entries" : "entry"} of the folder:`);
    const recorded = new Set(result.existingFiles?.map((f) => nameKey(f.filename)));
    for (const { filename, reason } of unreadable) {
      const note = recorded.has(nameKey(filename)) ? ", its entry in metadata is kept" : "";
      lines.push(`  ${filename} (${reason}${note})`);
    }
    lines.push("");
  }
}

/**
 * Names recorded more than once with entries that differ, which sync leaves as they are
 * @param argument - The identifier as an argument of the commands that solve it
 * @param newNames - The names that a run would give to new files, if it has not yet
 */
function formatDifferingSection(
  result: SyncAttachmentResult,
  argument: string,
  lines: string[],
  newNames: string[] = []
): void {
  const differing = (result.differingEntries ?? []).filter(
    ({ filename }) => !result.removedFiles?.includes(filename)
  );
  for (const entries of differing) {
    lines.push(...formatDifferingEntries(entries, result, argument, newNames), "");
  }
}

/** What sync was to change, but found otherwise than before (`leftOut`) */
function formatLeftOutSection(result: SyncAttachmentResult, lines: string[]): void {
  const leftOut = result.leftOut ?? [];
  const count = leftOut.length;
  if (count === 0) return;
  lines.push(
    `Left out ${count} ${pluralize(count, "file")}, which changed while sync ran. Run the command again:`,
    ...leftOut.map(({ filename, reason }) => `  ${filename} (${reason})`),
    ""
  );
}

/** The kinds of changes that a sync found */
function changesOf(result: SyncAttachmentResult) {
  const hasNewFiles = result.newFiles.length > 0;
  const hasMissingFiles = result.missingFiles.length > 0;
  const hasChangedNames = (result.changedNames ?? []).length > 0;
  const hasDuplicateNames = (result.duplicateNames ?? []).length > 0;
  return {
    hasNewFiles,
    hasMissingFiles,
    hasChangedNames,
    hasDuplicateNames,
    hasAny: hasNewFiles || hasMissingFiles || hasChangedNames || hasDuplicateNames,
  };
}

// ============================================================================
// Role suggestion and rename helpers
// ============================================================================

/** The role suggested for a file named as the fulltext of a format that has one */
const ROLE_FOR_TAKEN_FULLTEXT = "supplement";

/**
 * The files whose roles are known before any suggestion: those recorded, and the new files named by
 * the convention. A list records one fulltext file of each format, so a new file named as the
 * fulltext of a format that has one (recorded, or an earlier new file) is "taken": it gets another
 * role.
 */
function knownRoles(
  newFiles: InferredFile[],
  existingFiles: AttachmentFile[]
): { context: InferredFile[]; taken: Set<string> } {
  const context: InferredFile[] = existingFiles.map(({ filename, role }) => ({ filename, role }));
  const taken = new Set<string>();
  // `fulltext.<ext>` first: of two new fulltext files of a format, it is the fulltext
  const isNamedFulltext = (f: InferredFile) => f.role === "fulltext" && isFulltextName(f.filename);
  const named = newFiles.filter((f) => f.role !== "other");
  for (const file of [
    ...named.filter(isNamedFulltext),
    ...named.filter((f) => !isNamedFulltext(f)),
  ]) {
    if (file.role === "fulltext" && findFulltextOfFormat(context, file.filename)) {
      taken.add(file.filename);
      continue;
    }
    context.push(file);
  }
  return { context, taken };
}

/**
 * Build role overrides from context-based suggestions for files inferred as "other", and for files
 * named as the fulltext of a format that has one.
 * Pure function: uses suggestRoleFromContext to suggest roles. The context is the recorded files,
 * the new files named by the convention, and the roles suggested before.
 *
 * @param existingFiles - The files that the list records (and keeps)
 */
export function buildRoleOverridesFromSuggestions(
  newFiles: InferredFile[],
  existingFiles: AttachmentFile[] = []
): Record<string, { role: string; label?: string }> {
  const overrides: Record<string, { role: string; label?: string }> = {};
  const { context, taken } = knownRoles(newFiles, existingFiles);
  for (const file of newFiles) {
    if (taken.has(file.filename)) {
      overrides[file.filename] = {
        role: ROLE_FOR_TAKEN_FULLTEXT,
        ...(file.label && { label: file.label }),
      };
      continue;
    }
    if (file.role !== "other") continue;
    const suggested = suggestRoleFromContext(file.filename, [...context]);
    if (suggested) {
      overrides[file.filename] = { role: suggested };
      context.push({ filename: file.filename, role: suggested });
    }
  }
  return overrides;
}

/** The files that the list keeps: those recorded, without the missing ones that `--fix` removes */
function keptFiles(result: SyncAttachmentResult, fix: boolean | undefined): AttachmentFile[] {
  const existing = result.existingFiles ?? [];
  return fix ? existing.filter((f) => !result.missingFiles.includes(f.filename)) : existing;
}

/** The names with several equal entries, without the missing files whose entries `--fix` removes */
function withoutRemoved(result: SyncAttachmentResult, fix: boolean): string[] {
  const names = result.duplicateNames ?? [];
  return fix ? names.filter((name) => !result.missingFiles.includes(name)) : names;
}

/**
 * The names that a new file cannot get: those in the folder, and those that the list keeps
 * (`keptFiles`)
 */
function takenNames(result: SyncAttachmentResult, fix: boolean | undefined): string[] {
  return [...(result.folderNames ?? []), ...keptFiles(result, fix).map((f) => f.filename)];
}

/**
 * Generate a rename map for files whose names don't match the naming convention
 * after role override. Key: current filename, Value: new filename. A new name that is taken, also in
 * another letter case or Unicode form, or by an earlier new file, gets a number (`-2`, `-3`, ...).
 *
 * @param namesInUse - The names in the folder and in the list (`takenNames`)
 */
export function generateRenameMap(
  newFiles: InferredFile[],
  overrides: Record<string, { role: string; label?: string }>,
  namesInUse: string[] = []
): Record<string, string> {
  const renames: Record<string, string> = {};
  const taken = new TakenNames([...namesInUse, ...newFiles.map((f) => f.filename)]);
  for (const file of newFiles) {
    const override = overrides[file.filename];
    if (!override) continue;
    const ext = path.extname(file.filename);
    // The new name has the extension in lower case, as `attach add` gives it
    const lowerExt = ext.toLowerCase();
    const extWithoutDot = lowerExt.startsWith(".") ? lowerExt.slice(1) : lowerExt;
    const baseName = ext ? file.filename.slice(0, -ext.length) : file.filename;
    // Check if filename already matches the canonical form (role.ext or role-label.ext).
    // If it does, no rename is needed.
    const canonical = generateFilename(override.role, extWithoutDot, override.label);
    if (canonical !== file.filename) {
      // For files with a label, the canonical name is the target.
      // For files without a label, preserve the original basename with a role prefix.
      const wanted = override.label ? canonical : `${override.role}-${baseName}${lowerExt}`;
      const newName = taken.firstFree(wanted, file.filename);
      taken.add(newName);
      renames[file.filename] = newName;
    }
  }
  return renames;
}

/**
 * Format a single file entry in the suggestion preview.
 */
function formatSuggestedFileEntry(
  file: InferredFile,
  suggestions: Record<string, { role: string; label?: string }>,
  renames: Record<string, string>,
  lines: string[]
): void {
  lines.push(`    ${file.filename}`);
  const suggestion = suggestions[file.filename];
  if (suggestion) {
    lines.push(`      role: ${suggestion.role} (suggested, inferred: ${file.role})`);
  } else {
    const labelPart = file.label ? `, label: "${file.label}"` : "";
    lines.push(`      role: ${file.role}${labelPart}`);
  }
  const rename = renames[file.filename];
  if (rename) {
    lines.push(`      rename: ${rename}`);
  }
}

/** The output if there is nothing that sync could change: what it cannot change, if anything */
function formatNothingToChange(
  result: SyncAttachmentResult,
  argument: string,
  hasUnreadable = true
): string {
  const lines: string[] = [];
  if (hasUnreadable) formatUnreadableSection(result, lines);
  formatDifferingSection(result, argument, lines);
  formatLeftOutSection(result, lines);
  return lines.length > 0 ? [...lines, "No changes made."].join("\n") : "Already in sync.";
}

/**
 * Format sync preview with role suggestions and rename previews for non-TTY output.
 *
 * @param isUuid - The identifier is a uuid: the commands it suggests take `--uuid`
 */
export function formatSyncPreviewWithSuggestions(
  result: SyncAttachmentResult,
  suggestions: Record<string, { role: string; label?: string }>,
  renames: Record<string, string>,
  identifier: string,
  isUuid?: boolean
): string {
  if (!result.success) {
    return `Error: ${result.error}`;
  }

  const { hasNewFiles, hasMissingFiles, hasChangedNames, hasDuplicateNames, hasAny } =
    changesOf(result);
  const hasRenames = Object.keys(renames).length > 0;
  const argument = asArgument(identifier, isUuid);

  if (!hasAny) return formatNothingToChange(result, argument);

  const lines: string[] = [];
  lines.push(`Sync preview for ${identifier}:`);

  if (hasNewFiles) {
    lines.push("  New files:");
    for (const file of result.newFiles) {
      formatSuggestedFileEntry(file, suggestions, renames, lines);
    }
    lines.push("");
  }

  formatChangedNamesSection(result, lines);
  formatDuplicateNamesSection(result, lines);
  formatMissingFilesSection(result, lines);
  formatUnreadableSection(result, lines);
  formatDifferingSection(result, argument, lines, Object.values(renames));

  if (hasNewFiles || hasChangedNames || hasDuplicateNames) {
    lines.push(`To apply: ref attach sync ${argument} --yes`);
  }
  if (hasRenames) {
    lines.push(`To apply without renaming: ref attach sync ${argument} --yes --no-rename`);
  }
  if (hasMissingFiles) {
    lines.push(`To remove missing files: ref attach sync ${argument} --fix`);
  }

  return lines.join("\n").trimEnd();
}

/** Say which flags make the changes that were not made */
function formatSyncHints(result: SyncAttachmentResult, isAdded: boolean, lines: string[]): void {
  const { hasNewFiles, hasMissingFiles, hasChangedNames, hasDuplicateNames } = changesOf(result);
  const withYes = [
    ...(hasNewFiles && !isAdded ? ["add new files"] : []),
    ...(hasChangedNames && !result.correctedNames ? ["update the names in metadata"] : []),
    ...(hasDuplicateNames && !result.mergedNames ? ["keep one of the equal entries"] : []),
  ];
  if (withYes.length > 0) {
    lines.push(`Run with --yes to ${withYes.join(" and ")}`);
  }
  if (hasMissingFiles && result.removedFiles === undefined) {
    lines.push("Run with --fix to remove missing files from metadata");
  }
}

/**
 * Format attach sync output
 * @param asked - What the sync was asked to change. Without it, a sync that applied changes is taken
 *   as asked for both, and one that did not as a dry run
 * @param hasHints - Whether to say which flags make the other changes, and what cannot be read: not
 *   after the questions of a terminal, where it was said before
 * @param argument - The identifier as an argument of the commands that it suggests
 */
export function formatAttachSyncOutput(
  result: SyncAttachmentResult,
  asked?: SyncAsked,
  hasHints = true,
  argument = "<id>"
): string {
  if (!result.success) {
    return `Error: ${result.error}`;
  }

  if (!changesOf(result).hasAny) return formatNothingToChange(result, argument, hasHints);

  const { yes, fix } = asked ?? { yes: result.applied, fix: result.applied };
  const isAdded = result.applied && yes;
  const lines: string[] = [];
  formatNewFilesSection(result, isAdded, lines);
  formatChangedNamesSection(result, lines);
  formatDuplicateNamesSection(result, lines);
  formatMissingFilesSection(result, lines);
  if (hasHints) formatUnreadableSection(result, lines);
  formatDifferingSection(result, argument, lines);
  formatLeftOutSection(result, lines);

  // The sections above end with a blank line
  if (result.applied) {
    lines.push("Changes applied.");
  } else if (yes || fix) {
    lines.push("No changes made.");
  } else {
    lines.push("(dry-run: no changes made)");
  }
  if (!hasHints) return lines.join("\n").trimEnd();
  formatSyncHints(result, isAdded, lines);

  return lines.join("\n").trimEnd();
}

/**
 * Format sync preview for TTY interactive mode (no dry-run hints)
 */
function formatSyncPreview(result: SyncAttachmentResult): string {
  if (!result.success) {
    return `Error: ${result.error}`;
  }

  const lines: string[] = [];
  formatNewFilesSection(result, result.applied, lines);
  formatMissingFilesSection(result, lines);

  return lines.join("\n").trimEnd();
}

/**
 * Get exit code for attach command result. A sync that left out something that it was to change has
 * not done what was asked for
 */
export function getAttachExitCode(
  result:
    | OpenAttachmentResult
    | AddAttachmentResult
    | ListAttachmentsResult
    | GetAttachmentResult
    | DetachAttachmentResult
    | SyncAttachmentResult
): number {
  const isIncomplete = "leftOut" in result && (result.leftOut ?? []).length > 0;
  return result.success && !isIncomplete ? 0 : 1;
}

// ============================================================================
// Interactive mode and action handlers
// ============================================================================

/**
 * Execute interactive selection for attach commands (single-select).
 */
async function executeInteractiveSelect(
  context: ExecutionContext,
  config: Config
): Promise<Selection> {
  const { withAlternateScreen } = await import("../../features/interactive/alternate-screen.js");
  const { selectReferencesOrExit } = await import("../../features/interactive/reference-select.js");

  const allReferences = await context.library.getAll();

  // Run TUI session in alternate screen to preserve terminal scrollback
  return withAlternateScreen(() =>
    selectReferencesOrExit(allReferences, { multiSelect: false }, config.cli.tui)
  );
}

/**
 * Resolve identifier from argument, stdin, or interactive selection. The selection screen gives the
 * uuid if another reference has the id (#156), and then sets `options.uuid`.
 */
async function resolveIdentifier(
  identifierArg: string | undefined,
  options: { uuid?: boolean },
  context: ExecutionContext,
  config: Config
): Promise<string> {
  if (identifierArg) {
    return identifierArg;
  }

  if (isTTY()) {
    const { identifiers, byUuid } = await executeInteractiveSelect(context, config);
    options.uuid = byUuid;
    return identifiers[0] ?? "";
  }

  const stdinId = await readIdentifierFromStdin();
  if (!stdinId) {
    process.stderr.write(
      "Error: No identifier provided. Provide an ID, pipe one via stdin, or run interactively in a TTY.\n"
    );
    setExitCode(ExitCode.ERROR);
    return "";
  }
  return stdinId;
}

/**
 * Options for attach open action
 */
export interface AttachOpenActionOptions {
  print?: boolean;
  role?: string;
  sync?: boolean;
  uuid?: boolean;
}

/**
 * Display naming convention for interactive mode
 */
function displayNamingConvention(identifier: string, dirPath: string): void {
  process.stderr.write(`\nOpening attachments directory for ${identifier}...\n\n`);
  process.stderr.write(NAMING_CONVENTION);
  process.stderr.write(`Directory: ${dirPath}/\n\n`);
}

/**
 * The names that sync gives a role, as `attach open` shows them. Other names, custom roles
 * (`slides-talk.pdf`) included, are asked for (`other` by default); `attach add --role` records a
 * custom role.
 */
export const NAMING_CONVENTION = [
  "File naming convention:",
  "  fulltext.pdf / fulltext.md    - Paper body",
  "  supplement-{label}.ext        - Supplementary materials",
  "  notes-{label}.ext             - Your notes",
  "  draft-{label}.ext             - Draft versions",
  "  other names                   - You are asked for the role",
  "",
  "",
].join("\n");

/**
 * Wait for user to press Enter
 */
async function waitForEnter(): Promise<void> {
  return new Promise((resolve) => {
    process.stderr.write("Press Enter when done editing...");
    process.stdin.setRawMode(true);
    process.stdin.resume();

    // Use a timer to keep the event loop alive.
    // In Node.js 22+, stdin.ref() alone may not be sufficient after enquirer prompts
    // complete, as enquirer may leave stdin in a state where ref() doesn't work as expected.
    const keepAliveTimer = setInterval(() => {
      // No-op: timer exists solely to keep event loop active
    }, 60000);

    // Also call ref() for belt-and-suspenders approach
    if (typeof process.stdin.ref === "function") {
      process.stdin.ref();
    }

    process.stdin.once("data", () => {
      clearInterval(keepAliveTimer);
      process.stdin.setRawMode(false);
      process.stdin.pause();
      process.stderr.write("\n\n");
      resolve();
    });
  });
}

/**
 * Prompt user to confirm renames for each file in the rename map.
 * Returns accepted renames (subset of renameMap).
 */
async function promptForRenames(
  renameMap: Record<string, string>
): Promise<Record<string, string>> {
  const accepted: Record<string, string> = {};
  for (const [oldName, newName] of Object.entries(renameMap)) {
    const shouldRename = await askConfirmation(`Rename ${oldName} \u2192 ${newName}?`);
    if (shouldRename) {
      accepted[oldName] = newName;
    }
  }
  return accepted;
}

/**
 * Display file preview with optional rename info.
 */
function showFilePreview(
  previewFiles: InferredFile[],
  acceptedRenames: Record<string, string>
): void {
  process.stderr.write("\nScanning directory...\n\n");
  process.stderr.write(
    `Found ${previewFiles.length} new file${previewFiles.length > 1 ? "s" : ""}:\n`
  );
  for (const file of previewFiles) {
    const labelPart = file.label ? `, label: "${file.label}"` : "";
    const renamePart = acceptedRenames[file.filename]
      ? ` (rename \u2192 ${acceptedRenames[file.filename]})`
      : "";
    process.stderr.write(
      `  \u2713 ${file.filename} \u2192 role: ${file.role}${labelPart}${renamePart}\n`
    );
  }
}

/**
 * Build preview files with overrides applied: the role and label that are recorded. A file whose
 * role is given is recorded with the label given with it, not the one inferred from its name.
 */
function buildPreviewFiles(
  newFiles: InferredFile[],
  roleOverrides: Record<string, { role: string; label?: string }>
): InferredFile[] {
  return newFiles.map((file) => {
    const override = roleOverrides[file.filename];
    if (override) {
      const { filename } = file;
      return { filename, role: override.role, ...(override.label && { label: override.label }) };
    }
    return file;
  });
}

/** What the sync after `attach open` did */
function formatUpdateReport(
  result: SyncAttachmentResult,
  identifier: string,
  argument: string
): string {
  if (!result.success) return `Sync error: ${result.error}\n`;
  const lines = result.applied ? ["", `Updated metadata for ${identifier}.`] : [];
  formatDifferingSection(result, argument, lines);
  formatLeftOutSection(result, lines);
  return lines.length > 0 ? `${lines.join("\n").trimEnd()}\n` : "";
}

/**
 * Sync new files with interactive role assignment prompt.
 * Shared logic for both `attach open` and `attach sync` interactive flows.
 *
 * Flow: dry-run → ask about changed names → prompt for unknown roles → show preview → confirm → apply
 *
 * @returns The exit code: an error if sync failed, or left out something that was to be changed
 */
export async function syncNewFilesWithRolePrompt(
  identifier: string,
  attachmentsDirectory: string,
  idType: "uuid" | undefined,
  context: ExecutionContext
): Promise<number> {
  // Dry-run to discover new files
  const dryRunResult = await executeAttachSync(
    {
      identifier,
      attachmentsDirectory,
      ...(idType && { idType }),
    },
    context
  );

  if (!dryRunResult.success) {
    process.stderr.write(`Sync error: ${dryRunResult.error}\n`);
    return getAttachExitCode(dryRunResult);
  }

  showUnreadable(dryRunResult);
  const argument = asArgument(identifier, idType === "uuid");
  const { hasNewFiles, hasChangedNames, hasDuplicateNames } = changesOf(dryRunResult);
  if (!hasNewFiles && !hasChangedNames && !hasDuplicateNames) {
    showDiffering(dryRunResult, argument);
    process.stderr.write("No new files detected.\n");
    return ExitCode.SUCCESS;
  }

  const shouldCorrect = hasChangedNames && (await askToCorrectNames(dryRunResult));
  const shouldMerge = hasDuplicateNames && (await askToMergeEntries(dryRunResult));

  // Prompt for role assignment on unknown files
  const roleOverrides = await promptForUnknownRoles(
    dryRunResult.newFiles,
    dryRunResult.existingFiles
  );

  // Compute potential renames and prompt for each
  const renameMap = generateRenameMap(
    dryRunResult.newFiles,
    roleOverrides,
    takenNames(dryRunResult, false)
  );
  const acceptedRenames = await promptForRenames(renameMap);

  // Build and show preview
  if (hasNewFiles) {
    showFilePreview(buildPreviewFiles(dryRunResult.newFiles, roleOverrides), acceptedRenames);
  }

  // Confirm
  const shouldAdd = hasNewFiles && (await askConfirmation("\nAdd new files to metadata?"));
  if (!shouldAdd && !shouldCorrect && !shouldMerge) {
    showDiffering(dryRunResult, argument);
    process.stderr.write("No changes made.\n");
    return ExitCode.SUCCESS;
  }

  // Apply with overrides and renames
  const hasOverrides = Object.keys(roleOverrides).length > 0;
  const hasRenames = Object.keys(acceptedRenames).length > 0;
  const applyResult = await executeAttachSync(
    {
      identifier,
      attachmentsDirectory,
      yes: shouldAdd,
      correctNames: shouldCorrect,
      mergeEntries: shouldMerge,
      seen: dryRunResult,
      ...(idType && { idType }),
      ...(shouldAdd && hasOverrides && { roleOverrides }),
      ...(shouldAdd && hasRenames && { renames: acceptedRenames }),
    },
    context
  );

  process.stderr.write(formatUpdateReport(applyResult, identifier, argument));
  return getAttachExitCode(applyResult);
}

/**
 * Run interactive mode: show convention, wait for Enter, sync with role prompt
 */
export async function runInteractiveMode(
  identifier: string,
  dirPath: string,
  attachmentsDirectory: string,
  idType: "uuid" | undefined,
  context: ExecutionContext
): Promise<number> {
  displayNamingConvention(identifier, dirPath);
  await waitForEnter();
  return syncNewFilesWithRolePrompt(identifier, attachmentsDirectory, idType, context);
}

/**
 * Build open options from action options
 */
function buildOpenOptions(
  identifier: string,
  filenameArg: string | undefined,
  options: AttachOpenActionOptions,
  attachmentsDirectory: string
): AttachOpenOptions {
  return {
    identifier,
    attachmentsDirectory,
    ...(filenameArg && { filename: filenameArg }),
    ...(options.print && { print: options.print }),
    ...(options.role && { role: options.role }),
    ...(options.uuid && { idType: "uuid" as const }),
  };
}

/**
 * Handle 'attach open' command action.
 */
export async function handleAttachOpenAction(
  identifierArg: string | undefined,
  filenameArg: string | undefined,
  options: AttachOpenActionOptions,
  globalOpts: Record<string, unknown>
): Promise<void> {
  try {
    const config = await loadConfigWithOverrides({ ...globalOpts, ...options });
    const context = await createExecutionContext(config, Library.load);
    const identifier = await resolveIdentifier(identifierArg, options, context, config);

    const isDirectoryMode = !filenameArg && !options.role;
    const shouldUseInteractive =
      isTTY() && isDirectoryMode && !options.print && options.sync !== false;
    const openOptions = buildOpenOptions(
      identifier,
      filenameArg,
      options,
      config.attachments.directory
    );
    const result = await executeAttachOpen(openOptions, context);

    if (!result.success) {
      process.stderr.write(`Error: ${result.error}\n`);
      setExitCode(ExitCode.ERROR);
      return;
    }

    if (options.print) {
      process.stdout.write(`${result.path}\n`);
      setExitCode(ExitCode.SUCCESS);
      return;
    }

    if (shouldUseInteractive) {
      const exitCode = await runInteractiveMode(
        identifier,
        result.path ?? "",
        config.attachments.directory,
        options.uuid ? "uuid" : undefined,
        context
      );
      setExitCode(exitCode);
      return;
    }
    process.stderr.write(`${formatAttachOpenOutput(result)}\n`);

    setExitCode(ExitCode.SUCCESS);
  } catch (error) {
    if (isCancelled(error)) return;
    process.stderr.write(`Error: ${error instanceof Error ? error.message : String(error)}\n`);
    setExitCode(exitCodeOf(error));
  }
}

/**
 * Options for attach add action
 */
export interface AttachAddActionOptions {
  role: string;
  label?: string;
  move?: boolean;
  force?: boolean;
  uuid?: boolean;
}

/**
 * Handle 'attach add' command action.
 */
export async function handleAttachAddAction(
  identifierArg: string | undefined,
  filePathArg: string,
  options: AttachAddActionOptions,
  globalOpts: Record<string, unknown>
): Promise<void> {
  try {
    const config = await loadConfigWithOverrides({ ...globalOpts, ...options });
    const context = await createExecutionContext(config, Library.load);

    const identifier = await resolveIdentifier(identifierArg, options, context, config);

    const addOptions: AttachAddOptions = {
      identifier,
      filePath: filePathArg,
      role: options.role,
      attachmentsDirectory: config.attachments.directory,
      ...(options.label && { label: options.label }),
      ...(options.move && { move: options.move }),
      ...(options.force && { force: options.force }),
      ...(options.uuid && { idType: "uuid" as const }),
    };

    const result = await executeAttachAdd(addOptions, context);
    const output = formatAttachAddOutput(result, asArgument(identifier, options.uuid));
    process.stderr.write(`${output}\n`);
    setExitCode(getAttachExitCode(result));
  } catch (error) {
    process.stderr.write(`Error: ${error instanceof Error ? error.message : String(error)}\n`);
    setExitCode(exitCodeOf(error));
  }
}

/**
 * Options for attach list action
 */
export interface AttachListActionOptions {
  role?: string;
  uuid?: boolean;
}

/**
 * Handle 'attach list' command action.
 */
export async function handleAttachListAction(
  identifierArg: string | undefined,
  options: AttachListActionOptions,
  globalOpts: Record<string, unknown>
): Promise<void> {
  try {
    const config = await loadConfigWithOverrides({ ...globalOpts, ...options });
    const context = await createExecutionContext(config, Library.load);

    const identifier = await resolveIdentifier(identifierArg, options, context, config);

    const listOptions: AttachListOptions = {
      identifier,
      attachmentsDirectory: config.attachments.directory,
      ...(options.role && { role: options.role }),
      ...(options.uuid && { idType: "uuid" as const }),
    };

    const result = await executeAttachList(listOptions, context);
    const output = formatAttachListOutput(result, identifier);
    process.stdout.write(`${output}\n`);
    setExitCode(getAttachExitCode(result));
  } catch (error) {
    process.stderr.write(`Error: ${error instanceof Error ? error.message : String(error)}\n`);
    setExitCode(exitCodeOf(error));
  }
}

/**
 * Options for attach get action
 */
export interface AttachGetActionOptions {
  role?: string;
  stdout?: boolean;
  uuid?: boolean;
}

/**
 * Handle 'attach get' command action.
 */
export async function handleAttachGetAction(
  identifierArg: string | undefined,
  filenameArg: string | undefined,
  options: AttachGetActionOptions,
  globalOpts: Record<string, unknown>
): Promise<void> {
  try {
    const config = await loadConfigWithOverrides({ ...globalOpts, ...options });
    const context = await createExecutionContext(config, Library.load);

    const identifier = await resolveIdentifier(identifierArg, options, context, config);

    const getOptions: AttachGetOptions = {
      identifier,
      attachmentsDirectory: config.attachments.directory,
      ...(filenameArg && { filename: filenameArg }),
      ...(options.role && { role: options.role }),
      ...(options.stdout && { stdout: options.stdout }),
      ...(options.uuid && { idType: "uuid" as const }),
    };

    const result = await executeAttachGet(getOptions, context);

    if (result.success && result.content && options.stdout) {
      process.stdout.write(result.content);
    } else if (result.success) {
      process.stdout.write(`${result.path}\n`);
    } else {
      process.stderr.write(`Error: ${result.error}\n`);
    }

    setExitCode(getAttachExitCode(result));
  } catch (error) {
    process.stderr.write(`Error: ${error instanceof Error ? error.message : String(error)}\n`);
    setExitCode(exitCodeOf(error));
  }
}

/**
 * Options for attach detach action
 */
export interface AttachDetachActionOptions {
  role?: string;
  all?: boolean;
  removeFiles?: boolean;
  uuid?: boolean;
}

/**
 * Handle 'attach detach' command action.
 */
export async function handleAttachDetachAction(
  identifierArg: string | undefined,
  filenameArg: string | undefined,
  options: AttachDetachActionOptions,
  globalOpts: Record<string, unknown>
): Promise<void> {
  try {
    const config = await loadConfigWithOverrides({ ...globalOpts, ...options });
    const context = await createExecutionContext(config, Library.load);

    const identifier = await resolveIdentifier(identifierArg, options, context, config);

    const detachOptions: AttachDetachOptions = {
      identifier,
      attachmentsDirectory: config.attachments.directory,
      libraryPath: config.library,
      backupDirectory: config.backup.directory,
      ...(filenameArg && { filename: filenameArg }),
      ...(options.role && { role: options.role }),
      ...(options.all && { all: options.all }),
      ...(options.removeFiles && { removeFiles: options.removeFiles }),
      ...(options.uuid && { idType: "uuid" as const }),
    };

    const result = await executeAttachDetach(detachOptions, context);
    const output = formatAttachDetachOutput(result);
    process.stderr.write(`${output}\n`);
    // The files are deleted after the save
    setExitCodeAfterSave(getAttachExitCode(result));
  } catch (error) {
    process.stderr.write(`Error: ${error instanceof Error ? error.message : String(error)}\n`);
    setExitCode(exitCodeOf(error));
  }
}

/**
 * Options for attach sync action
 */
export interface AttachSyncActionOptions {
  yes?: boolean;
  fix?: boolean;
  uuid?: boolean;
  /** Skip file renaming (used in Step 6) — set by Commander.js --no-rename as rename: false */
  noRename?: boolean;
  /** Commander.js sets this to false when --no-rename is passed */
  rename?: boolean;
}

/**
 * Ask for the role of a new file, with the suggested role as the default.
 * `fulltext` is not offered if its format has one in `context`, or if it is not a PDF or Markdown file.
 */
async function askRole(file: InferredFile, isTaken: boolean, context: InferredFile[]) {
  const fulltext = findFulltextOfFormat(context, file.filename);
  const canBeFulltext = !checkFulltext(context, file.filename);
  if (isTaken && fulltext) {
    const format = getExtension(file.filename).toUpperCase();
    process.stderr.write(
      `\n${file.filename} is named as fulltext, but the fulltext ${format} is ${fulltext.filename}.\n`
    );
  }
  const roleChoices = [
    ...RESERVED_ROLES.filter((r) => r !== "fulltext" || canBeFulltext).map((r) => ({
      label: r,
      value: r,
    })),
    { label: isTaken ? "other" : "other (keep as-is)", value: "other" },
  ];
  const suggested = isTaken
    ? ROLE_FOR_TAKEN_FULLTEXT
    : suggestRoleFromContext(file.filename, [...context]);
  const defaultIndex = suggested ? roleChoices.findIndex((c) => c.value === suggested) : -1;

  return askChoice(
    `\nRole for "${file.filename}"?`,
    roleChoices,
    defaultIndex >= 0 ? defaultIndex : undefined
  );
}

/**
 * Prompt for role assignment (TTY only) on files with role "other", and on files named as the
 * fulltext of a format that has one. `fulltext` is not offered for a format that has one.
 * Returns a roleOverrides record for files the user chose to reclassify.
 *
 * @param existingFiles - The files that the list records
 */
async function promptForUnknownRoles(
  newFiles: InferredFile[],
  existingFiles: AttachmentFile[] = []
): Promise<Record<string, { role: string; label?: string }>> {
  const overrides: Record<string, { role: string; label?: string }> = {};
  const { context, taken } = knownRoles(newFiles, existingFiles);
  const filesToAsk = newFiles.filter((f) => f.role === "other" || taken.has(f.filename));

  let isUnclassifiedSaid = false;
  for (const file of filesToAsk) {
    const isTaken = taken.has(file.filename);
    if (!isTaken && !isUnclassifiedSaid) {
      process.stderr.write("\nSome files could not be classified by filename:\n");
      isUnclassifiedSaid = true;
    }
    const selectedRole = await askRole(file, isTaken, context);

    if (isTaken) {
      overrides[file.filename] = { role: selectedRole, ...(file.label && { label: file.label }) };
    } else if (selectedRole !== "other") {
      overrides[file.filename] = { role: selectedRole };
    }
    if (selectedRole !== "other") {
      context.push({ filename: file.filename, role: selectedRole });
    }
  }

  return overrides;
}

/** Show the missing files and ask whether to remove their entries (TTY). */
async function askToRemoveMissing(dryRunResult: SyncAttachmentResult): Promise<boolean> {
  const lines: string[] = [];
  formatMissingFilesSection({ ...dryRunResult, applied: false }, lines);
  process.stderr.write(`${lines.join("\n").trimEnd()}\n`);
  return askConfirmation("Remove missing files from metadata?");
}

/** Show the names with several equal entries, and ask whether to keep one of each (TTY). */
async function askToMergeEntries(dryRunResult: SyncAttachmentResult): Promise<boolean> {
  const lines: string[] = [];
  formatDuplicateNamesSection({ ...dryRunResult, applied: false }, lines);
  process.stderr.write(`${lines.join("\n").trimEnd()}\n`);
  return askConfirmation("Keep only one entry of each?");
}

/** Say what cannot be read, before the questions (TTY). */
function showUnreadable(dryRunResult: SyncAttachmentResult): void {
  const lines: string[] = [];
  formatUnreadableSection(dryRunResult, lines);
  if (lines.length > 0) process.stderr.write(`${lines.join("\n")}\n`);
}

/**
 * Show the entries that differ if the questions end without a change (TTY). They are not shown before
 * the questions: the commands to solve them depend on the new names of files.
 */
function showDiffering(dryRunResult: SyncAttachmentResult, argument: string): void {
  const lines: string[] = [];
  formatDifferingSection(dryRunResult, argument, lines);
  if (lines.length > 0) process.stderr.write(`${lines.join("\n")}\n`);
}

/** Show the names that changed only in case or form, and ask whether to record them (TTY). */
async function askToCorrectNames(dryRunResult: SyncAttachmentResult): Promise<boolean> {
  const lines: string[] = [];
  formatChangedNamesSection({ ...dryRunResult, applied: false }, lines);
  process.stderr.write(`${lines.join("\n").trimEnd()}\n`);
  return askConfirmation("Update these names in metadata?");
}

/**
 * A question of the sync steps ended without an answer (Ctrl+D, Ctrl+C): nothing was changed, and the
 * command ends as `remove` does.
 */
function isCancelled(error: unknown): boolean {
  if (!(error instanceof PromptCancelledError)) return false;
  process.stderr.write("\nCancelled.\n");
  setExitCode(ExitCode.CANCELLED);
  return true;
}

/**
 * Run interactive sync mode: dry-run, confirm, then apply.
 * Similar pattern to runInteractiveMode for attach open.
 */
async function runInteractiveSyncMode(
  identifier: string,
  attachmentsDirectory: string,
  idType: "uuid" | undefined,
  context: ExecutionContext
): Promise<number> {
  // Run dry-run first
  const dryRunOptions: AttachSyncOptions = {
    identifier,
    attachmentsDirectory,
    ...(idType && { idType }),
  };
  const dryRunResult = await executeAttachSync(dryRunOptions, context);

  // Check if there are any changes to apply
  const { hasNewFiles, hasMissingFiles, hasChangedNames, hasDuplicateNames, hasAny } =
    changesOf(dryRunResult);
  const argument = asArgument(identifier, idType === "uuid");

  if (!dryRunResult.success || !hasAny) {
    process.stderr.write(`${formatAttachSyncOutput(dryRunResult, undefined, true, argument)}\n`);
    return getAttachExitCode(dryRunResult);
  }
  showUnreadable(dryRunResult);

  // First whether to remove the missing files: a missing fulltext that is removed leaves its role free
  const shouldApplyFix = hasMissingFiles && (await askToRemoveMissing(dryRunResult));
  const shouldCorrect = hasChangedNames && (await askToCorrectNames(dryRunResult));
  // Not about entries that are removed
  const duplicates = withoutRemoved(dryRunResult, shouldApplyFix);
  const shouldMerge =
    hasDuplicateNames &&
    duplicates.length > 0 &&
    (await askToMergeEntries({ ...dryRunResult, duplicateNames: duplicates }));

  // Prompt for role assignment on unknown files (TTY)
  const roleOverrides = await promptForUnknownRoles(
    dryRunResult.newFiles,
    keptFiles(dryRunResult, shouldApplyFix)
  );

  // Compute potential renames and prompt for each
  const renameMap = generateRenameMap(
    dryRunResult.newFiles,
    roleOverrides,
    takenNames(dryRunResult, shouldApplyFix)
  );
  const acceptedRenames = await promptForRenames(renameMap);

  // Build preview with overrides applied
  const previewFiles = buildPreviewFiles(dryRunResult.newFiles, roleOverrides);
  if (hasNewFiles) {
    const previewResult = {
      ...dryRunResult,
      newFiles: previewFiles,
      missingFiles: [],
      changedNames: [],
      duplicateNames: [],
    };
    process.stderr.write(`${formatSyncPreview(previewResult)}\n`);
  }

  const shouldApplyNew = hasNewFiles && (await askConfirmation("Add new files to metadata?"));

  if (![shouldApplyNew, shouldApplyFix, shouldCorrect, shouldMerge].includes(true)) {
    showDiffering(dryRunResult, argument);
    process.stderr.write("No changes made.\n");
    return ExitCode.SUCCESS;
  }

  // Apply changes
  const hasRenames = Object.keys(acceptedRenames).length > 0;
  const applyOptions: AttachSyncOptions = {
    identifier,
    attachmentsDirectory,
    ...(shouldApplyNew && { yes: true }),
    ...(shouldApplyFix && { fix: true }),
    correctNames: shouldCorrect,
    mergeEntries: shouldMerge,
    seen: dryRunResult,
    ...(idType && { idType }),
    ...(shouldApplyNew && Object.keys(roleOverrides).length > 0 && { roleOverrides }),
    ...(shouldApplyNew && hasRenames && { renames: acceptedRenames }),
  };
  const result = await executeAttachSync(applyOptions, context);
  const asked = { yes: shouldApplyNew, fix: shouldApplyFix };
  process.stderr.write(`${formatAttachSyncOutput(result, asked, false, argument)}\n`);
  return getAttachExitCode(result);
}

/**
 * Handle non-TTY sync with --yes: compute suggestions and apply.
 */
async function handleSyncApplyWithSuggestions(
  identifier: string,
  attachmentsDirectory: string,
  idType: "uuid" | undefined,
  context: ExecutionContext,
  fix?: boolean,
  noRename?: boolean
): Promise<void> {
  const dryRunOptions: AttachSyncOptions = {
    identifier,
    attachmentsDirectory,
    ...(idType && { idType }),
  };
  const dryRunResult = await executeAttachSync(dryRunOptions, context);

  if (!dryRunResult.success) {
    process.stderr.write(`${formatAttachSyncOutput(dryRunResult)}\n`);
    setExitCode(getAttachExitCode(dryRunResult));
    return;
  }

  const suggestions = buildRoleOverridesFromSuggestions(
    dryRunResult.newFiles,
    keptFiles(dryRunResult, fix)
  );
  const renames = noRename
    ? {}
    : generateRenameMap(dryRunResult.newFiles, suggestions, takenNames(dryRunResult, fix));
  const hasRenames = Object.keys(renames).length > 0;

  const applyOptions: AttachSyncOptions = {
    identifier,
    attachmentsDirectory,
    yes: true,
    seen: dryRunResult,
    ...(fix && { fix: true }),
    ...(idType && { idType }),
    ...(Object.keys(suggestions).length > 0 && { roleOverrides: suggestions }),
    ...(hasRenames && { renames }),
  };
  const result = await executeAttachSync(applyOptions, context);
  const argument = asArgument(identifier, idType === "uuid");
  const asked = { yes: true, fix: !!fix };
  process.stderr.write(`${formatAttachSyncOutput(result, asked, true, argument)}\n`);
  setExitCode(getAttachExitCode(result));
}

/**
 * Handle non-TTY dry-run: show preview with suggestions and rename previews.
 */
async function handleSyncDryRunPreview(
  identifier: string,
  attachmentsDirectory: string,
  idType: "uuid" | undefined,
  context: ExecutionContext
): Promise<void> {
  const dryRunOptions: AttachSyncOptions = {
    identifier,
    attachmentsDirectory,
    ...(idType && { idType }),
  };
  const dryRunResult = await executeAttachSync(dryRunOptions, context);

  if (!dryRunResult.success) {
    process.stderr.write(`${formatAttachSyncOutput(dryRunResult)}\n`);
    setExitCode(getAttachExitCode(dryRunResult));
    return;
  }

  const suggestions = buildRoleOverridesFromSuggestions(
    dryRunResult.newFiles,
    keptFiles(dryRunResult, false)
  );
  const renames = generateRenameMap(
    dryRunResult.newFiles,
    suggestions,
    takenNames(dryRunResult, false)
  );

  process.stderr.write(
    `${formatSyncPreviewWithSuggestions(dryRunResult, suggestions, renames, identifier, idType === "uuid")}\n`
  );
  setExitCode(getAttachExitCode(dryRunResult));
}

/**
 * Handle 'attach sync' command action.
 */
export async function handleAttachSyncAction(
  identifierArg: string | undefined,
  options: AttachSyncActionOptions,
  globalOpts: Record<string, unknown>
): Promise<void> {
  try {
    const config = await loadConfigWithOverrides({ ...globalOpts, ...options });
    const context = await createExecutionContext(config, Library.load);
    const identifier = await resolveIdentifier(identifierArg, options, context, config);
    const attachmentsDirectory = config.attachments.directory;
    const idType = options.uuid ? ("uuid" as const) : undefined;

    // TTY interactive mode (no flags)
    if (isTTY() && !options.yes && !options.fix) {
      setExitCode(await runInteractiveSyncMode(identifier, attachmentsDirectory, idType, context));
      return;
    }

    // --yes (with or without --fix): apply with suggestions
    // Commander.js --no-rename sets rename: false; direct API uses noRename: true
    const noRename = options.noRename || options.rename === false;
    if (options.yes) {
      await handleSyncApplyWithSuggestions(
        identifier,
        attachmentsDirectory,
        idType,
        context,
        options.fix,
        noRename
      );
      return;
    }

    // Non-TTY dry-run (no flags): show preview with suggestions
    if (!options.fix) {
      await handleSyncDryRunPreview(identifier, attachmentsDirectory, idType, context);
      return;
    }

    // Direct mode (--fix only): execute sync with provided flags
    const syncOptions: AttachSyncOptions = {
      identifier,
      attachmentsDirectory,
      fix: true,
      ...(idType && { idType }),
    };
    const result = await executeAttachSync(syncOptions, context);
    const argument = asArgument(identifier, options.uuid);
    const asked = { yes: false, fix: true };
    process.stderr.write(`${formatAttachSyncOutput(result, asked, true, argument)}\n`);
    setExitCode(getAttachExitCode(result));
  } catch (error) {
    if (isCancelled(error)) return;
    process.stderr.write(`Error: ${error instanceof Error ? error.message : String(error)}\n`);
    setExitCode(exitCodeOf(error));
  }
}
