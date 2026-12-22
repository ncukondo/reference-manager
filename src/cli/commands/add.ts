import type { FulltextConfig, UrlArchiveFormat, UrlConfig } from "../../config/schema.js";
import type { LibraryAccess } from "../../core/library-interface.js";
import { splitContactHint } from "../../features/import/contact.js";
import type { InputFormat } from "../../features/import/detector.js";
import { isUrl } from "../../features/import/detector.js";
import type { PubmedConfig } from "../../features/import/fetcher.js";
import type {
  AddReferencesResult,
  AddedItem,
  FailedItem,
  SkippedItem,
} from "../../features/operations/add.js";
import type {
  FulltextFetchOptions,
  FulltextFetchResult,
} from "../../features/operations/fulltext/fetch.js";
import type { ImportOptions } from "../../features/operations/operations-library.js";
import type { ExecutionContext } from "../execution-context.js";

/**
 * Options for the add command.
 */
export interface AddCommandOptions {
  /** Input strings (file paths, PMIDs, DOIs) */
  inputs: string[];
  /** Skip duplicate detection */
  force: boolean;
  /** Explicit input format */
  format?: string;
  /** PubMed API configuration */
  pubmedConfig?: PubmedConfig;
  /** The user's contact address (`email` setting), for the services that ask for one */
  contactEmail?: string | undefined;
  /** Show verbose error output */
  verbose?: boolean;
  /** Content from stdin */
  stdinContent?: string;
  /** Output format: json|text */
  output?: "json" | "text";
  /** Include full CSL-JSON data in JSON output */
  full?: boolean;
  /** URL import configuration */
  urlConfig?: UrlConfig | undefined;
  /** Archive format override for URL imports */
  archiveFormat?: UrlArchiveFormat | undefined;
  /** Skip archive creation for URL imports */
  noArchive?: boolean | undefined;
  /** Attachments directory for saving URL import data */
  attachmentsDirectory?: string | undefined;
}

/**
 * Result from add command execution.
 */
export type AddCommandResult = AddReferencesResult;

// Re-export types for convenience
export type { AddedItem, FailedItem, SkippedItem };

/** Maximum error message length in non-verbose mode */
const MAX_ERROR_LENGTH = 80;

/**
 * Execute add command.
 * Uses context.library.import().
 *
 * @param options - Add command options
 * @param context - Execution context
 * @returns Add result containing added, failed, and skipped items
 */
export async function executeAdd(
  options: AddCommandOptions,
  context: ExecutionContext
): Promise<AddCommandResult> {
  const { inputs, force, format, pubmedConfig, stdinContent } = options;

  // Build options without undefined values
  const importOptions: ImportOptions = { force };
  if (format !== undefined) {
    importOptions.format = format as InputFormat | "auto";
  }
  if (pubmedConfig !== undefined) {
    importOptions.pubmedConfig = pubmedConfig;
  }
  if (options.contactEmail !== undefined) {
    importOptions.contactEmail = options.contactEmail;
  }
  if (stdinContent !== undefined) {
    importOptions.stdinContent = stdinContent;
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
  if (options.attachmentsDirectory !== undefined) {
    importOptions.attachmentsDirectory = options.attachmentsDirectory;
  }

  return context.library.import(inputs, importOptions);
}

/**
 * Format a single added item for output.
 */
function formatAddedItem(item: AddedItem): string {
  const idPart = item.idChanged ? `${item.id} (was: ${item.originalId})` : item.id;
  const title = item.title ?? "(no title)";
  const lines = [`  - ${idPart}: "${title}"`];
  if (item.warnings && item.warnings.length > 0) {
    for (const warning of item.warnings) {
      lines.push(`    Warning: ${warning}`);
    }
  }
  return lines.join("\n");
}

/**
 * Format a single failed item for output.
 */
function formatFailedItem(item: FailedItem, verbose: boolean): string {
  // The hint on a contact address is printed once, whole, after the list
  let error = splitContactHint(item.error).message;
  if (item.reason === "validation_error") {
    // The heading alone does not say which entry of a file is wrong, so list every problem. Other
    // validation errors may hold a raw schema dump, which has no such lines.
    const [heading, ...rest] = error.split("\n");
    const problems = rest.filter((line) => /^ {2}(- |\.\.\. )/.test(line));
    if (problems.length > 0) {
      return [`  - ${item.source}: ${heading}`, ...problems.map((line) => `    ${line}`)].join(
        "\n"
      );
    }
  }
  if (!verbose && error.length > MAX_ERROR_LENGTH) {
    error = `${error.substring(0, MAX_ERROR_LENGTH - 3)}...`;
  }
  // In verbose mode, preserve multi-line errors; in non-verbose mode, take first line
  if (!verbose && error.includes("\n")) {
    error = error.split("\n")[0] ?? error;
  }
  return `  - ${item.source}: ${error}`;
}

/**
 * The hints on a contact address of the failures, each once.
 */
function contactHints(failed: FailedItem[]): string[] {
  const hints = failed.map((item) => splitContactHint(item.error).hint);
  return [...new Set(hints.filter((hint): hint is string => hint !== undefined))];
}

/**
 * Format a single skipped item for output.
 */
function formatSkippedItem(item: SkippedItem): string {
  return item.inSameInput
    ? `  - ${item.source}: matches '${item.existingId}', added from the same input`
    : `  - ${item.source}: matches existing '${item.existingId}'`;
}

/**
 * Format add result for CLI output.
 *
 * @param result - Add result
 * @param verbose - Show verbose error output
 * @returns Formatted output string
 */
export function formatAddOutput(result: AddCommandResult, verbose: boolean): string {
  const lines: string[] = [];

  // Added section
  if (result.added.length > 0) {
    lines.push(`Added ${result.added.length} reference(s):`);
    for (const item of result.added) {
      lines.push(formatAddedItem(item));
    }
  } else if (result.failed.length === 0 && result.skipped.length === 0) {
    lines.push("Added 0 reference(s).");
  }

  // Failed section
  if (result.failed.length > 0) {
    if (lines.length > 0) lines.push("");
    lines.push(`Failed to add ${result.failed.length} item(s):`);
    for (const item of result.failed) {
      lines.push(formatFailedItem(item, verbose));
    }
    lines.push(...contactHints(result.failed));
  }

  // Skipped section
  if (result.skipped.length > 0) {
    if (lines.length > 0) lines.push("");
    lines.push(`Skipped ${result.skipped.length} duplicate(s):`);
    for (const item of result.skipped) {
      lines.push(formatSkippedItem(item));
    }
  }

  return lines.join("\n");
}

/**
 * Determine exit code based on result.
 *
 * @param result - Add result
 * @returns Exit code (0 for success/partial success, 1 for complete failure)
 */
export function getExitCode(result: AddCommandResult): number {
  // Success if anything was added
  if (result.added.length > 0) {
    return 0;
  }

  // Complete failure if nothing added and there were failures
  if (result.failed.length > 0) {
    return 1;
  }

  // All skipped or empty input is considered success
  return 0;
}

/**
 * Type for the fulltext fetch function (for dependency injection in tests).
 */
type FulltextFetchFn = (
  library: LibraryAccess,
  options: FulltextFetchOptions
) => Promise<FulltextFetchResult>;

/**
 * Options for auto-fetching fulltext after add.
 */
export interface AutoFetchOptions {
  fulltextConfig: FulltextConfig;
  fulltextDirectory: string;
  fulltextFetchFn: FulltextFetchFn;
}

/**
 * Auto-fetch fulltext for added items (best-effort).
 * Failures are caught and returned as failed results, never thrown.
 */
export async function autoFetchFulltext(
  addedItems: AddedItem[],
  context: ExecutionContext,
  options: AutoFetchOptions
): Promise<FulltextFetchResult[]> {
  if (addedItems.length === 0) {
    return [];
  }

  const results: FulltextFetchResult[] = [];

  for (const item of addedItems) {
    try {
      const result = await options.fulltextFetchFn(context.library, {
        identifier: item.id,
        idType: "id",
        fulltextConfig: options.fulltextConfig,
        fulltextDirectory: options.fulltextDirectory,
      });
      results.push(result);
    } catch (error) {
      results.push({
        success: false,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return results;
}

/**
 * Print progress message to stderr for URL inputs.
 * Suppressed when quiet is true.
 */
export function printUrlProgress(inputs: string[], quiet: boolean): void {
  if (quiet) return;
  for (const input of inputs) {
    if (isUrl(input)) {
      process.stderr.write(`Fetching ${input}...\n`);
    }
  }
}
