/**
 * CLI Entry Point
 */

import { Command, Option } from "commander";
// Import package.json for version and description
import packageJson from "../../package.json" with { type: "json" };
import type { CslItem } from "../core/csl-json/types.js";
import { Library } from "../core/library.js";
import {
  type FormatAddJsonOptions,
  formatAddJsonOutput,
} from "../features/operations/json-output.js";
import { maybeStartUpdateCheck } from "../upgrade/notifier.js";
import {
  autoFetchFulltext,
  executeAdd,
  formatAddOutput,
  getExitCode,
  printUrlProgress,
} from "./commands/add.js";
import {
  handleAttachAddAction,
  handleAttachDetachAction,
  handleAttachGetAction,
  handleAttachListAction,
  handleAttachOpenAction,
  handleAttachSyncAction,
} from "./commands/attach.js";
import { handleCheckAction } from "./commands/check.js";
import { handleCiteAction } from "./commands/cite.js";
import { registerConfigCommand } from "./commands/config.js";
import { handleConflictsMergeAction } from "./commands/conflicts-merge.js";
import {
  handleConflictsIgnoreAction,
  handleConflictsListAction,
  handleConflictsSetAsideAction,
} from "./commands/conflicts.js";
import { handleDeprecateAction } from "./commands/deprecate.js";
import { handleDuplicatesAction } from "./commands/duplicates.js";
import { handleEditAction } from "./commands/edit.js";
import {
  type ExportCommandOptions,
  executeExport,
  formatExportOutput,
  getExportExitCode,
} from "./commands/export.js";
import {
  formatFulltextFetchOutput,
  handleFulltextAttachAction,
  handleFulltextConvertAction,
  handleFulltextDetachAction,
  handleFulltextDiscoverAction,
  handleFulltextFetchAction,
  handleFulltextGetAction,
  handleFulltextOpenAction,
} from "./commands/fulltext.js";
import { executeInstallSkills, formatInstallSkillsOutput } from "./commands/install/install.js";
import {
  type ListCommandOptions,
  executeList,
  formatListNotice,
  formatListOutput,
} from "./commands/list.js";
import { MCP_COMMAND, registerMcpCommand } from "./commands/mcp.js";
import { handleRemoveAction } from "./commands/remove.js";
import {
  type SearchCommandOptions,
  executeInteractiveSearch,
  executeSearch,
  formatSearchNotice,
  formatSearchOutput,
} from "./commands/search.js";
import { SERVER_COMMAND, registerServerCommand } from "./commands/server-notice.js";
import { handleShowAction } from "./commands/show.js";
import { collectSetOption, handleUpdateAction } from "./commands/update.js";
import { registerUpgradeCommand } from "./commands/upgrade.js";
import { handleUrlAction } from "./commands/url.js";
import { handleCompletion, registerCompletionCommand } from "./completion.js";
import { type ExecutionContext, createExecutionContext } from "./execution-context.js";
import { buildConvertHelpText } from "./help/convert-help.js";
import { buildNoResultsHintText, buildSearchHelpText } from "./help/search-help.js";
import type { CliOptions } from "./helpers.js";
import {
  ExitCode,
  endIfFilesDoNotAnswer,
  exitCodeOf,
  exitWithError,
  loadConfigWithOverrides,
  readStdinContent,
  resolveClipboardEnabled,
  setExitCode,
  writeOutputWithClipboard,
} from "./helpers.js";
import { handleInterruptions, renewInterruptionHandlers } from "./interruption.js";
import { reportSuperseded } from "./superseded-report.js";

/**
 * Create Commander program instance
 */
export function createProgram(): Command {
  const program = new Command();

  program
    .name("reference-manager")
    .version(packageJson.version)
    .description(packageJson.description);

  // Global options
  program
    .option("--library <path>", "Override library file path")
    .option("--log-level <level>", "Override log level (silent|info|debug)")
    .option("--config <path>", "Use specific config file")
    .option("--quiet", "Suppress all non-error output")
    .option("--verbose", "Enable verbose output")
    .option("--no-backup", "Disable backup creation")
    .option("--backup-dir <path>", "Override backup directory")
    .option("--attachments-dir <path>", "Override attachments directory")
    .option("--clipboard", "Copy output to system clipboard")
    .option("--no-clipboard", "Disable clipboard copy")
    // Declared so Commander doesn't reject the flag; the actual suppression
    // happens in hasNoUpdateCheckFlag() before parseAsync. Don't consult
    // program.opts().updateCheck — by the time Commander parses, the async
    // check has already started (or been skipped).
    .option("--no-update-check", "Disable the async update-version check");

  // Default action: `ref` (no subcommand) launches TUI search on TTY, shows help otherwise
  program.action(async () => {
    if (process.stdin.isTTY && process.stdout.isTTY) {
      await handleSearchAction("", { tui: true }, program);
    } else {
      program.help();
    }
  });

  // Register commands
  registerListCommand(program);
  registerShowCommand(program);
  registerSearchCommand(program);
  registerExportCommand(program);
  registerAddCommand(program);
  registerRemoveCommand(program);
  registerUpdateCommand(program);
  registerDeprecateCommand(program);
  registerDuplicatesCommand(program);
  registerConflictsCommand(program);
  registerEditCommand(program);
  registerCheckCommand(program);
  registerCiteCommand(program);
  registerServerCommand(program);
  registerFulltextCommand(program);
  registerAttachCommand(program);
  registerMcpCommand(program);
  registerUrlCommand(program);
  registerInstallCommand(program);
  registerConfigCommand(program);
  registerUpgradeCommand(program);
  registerCompletionCommand(program);

  return program;
}

/**
 * Handle 'list' command action
 */
async function handleListAction(options: ListCommandOptions, program: Command): Promise<void> {
  try {
    const globalOpts = program.opts();
    const config = await loadConfigWithOverrides({ ...globalOpts, ...options });
    const clipboardEnabled = resolveClipboardEnabled(globalOpts, config, false);

    const context = await createExecutionContext(config, Library.load);
    const result = await executeList(options, context);
    const output = formatListOutput(result, options, config.citation.defaultKeyFormat);
    const notice = formatListNotice(result, options, config.citation.defaultKeyFormat);
    if (notice && config.logLevel !== "silent") process.stderr.write(`${notice}\n`);

    if (output) {
      await writeOutputWithClipboard(output, clipboardEnabled, config.logLevel === "silent");
    }

    // Only reachable with --include-superseded; without it nothing superseded is in `items`.
    await reportSuperseded(result.items, context, { silent: config.logLevel === "silent" });

    setExitCode(ExitCode.SUCCESS);
  } catch (error) {
    exitWithError(error instanceof Error ? error.message : String(error), ExitCode.INTERNAL_ERROR);
  }
}

/**
 * Register 'list' command
 */
function registerListCommand(program: Command): void {
  program
    .command("list")
    .description("List all references in the library")
    .option(
      "-o, --output <format>",
      "Output format: pretty|json|bibtex|ids|uuid|pandoc-key|latex-key"
    )
    .option("--json", "Alias for --output json")
    .option("--bibtex", "Alias for --output bibtex")
    .option("--ids-only", "Alias for --output ids")
    .option("--uuid-only", "Alias for --output uuid")
    .option("-k, --key", "Output citation keys (uses citation.default_key_format config)")
    .option("--pandoc-key", "Alias for --output pandoc-key")
    .option("--latex-key", "Alias for --output latex-key")
    .option("--sort <field>", "Sort by field: created|updated|published|author|title")
    .option("--order <order>", "Sort order: asc|desc")
    .option("-n, --limit <n>", "Maximum number of results", Number.parseInt)
    .option("--offset <n>", "Number of results to skip", Number.parseInt)
    .option("--include-superseded", "Include references marked as superseded")
    .action(async (options) => {
      await handleListAction(options, program);
    });
}

/**
 * Register 'show' command
 */
function registerShowCommand(program: Command): void {
  program
    .command("show [identifier]")
    .description("Show detailed information about a single reference")
    .option("--uuid", "Interpret identifier as UUID")
    .option("-o, --output <format>", "Output format: pretty (default), json, yaml, bibtex")
    .option("--json", "Alias for --output json")
    .action(async (identifier, options) => {
      const globalOpts = program.opts();
      await handleShowAction(identifier, options, globalOpts);
    });
}

/**
 * Handle 'export' command action
 */
async function handleExportAction(
  ids: string[],
  options: Omit<ExportCommandOptions, "ids">,
  program: Command
): Promise<void> {
  try {
    const globalOpts = program.opts();
    const config = await loadConfigWithOverrides({ ...globalOpts, ...options });
    const clipboardEnabled = resolveClipboardEnabled(globalOpts, config, false);

    const context = await createExecutionContext(config, Library.load);
    const result = await executeExport({ ...options, ids }, context);
    const output = formatExportOutput(result, { ...options, ids });

    if (output) {
      await writeOutputWithClipboard(output, clipboardEnabled, config.logLevel === "silent");
    }

    // Print not found errors to stderr
    if (result.notFound.length > 0) {
      for (const id of result.notFound) {
        process.stderr.write(`Error: Reference not found: ${id}\n`);
      }
    }

    // Superseded records stay in the output: dropping one would break a manuscript that still
    // cites its key, turning a warning into an unresolved citeproc reference.
    await reportSuperseded(result.items, context, {
      silent: config.logLevel === "silent",
      summary: (count) =>
        `${count} superseded reference${count === 1 ? "" : "s"} included. Update your manuscript keys.`,
    });

    setExitCode(getExportExitCode(result));
  } catch (error) {
    process.stderr.write(`Error: ${error instanceof Error ? error.message : String(error)}\n`);
    setExitCode(exitCodeOf(error));
  }
}

/**
 * Register 'export' command
 */
function registerExportCommand(program: Command): void {
  program
    .command("export [ids...]")
    .description("Export raw CSL-JSON for external tool integration")
    .option("--uuid", "Interpret identifiers as UUIDs")
    .option("--all", "Export all references")
    .option("--search <query>", "Export references matching search query")
    .option("-o, --output <format>", "Output format: json (default), yaml, bibtex")
    .action(async (ids, options) => {
      await handleExportAction(ids, options, program);
    });
}

/**
 * Handle 'search' command action
 */
async function handleSearchAction(
  query: string,
  options: Omit<SearchCommandOptions, "query">,
  program: Command
): Promise<void> {
  try {
    const globalOpts = program.opts();
    const config = await loadConfigWithOverrides({ ...globalOpts, ...options });

    const context = await createExecutionContext(config, Library.load);

    // Handle TUI mode
    if (options.tui) {
      const result = await executeInteractiveSearch({ ...options, query }, context, config);
      if (result.output) {
        const clipboardEnabled = resolveClipboardEnabled(globalOpts, config, true);
        await writeOutputWithClipboard(
          result.output,
          clipboardEnabled,
          config.logLevel === "silent"
        );
      }
      // An action can have failed for one of the selected references
      if (!process.exitCode) setExitCode(ExitCode.SUCCESS);
      return;
    }

    // Regular search mode
    const result = await executeSearch({ ...options, query }, context);
    const output = formatSearchOutput(
      result,
      { ...options, query },
      config.citation.defaultKeyFormat
    );
    const notice = formatSearchNotice(
      result,
      { ...options, query },
      config.citation.defaultKeyFormat
    );
    if (notice && config.logLevel !== "silent") process.stderr.write(`${notice}\n`);

    if (output) {
      const clipboardEnabled = resolveClipboardEnabled(globalOpts, config, false);
      await writeOutputWithClipboard(output, clipboardEnabled, config.logLevel === "silent");
    } else if (result.items.length === 0 && query) {
      process.stderr.write(`${buildNoResultsHintText(query)}\n`);
    }

    // Warn but do not filter: search is an explicit query, and silently dropping a record the
    // user asked for by name would be surprising (spec/features/superseded.md).
    await reportSuperseded(result.items, context, { silent: config.logLevel === "silent" });

    setExitCode(ExitCode.SUCCESS);
  } catch (error) {
    process.stderr.write(`Error: ${error instanceof Error ? error.message : String(error)}\n`);
    setExitCode(exitCodeOf(error));
  }
}

/**
 * Register 'search' command
 */
function registerSearchCommand(program: Command): void {
  program
    .command("search")
    .description(
      "Search references in the library.\n\n" +
        "Supports field-specific search with field:value syntax and phrase search\n" +
        "with quoted strings. Consecutive uppercase letters (AI, RNA) are matched\n" +
        "case-sensitively; other text is matched case-insensitively."
    )
    .argument("[query]", "Search query (required unless using --tui)")
    .addHelpText("after", buildSearchHelpText())
    .option("-t, --tui", "Enable TUI (interactive) search mode")
    .option(
      "-o, --output <format>",
      "Output format: pretty|json|bibtex|ids|uuid|pandoc-key|latex-key"
    )
    .option("--json", "Alias for --output json")
    .option("--bibtex", "Alias for --output bibtex")
    .option("--ids-only", "Alias for --output ids")
    .option("--uuid-only", "Alias for --output uuid")
    .option("-k, --key", "Output citation keys (uses citation.default_key_format config)")
    .option("--pandoc-key", "Alias for --output pandoc-key")
    .option("--latex-key", "Alias for --output latex-key")
    .option("--sort <field>", "Sort by field: created|updated|published|author|title|relevance")
    .option("--order <order>", "Sort order: asc|desc")
    .option("-n, --limit <n>", "Maximum number of results", Number.parseInt)
    .option("--offset <n>", "Number of results to skip", Number.parseInt)
    .action(async (query: string | undefined, options) => {
      // Validate: query is required unless TUI mode
      if (!options.tui && !query) {
        process.stderr.write("Error: Search query is required unless using --tui\n");
        setExitCode(ExitCode.ERROR);
        return;
      }
      await handleSearchAction(query ?? "", options, program);
    });
}

/**
 * Register 'add' command
 */
interface AddCommandOptions extends CliOptions {
  force?: boolean;
  input?: string;
  verbose?: boolean;
  output?: "json" | "text";
  full?: boolean;
  fetchFulltext?: boolean;
  archiveFormat?: "mhtml" | "html";
  archive?: boolean;
}

function buildAddOptions(
  inputs: string[],
  options: AddCommandOptions,
  config: Awaited<ReturnType<typeof loadConfigWithOverrides>>,
  stdinContent?: string
): Parameters<typeof executeAdd>[0] {
  const addOptions: Parameters<typeof executeAdd>[0] = {
    inputs,
    force: options.force ?? false,
  };
  if (options.input !== undefined) {
    addOptions.format = options.input;
  }
  if (options.verbose !== undefined) {
    addOptions.verbose = options.verbose;
  }
  if (stdinContent?.trim()) {
    addOptions.stdinContent = stdinContent;
  }
  // Build pubmedConfig only if values exist
  const pubmedConfig: { email?: string; apiKey?: string } = {};
  if (config.pubmed.email !== undefined) {
    pubmedConfig.email = config.pubmed.email;
  }
  if (config.pubmed.apiKey !== undefined) {
    pubmedConfig.apiKey = config.pubmed.apiKey;
  }
  if (Object.keys(pubmedConfig).length > 0) {
    addOptions.pubmedConfig = pubmedConfig;
  }
  // Crossref and Open Library get the user's contact address, when one is set (#162)
  if (config.email !== undefined) {
    addOptions.contactEmail = config.email;
  }

  // URL import options
  addOptions.urlConfig = config.url;
  if (options.archiveFormat !== undefined) {
    addOptions.archiveFormat = options.archiveFormat;
  }
  if (options.archive === false) {
    addOptions.noArchive = true;
  }

  // Attachments directory for URL import data persistence
  addOptions.attachmentsDirectory = config.attachments.directory;

  return addOptions;
}

async function outputAddResultJson(
  result: Awaited<ReturnType<typeof executeAdd>>,
  context: ExecutionContext,
  full: boolean
): Promise<void> {
  // Build items map for --full option
  const items = new Map<string, CslItem>();
  if (full) {
    for (const added of result.added) {
      const item = await context.library.find(added.id, { idType: "id" });
      if (item) {
        items.set(added.id, item);
      }
    }
  }

  const options: FormatAddJsonOptions = { full, items };
  const jsonOutput = formatAddJsonOutput(result, options);
  process.stdout.write(`${JSON.stringify(jsonOutput)}\n`);
}

/**
 * Determine whether auto-fetch fulltext should be performed.
 * CLI flag takes precedence, then config setting.
 */
function shouldAutoFetch(cliFlag: boolean | undefined, configEnabled: boolean): boolean {
  if (cliFlag !== undefined) {
    return cliFlag;
  }
  return configEnabled;
}

/**
 * Perform auto-fetch fulltext for added items and report results on stderr.
 */
async function performAutoFetch(
  addedItems: Awaited<ReturnType<typeof executeAdd>>["added"],
  context: ExecutionContext,
  config: Awaited<ReturnType<typeof loadConfigWithOverrides>>
): Promise<void> {
  const { fulltextFetch } = await import("../features/operations/fulltext/fetch.js");
  const fetchResults = await autoFetchFulltext(addedItems, context, {
    fulltextConfig: config.fulltext,
    fulltextDirectory: config.attachments.directory,
    fulltextFetchFn: fulltextFetch,
  });

  for (const [i, fetchResult] of fetchResults.entries()) {
    const addedItem = addedItems[i];
    if (!addedItem) continue;
    if (fetchResult.success) {
      process.stderr.write(
        `Fulltext for ${addedItem.id}: ${formatFulltextFetchOutput(fetchResult)}\n`
      );
    } else {
      process.stderr.write(
        `Fulltext for ${addedItem.id}: ${fetchResult.error ?? "unknown error"}\n`
      );
    }
  }
}

async function handleAddAction(
  inputs: string[],
  options: AddCommandOptions,
  program: Command
): Promise<void> {
  const outputFormat = options.output ?? "text";

  try {
    const globalOpts = program.opts();
    const config = await loadConfigWithOverrides({ ...globalOpts, ...options });

    // If no inputs provided, read content from stdin
    let stdinContent: string | undefined;
    if (inputs.length === 0) {
      stdinContent = await readStdinContent();
    }

    // Create execution context
    const context = await createExecutionContext(config, Library.load);

    // Build and execute add options
    const addOptions = buildAddOptions(inputs, options, config, stdinContent);
    printUrlProgress(inputs, globalOpts.quiet === true);
    const result = await executeAdd(addOptions, context);

    // Output result
    if (outputFormat === "json") {
      await outputAddResultJson(result, context, options.full ?? false);
    } else {
      // The global --verbose takes the flag, also after the subcommand (#160)
      const output = formatAddOutput(result, Boolean(options.verbose || globalOpts.verbose));
      process.stderr.write(`${output}\n`);
    }

    // Auto-fetch fulltext for added items (best-effort, does not affect exit code)
    if (
      result.added.length > 0 &&
      shouldAutoFetch(options.fetchFulltext, config.fulltext.autoFetchOnAdd)
    ) {
      await performAutoFetch(result.added, context, config);
    }

    setExitCode(getExitCode(result));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);

    if (outputFormat === "json") {
      process.stdout.write(`${JSON.stringify({ success: false, error: message })}\n`);
    } else {
      process.stderr.write(`Error: ${message}\n`);
    }
    setExitCode(ExitCode.ERROR);
  }
}

function registerAddCommand(program: Command): void {
  program
    .command("add")
    .description("Add new reference(s) to the library")
    .argument("[input...]", "File paths or identifiers (PMID/DOI/ISBN/arXiv), or use stdin")
    .option("-f, --force", "Skip duplicate detection")
    .option(
      "-i, --input <format>",
      "Input format: json|bibtex|ris|pmid|doi|isbn|arxiv|auto",
      "auto"
    )
    .option("--verbose", "Show detailed error information")
    .option("-o, --output <format>", "Output format: json|text", "text")
    .option("--full", "Include full CSL-JSON data in JSON output")
    .option("--fetch-fulltext", "Auto-fetch OA fulltext after adding")
    .option("--no-fetch-fulltext", "Disable auto-fetch fulltext (overrides config)")
    .addOption(
      new Option("--archive-format <format>", "Archive format for URL import").choices([
        "mhtml",
        "html",
      ])
    )
    .option("--no-archive", "Skip archive creation for URL import")
    .action(async (inputs: string[], options: AddCommandOptions) => {
      await handleAddAction(inputs, options, program);
    });
}

/**
 * Register 'remove' command
 */
function registerRemoveCommand(program: Command): void {
  program
    .command("remove")
    .description("Remove a reference from the library")
    .argument("[identifier]", "Citation key or UUID (interactive selection if omitted)")
    .option("--uuid", "Interpret identifier as UUID")
    .option("-f, --force", "Skip confirmation and delete attached files")
    .option("-o, --output <format>", "Output format: json|text", "text")
    .option("--full", "Include full CSL-JSON data in JSON output")
    .action(async (identifier: string | undefined, options) => {
      await handleRemoveAction(identifier, options, program.opts());
    });
}

function registerUpdateCommand(program: Command): void {
  program
    .command("update")
    .description("Update fields of an existing reference")
    .argument("[identifier]", "Citation key or UUID (interactive selection if omitted)")
    .argument("[file]", "JSON file with updates (or use stdin)")
    .option("--uuid", "Interpret identifier as UUID")
    .option("--set <field=value>", "Set field value (repeatable)", collectSetOption, [])
    .option("-o, --output <format>", "Output format: json|text", "text")
    .option("--full", "Include full CSL-JSON data in JSON output")
    .action(async (identifier: string | undefined, file: string | undefined, options) => {
      await handleUpdateAction(identifier, file, options, program.opts());
    });
}

/**
 * Register 'deprecate' command
 */
function registerDeprecateCommand(program: Command): void {
  program
    .command("deprecate")
    .description(
      "Mark a reference as superseded by another.\n\n" +
        "The record stays in the library so manuscripts that already cite its key keep\n" +
        "resolving; read commands report the successor on stderr. See\n" +
        "spec/features/superseded.md."
    )
    .argument("<identifier>", "Citation key or UUID of the reference to mark")
    .option("--to <identifier>", "Citation key or UUID of the successor")
    .option("--unset", "Clear an existing superseded mark")
    .option("--reason <reason>", "Why: duplicate|published_version|other (default: other)")
    .option("--uuid", "Interpret both identifiers as UUIDs")
    .option("-o, --output <format>", "Output format: json|text", "text")
    .option("--full", "Include full CSL-JSON data in JSON output")
    .action(async (identifier: string, options) => {
      await handleDeprecateAction(identifier, options, program.opts());
    });
}

/**
 * Register 'duplicates' command
 */
function registerDuplicatesCommand(program: Command): void {
  program
    .command("duplicates")
    .description(
      "Scan the library for references that point at the same work.\n\n" +
        "Applies the `add` duplicate rules retroactively. Groups already linked by\n" +
        "`ref deprecate` are hidden. See spec/features/superseded.md."
    )
    .option(
      "--by <keys>",
      "Comma-separated keys: doi,pmid,isbn,arxiv,eric,scopus,title (default: all but title)"
    )
    .option("--include-resolved", "Also report groups already linked by superseded pointers")
    .option("--fix", "Choose a record to keep per group and mark the rest (requires a TTY)")
    .option("-o, --output <format>", "Output format: json|text", "text")
    .action(async (options) => {
      await handleDuplicatesAction(options, program.opts());
    });
}

/**
 * Register 'conflicts' command with subcommands (ADR-019)
 */
function registerConflictsCommand(program: Command): void {
  const conflictsCmd = program
    .command("conflicts")
    .description(
      "List files beside the library that may be conflict copies made by a sync client.\n\n" +
        "OneDrive, Dropbox, iCloud and others keep such a copy when two computers change the " +
        "library before it is synced. See spec/features/conflict-copies.md."
    )
    .option("-o, --output <format>", "Output format: text|json", "text")
    .action(async (options) => {
      await handleConflictsListAction(options, program.opts());
    });

  const baseOptions = new Set<string>();
  conflictsCmd
    .command("merge")
    .description(
      "Merge copies with changes into the library, from the common ancestor among the backups. " +
        "Without files: all copies with changes; a copy in a known state is merged only if it is named. Shows what is taken and what is dropped, asks about each " +
        "field that both sides changed, and before it writes. Then moves the copies out of the library's folder. " +
        "Nothing is written, and the exit code is 2, if many removals need --allow-removals, or without a " +
        "terminal if such a field needs --prefer, or something is dropped without --yes"
    )
    .argument("[files...]", "File names in the library's folder, or paths")
    .option("--dry-run", "Show what would be done; change nothing")
    .addOption(
      new Option(
        "--prefer <side>",
        "Whose value to take for every conflict, without asking"
      ).choices(["library", "copy"])
    )
    .option("--base <file>", "Backup to use as the common ancestor (file name or path)")
    .option("--no-base", "Merge without a common ancestor: every differing field is a conflict")
    .option(
      "--allow-removals",
      "Merge also if many references are removed, or the copy is not like the library"
    )
    .option(
      "--yes",
      "Do not ask before writing, and merge without a terminal although values are dropped"
    )
    .option("--keep", "Leave the copies beside the library after merging them")
    // Commander keeps only the last one of the two
    .on("option:base", () => baseOptions.add("--base"))
    .on("option:no-base", () => baseOptions.add("--no-base"))
    .option("-o, --output <format>", "Output format: text|json")
    .action(async (files: string[], options) => {
      // Commander gives -o to the parent command, which has it too, also after the subcommand
      const { output } = conflictsCmd.opts();
      await handleConflictsMergeAction(
        files,
        { ...options, output, isBaseContradictory: baseOptions.size > 1 },
        program.opts()
      );
    });

  conflictsCmd
    .command("set-aside")
    .description(
      "Move copies out of the library's folder into its backup directory, compressed. " +
        "Without files: all copies in a known state"
    )
    .argument("[files...]", "File names in the library's folder, or paths")
    .option("-f, --force", "Also set aside copies with changes, and files that are not a library")
    .action(async (files: string[], options) => {
      await handleConflictsSetAsideAction(files, options, program.opts());
    });

  conflictsCmd
    .command("ignore")
    .description(
      "Stop naming a copy on every command until its content changes, or with --by-name, for good"
    )
    .argument("<files...>", "File names in the library's folder, or paths")
    .option("--by-name", "Ignore the file whatever its content, such as another library kept there")
    .option("--undo", "Name the copy again, and let it be merged again after its merge was undone")
    .action(async (files: string[], options) => {
      await handleConflictsIgnoreAction(files, options, program.opts());
    });
}

/**
 * Register 'edit' command
 */
function registerEditCommand(program: Command): void {
  program
    .command("edit")
    .description("Edit references interactively using an external editor")
    .argument(
      "[identifier...]",
      "Citation keys or UUIDs to edit (interactive selection if omitted)"
    )
    .option("--uuid", "Interpret identifiers as UUIDs")
    .option("--format <format>", "Edit format: yaml (default), json")
    .option("--editor <editor>", "Editor command (overrides $VISUAL/$EDITOR)")
    .action(async (identifiers: string[], options) => {
      await handleEditAction(identifiers, options, program.opts());
    });
}

/**
 * Register 'check' command
 */
function registerCheckCommand(program: Command): void {
  program
    .command("check")
    .description(
      "Check references for retractions, withdrawals, expressions of concern, version changes, and metadata drift"
    )
    .argument("[ids...]", "Citation keys or UUIDs to check (interactive selection if omitted)")
    .option("--all", "Check all references in library")
    .option("--search <query>", "Check references matching search query")
    .option("--uuid", "Interpret identifiers as UUIDs")
    .option("-o, --output <format>", "Output format: text|json", "text")
    .option("--full", "Include full details in JSON output")
    .option("--no-save", "Report only, do not save results to library")
    .option("--days <n>", "Skip references checked within n days (default: 7)", Number.parseInt)
    .option("--fix", "Interactive repair for findings (TTY only)")
    .option("--no-metadata", "Skip metadata comparison against remote sources")
    .action(async (ids: string[], options) => {
      await handleCheckAction(ids, options, program.opts());
    });
}

/**
 * Handle 'cite' command action
 */
function registerCiteCommand(program: Command): void {
  program
    .command("cite")
    .description("Generate formatted citations for references")
    .argument(
      "[id-or-uuid...]",
      "Citation keys or UUIDs to cite (interactive selection if omitted)"
    )
    .option("--uuid", "Treat arguments as UUIDs instead of IDs")
    .option("--style <style>", "CSL style name")
    .option("--csl-file <path>", "Path to custom CSL file")
    .option("--locale <locale>", "Locale code (e.g., en-US, ja-JP)")
    .option("-o, --output <format>", "Output format: text|html|rtf")
    .option("--in-text", "Generate in-text citations instead of bibliography entries")
    .action(async (identifiers: string[], options) => {
      await handleCiteAction(identifiers, options, program.opts());
    });
}

/**
 * Register 'attach' command with subcommands
 */
function registerAttachCommand(program: Command): void {
  const attachCmd = program.command("attach").description("Manage file attachments for references");
  // `attach` takes --uuid itself, so commander gives it the --uuid of `attach add --uuid …` too, and
  // the subcommand would look the uuid up as an id
  const withUuidOfAttach = <T extends { uuid?: boolean }>(options: T): T =>
    attachCmd.opts().uuid ? { ...options, uuid: true } : options;

  // Default action: `ref attach [identifier]` delegates to open behavior
  attachCmd
    .argument("[identifier]", "Citation key or UUID (interactive selection if omitted)")
    .option("--uuid", "Interpret identifier as UUID")
    .action(async (identifier: string | undefined, options) => {
      await handleAttachOpenAction(identifier, undefined, options, program.opts());
    });

  attachCmd
    .command("open")
    .description("Open attachments directory or specific file")
    .argument("[identifier]", "Citation key or UUID (interactive selection if omitted)")
    .argument("[filename]", "Specific file to open")
    .option("--role <role>", "Open file by role")
    .option("--print", "Output path instead of opening")
    .option("--no-sync", "Skip interactive sync prompt")
    .option("--uuid", "Interpret identifier as UUID")
    .action(async (identifier: string | undefined, filename: string | undefined, options) => {
      await handleAttachOpenAction(identifier, filename, withUuidOfAttach(options), program.opts());
    });

  attachCmd
    .command("add")
    .description("Add a file attachment to a reference")
    .argument("[identifier]", "Citation key or UUID (interactive selection if omitted)")
    .argument("<file-path>", "Path to the file to attach")
    .requiredOption(
      "--role <role>",
      "Role for the file (fulltext, supplement, notes, draft, or custom)"
    )
    .option("--label <label>", "Human-readable label")
    .option("--move", "Move file instead of copy")
    .option("-f, --force", "Overwrite existing attachment")
    .option("--uuid", "Interpret identifier as UUID")
    .action(async (identifier: string | undefined, filePath: string, options) => {
      await handleAttachAddAction(identifier, filePath, withUuidOfAttach(options), program.opts());
    });

  attachCmd
    .command("list")
    .description("List attachments for a reference")
    .argument("[identifier]", "Citation key or UUID (interactive selection if omitted)")
    .option("--role <role>", "Filter by role")
    .option("--uuid", "Interpret identifier as UUID")
    .action(async (identifier: string | undefined, options) => {
      await handleAttachListAction(identifier, withUuidOfAttach(options), program.opts());
    });

  attachCmd
    .command("get")
    .description("Get attachment file path or content")
    .argument("[identifier]", "Citation key or UUID (interactive selection if omitted)")
    .argument("[filename]", "Specific file to get")
    .option("--role <role>", "Get file by role")
    .option("--stdout", "Output file content to stdout")
    .option("--uuid", "Interpret identifier as UUID")
    .action(async (identifier: string | undefined, filename: string | undefined, options) => {
      await handleAttachGetAction(identifier, filename, withUuidOfAttach(options), program.opts());
    });

  attachCmd
    .command("detach")
    .description("Detach file from a reference")
    .argument("[identifier]", "Citation key or UUID (interactive selection if omitted)")
    .argument("[filename]", "Specific file to detach")
    .option("--role <role>", "Detach files by role")
    .option("--all", "Detach all files of specified role")
    .option("--remove-files", "Also delete files from disk")
    .option("--uuid", "Interpret identifier as UUID")
    .action(async (identifier: string | undefined, filename: string | undefined, options) => {
      await handleAttachDetachAction(
        identifier,
        filename,
        withUuidOfAttach(options),
        program.opts()
      );
    });

  attachCmd
    .command("sync")
    .description("Synchronize metadata with files on disk")
    .argument("[identifier]", "Citation key or UUID (interactive selection if omitted)")
    .option("--yes", "Apply changes (add new files)")
    .option("--fix", "Remove missing files from metadata")
    .option("--no-rename", "Skip file renaming (keep original filenames)")
    .option("--uuid", "Interpret identifier as UUID")
    .action(async (identifier: string | undefined, options) => {
      await handleAttachSyncAction(identifier, withUuidOfAttach(options), program.opts());
    });
}

/**
 * Register 'fulltext' command with subcommands
 */
function registerFulltextCommand(program: Command): void {
  const fulltextCmd = program
    .command("fulltext")
    .description("Manage full-text files attached to references");

  fulltextCmd
    .command("attach")
    .description("Attach a full-text file to a reference")
    .argument("[identifier]", "Citation key or UUID (interactive selection if omitted)")
    .argument("[file-path]", "Path to the file to attach")
    .option("--pdf [path]", "Attach as PDF (path optional if provided as argument)")
    .option("--markdown [path]", "Attach as Markdown (path optional if provided as argument)")
    .option("--move", "Move file instead of copy")
    .option("-f, --force", "Overwrite existing attachment")
    .option("--uuid", "Interpret identifier as UUID")
    .action(async (identifier: string | undefined, filePath: string | undefined, options) => {
      await handleFulltextAttachAction(identifier, filePath, options, program.opts());
    });

  fulltextCmd
    .command("get")
    .description("Get full-text file path or content")
    .argument("[identifiers...]", "Citation keys or UUIDs (interactive selection if omitted)")
    .option("--pdf", "Get PDF file only")
    .option("--markdown", "Get Markdown file only")
    .addOption(
      new Option("--prefer <type>", "Preferred fulltext type").choices(["pdf", "markdown"])
    )
    .option("--stdout", "Output file content to stdout")
    .option("--uuid", "Interpret identifiers as UUIDs")
    .addOption(
      new Option("-o, --output <format>", "Output format: json|text")
        .choices(["json", "text"])
        .default("text")
    )
    .action(async (identifiers: string[], options) => {
      await handleFulltextGetAction(identifiers, options, program.opts());
    });

  fulltextCmd
    .command("detach")
    .description("Detach full-text file from a reference")
    .argument("[identifier]", "Citation key or UUID (interactive selection if omitted)")
    .option("--pdf", "Detach PDF only")
    .option("--markdown", "Detach Markdown only")
    .option("--remove-files", "Also delete the file from disk")
    .option("-f, --force", "Skip confirmation for file removal")
    .option("--uuid", "Interpret identifier as UUID")
    .action(async (identifier: string | undefined, options) => {
      await handleFulltextDetachAction(identifier, options, program.opts());
    });

  fulltextCmd
    .command("open")
    .description("Open full-text file with system default application")
    .argument("[identifier]", "Citation key or UUID (interactive selection if omitted)")
    .option("--pdf", "Open PDF file")
    .option("--markdown", "Open Markdown file")
    .addOption(
      new Option("--prefer <type>", "Preferred fulltext type").choices(["pdf", "markdown"])
    )
    .option("--uuid", "Interpret identifier as UUID")
    .action(async (identifier: string | undefined, options) => {
      await handleFulltextOpenAction(identifier, options, program.opts());
    });

  fulltextCmd
    .command("discover")
    .description("Check OA (Open Access) availability for a reference")
    .argument("[identifier]", "Citation key or UUID (interactive selection if omitted)")
    .option("--uuid", "Interpret identifier as UUID")
    .action(async (identifier: string | undefined, options) => {
      await handleFulltextDiscoverAction(identifier, options, program.opts());
    });

  fulltextCmd
    .command("fetch")
    .description("Download OA full text and auto-attach to a reference")
    .argument("[identifier]", "Citation key or UUID (interactive selection if omitted)")
    .option("--source <source>", "Preferred source: pmc, arxiv, unpaywall, core")
    .option("-f, --force", "Overwrite existing fulltext attachment")
    .option("--uuid", "Interpret identifier as UUID")
    .action(async (identifier: string | undefined, options) => {
      await handleFulltextFetchAction(identifier, options, program.opts());
    });

  fulltextCmd
    .command("convert")
    .description("Convert attached fulltext (XML or PDF) to Markdown")
    .argument("[identifier]", "Citation key or UUID (interactive selection if omitted)")
    .option("--uuid", "Interpret identifier as UUID")
    .option("--from <format>", "Input format: xml, pdf (default: auto-detect)")
    .option(
      "--converter <name>",
      "PDF converter: auto, marker, docling, mineru, pymupdf, or custom name"
    )
    .option("--force", "Overwrite existing markdown attachment")
    .addHelpText("after", buildConvertHelpText())
    .action(async (identifier: string | undefined, options) => {
      await handleFulltextConvertAction(identifier, options, program.opts());
    });
}

/**
 * Register 'url' command
 */
function registerUrlCommand(program: Command): void {
  program
    .command("url")
    .description("Show URLs for references")
    .argument("[identifiers...]", "Reference identifiers")
    .option("--default", "Show only the best URL by priority")
    .option("--doi", "Show only DOI URL")
    .option("--pubmed", "Show only PubMed URL")
    .option("--pmcid", "Show only PMC URL")
    .option("--open", "Open URL in browser")
    .option("--uuid", "Interpret identifiers as UUIDs")
    .action(async (identifiers: string[], options) => {
      const globalOpts = program.opts();
      await handleUrlAction(identifiers.length > 0 ? identifiers : undefined, options, globalOpts);
    });
}

/**
 * Register 'install' command
 */
function registerInstallCommand(program: Command): void {
  const installCmd = program.command("install").description("Install tools and integrations");

  installCmd
    .command("skills")
    .description("Install Agent Skills (SKILL.md) for AI coding agents")
    .option("-f, --force", "Overwrite existing files")
    .option("-u, --user", "Install to user-level directory (~/.agents/skills/)")
    .action(async (options: { force?: boolean; user?: boolean }) => {
      try {
        const result = await executeInstallSkills({
          force: options.force ?? false,
          ...(options.user != null && { user: options.user }),
        });
        const output = formatInstallSkillsOutput(result);
        process.stdout.write(`${output}\n`);
        setExitCode(ExitCode.SUCCESS);
      } catch (error) {
        process.stderr.write(`Error: ${error instanceof Error ? error.message : String(error)}\n`);
        setExitCode(ExitCode.INTERNAL_ERROR);
      }
    });
}

/**
 * Collect flags (both `--long` and `-s`) for global options that take a value.
 * Used by {@link extractCommandName} so the subcommand parser can skip the
 * value after options like `--library <path>`.
 */
function collectValueTakingFlags(program: Command): Set<string> {
  const flags = new Set<string>();
  for (const opt of program.options) {
    if (!opt.required && !opt.optional) continue;
    if (opt.long) flags.add(opt.long);
    if (opt.short) flags.add(opt.short);
  }
  return flags;
}

/**
 * Extract the subcommand name from argv (best-effort).
 *
 * Skips global options that take a value so things like `--library upgrade`
 * are not misread as the `upgrade` subcommand. The set of value-taking
 * options is derived from the Commander program itself, so it stays in sync
 * with the option definitions above.
 */
export function extractCommandName(argv: string[], program?: Command): string {
  const valueTakingFlags = collectValueTakingFlags(program ?? createProgram());
  let skipNext = false;
  for (let i = 2; i < argv.length; i++) {
    const token = argv[i];
    // Before the check for empty tokens: the value of an option may be ""
    if (skipNext) {
      skipNext = false;
      continue;
    }
    if (!token) continue;
    if (token.startsWith("-")) {
      // `--opt=value` bundles its value, no skip needed.
      if (!token.includes("=") && valueTakingFlags.has(token)) skipNext = true;
      continue;
    }
    return token;
  }
  return "";
}

/**
 * Best-effort detection of `--no-update-check` in argv, without relying on
 * Commander having parsed yet (we start the async check before parseAsync).
 */
export function hasNoUpdateCheckFlag(argv: string[]): boolean {
  for (let i = 2; i < argv.length; i++) {
    const token = argv[i];
    if (token === "--no-update-check") return true;
  }
  return false;
}

/**
 * Rewrite `ref upgrade --version <tag>` to `ref upgrade --version=<tag>`.
 *
 * The program has `.version(packageJson.version)` which registers a no-arg
 * `--version` flag at the root. Commander's parser consumes the root
 * `--version` before subcommand options, so the space-separated form is
 * caught by the root (prints + exits) instead of reaching `upgrade`'s
 * `--version <tag>`. The `=` form binds the value to the subcommand's
 * option and sidesteps the root flag.
 */
export function rewriteUpgradeVersionFlag(argv: string[]): string[] {
  if (extractCommandName(argv) !== "upgrade") return argv;
  const out: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === "--version" && i + 1 < argv.length) {
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("-")) {
        out.push(`--version=${next}`);
        i++;
        continue;
      }
    }
    if (token !== undefined) out.push(token);
  }
  return out;
}

/**
 * For a command of which only a notice is left, drop everything but its name, so that the notice
 * does not depend on what a script or an MCP client was once told to pass: Commander would answer
 * `--version` and `--help` on stdout, and refuse others.
 */
function dropArgumentsOfRemoved(argv: string[], commandName: string): string[] {
  const isRemoved = commandName === MCP_COMMAND || commandName === SERVER_COMMAND;
  return isRemoved ? [...argv.slice(0, 2), commandName] : argv;
}

/**
 * Main CLI entry point
 */
export async function main(argv: string[]): Promise<void> {
  const program = createProgram();

  // Handle shell completion if COMP_LINE is set
  if (process.env.COMP_LINE) {
    await handleCompletion(program);
    return;
  }

  handleInterruptions();

  const commandName = extractCommandName(argv, program);
  const normalizedArgv = dropArgumentsOfRemoved(rewriteUpgradeVersionFlag(argv), commandName);

  // Kick off async update check before command runs. The notifier registers
  // its own exit listener to print the notice after the user's command.
  maybeStartUpdateCheck(commandName, {
    noUpdateCheck: hasNoUpdateCheckFlag(normalizedArgv),
    // Writing its cache removes a listener for signals (`signal-exit` of write-file-atomic)
  }).then(renewInterruptionHandlers);

  await program.parseAsync(normalizedArgv);
  endIfFilesDoNotAnswer();
}
