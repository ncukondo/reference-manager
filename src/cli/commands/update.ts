import { z } from "zod";
import type { Config } from "../../config/schema.js";
import { splitKeywords } from "../../core/csl-json/keyword.js";
import type { CslItem } from "../../core/csl-json/types.js";
import { CslValidationError } from "../../core/csl-json/validator.js";
import { type IdentifierType, MANAGED_CUSTOM_FIELDS } from "../../core/library-interface.js";
import { Library } from "../../core/library.js";
import type { Selection } from "../../features/interactive/selection-target.js";
import {
  type ArrayOperation,
  applyArrayOperation,
} from "../../features/operations/array-operations.js";
import { formatChangeDetails } from "../../features/operations/change-details.js";
import { type UpdateOperationResult, updateReference } from "../../features/operations/update.js";
import { InputParseError, UserInputError } from "../../utils/errors.js";
import { type ExecutionContext, createExecutionContext } from "../execution-context.js";
import {
  ExitCode,
  exitCodeOf,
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
 * @throws UserInputError if syntax is invalid
 */
export function parseSetOption(input: string): SetOperation {
  // Match: field(+=|-=|=)value
  // Field can contain dots (e.g., custom.tags, issued.raw)
  const match = input.match(/^([a-zA-Z][a-zA-Z0-9_.]*)([\+\-]?=)(.*)$/);

  if (!match) {
    throw new UserInputError(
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
 * @returns Array of CSL name objects; undefined if no name is given
 */
function parseAuthorValue(value: string): Array<{ family: string; given?: string }> | undefined {
  const names = value
    .split(";")
    .map((author) => author.trim())
    .filter((author) => author !== "")
    .map((trimmed) => {
      const parts = trimmed.split(",").map((p) => p.trim());
      if (parts.length >= 2 && parts[0] && parts[1]) {
        return { family: parts[0], given: parts[1] };
      }
      return { family: trimmed };
    });
  return names.length > 0 ? names : undefined;
}

/** How the value of a list field is written: `keyword` like CSL-JSON, the others with commas. */
interface ListSyntax {
  /** The elements of a value; empty ones are dropped */
  split(value: string): string[];
  /** One `+=`/`-=` value as an operation, in the form `resolveArrayOperations()` takes */
  operation(operator: "+=" | "-=", value: string): ArrayOperation;
}

/**
 * `keyword` takes the CSL-JSON string form, as in a JSON update: keywords separated by ";", where
 * a comma is part of a keyword. `+=` and `-=` take one or more keywords the same way (#153).
 */
const KEYWORD_SYNTAX: ListSyntax = {
  split: (value) => splitKeywords(value) ?? [],
  operation: (operator, value) => {
    const keywords = splitKeywords(value) ?? [];
    return operator === "+=" ? { $add: keywords } : { $remove: keywords };
  },
};

/** Elements separated by commas, trimmed; empty ones are dropped. */
const splitOnCommas = (value: string) =>
  value
    .split(",")
    .map((v) => v.trim())
    .filter((v) => v !== "");

/** `custom.tags`: separated by commas, whatever the operator (#153). */
const TAG_SYNTAX: ListSyntax = {
  split: splitOnCommas,
  operation: (operator, value) => {
    const tags = splitOnCommas(value);
    return operator === "+=" ? { $add: tags } : { $remove: tags };
  },
};

/**
 * `custom.additional_urls`: `=` separates with commas; `+=`/`-=` take one URL, as a URL may hold a
 * comma.
 */
const URL_SYNTAX: ListSyntax = {
  split: splitOnCommas,
  operation: (operator, value) =>
    operator === "+=" ? { $add: value.trim() } : { $remove: value.trim() },
};

const LIST_SYNTAXES: Record<string, ListSyntax> = {
  keyword: KEYWORD_SYNTAX,
  "custom.tags": TAG_SYNTAX,
  "custom.additional_urls": URL_SYNTAX,
};

function listSyntax(field: string): ListSyntax | undefined {
  return LIST_SYNTAXES[field];
}

/**
 * The operations on one list, in the order given (#176). After an `=`, the list is known, so later
 * operations are applied at once; before it, they are kept to be applied to the current list.
 */
interface ListState {
  /** Set by `=`: the list itself (undefined: removed); otherwise the operations to apply */
  set?: { list: string[] | undefined };
  steps: ArrayOperation[];
}

function addListOperation(state: ListState, op: SetOperation, syntax: ListSyntax): void {
  const { field, operator, value } = op;
  if (operator === "=") {
    const list = syntax.split(value);
    state.set = { list: list.length > 0 ? list : undefined };
    state.steps = [];
    return;
  }
  const operation = syntax.operation(operator, value);
  const elements = Object.values(operation).flat();
  if (!elements.some((element) => typeof element === "string" && element.trim() !== "")) {
    const verb = operator === "+=" ? "add" : "remove";
    throw new UserInputError(`Nothing to ${verb}: --set "${field}${operator}${value}"`);
  }
  if (!state.set) {
    state.steps.push(operation);
    return;
  }
  const list = applyArrayOperation(state.set.list ?? [], operation);
  // No element left: the field is removed, as `keyword` is
  state.set.list = list.length > 0 ? list : undefined;
}

/** The value of a list field in the updates. */
function listValue(state: ListState): unknown {
  if (state.set) return state.set.list;
  return state.steps.length === 1 ? state.steps[0] : { $steps: state.steps };
}

/** The value of a field that is not a list, given by `=`. Empty removes the field (undefined). */
function scalarValue(field: string, value: string): unknown {
  if (STRING_FIELDS.has(field)) return value === "" ? undefined : value;
  if (NAME_FIELDS.has(field)) return parseAuthorValue(value);
  if (DATE_RAW_FIELDS.has(field)) return value.trim() === "" ? undefined : { raw: value };
  throw new UserInputError(`Unsupported field: ${field}`);
}

/** Put a value at the place of a field: `custom.tags` under `custom`, `issued.raw` as `issued`. */
function placeValue(result: Record<string, unknown>, field: string, value: unknown): void {
  if (field.startsWith("custom.")) {
    if (!result.custom) result.custom = {};
    (result.custom as Record<string, unknown>)[field.slice("custom.".length)] = value;
    return;
  }
  const key = DATE_RAW_FIELDS.has(field) ? (field.split(".")[0] as string) : field;
  result[key] = value;
}

/**
 * Apply set operations to create a partial CslItem updates object.
 *
 * Operations on one field are applied in the order given (#176): `=` replaces, and `+=`/`-=` add to
 * or remove from a list. An empty value after `=` removes the field (#157).
 *
 * @param operations - Array of set operations
 * @returns Partial CslItem object with updates
 * @throws UserInputError if a protected or unsupported field is specified, `+=`/`-=` is used on a
 *   field that is not a list, or has nothing to add or remove
 */
export function applySetOperations(operations: SetOperation[]): Record<string, unknown> {
  const lists = new Map<string, ListState>();
  const scalars = new Map<string, unknown>();

  for (const op of operations) {
    const { field, operator, value } = op;
    if (PROTECTED_FIELDS.has(field)) {
      throw new UserInputError(`Cannot set protected field: ${field}`);
    }
    const syntax = listSyntax(field);
    if (syntax) {
      const state = lists.get(field) ?? { steps: [] };
      addListOperation(state, op, syntax);
      lists.set(field, state);
      continue;
    }
    if (operator !== "=") {
      const known =
        STRING_FIELDS.has(field) || NAME_FIELDS.has(field) || DATE_RAW_FIELDS.has(field);
      if (!known) throw new UserInputError(`Unsupported field: ${field}`);
      throw new UserInputError(
        `+= and -= are only for lists (custom.tags, custom.additional_urls, keyword): --set "${field}${operator}${value}"`
      );
    }
    scalars.set(field, scalarValue(field, value));
  }

  const result: Record<string, unknown> = {};
  for (const [field, value] of scalars) placeValue(result, field, value);
  for (const [field, state] of lists) placeValue(result, field, listValue(state));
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
 * Resolve identifier from argument, stdin, or interactive selection; `byUuid` if the selection
 * screen gave a uuid. Empty if there is none.
 */
async function resolveUpdateIdentifier(
  identifierArg: string | undefined,
  hasSetOptions: boolean,
  context: ExecutionContext,
  config: Config
): Promise<{ identifier: string; byUuid?: boolean }> {
  if (identifierArg) {
    return { identifier: identifierArg };
  }

  if (isTTY()) {
    if (!hasSetOptions) {
      // TTY mode without --set: suggest using edit command for interactive editing
      process.stderr.write(
        "Error: The update command requires --set options or a file argument.\n" +
          "For interactive editing, use: ref edit [id]\n"
      );
      setExitCode(ExitCode.ERROR);
      return { identifier: "" };
    }
    // TTY mode with --set: use interactive selection
    const { identifiers, byUuid } = await executeInteractiveUpdate(context, config);
    return { identifier: identifiers[0] ?? "", byUuid };
  }

  if (hasSetOptions) {
    // Non-TTY mode with --set: read identifier from stdin (pipeline support)
    const stdinId = await readIdentifierFromStdin();
    if (!stdinId) {
      process.stderr.write(
        "Error: No identifier provided. Provide an ID, pipe one via stdin, or run interactively in a TTY.\n"
      );
      setExitCode(ExitCode.ERROR);
      return { identifier: "" };
    }
    return { identifier: stdinId };
  }

  // Non-TTY mode without --set: stdin is used for JSON, so identifier is required
  process.stderr.write(
    "Error: No identifier provided. When using stdin for JSON input, identifier must be provided as argument.\n"
  );
  setExitCode(ExitCode.ERROR);
  return { identifier: "" };
}

/**
 * Parse update input from --set options or file.
 */
function parseUpdateInput(
  setOptions: string[] | undefined,
  file: string | undefined
): Promise<Partial<CslItem>> | Partial<CslItem> {
  if (setOptions && setOptions.length > 0 && file) {
    throw new UserInputError("Cannot use --set with a file argument. Use one or the other.");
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
    setExitCode(exitCodeOf(error));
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

    const { identifier, byUuid } = await resolveUpdateIdentifier(
      identifierArg,
      hasSetOptions,
      context,
      config
    );
    const validatedUpdates = await parseUpdateInput(options.set, file);

    const updateOptions: UpdateCommandOptions = {
      identifier,
      updates: validatedUpdates,
      ...((byUuid ?? options.uuid) && { idType: "uuid" }),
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
