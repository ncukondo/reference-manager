/**
 * Fulltext attach operation
 *
 * Uses attachments system internally with role='fulltext'.
 */

import { mkdtempSync, writeFileSync } from "node:fs";
import { type FileHandle, open, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, extname, join } from "node:path";
import type { IdentifierType, LibraryAccess } from "../../../core/library-interface.js";
import { type AddAttachmentResult, addAttachment } from "../attachments/add.js";
import {
  FULLTEXT_ROLE,
  type FulltextFormat,
  formatToExtension,
} from "../fulltext-adapter/index.js";

/**
 * Fulltext type (matches existing FulltextType for backward compatibility)
 */
export type FulltextType = FulltextFormat;

/**
 * Options for fulltextAttach operation
 */
export interface FulltextAttachOptions {
  /** Reference identifier (id or uuid) */
  identifier: string;
  /** Path to the file to attach */
  filePath?: string | undefined;
  /** Explicit file type (pdf or markdown) */
  type?: FulltextType | undefined;
  /** Move file instead of copy */
  move?: boolean | undefined;
  /** Force overwrite existing file */
  force?: boolean | undefined;
  /** Identifier type: 'id' (default), 'uuid', 'doi', 'pmid', or 'isbn' */
  idType?: IdentifierType | undefined;
  /** Directory for attachments (replaces fulltextDirectory) */
  fulltextDirectory: string;
  /** Content from stdin */
  stdinContent?: Buffer | undefined;
}

/**
 * Result of fulltextAttach operation
 */
export interface FulltextAttachResult {
  success: boolean;
  filename?: string | undefined;
  type?: FulltextType | undefined;
  overwritten?: boolean | undefined;
  existingFile?: string | undefined;
  requiresConfirmation?: boolean | undefined;
  /** The file of that name is in the folder, but the reference does not record it */
  isUnrecorded?: boolean | undefined;
  /** Something the user should know about a success */
  warning?: string | undefined;
  error?: string | undefined;
}

/**
 * Detect fulltext type from file extension
 */
function detectType(filePath: string): FulltextType | undefined {
  const ext = extname(filePath).toLowerCase();
  if (ext === ".pdf") return "pdf";
  if (ext === ".md" || ext === ".markdown") return "markdown";
  return undefined;
}

/**
 * Resolve file type from options
 */
function resolveFileType(
  explicitType: FulltextType | undefined,
  filePath: string | undefined,
  stdinContent: Buffer | undefined
): FulltextType | { error: string } {
  let fileType = explicitType;
  if (!fileType && filePath) {
    fileType = detectType(filePath);
  }

  if (stdinContent && !fileType) {
    return {
      error: "File type must be specified with --pdf or --markdown when reading from stdin.",
    };
  }

  if (!fileType) {
    return { error: "Cannot detect file type. Use --pdf or --markdown to specify the type." };
  }

  return fileType;
}

const FORMAT_NAMES: Record<FulltextType, string> = { pdf: "PDF", markdown: "Markdown" };

/** Whether the file starts as a PDF does; undefined if it cannot be read (reported later) */
async function startsAsPdf(filePath: string): Promise<boolean | undefined> {
  let handle: FileHandle | undefined;
  try {
    handle = await open(filePath, "r");
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(5), 0, 5, 0);
    return buffer.subarray(0, bytesRead).toString("latin1") === "%PDF-";
  } catch {
    return undefined;
  } finally {
    await handle?.close().catch(() => {});
  }
}

/**
 * A file given with a type is recorded under the name of that type, so it must hold that type:
 * refused if its extension names the other type (`--markdown paper.pdf`), or if it is given as PDF but
 * does not start as one. Text with another extension may be Markdown (`--markdown notes.txt`).
 *
 * @returns Why the file cannot be attached as the type, or undefined
 */
async function checkGivenType(
  explicitType: FulltextType | undefined,
  filePath: string | undefined
): Promise<string | undefined> {
  if (!explicitType || !filePath) return undefined;
  const name = basename(filePath);
  const detected = detectType(filePath);
  if (detected && detected !== explicitType) {
    return `${name} is a ${FORMAT_NAMES[detected]} file, not ${FORMAT_NAMES[explicitType]}. Attach it without --${explicitType}`;
  }
  if (explicitType === "pdf" && !detected && (await startsAsPdf(filePath)) === false) {
    return `${name} is not a PDF file (it does not start with %PDF-)`;
  }
  return undefined;
}

/**
 * Prepare source path from stdin content
 */
function prepareStdinSource(
  stdinContent: Buffer,
  fileType: FulltextType
): { sourcePath: string; tempDir: string } | { error: string } {
  try {
    const tempDir = mkdtempSync(join(tmpdir(), "refmgr-"));
    const ext = formatToExtension(fileType);
    const sourcePath = join(tempDir, `stdin.${ext}`);
    writeFileSync(sourcePath, stdinContent);
    return { sourcePath, tempDir };
  } catch (error) {
    return {
      error: `Failed to write stdin content: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/**
 * Clean up temp directory
 */
async function cleanupTempDir(tempDir: string | undefined): Promise<void> {
  if (tempDir) {
    await rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Prepare source path from options
 */
function prepareSourcePath(
  filePath: string | undefined,
  stdinContent: Buffer | undefined,
  fileType: FulltextType
): { sourcePath: string; tempDir?: string } | { error: string } {
  if (stdinContent) {
    return prepareStdinSource(stdinContent, fileType);
  }

  if (!filePath) {
    return { error: "No file path or stdin content provided." };
  }

  return { sourcePath: filePath };
}

/**
 * Convert AddAttachmentResult to FulltextAttachResult
 */
function convertResult(result: AddAttachmentResult, fileType: FulltextType): FulltextAttachResult {
  if (result.success) {
    return {
      success: true,
      filename: result.filename,
      type: fileType,
      overwritten: result.overwritten,
      ...(result.warning && { warning: result.warning }),
    };
  }

  if (result.requiresConfirmation) {
    return {
      success: false,
      existingFile: result.existingFile,
      requiresConfirmation: true,
      ...(result.isUnrecorded && { isUnrecorded: true }),
    };
  }

  return {
    success: false,
    error: result.error,
  };
}

/**
 * Attach a fulltext file to a reference.
 *
 * @param library - The library containing the reference
 * @param options - Attach options
 * @returns Result of the attach operation
 */
export async function fulltextAttach(
  library: LibraryAccess,
  options: FulltextAttachOptions
): Promise<FulltextAttachResult> {
  const {
    identifier,
    filePath,
    type: explicitType,
    move,
    force,
    idType = "id",
    fulltextDirectory,
    stdinContent,
  } = options;

  // Resolve file type first
  const fileTypeResult = resolveFileType(explicitType, filePath, stdinContent);
  if (typeof fileTypeResult === "object" && "error" in fileTypeResult) {
    // Check if reference exists (for consistent error messages)
    const item = await library.find(identifier, { idType });
    if (!item) {
      return { success: false, error: `Reference '${identifier}' not found` };
    }
    return { success: false, error: fileTypeResult.error };
  }
  const fileType = fileTypeResult;

  const typeError = stdinContent ? undefined : await checkGivenType(explicitType, filePath);
  if (typeError) {
    const item = await library.find(identifier, { idType });
    if (!item) {
      return { success: false, error: `Reference '${identifier}' not found` };
    }
    return { success: false, error: typeError };
  }

  // Prepare source path
  const sourceResult = prepareSourcePath(filePath, stdinContent, fileType);
  if ("error" in sourceResult) {
    // Check if reference exists (for consistent error messages)
    const item = await library.find(identifier, { idType });
    if (!item) {
      return { success: false, error: `Reference '${identifier}' not found` };
    }
    return { success: false, error: sourceResult.error };
  }
  const { sourcePath, tempDir } = sourceResult;

  try {
    // Use attachments system with fulltext role
    const result = await addAttachment(library, {
      identifier,
      filePath: sourcePath,
      role: FULLTEXT_ROLE,
      // Named as the type given: `--pdf document.txt` is recorded as fulltext.pdf
      extension: formatToExtension(fileType),
      move: move ?? false,
      force: force ?? false,
      idType,
      attachmentsDirectory: fulltextDirectory,
    });

    await cleanupTempDir(tempDir);

    return convertResult(result, fileType);
  } catch (error) {
    await cleanupTempDir(tempDir);
    throw error;
  }
}
