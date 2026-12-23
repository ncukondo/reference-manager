import { mkdtempSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { UrlArchiveFormat, UrlConfig } from "../../config/schema.js";
import type { CslItem } from "../../core/csl-json/types.js";
import { CslValidationError, assertValidNewItem } from "../../core/csl-json/validator.js";
import { generateId } from "../../core/identifier/generator.js";
import type { LibraryAccess, LibraryDraft } from "../../core/library-interface.js";
import { DuplicateIndex } from "../duplicate/duplicate-index.js";
import type { InputFormat } from "../import/detector.js";
import type { PubmedConfig } from "../import/fetcher.js";
import {
  type ImportInputsOptions,
  type ImportItemResult,
  type UrlImportData,
  importFromInputs,
} from "../import/importer.js";
import { addAttachment } from "./attachments/add.js";

// Re-export FailureReason for external use
export type { FailureReason } from "../import/importer.js";

/**
 * Options for adding references
 */
export interface AddReferencesOptions {
  /** Skip duplicate detection */
  force?: boolean;
  /** Explicit input format (default: auto) */
  format?: InputFormat | "auto";
  /** PubMed API configuration */
  pubmedConfig?: PubmedConfig;
  /** The user's contact address (`email` setting), for the services that ask for one */
  contactEmail?: string | undefined;
  /** Content from stdin (if provided, processed before file/identifier inputs) */
  stdinContent?: string;
  /** URL import configuration */
  urlConfig?: UrlConfig | undefined;
  /** Archive format override for URL imports */
  archiveFormat?: UrlArchiveFormat | undefined;
  /** Skip archive creation for URL imports */
  noArchive?: boolean | undefined;
  /** Attachments directory for saving URL import data (fulltext/archive) */
  attachmentsDirectory?: string | undefined;
}

/**
 * Information about a successfully added reference
 */
export interface AddedItem {
  source: string;
  id: string;
  uuid: string;
  title: string;
  /** True if the original ID from source file was changed due to collision */
  idChanged?: boolean;
  /** Original ID from source file before collision resolution */
  originalId?: string;
  /** Warnings of the import (e.g. a RIS record without a type, a page that could not be archived) */
  warnings?: string[];
}

/**
 * Information about a failed import
 */
export interface FailedItem {
  source: string;
  error: string;
  reason: import("../import/importer.js").FailureReason;
}

/**
 * Information about a skipped duplicate
 */
export interface SkippedItem {
  source: string;
  existingId: string;
  duplicateType: import("../duplicate/types.js").DuplicateType;
  /** The match is an item added earlier from the same input, not one that was in the library */
  inSameInput?: true;
}

/**
 * Result of addReferences operation
 */
export interface AddReferencesResult {
  added: AddedItem[];
  failed: FailedItem[];
  skipped: SkippedItem[];
}

/**
 * Add references to a library from various input sources.
 *
 * This function orchestrates:
 * 1. Import from inputs (files or identifiers), which can take long
 * 2. In one write, on the current content of the library: duplicate detection (unless
 *    force=true), ID collision resolution, and adding the references
 * 3. Attachments of URL imports, each in a write of its own
 *
 * @param inputs - File paths or identifiers (PMID, DOI)
 * @param library - Target library
 * @param options - Add options
 * @returns Result with added, failed, and skipped items
 */
export async function addReferences(
  inputs: string[],
  library: LibraryAccess,
  options: AddReferencesOptions
): Promise<AddReferencesResult> {
  const { results } = await importFromInputs(inputs, buildImportOptions(options));

  // Without anything to add, there is no reason to wait for other processes
  const processed = results.some((result) => result.success)
    ? await library.write((draft) => addImported(results, draft, options.force ?? false))
    : results.map(toFailure);

  const added: AddedItem[] = [];
  const failed: FailedItem[] = [];
  const skipped: SkippedItem[] = [];
  for (const [i, outcome] of processed.entries()) {
    if (outcome.type === "failed") {
      failed.push(outcome.item);
    } else if (outcome.type === "skipped") {
      skipped.push(outcome.item);
    } else {
      // Warnings of the import, and URL import data: save attachments (best-effort)
      const result = results[i];
      if (result?.success && result.warnings) {
        outcome.item.warnings = [...result.warnings];
      }
      if (result?.success && result.urlData) {
        await handleUrlData(outcome.item, result.urlData, library, options.attachmentsDirectory);
      }
      added.push(outcome.item);
    }
  }
  return { added, failed, skipped };
}

/**
 * Handle URL import data: collect warnings and save attachments (best-effort).
 * Failures are logged to stderr and added as warnings, never thrown.
 */
async function handleUrlData(
  addedItem: AddedItem,
  urlData: UrlImportData,
  library: LibraryAccess,
  attachmentsDirectory: string | undefined
): Promise<void> {
  if (urlData.warnings.length > 0) {
    addedItem.warnings = [...(addedItem.warnings ?? []), ...urlData.warnings];
  }

  if (attachmentsDirectory) {
    try {
      await saveUrlData(addedItem.uuid, urlData, library, attachmentsDirectory);
    } catch (error) {
      const message = `Failed to save URL data for ${addedItem.id}: ${error instanceof Error ? error.message : String(error)}`;
      process.stderr.write(`${message}\n`);
      if (!addedItem.warnings) {
        addedItem.warnings = [];
      }
      addedItem.warnings.push(message);
    }
  }
}

/**
 * Build import options from add options
 */
function buildImportOptions(options: AddReferencesOptions): ImportInputsOptions {
  const importOptions: ImportInputsOptions = {};
  if (options.format !== undefined) {
    importOptions.format = options.format;
  }
  if (options.pubmedConfig !== undefined) {
    importOptions.pubmedConfig = options.pubmedConfig;
  }
  if (options.contactEmail !== undefined) {
    importOptions.contactEmail = options.contactEmail;
  }
  if (options.stdinContent !== undefined) {
    importOptions.stdinContent = options.stdinContent;
  }
  if (options.urlConfig !== undefined) {
    importOptions.urlConfig = options.urlConfig;
  }
  if (options.archiveFormat !== undefined) {
    importOptions.archiveFormat = options.archiveFormat;
  }
  if (options.noArchive !== undefined) {
    importOptions.noArchive = options.noArchive;
  }
  return importOptions;
}

type ProcessResult =
  | { type: "added"; item: AddedItem }
  | { type: "failed"; item: FailedItem }
  | { type: "skipped"; item: SkippedItem };

function toFailure(result: ImportItemResult): ProcessResult {
  if (result.success) throw new Error(`Unexpected success: ${result.source}`);
  const { source, error, reason } = result;
  return { type: "failed", item: { source, error, reason } };
}

/**
 * Add everything that was imported. Runs while other processes wait, so it does not compare each
 * item with the whole library.
 */
function addImported(
  results: ImportItemResult[],
  draft: LibraryDraft,
  force: boolean
): ProcessResult[] {
  const existingItems = draft.getAll();
  // Each added item joins the index, so that a later item of the same batch can duplicate it
  const duplicates = force ? undefined : new DuplicateIndex(existingItems);
  const usedIds = new Set(existingItems.map((item) => item.id));
  const inLibrary = new Set(existingItems);
  return results.map((result) => addSingleResult(result, draft, duplicates, usedIds, inLibrary));
}

function withoutUuid(item: CslItem): CslItem {
  return item.custom ? { ...item, custom: { ...item.custom, uuid: undefined } } : item;
}

/**
 * Process a single import result
 * @param usedIds - The id of an added item is put in
 */
function addSingleResult(
  result: ImportItemResult,
  draft: LibraryDraft,
  duplicates: DuplicateIndex | undefined,
  usedIds: Set<string>,
  inLibrary: ReadonlySet<CslItem>
): ProcessResult {
  if (!result.success) return toFailure(result);

  const item = result.item;

  // An item with the uuid of a reference in the library is a copy of it, as one's own export:
  // a duplicate by its identifiers like any other
  const duplicate = duplicates?.findFirst(withoutUuid(item));
  if (duplicate) {
    return {
      type: "skipped",
      item: {
        source: result.source,
        existingId: duplicate.existing.id ?? "",
        duplicateType: duplicate.type,
        ...(!inLibrary.has(duplicate.existing) && { inSameInput: true as const }),
      },
    };
  }

  // Resolve ID collision
  // Prioritize original ID from source file; generate ID only if not present
  const originalId = item.id?.trim() || "";
  const hasOriginalId = originalId.length > 0;
  const baseId = hasOriginalId ? originalId : generateId(item);
  const { id, changed } = resolveIdCollision(baseId, usedIds);

  const finalItem: CslItem = { ...item, id };

  // One invalid item must not abort the batch
  let addedToLibrary: CslItem;
  try {
    // Checked before it gets an id, so that an error names it as it was given (#157)
    if (!hasOriginalId) assertValidNewItem({ ...item, id: "" });
    addedToLibrary = draft.add(finalItem);
  } catch (error) {
    if (!(error instanceof CslValidationError)) throw error;
    return {
      type: "failed",
      item: { source: result.source, error: error.message, reason: "validation_error" },
    };
  }
  usedIds.add(id);
  duplicates?.add(addedToLibrary);

  // Build result (uuid comes from the library-added item which has ensured UUID)
  const uuid = addedToLibrary.custom?.uuid ?? "";
  const addedItem: AddedItem = {
    source: result.source,
    id,
    uuid,
    title: typeof finalItem.title === "string" ? finalItem.title : "",
  };

  // Report idChanged only when original ID from source was changed due to collision
  // Generated ID collisions are internal and not reported
  if (hasOriginalId && changed) {
    addedItem.idChanged = true;
    addedItem.originalId = originalId;
  }

  return { type: "added", item: addedItem };
}

/**
 * Save URL import data (fulltext markdown + archive) as attachments.
 * Best-effort: failures are logged and surfaced as warnings, not thrown.
 */
async function saveUrlData(
  uuid: string,
  urlData: UrlImportData,
  library: LibraryAccess,
  attachmentsDirectory: string
): Promise<void> {
  // Save fulltext markdown
  if (urlData.fulltext) {
    let tempDir: string | undefined;
    try {
      tempDir = mkdtempSync(join(tmpdir(), "refmgr-url-ft-"));
      const fulltextPath = join(tempDir, "fulltext.md");
      writeFileSync(fulltextPath, urlData.fulltext, "utf-8");
      await addAttachment(library, {
        identifier: uuid,
        filePath: fulltextPath,
        role: "fulltext",
        move: true,
        force: true,
        idType: "uuid",
        attachmentsDirectory,
      });
    } finally {
      if (tempDir) {
        await rm(tempDir, { recursive: true, force: true }).catch(() => {});
      }
    }
  }

  // Save archive
  if (urlData.archive) {
    let tempDir: string | undefined;
    try {
      tempDir = mkdtempSync(join(tmpdir(), "refmgr-url-ar-"));
      const archivePath = join(tempDir, `archive.${urlData.archive.extension}`);
      writeFileSync(archivePath, urlData.archive.data, "utf-8");
      await addAttachment(library, {
        identifier: uuid,
        filePath: archivePath,
        role: "archive",
        move: true,
        force: false,
        idType: "uuid",
        attachmentsDirectory,
      });
    } finally {
      if (tempDir) {
        await rm(tempDir, { recursive: true, force: true }).catch(() => {});
      }
    }
  }
}

/**
 * Generate an alphabetic suffix for ID collision resolution.
 * 0 -> 'a', 1 -> 'b', ..., 25 -> 'z', 26 -> 'aa', etc.
 */
function generateSuffix(index: number): string {
  const alphabet = "abcdefghijklmnopqrstuvwxyz";
  let suffix = "";
  let n = index;

  do {
    suffix = alphabet[n % 26] + suffix;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);

  return suffix;
}

/**
 * Resolve ID collision by appending alphabetic suffix.
 */
function resolveIdCollision(
  baseId: string,
  existingIds: Set<string>
): { id: string; changed: boolean } {
  if (!existingIds.has(baseId)) {
    return { id: baseId, changed: false };
  }

  // Find next available suffix
  let index = 0;
  let newId: string;

  do {
    const suffix = generateSuffix(index);
    newId = `${baseId}${suffix}`;
    index++;
  } while (existingIds.has(newId));

  return { id: newId, changed: true };
}
