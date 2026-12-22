import type { CitationKeyFormat } from "../../config/schema.js";
import { toSerializableCslLibrary } from "../../core/csl-json/serializer.js";
import { type ItemFormat, formatItems } from "../../features/format/index.js";
import type { ListResult } from "../../features/operations/list.js";
import {
  type SortField,
  type SortOrder,
  paginationOptionsSchema,
  resolveSortAlias,
  sortOrderSchema,
} from "../../features/pagination/index.js";
import { pickDefined } from "../../utils/object.js";
import type { ExecutionContext } from "../execution-context.js";
import { formatPaginationHeader, paginationHeaderStream } from "../pagination-header.js";

// Valid sort fields for list command (excludes "relevance")
const VALID_LIST_SORT_FIELDS = new Set([
  "created",
  "updated",
  "published",
  "author",
  "title",
  "add",
  "mod",
  "pub",
]);

/**
 * Options for the list command.
 */
export interface ListCommandOptions {
  output?: "pretty" | "json" | "bibtex" | "ids" | "uuid" | "pandoc-key" | "latex-key";
  json?: boolean;
  idsOnly?: boolean;
  uuidOnly?: boolean;
  bibtex?: boolean;
  key?: boolean;
  pandocKey?: boolean;
  latexKey?: boolean;
  sort?: SortField;
  order?: SortOrder;
  limit?: number;
  offset?: number;
  /** Include references marked as superseded (#108); hidden by default */
  includeSuperseded?: boolean;
}

/**
 * Result from list command execution.
 */
export type ListCommandResult = ListResult;

/**
 * Convert CLI options to ItemFormat.
 * Priority: --output > convenience flags (--json, --ids-only, --uuid-only, --bibtex)
 */
function getOutputFormat(
  options: ListCommandOptions,
  defaultKeyFormat?: CitationKeyFormat
): ItemFormat {
  // --output takes precedence
  if (options.output) {
    if (options.output === "ids") return "ids-only";
    return options.output;
  }
  // Convenience flags as fallback
  if (options.key) return defaultKeyFormat === "latex" ? "latex-key" : "pandoc-key";
  if (options.pandocKey) return "pandoc-key";
  if (options.latexKey) return "latex-key";
  if (options.json) return "json";
  if (options.idsOnly) return "ids-only";
  if (options.uuidOnly) return "uuid";
  if (options.bibtex) return "bibtex";
  return "pretty";
}

/**
 * Validate list command options.
 * @throws Error if options are invalid
 */
function validateOptions(options: ListCommandOptions): void {
  // Validate output format
  const outputOptions = [
    options.json,
    options.idsOnly,
    options.uuidOnly,
    options.bibtex,
    options.key,
    options.pandocKey,
    options.latexKey,
  ].filter(Boolean);

  if (outputOptions.length > 1) {
    throw new Error(
      "Multiple output formats specified. Only one of --json, --ids-only, --uuid-only, --bibtex, --key, --pandoc-key, --latex-key can be used."
    );
  }

  // Warn if --output is combined with convenience flags
  if (options.output && outputOptions.length > 0) {
    throw new Error("Cannot combine --output with convenience flags (--json, --ids-only, etc.)");
  }

  // Validate sort field (if provided)
  if (options.sort !== undefined) {
    const sortStr = String(options.sort);
    if (!VALID_LIST_SORT_FIELDS.has(sortStr)) {
      throw new Error(`Invalid sort field: ${sortStr}`);
    }
  }

  // Validate sort order (if provided)
  if (options.order !== undefined) {
    const result = sortOrderSchema.safeParse(options.order);
    if (!result.success) {
      throw new Error(`Invalid sort order: ${options.order}`);
    }
  }

  // Validate pagination options
  const paginationResult = paginationOptionsSchema.safeParse({
    limit: options.limit,
    offset: options.offset,
  });
  if (!paginationResult.success) {
    const issue = paginationResult.error.issues[0];
    throw new Error(`Invalid pagination option: ${issue?.message ?? "unknown error"}`);
  }
}

/**
 * Execute list command.
 * Uses context.library.list().
 *
 * @param options - List command options
 * @param context - Execution context
 * @returns List result containing raw CslItem[]
 */
export async function executeList(
  options: ListCommandOptions,
  context: ExecutionContext
): Promise<ListCommandResult> {
  validateOptions(options);

  // Resolve sort alias (e.g., "pub" -> "published")
  const sort = options.sort ? (resolveSortAlias(options.sort) as SortField) : undefined;

  return context.library.list({
    ...(sort !== undefined && { sort }),
    ...pickDefined(options, ["order", "limit", "offset", "includeSuperseded"] as const),
  });
}

/**
 * Format list result for CLI output.
 *
 * @param result - List result (CslItem[])
 * @param options - Command options to determine format
 * @returns Formatted output string
 */
export function formatListOutput(
  result: ListCommandResult,
  options: ListCommandOptions,
  defaultKeyFormat?: CitationKeyFormat
): string {
  const format = getOutputFormat(options, defaultKeyFormat);

  if (format === "json") {
    // JSON output includes pagination metadata
    return JSON.stringify({
      items: toSerializableCslLibrary(result.items),
      total: result.total,
      limit: result.limit,
      offset: result.offset,
      nextOffset: result.nextOffset,
    });
  }

  // Format items for non-JSON formats
  const formattedItems = formatItems(result.items, format) as string[];

  if (formattedItems.length === 0) {
    return "";
  }

  const header =
    paginationHeaderStream(format) === "stdout"
      ? formatPaginationHeader(result, formattedItems.length)
      : undefined;
  return [...(header ? [header] : []), ...formattedItems].join("\n");
}

/**
 * The header line for stderr: formats other than pretty output and JSON keep it out of stdout,
 * which programs read (#177).
 *
 * @returns undefined if there is none, or if it is part of the output
 */
export function formatListNotice(
  result: ListCommandResult,
  options: ListCommandOptions,
  defaultKeyFormat?: CitationKeyFormat
): string | undefined {
  const format = getOutputFormat(options, defaultKeyFormat);
  if (paginationHeaderStream(format) !== "stderr") return undefined;
  return formatPaginationHeader(result, result.items.length);
}
