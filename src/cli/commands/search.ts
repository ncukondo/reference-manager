import type { CitationKeyFormat, Config } from "../../config/schema.js";
import { AmbiguousReferenceError } from "../../core/ambiguous-reference-error.js";
import { toSerializableCslLibrary } from "../../core/csl-json/serializer.js";
import type { CslItem } from "../../core/csl-json/types.js";
import { type ItemFormat, formatItems } from "../../features/format/index.js";
import type { ActionType } from "../../features/interactive/action-menu.js";
import { identifiersOfSelected } from "../../features/interactive/selection-target.js";
import type { SearchResult } from "../../features/operations/search.js";
import {
  type SearchSortField,
  type SortOrder,
  paginationOptionsSchema,
  resolveSortAlias,
  sortOrderSchema,
} from "../../features/pagination/index.js";
import { pickDefined } from "../../utils/object.js";
import type { ExecutionContext } from "../execution-context.js";
import { ExitCode, setExitCode } from "../helpers.js";
import { formatPaginationHeader, paginationHeaderStream } from "../pagination-header.js";

// Valid sort fields for search command (includes "relevance" and aliases)
const VALID_SEARCH_SORT_FIELDS = new Set([
  "created",
  "updated",
  "published",
  "author",
  "title",
  "relevance",
  "add",
  "mod",
  "pub",
  "rel",
]);

/**
 * Options for the search command.
 */
export interface SearchCommandOptions {
  query: string;
  output?: "pretty" | "json" | "bibtex" | "ids" | "uuid" | "pandoc-key" | "latex-key";
  json?: boolean;
  idsOnly?: boolean;
  uuidOnly?: boolean;
  bibtex?: boolean;
  key?: boolean;
  pandocKey?: boolean;
  latexKey?: boolean;
  sort?: SearchSortField;
  order?: SortOrder;
  limit?: number;
  offset?: number;
  tui?: boolean;
}

/**
 * Result from search command execution.
 */
export type SearchCommandResult = SearchResult;

/**
 * Convert CLI options to ItemFormat.
 * Priority: --output > convenience flags (--json, --ids-only, --uuid-only, --bibtex)
 */
function getOutputFormat(
  options: SearchCommandOptions,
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
 * Validate search command options.
 * @throws Error if options are invalid
 */
function validateOptions(options: SearchCommandOptions): void {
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
    if (!VALID_SEARCH_SORT_FIELDS.has(sortStr)) {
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
 * Execute search command.
 * Uses context.library.search().
 *
 * @param options - Search command options
 * @param context - Execution context
 * @returns Search result containing raw CslItem[]
 */
export async function executeSearch(
  options: SearchCommandOptions,
  context: ExecutionContext
): Promise<SearchCommandResult> {
  validateOptions(options);

  // Resolve sort alias (e.g., "pub" -> "published", "rel" -> "relevance")
  const sort = options.sort ? resolveSortAlias(options.sort) : undefined;

  return context.library.search({
    query: options.query,
    ...(sort !== undefined && { sort }),
    ...pickDefined(options, ["order", "limit", "offset"] as const),
  });
}

/**
 * Format search result for CLI output.
 *
 * @param result - Search result (CslItem[])
 * @param options - Command options to determine format
 * @returns Formatted output string
 */
export function formatSearchOutput(
  result: SearchCommandResult,
  options: SearchCommandOptions,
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
export function formatSearchNotice(
  result: SearchCommandResult,
  options: SearchCommandOptions,
  defaultKeyFormat?: CitationKeyFormat
): string | undefined {
  const format = getOutputFormat(options, defaultKeyFormat);
  if (paginationHeaderStream(format) !== "stderr") return undefined;
  return formatPaginationHeader(result, result.items.length);
}

/**
 * Result from interactive search command execution.
 */
export interface InteractiveSearchResult {
  output: string;
  cancelled: boolean;
  /** Action type (for side-effect action handling) */
  action?: ActionType;
  /** Selected items (for side-effect actions) */
  selectedItems?: CslItem[];
}

/**
 * Validate interactive mode options.
 * @throws Error if interactive mode is combined with incompatible options
 */
function validateInteractiveOptions(options: SearchCommandOptions): void {
  const outputOptions = [
    options.output,
    options.json,
    options.idsOnly,
    options.uuidOnly,
    options.bibtex,
    options.key,
    options.pandocKey,
    options.latexKey,
  ].filter(Boolean);

  if (outputOptions.length > 0) {
    throw new Error(
      "TUI mode cannot be combined with output format options (--output, --json, --ids-only, --uuid-only, --bibtex, --key, --pandoc-key, --latex-key)"
    );
  }
}

/**
 * Execute interactive search command.
 * Uses runSearchFlow from the interactive module (Single App Pattern - ADR-015).
 *
 * @param options - Search command options with interactive flag
 * @param context - Execution context
 * @param config - Application configuration
 * @returns Interactive search result containing output and cancelled flag
 */
export async function executeInteractiveSearch(
  options: SearchCommandOptions,
  context: ExecutionContext,
  config: Config
): Promise<InteractiveSearchResult> {
  validateInteractiveOptions(options);

  // Import interactive modules dynamically to avoid loading React/Ink in non-interactive mode
  const { checkTTY } = await import("../../features/interactive/tty.js");
  const { withAlternateScreen } = await import("../../features/interactive/alternate-screen.js");
  const { runSearchFlow } = await import("../../features/interactive/apps/index.js");
  const { search } = await import("../../features/search/matcher.js");
  const { tokenize } = await import("../../features/search/tokenizer.js");

  // Check TTY requirement
  checkTTY();

  // Get all references for interactive search
  const allReferences = await context.library.getAll();

  // Create search function for runSearchFlow
  const searchFn = (query: string) => {
    const { tokens } = tokenize(query);
    return search(allReferences, tokens);
  };

  // Get TUI config from config
  const tuiConfig = config.cli.tui;

  // Run the search flow in alternate screen to preserve terminal scrollback
  const result = await withAlternateScreen(() =>
    runSearchFlow(allReferences, searchFn, {
      limit: tuiConfig.limit,
      debounceMs: tuiConfig.debounceMs,
      defaultKeyFormat: config.citation.defaultKeyFormat,
      defaultStyle: config.citation.defaultStyle,
    })
  );

  // Handle show action: render the reference detail view (same flow as output actions)
  if (result.action === "show" && result.selectedItems && !result.cancelled) {
    const output = await executeShowAction(result.selectedItems, config);
    return { output, cancelled: false, action: result.action };
  }

  // Handle side-effect actions
  if (result.selectedItems && !result.cancelled) {
    const { isSideEffectAction } = await import("../../features/interactive/action-menu.js");
    if (isSideEffectAction(result.action)) {
      await executeSideEffectAction(result.action, result.selectedItems, context, config);
      return { output: "", cancelled: false, action: result.action };
    }
  }

  return {
    output: result.output,
    cancelled: result.cancelled,
    action: result.action,
  };
}

/**
 * Execute the "show" action from the TUI action menu.
 * Renders the reference detail view using the `ref show` pretty format.
 * @internal Exported for testing only.
 */
export async function executeShowAction(items: CslItem[], config: Config): Promise<string> {
  const item = items[0];
  if (!item) return "";
  const { formatShowOutput } = await import("./show.js");
  return formatShowOutput(item, {}, config.attachments.directory);
}

/**
 * Names exactly the references that were selected: by their ids, or by their uuids if another
 * reference has one of the ids (#156). Every reference in memory has a uuid, also if the library
 * file has none for it.
 */
async function targetsOf(
  items: CslItem[],
  context: ExecutionContext
): Promise<{ identifiers: string[]; idType: "id" | "uuid" }> {
  const { identifiers, byUuid } = identifiersOfSelected(items, await context.library.getAll());
  return { identifiers, idType: byUuid ? "uuid" : "id" };
}

/** The one reference selected for an action, named as by `targetsOf()`. */
async function targetOf(
  item: CslItem,
  context: ExecutionContext
): Promise<{ identifier: string; idType: "id" | "uuid" }> {
  const { identifiers, idType } = await targetsOf([item], context);
  return { identifier: identifiers[0] ?? "", idType };
}

/**
 * Execute a side-effect action from the TUI action menu.
 * These actions perform operations rather than producing stdout output.
 * @internal Exported for testing only.
 */
export async function executeSideEffectAction(
  action: ActionType,
  items: CslItem[],
  context: ExecutionContext,
  config: Config
): Promise<void> {
  switch (action) {
    case "open-url": {
      const { resolveDefaultUrl } = await import("../../features/operations/url.js");
      const { openWithSystemApp } = await import("../../utils/opener.js");
      const item = items[0];
      if (!item) return;
      const url = resolveDefaultUrl(item);
      if (url) {
        await openWithSystemApp(url);
      } else {
        process.stderr.write(`No URL available for ${item.id}\n`);
      }
      break;
    }
    case "open-fulltext": {
      const { executeFulltextOpen } = await import("./fulltext.js");
      const item = items[0];
      if (!item) return;
      const result = await executeFulltextOpen(
        {
          ...(await targetOf(item, context)),
          fulltextDirectory: config.attachments.directory,
        },
        context
      );
      if (!result.success) {
        process.stderr.write(`${result.error}\n`);
      }
      break;
    }
    case "manage-attachments": {
      const { executeAttachOpen, runInteractiveMode } = await import("./attach.js");
      const item = items[0];
      if (!item) return;
      const target = await targetOf(item, context);
      const result = await executeAttachOpen(
        {
          ...target,
          attachmentsDirectory: config.attachments.directory,
        },
        context
      );
      if (!result.success) {
        process.stderr.write(`Error: ${result.error}\n`);
        return;
      }
      await runInteractiveMode(
        target.identifier,
        result.path ?? "",
        config.attachments.directory,
        target.idType === "uuid" ? "uuid" : undefined,
        context
      );
      break;
    }
    case "edit": {
      const { executeEditCommand, formatEditOutput, getEditExitCode } = await import("./edit.js");
      const { identifiers, idType } = await targetsOf(items, context);
      const result = await executeEditCommand(
        {
          identifiers,
          useUuid: idType === "uuid",
          format: config.cli.edit.defaultFormat,
        },
        context
      );
      // Otherwise the user would take the edited text for saved
      if (getEditExitCode(result) !== ExitCode.SUCCESS) {
        process.stderr.write(`${formatEditOutput(result)}\n`);
      }
      break;
    }
    case "remove":
      await removeSelected(items, context, config);
      break;
    default:
      break;
  }
}

/** Remove the references selected in the TUI, one after another, each after asking. */
async function removeSelected(
  items: CslItem[],
  context: ExecutionContext,
  config: Config
): Promise<void> {
  const {
    assertUnambiguous,
    executeRemove,
    confirmRemoveIfNeeded,
    formatRemoveOutput,
    getAttachmentLocations,
    removalTargetOf,
  } = await import("./remove.js");
  for (const item of items) {
    const target = removalTargetOf(item);
    try {
      await assertUnambiguous(context.library, target);
    } catch (error) {
      // As when it is named: it cannot be told apart from another, which the message names
      if (!(error instanceof AmbiguousReferenceError)) throw error;
      process.stderr.write(`Error: ${error.message}\n`);
      setExitCode(ExitCode.ERROR);
      continue;
    }
    const confirmed = await confirmRemoveIfNeeded(item, false);
    if (!confirmed) {
      process.stderr.write("Cancelled.\n");
      continue;
    }
    const result = await executeRemove(
      { ...target, locations: getAttachmentLocations(config) },
      context
    );
    process.stderr.write(`${formatRemoveOutput(result, item.id)}\n`);
  }
}
