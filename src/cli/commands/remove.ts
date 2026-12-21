import type { Config } from "../../config/schema.js";
import type { CslItem } from "../../core/csl-json/types.js";
import type { IdentifierType } from "../../core/library-interface.js";
import { Library } from "../../core/library.js";
import { formatAttachmentCleanup } from "../../features/attachments/cleanup.js";
import {
  type RemoveResult,
  getFulltextAttachmentTypes,
  removeReference,
} from "../../features/operations/remove.js";
import { type ExecutionContext, createExecutionContext } from "../execution-context.js";
import {
  ExitCode,
  isTTY,
  loadConfigWithOverrides,
  readConfirmation,
  readIdentifierFromStdin,
  setExitCode,
} from "../helpers.js";

// Re-export for convenience
export type { RemoveResult };

/**
 * Options for the remove command.
 */
export interface RemoveCommandOptions {
  identifier: string;
  idType?: IdentifierType;
  /** Base directory for attachments */
  attachmentsDirectory: string;
  /** Delete the attached files (default: keep and report them) */
  deleteAttachments?: boolean;
}

/**
 * Result from remove command execution.
 */
export type RemoveCommandResult = RemoveResult;

/**
 * Execute remove command.
 *
 * The CLI deletes the attachments itself, also when the reference is removed by a server: it knows
 * the directory the user configured, and the result is the same either way.
 *
 * @param options - Remove command options
 * @param context - Execution context
 * @returns Remove result
 */
export async function executeRemove(
  options: RemoveCommandOptions,
  context: ExecutionContext
): Promise<RemoveCommandResult> {
  return removeReference(context.library, options);
}

/**
 * Format remove result for CLI output.
 *
 * @param result - Remove result
 * @param identifier - The identifier that was used
 * @returns Formatted output string
 */
export function formatRemoveOutput(result: RemoveCommandResult, identifier: string): string {
  if (!result.removed) {
    return `Reference not found: ${identifier}`;
  }

  const item = result.removedItem;
  let output = "";

  if (item) {
    output = `Removed: [${item.id}] ${item.title || "(no title)"}`;
  } else {
    output = `Removed reference: ${identifier}`;
  }

  if (result.attachments) {
    output += `\n${formatAttachmentCleanup(result.attachments)}`;
  }

  return output;
}

/**
 * Format the warning about attachments shown before a removal without --force.
 *
 * @param item - The reference to remove
 * @returns Warning message, or undefined if no files are attached
 */
export function formatAttachmentsWarning(item: CslItem): string | undefined {
  const filenames = item.custom?.attachments?.files.map((file) => file.filename) ?? [];
  if (filenames.length === 0) return undefined;
  return `Warning: This reference has files attached (${filenames.join(", ")}). They are kept on disk unless you use \`ref remove --force\`, which deletes them.`;
}

/**
 * Options for handleRemoveAction.
 */
export interface RemoveActionOptions {
  uuid?: boolean;
  force?: boolean;
  output?: "json" | "text";
  full?: boolean;
}

/**
 * Confirm removal if needed (TTY, not forced).
 */
export async function confirmRemoveIfNeeded(item: CslItem, force: boolean): Promise<boolean> {
  if (force || !isTTY()) {
    return true;
  }

  const authors = Array.isArray(item.author)
    ? item.author.map((a) => `${a.family || ""}, ${a.given?.[0] || ""}.`).join("; ")
    : "(no authors)";

  const warning = formatAttachmentsWarning(item);
  const warningPart = warning ? `\n\n${warning}` : "";

  const confirmMsg = `Remove reference [${item.id}]?\nTitle: ${item.title || "(no title)"}\nAuthors: ${authors}${warningPart}\nContinue?`;
  return readConfirmation(confirmMsg);
}

/**
 * Execute interactive remove: select a reference then confirm removal.
 */
async function executeInteractiveRemove(
  context: ExecutionContext,
  config: Config
): Promise<{ identifier: string; item: CslItem }> {
  const { withAlternateScreen } = await import("../../features/interactive/alternate-screen.js");
  const { selectReferenceItemsOrExit } = await import(
    "../../features/interactive/reference-select.js"
  );

  const allReferences = await context.library.getAll();

  // Run TUI session in alternate screen to preserve terminal scrollback
  const selectedItems = await withAlternateScreen(() =>
    selectReferenceItemsOrExit(allReferences, { multiSelect: false }, config.cli.tui)
  );

  // Type assertion is safe: selectReferenceItemsOrExit guarantees non-empty array
  const selectedItem = selectedItems[0] as CslItem;
  return { identifier: selectedItem.id, item: selectedItem };
}

/**
 * Resolve identifier to reference item.
 */
async function resolveRemoveTarget(
  identifierArg: string | undefined,
  context: ExecutionContext,
  config: Config,
  useUuid: boolean
): Promise<{ identifier: string; item: CslItem }> {
  let identifier: string;

  if (identifierArg) {
    identifier = identifierArg;
  } else if (isTTY()) {
    // TTY mode: interactive selection
    return executeInteractiveRemove(context, config);
  } else {
    // Non-TTY mode: read from stdin (pipeline support)
    const stdinId = await readIdentifierFromStdin();
    if (!stdinId) {
      throw new Error(
        "No identifier provided. Provide an ID, pipe one via stdin, or run interactively in a TTY."
      );
    }
    identifier = stdinId;
  }

  const item = await context.library.find(identifier, { idType: useUuid ? "uuid" : "id" });
  if (!item) {
    throw new Error(`Reference not found: ${identifier}`);
  }
  return { identifier, item };
}

/**
 * Output remove result.
 */
function outputResult(
  result: RemoveResult,
  identifier: string,
  outputFormat: "json" | "text",
  full: boolean | undefined,
  formatRemoveJsonOutput: typeof import(
    "../../features/operations/json-output.js"
  ).formatRemoveJsonOutput
): void {
  if (outputFormat === "json") {
    const jsonOutput = formatRemoveJsonOutput(result, identifier, {
      ...(full !== undefined && { full }),
    });
    process.stdout.write(`${JSON.stringify(jsonOutput)}\n`);
  } else {
    const output = formatRemoveOutput(result, identifier);
    process.stderr.write(`${output}\n`);
  }
}

/**
 * Handle remove error.
 */
function handleRemoveError(
  error: unknown,
  identifierArg: string | undefined,
  outputFormat: "json" | "text"
): void {
  const message = error instanceof Error ? error.message : String(error);
  if (outputFormat === "json") {
    process.stdout.write(
      `${JSON.stringify({ success: false, id: identifierArg ?? "", error: message })}\n`
    );
  } else {
    process.stderr.write(`Error: ${message}\n`);
  }
  // Exit code 1 for "not found" or "No identifier" errors (user input issues)
  // Exit code 4 for other errors (internal/system errors)
  const isUserError = message.includes("not found") || message.includes("No identifier");
  setExitCode(isUserError ? ExitCode.ERROR : ExitCode.INTERNAL_ERROR);
}

/**
 * Handle 'remove' command action.
 */
export async function handleRemoveAction(
  identifierArg: string | undefined,
  options: RemoveActionOptions,
  globalOpts: Record<string, unknown>
): Promise<void> {
  const { formatRemoveJsonOutput } = await import("../../features/operations/json-output.js");
  const outputFormat = options.output ?? "text";
  const useUuid = options.uuid ?? false;
  const force = options.force ?? false;

  try {
    const config = await loadConfigWithOverrides({ ...globalOpts, ...options });
    const context = await createExecutionContext(config, Library.load);

    const { identifier, item: refToRemove } = await resolveRemoveTarget(
      identifierArg,
      context,
      config,
      useUuid
    );

    // Non-TTY with fulltext requires --force
    const hasFulltext = getFulltextAttachmentTypes(refToRemove).length > 0;
    if (hasFulltext && !isTTY() && !force) {
      process.stderr.write(
        `Error: This reference has fulltext attached. Use --force to remove it.\n${formatAttachmentsWarning(refToRemove)}\n`
      );
      setExitCode(ExitCode.ERROR);
      return;
    }

    const confirmed = await confirmRemoveIfNeeded(refToRemove, force);
    if (!confirmed) {
      process.stderr.write("Cancelled.\n");
      setExitCode(2);
      return;
    }

    const removeOptions: RemoveCommandOptions = {
      identifier,
      idType: useUuid ? "uuid" : "id",
      attachmentsDirectory: config.attachments.directory,
      deleteAttachments: force,
    };

    const result = await executeRemove(removeOptions, context);
    outputResult(result, identifier, outputFormat, options.full, formatRemoveJsonOutput);
    setExitCode(result.removed ? ExitCode.SUCCESS : ExitCode.ERROR);
  } catch (error) {
    handleRemoveError(error, identifierArg, outputFormat);
  }
}
