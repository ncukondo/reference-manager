import { z } from "zod";
import type { Config } from "../../config/schema.js";
import { splitKeywords } from "../../core/csl-json/keyword.js";
import type { CslItem } from "../../core/csl-json/types.js";
import { CslValidationError } from "../../core/csl-json/validator.js";
import { type IdentifierType, MANAGED_CUSTOM_FIELDS } from "../../core/library-interface.js";
import { Library } from "../../core/library.js";
import { formatChangeDetails } from "../../features/operations/change-details.js";
import { type UpdateOperationResult, updateReference } from "../../features/operations/update.js";
import { InputParseError, UserInputError } from "../../utils/errors.js";
import { type ExecutionContext, createExecutionContext } from "../execution-context.js";
import {
  ExitCode,
  isTTY,
  loadConfigWithOverrides,
  parseJsonInput,
  readIdentifierFromStdin,
  readJsonInput,
  setExitCode,
} from "../helpers.js";

/**
 * Operator type for --set option.
 */
export type SetOperator = "=" | "+=" | "-=";

/**
 * Parsed result of a --set option.
 */
export interface SetOperation {
  field: string;
  operator: SetOperator;
  value: string;
}

/**
 * Parse a --set option string.
 *
 * @param input - Input string in format "field=value", "field+=value", or "field-=value"
 * @returns Parsed SetOperation
 * @throws Error if syntax is invalid
 */
export function parseSetOption(input: string): SetOperation {
  // Match: field(+=|-=|=)value
  // Field can contain dots (e.g., custom.tags, issued.raw)
  const match = input.match(/^([a-zA-Z][a-zA-Z0-9_.]*)([\+\-]?=)(.*)$/);

  if (!match) {
    throw new Error(
      `Invalid --set syntax: "${input}". Use field=value, field+=value, or field-=value`
    );
  }

  // Safe to use non-null assertion: regex guarantees match[1], [2], [3] exist
  return {
    field: match[1] as string,
    operator: match[2] as SetOperator,
    value: match[3] as string,
  };
}

/**
 * Protected fields that cannot be set via --set option.
 */
const PROTECTED_FIELDS = new Set([...MANAGED_CUSTOM_FIELDS].map((f) => `custom.${f}`));

/**
 * Simple string fields that can be set directly.
 */
const STRING_FIELDS = new Set([
  "title",
  "abstract",
  "type",
  "DOI",
  "PMID",
  "PMCID",
  "ISBN",
  "ISSN",
  "URL",
  "publisher",
  "publisher-place",
  "page",
  "volume",
  "issue",
  "container-title",
  "note",
  "id",
]);

/**
 * Array fields that support +=/-= operators. `keyword` is handled on its own: see `applyKeyword`.
 */
const ARRAY_FIELDS = new Set(["custom.tags", "custom.additional_urls"]);

/**
 * Name fields (author, editor).
 */
const NAME_FIELDS = new Set(["author", "editor"]);

/**
 * Date raw fields (issued.raw, accessed.raw).
 */
const DATE_RAW_FIELDS = new Set(["issued.raw", "accessed.raw"]);

/**
 * Parse author value into CSL name objects.
 *
 * @param value - Author string in format "Family, Given" or "Family, Given; Family2, Given2"
 * @returns Array of CSL name objects
 */
function parseAuthorValue(value: string): Array<{ family: string; given?: string }> {
  return value.split(";").map((author) => {
    const trimmed = author.trim();
    const parts = trimmed.split(",").map((p) => p.trim());
    if (parts.length >= 2 && parts[0] && parts[1]) {
      return { family: parts[0], given: parts[1] };
    }
    return { family: trimmed };
  });
}

/**
 * Apply array operator to get the value object.
 */
function applyArrayOperator(
  operator: SetOperator,
  value: string
): unknown[] | { $add: string } | { $remove: string } {
  if (operator === "+=") return { $add: value };
  if (operator === "-=") return { $remove: value };
  return value.split(",").map((v) => v.trim());
}

/**
 * `keyword` takes the CSL-JSON string form, as in a JSON update: keywords separated by ";", where
 * a comma is part of a keyword. `+=` and `-=` take one or more keywords the same way (#153).
 */
function applyKeyword(operator: SetOperator, value: string): unknown {
  if (operator === "=") return value;
  const keywords = splitKeywords(value) ?? [];
  return operator === "+=" ? { $add: keywords } : { $remove: keywords };
}

/**
 * Handle custom.* array fields.
 */
function handleCustomArrayField(
  result: Record<string, unknown>,
  field: string,
  operator: SetOperator,
  value: string
): void {
  const child = field.split(".")[1];
  if (!child) return;
  if (!result.custom) result.custom = {};
  (result.custom as Record<string, unknown>)[child] = applyArrayOperator(operator, value);
}

/**
 * Apply a single set operation to the result object.
 */
function applySingleOperation(result: Record<string, unknown>, op: SetOperation): void {
  const { field, operator, value } = op;

  if (PROTECTED_FIELDS.has(field)) {
    throw new Error(`Cannot set protected field: ${field}`);
  }

  if (STRING_FIELDS.has(field)) {
    result[field] = value === "" ? undefined : value;
    return;
  }

  if (field === "keyword") {
    result[field] = applyKeyword(operator, value);
    return;
  }

  if (ARRAY_FIELDS.has(field)) {
    if (field.startsWith("custom.")) {
      handleCustomArrayField(result, field, operator, value);
    } else {
      result[field] = applyArrayOperator(operator, value);
    }
    return;
  }

  if (NAME_FIELDS.has(field)) {
    result[field] = parseAuthorValue(value);
    return;
  }

  if (DATE_RAW_FIELDS.has(field)) {
    const dateField = field.split(".")[0];
    if (dateField) result[dateField] = { raw: value };
    return;
  }

  throw new Error(`Unsupported field: ${field}`);
}

/**
 * Apply set operations to create a partial CslItem updates object.
 *
 * @param operations - Array of set operations
 * @returns Partial CslItem object with updates
 * @throws Error if a protected or unsupported field is specified
 */
export function applySetOperations(operations: SetOperation[]): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const op of operations) {
    applySingleOperation(result, op);
  }
  return result;
}

/**
 * Options for the update command.
 */
export interface UpdateCommandOptions {
  identifier: string;
  updates: Partial<CslItem>;
  idType?: IdentifierType;
}

/**
 * Result from update command execution.
 */
export type UpdateCommandResult = UpdateOperationResult;

/**
 * Execute update command.
 *
 * @param options - Update command options
 * @param context - Execution context
 * @returns Update result
 */
export async function executeUpdate(
  options: UpdateCommandOptions,
  context: ExecutionContext
): Promise<UpdateCommandResult> {
  const { identifier, idType = "id", updates } = options;

  // `+=` and `-=` are resolved against the reference as it is when it is written
  return updateReference(context.library, {
    identifier,
    idType,
    updates,
    onIdCollision: "suffix",
  });
}

/**
 * Format non-updated result for CLI output.
 */
function formatNotUpdated(result: UpdateCommandResult, identifier: string): string {
  if (result.errorType === "id_collision") {
    return `Update failed: ID collision for ${identifier}`;
  }
  if (result.item) {
    const noChangeMsg = `No changes: [${result.item.id}] ${result.item.title || "(no title)"}`;
    if (result.idChanged && result.newId) {
      return `${noChangeMsg}\nID collision resolved: requested ID already exists → kept ${result.newId}`;
    }
    return noChangeMsg;
  }
  return `Reference not found: ${identifier}`;
}

/**
 * Format update result for CLI output.
 *
 * @param result - Update result
 * @param identifier - The identifier that was used
 * @param requestedId - The id the updates asked for, if any. A collision is reported only when the
 *   reference got another one; a free id is shown among the changed fields
 * @returns Formatted output string
 */
export function formatUpdateOutput(
  result: UpdateCommandResult,
  identifier: string,
  requestedId?: string
): string {
  if (!result.updated) {
    return formatNotUpdated(result, identifier);
  }

  const item = result.item;
  const parts: string[] = [];

  if (item) {
    parts.push(`Updated: [${item.id}] ${item.title || "(no title)"}`);
  } else {
    parts.push(`Updated reference: ${identifier}`);
  }

  if (result.idChanged && result.newId && result.newId !== requestedId) {
    parts.push(`ID collision resolved: ${requestedId ?? identifier} → ${result.newId}`);
  }

  if (result.oldItem && item) {
    parts.push(...formatChangeDetails(result.oldItem, item));
  }

  return parts.join("\n");
}

/**
 * Options for handleUpdateAction.
 */
export interface UpdateActionOptions {
  uuid?: boolean;
  set?: string[];
  output?: "json" | "text";
  full?: boolean;
}

/**
 * Execute interactive update: select a single reference.
 */
async function executeInteractiveUpdate(
  context: ExecutionContext,
  config: Config
): Promise<string> {
  const { withAlternateScreen } = await import("../../features/interactive/alternate-screen.js");
  const { selectReferencesOrExit } = await import("../../features/interactive/reference-select.js");

  const allReferences = await context.library.getAll();

  // Run TUI session in alternate screen to preserve terminal scrollback
  const identifiers = await withAlternateScreen(() =>
    selectReferencesOrExit(allReferences, { multiSelect: false }, config.cli.tui)
  );

  // Type assertion is safe: selectReferencesOrExit guarantees non-empty array
  return identifiers[0] as string;
}

/**
 * Resolve identifier from argument, stdin, or interactive selection.
 */
async function resolveUpdateIdentifier(
  identifierArg: string | undefined,
  hasSetOptions: boolean,
  context: ExecutionContext,
  config: Config
): Promise<string> {
  if (identifierArg) {
    return identifierArg;
  }

  if (isTTY()) {
    if (!hasSetOptions) {
      // TTY mode without --set: suggest using edit command for interactive editing
      process.stderr.write(
        "Error: The update command requires --set options or a file argument.\n" +
          "For interactive editing, use: ref edit [id]\n"
      );
      setExitCode(ExitCode.ERROR);
      return "";
    }
    // TTY mode with --set: use interactive selection
    return executeInteractiveUpdate(context, config);
  }

  if (hasSetOptions) {
    // Non-TTY mode with --set: read identifier from stdin (pipeline support)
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

  // Non-TTY mode without --set: stdin is used for JSON, so identifier is required
  process.stderr.write(
    "Error: No identifier provided. When using stdin for JSON input, identifier must be provided as argument.\n"
  );
  setExitCode(ExitCode.ERROR);
  return "";
}

/**
 * Parse update input from --set options or file.
 */
function parseUpdateInput(
  setOptions: string[] | undefined,
  file: string | undefined
): Promise<Partial<CslItem>> | Partial<CslItem> {
  if (setOptions && setOptions.length > 0 && file) {
    throw new Error("Cannot use --set with a file argument. Use one or the other.");
  }

  if (setOptions && setOptions.length > 0) {
    const operations = setOptions.map((s) => parseSetOption(s));
    return applySetOperations(operations) as Partial<CslItem>;
  }

  return readJsonInput(file).then((inputStr) => {
    const updates = parseJsonInput(inputStr);
    const updatesSchema = z.record(z.string(), z.unknown());
    return updatesSchema.parse(updates) as Partial<CslItem>;
  });
}

/**
 * Report an update error once, in the requested format, and set the matching exit code.
 */
function handleUpdateError(
  error: unknown,
  identifier: string,
  outputFormat: "json" | "text"
): void {
  const message = error instanceof Error ? error.message : String(error);

  if (outputFormat === "json") {
    process.stdout.write(`${JSON.stringify({ success: false, id: identifier, error: message })}\n`);
  } else {
    process.stderr.write(`Error: ${message}\n`);
  }

  if (error instanceof InputParseError) {
    setExitCode(3);
  } else if (error instanceof CslValidationError || error instanceof UserInputError) {
    setExitCode(ExitCode.ERROR);
  } else {
    setExitCode(ExitCode.INTERNAL_ERROR);
  }
}

/**
 * Handle 'update' command action.
 */
export async function handleUpdateAction(
  identifierArg: string | undefined,
  file: string | undefined,
  options: UpdateActionOptions,
  globalOpts: Record<string, unknown>
): Promise<void> {
  const { formatUpdateJsonOutput } = await import("../../features/operations/json-output.js");
  const outputFormat = options.output ?? "text";
  const hasSetOptions = Boolean(options.set && options.set.length > 0);

  try {
    const config = await loadConfigWithOverrides({ ...globalOpts, ...options });
    const context = await createExecutionContext(config, Library.load);

    const identifier = await resolveUpdateIdentifier(identifierArg, hasSetOptions, context, config);
    const validatedUpdates = await parseUpdateInput(options.set, file);

    const updateOptions: UpdateCommandOptions = {
      identifier,
      updates: validatedUpdates,
      ...(options.uuid && { idType: "uuid" }),
    };

    const result = await executeUpdate(updateOptions, context);

    if (outputFormat === "json") {
      const jsonOptions = {
        ...(options.full && { full: true }),
        ...(result.oldItem && { before: result.oldItem }),
      };
      const jsonOutput = formatUpdateJsonOutput(result, identifier, jsonOptions);
      process.stdout.write(`${JSON.stringify(jsonOutput)}\n`);
    } else {
      const output = formatUpdateOutput(result, identifier, validatedUpdates.id);
      process.stderr.write(`${output}\n`);
    }

    setExitCode(result.updated ? ExitCode.SUCCESS : ExitCode.ERROR);
  } catch (error) {
    handleUpdateError(error, identifierArg ?? "", outputFormat);
  }
}

/**
 * Collect multiple --set options into an array.
 */
export function collectSetOption(value: string, previous: string[]): string[] {
  return previous.concat([value]);
}
