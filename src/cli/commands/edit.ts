/**
 * Edit command implementation
 *
 * Opens references in external editor for interactive editing.
 */

import type { Config } from "../../config/schema.js";
import { AmbiguousReferenceError } from "../../core/ambiguous-reference-error.js";
import type { CslItem } from "../../core/csl-json/types.js";
import type { IdentifierType, LibraryDraft } from "../../core/library-interface.js";
import { Library } from "../../core/library.js";
import {
  type EditFormat,
  KEEP_EDIT_TEXT_DAYS,
  deleteTempFile,
  executeEdit,
  resolveEditor,
} from "../../features/edit/index.js";
import { matchOriginal } from "../../features/edit/match-originals.js";
import { getUserChanges } from "../../features/edit/user-changes.js";
import { describeAmbiguity } from "../../features/operations/ambiguity.js";
import { formatChangeDetails } from "../../features/operations/change-details.js";
import {
  type UserChangesResult,
  applyUserChanges,
} from "../../features/operations/user-changes.js";
import { type ExecutionContext, createExecutionContext } from "../execution-context.js";
import {
  ExitCode,
  exitCodeOf,
  isTTY,
  loadConfigWithOverrides,
  readIdentifiersFromStdin,
  setExitCode,
} from "../helpers.js";
import { ignoringKeyboardInterruptions } from "../interruption.js";

/**
 * Options for the edit command.
 */
export interface EditCommandOptions {
  /** One or more identifiers (citation keys or UUIDs) */
  identifiers: string[];
  /** Edit format: yaml (default) or json */
  format: EditFormat;
  /** Whether identifiers are UUIDs */
  useUuid?: boolean;
  /** Custom editor command (overrides $VISUAL/$EDITOR) */
  editor?: string;
}

/**
 * State of an individual item after edit operation.
 */
export type EditItemState =
  | "updated"
  | "unchanged"
  | "not_found"
  | "id_collision"
  | "ambiguous"
  | "conflict";

const FAILURE_REASONS: Partial<Record<EditItemState, string>> = {
  not_found: "Not found",
  id_collision: "ID collision",
  ambiguous:
    "Not saved: several references have its uuid, or its id if the library file has no uuid for it",
  conflict: "Not saved: another command has changed it meanwhile",
};

const hasFailed = ({ state }: EditItemResult) => state in FAILURE_REASONS;

function describeFailure({ state, conflicts, reason }: EditItemResult): string | undefined {
  if (reason) return `Not saved: ${reason}`;
  if (state !== "conflict" || !conflicts?.length) return FAILURE_REASONS[state];
  const verb = conflicts.length === 1 ? "was" : "were";
  return `Not saved: ${conflicts.join(", ")} ${verb} changed by another command meanwhile`;
}

/**
 * Result for a single item in the edit operation.
 */
export interface EditItemResult {
  /** The identifier (id or uuid) used to locate this item */
  id: string;
  /** The state of this item after the edit operation */
  state: EditItemState;
  /** The updated item (when state is 'updated' or 'unchanged') */
  item?: CslItem;
  /** The original item before changes (when state is 'updated' or 'unchanged') */
  oldItem?: CslItem;
  /** True if the ID was changed due to collision resolution */
  idChanged?: boolean;
  /** The new ID after collision resolution (only when idChanged=true) */
  newId?: string;
  /** Fields that another command has changed since the editor was opened (state 'conflict') */
  conflicts?: string[];
  /** Why it was not saved, in place of the general reason of its state */
  reason?: string;
}

/**
 * Result from edit command execution.
 */
export interface EditCommandResult {
  success: boolean;
  updatedCount: number;
  updatedIds: string[];
  /** Detailed results for each edited item */
  results: EditItemResult[];
  error?: string;
  aborted?: boolean;
  /** The file with the edited text, kept because not everything in it was saved */
  keptText?: string;
}

/**
 * Resolve all identifiers to CslItems.
 */
async function resolveIdentifiers(
  identifiers: string[],
  idType: IdentifierType,
  context: ExecutionContext
): Promise<{ items: CslItem[]; error?: string }> {
  const items: CslItem[] = [];

  for (const identifier of identifiers) {
    let item: CslItem | undefined;
    try {
      item = await context.library.find(identifier, { idType });
    } catch (error) {
      if (!(error instanceof AmbiguousReferenceError)) throw error;
      return { items: [], error: error.message };
    }
    if (!item) {
      return { items: [], error: `Reference not found: ${identifier}` };
    }
    items.push(item);
  }

  return { items };
}

/**
 * Convert the result of applyUserChanges() to EditItemResult. A reference is named by the id that it
 * has now: another command may have changed it.
 */
function toEditItemResult(
  editedId: string,
  result: UserChangesResult,
  oldItem: CslItem
): EditItemResult {
  if (result.errorType === "conflict") {
    return { id: result.item.id, state: "conflict", conflicts: result.conflicts, oldItem };
  }
  if (result.errorType === "ambiguous" && "ambiguity" in result) {
    const reason = describeAmbiguity(editedId, result.ambiguity);
    return { id: editedId, state: "ambiguous", reason, oldItem };
  }
  if (result.errorType || !result.item) {
    return { id: editedId, state: result.errorType ?? "not_found", oldItem };
  }
  // A requested id that was taken is named as requested, with the one it got
  const idChanged = result.idChanged && result.newId;
  const editResult: EditItemResult = {
    id: idChanged ? editedId : result.item.id,
    state: result.updated ? "updated" : "unchanged",
    item: result.item,
    oldItem,
  };
  if (idChanged) {
    editResult.idChanged = true;
    editResult.newId = result.newId as string;
  }
  return editResult;
}

/** An item of the edited text, with what the user changed in it. */
interface Edit {
  editedId: string;
  /** Undefined if the item does not belong to any of the opened references */
  original: CslItem | "unclear" | undefined;
  /** Undefined if the user changed nothing */
  changes: Partial<CslItem> | undefined;
}

function toEdit(
  editedItem: Record<string, unknown>,
  allEditedItems: Record<string, unknown>[],
  opened: CslItem[],
  format: EditFormat
): Edit {
  const original = matchOriginal(editedItem, allEditedItems, opened);
  const changes =
    typeof original === "object" ? getUserChanges(original, editedItem, format) : undefined;
  return { editedId: editedItem.id as string, original, changes };
}

/** Apply only the changes of the user, as another command can have changed the reference meanwhile. */
function applyEdits(edits: Edit[], draft?: LibraryDraft): EditItemResult[] {
  return edits.map(({ editedId, original, changes }) => {
    if (!original) return { id: editedId, state: "not_found" };
    if (original === "unclear") return { id: editedId, state: "ambiguous" };
    if (!changes || !draft) {
      return { id: editedId, state: "unchanged", item: original, oldItem: original };
    }
    const result = applyUserChanges(draft, original, changes, { onIdCollision: "suffix" });
    const oldItem = "oldItem" in result ? result.oldItem : undefined;
    return toEditItemResult(editedId, result, oldItem ?? original);
  });
}

/**
 * Execute the edit command.
 *
 * @param options - Edit command options
 * @param context - Execution context
 * @returns Edit result
 */
export async function executeEditCommand(
  options: EditCommandOptions,
  context: ExecutionContext
): Promise<EditCommandResult> {
  const { identifiers, format, useUuid = false, editor: customEditor } = options;
  const idType: IdentifierType = useUuid ? "uuid" : "id";

  // 1. Resolve all identifiers to items
  const resolved = await resolveIdentifiers(identifiers, idType, context);
  if (resolved.error) {
    return {
      success: false,
      updatedCount: 0,
      updatedIds: [],
      results: [],
      error: resolved.error,
    };
  }

  const { items } = resolved;

  // 2. Resolve editor
  const editor = customEditor || resolveEditor();

  // 3. Execute edit
  const editResult = await ignoringKeyboardInterruptions(() =>
    executeEdit(items, { format, editor })
  );

  const { textFile } = editResult;
  const failure = (error: string): EditCommandResult => ({
    success: false,
    updatedCount: 0,
    updatedIds: [],
    results: [],
    error,
    ...(textFile && { keptText: textFile }),
  });
  if (editResult.aborted) return { ...failure("Edit aborted"), aborted: true };
  if (!editResult.success) return failure(editResult.error ?? "Edit failed");

  // 4. Update the references in one write, if there is anything to write
  const { editedItems } = editResult;
  const edits = editedItems.map((item) => toEdit(item, editedItems, items, format));
  let results: EditItemResult[];
  try {
    results = edits.some(({ changes }) => changes)
      ? await context.library.write((draft) => applyEdits(edits, draft))
      : applyEdits(edits);
  } catch (error) {
    return failure(error instanceof Error ? error.message : String(error));
  }
  const updatedIds = results
    .filter(({ state }) => state === "updated")
    .map(({ newId, id }) => newId ?? id);

  // What was not saved is still in the text
  const isSaved = !results.some(hasFailed);
  if (textFile && isSaved) deleteTempFile(textFile);

  return {
    success: true,
    updatedCount: updatedIds.length,
    updatedIds,
    results,
    ...(textFile && !isSaved && { keptText: textFile }),
  };
}

/**
 * Format a list of items with a header
 */
function formatItemList(lines: string[], header: string, items: string[]): void {
  if (items.length === 0) return;
  if (header) lines.push(header);
  for (const item of items) {
    lines.push(`  - ${item}`);
  }
}

/**
 * Format failed items with their reasons
 */
function formatFailedItems(lines: string[], failed: EditItemResult[]): void {
  if (failed.length === 0) return;
  lines.push(`Failed: ${failed.length}`);
  for (const r of failed) {
    lines.push(`  - ${r.id} (${describeFailure(r)})`);
  }
}

/**
 * Format the summary header line
 */
function formatSummaryHeader(updatedCount: number, totalCount: number): string {
  if (totalCount === 0 || updatedCount === totalCount) {
    const refWord = updatedCount === 1 ? "reference" : "references";
    return `Updated ${updatedCount} ${refWord}:`;
  }
  return `Updated ${updatedCount} of ${totalCount} references:`;
}

/**
 * Format updated items with change details and ID change notation
 */
function formatUpdatedItems(
  lines: string[],
  updatedResults: EditItemResult[],
  updatedIds: string[]
): void {
  if (updatedResults.length > 0) {
    for (const r of updatedResults) {
      // `id` is the one asked for: a free one is shown among the changed fields
      const collided = r.idChanged && r.newId && r.newId !== r.id;
      const displayId = collided
        ? `${r.newId} (ID collision resolved: ${r.id} → ${r.newId})`
        : r.id;
      lines.push(`  - ${displayId}`);
      if (r.oldItem && r.item) {
        lines.push(...formatChangeDetails(r.oldItem, r.item).map((l) => `  ${l}`));
      }
    }
  } else {
    formatItemList(lines, "", updatedIds);
  }
}

/**
 * Format edit result for CLI output.
 */
export function formatEditOutput(result: EditCommandResult): string {
  const kept = result.keptText
    ? `\nThe edited text is kept in ${result.keptText}\nref edit deletes it after ${KEEP_EDIT_TEXT_DAYS} days.`
    : "";
  return formatEditSummary(result) + kept;
}

function formatEditSummary(result: EditCommandResult): string {
  if (result.aborted) return "Edit aborted.";
  if (!result.success) return `Error: ${result.error || "Unknown error"}`;

  const totalCount = result.results.length;
  const { updatedCount, updatedIds } = result;

  if (totalCount === 0 && updatedCount === 0) return "No references were updated.";

  const lines: string[] = [formatSummaryHeader(updatedCount, totalCount)];

  const updatedResults = result.results.filter((r) => r.state === "updated");
  formatUpdatedItems(lines, updatedResults, updatedIds);

  if (totalCount > 0) {
    const unchanged = result.results.filter((r) => r.state === "unchanged");
    const failed = result.results.filter(hasFailed);
    formatItemList(
      lines,
      `No changes: ${unchanged.length}`,
      unchanged.map((r) => {
        if (r.idChanged && r.newId) {
          return `${r.id} (ID collision resolved: requested ID already exists → kept ${r.newId})`;
        }
        return r.id;
      })
    );
    formatFailedItems(lines, failed);
  }

  return lines.join("\n");
}

/** An edit that was saved only in part has failed, too. One that the user aborted is cancelled. */
export function getEditExitCode(result: EditCommandResult): number {
  if (result.aborted) return ExitCode.CANCELLED;
  return result.success && !result.results.some(hasFailed) ? ExitCode.SUCCESS : ExitCode.ERROR;
}

/**
 * Options for handleEditAction.
 */
export interface EditActionOptions {
  uuid?: boolean;
  format?: EditFormat;
  editor?: string;
}

/**
 * Execute interactive edit: select references then open editor.
 */
async function executeInteractiveEdit(
  options: EditActionOptions,
  context: ExecutionContext,
  config: Config
): Promise<EditCommandResult> {
  const { withAlternateScreen } = await import("../../features/interactive/alternate-screen.js");
  const { selectReferencesOrExit } = await import("../../features/interactive/reference-select.js");

  const allReferences = await context.library.getAll();

  // Run TUI session in alternate screen to preserve terminal scrollback
  const { identifiers, byUuid } = await withAlternateScreen(() =>
    selectReferencesOrExit(allReferences, { multiSelect: true }, config.cli.tui)
  );

  const format = options.format ?? config.cli.edit.defaultFormat;

  return executeEditCommand(
    {
      identifiers,
      format,
      useUuid: byUuid,
      ...(options.editor && { editor: options.editor }),
    },
    context
  );
}

/**
 * Handle 'edit' command action.
 */
export async function handleEditAction(
  identifiers: string[],
  options: EditActionOptions,
  globalOpts: Record<string, unknown>
): Promise<void> {
  try {
    const config = await loadConfigWithOverrides({ ...globalOpts, ...options });
    const context = await createExecutionContext(config, Library.load);

    // Resolve identifiers: from args, stdin, or interactive selection
    let resolvedIdentifiers: string[];
    if (identifiers.length > 0) {
      resolvedIdentifiers = identifiers;
    } else if (isTTY()) {
      // TTY mode: interactive selection
      const result = await executeInteractiveEdit(options, context, config);
      const output = formatEditOutput(result);
      process.stderr.write(`${output}\n`);
      setExitCode(getEditExitCode(result));
      return; // unreachable, but satisfies TypeScript
    } else {
      // Non-TTY mode: read from stdin (pipeline support)
      const stdinIds = await readIdentifiersFromStdin();
      if (stdinIds.length === 0) {
        process.stderr.write(
          "Error: No identifiers provided. Provide IDs, pipe them via stdin, or run interactively in a TTY.\n"
        );
        setExitCode(ExitCode.ERROR);
        return;
      }
      resolvedIdentifiers = stdinIds;
    }

    // Edit requires TTY for the editor
    if (!isTTY()) {
      process.stderr.write("Error: Edit command requires a TTY to open the editor.\n");
      setExitCode(ExitCode.ERROR);
      return;
    }

    const format = options.format ?? config.cli.edit.defaultFormat;
    const result = await executeEditCommand(
      {
        identifiers: resolvedIdentifiers,
        format,
        ...(options.uuid && { useUuid: true }),
        ...(options.editor && { editor: options.editor }),
      },
      context
    );

    const output = formatEditOutput(result);
    process.stderr.write(`${output}\n`);

    setExitCode(getEditExitCode(result));
  } catch (error) {
    process.stderr.write(`Error: ${error instanceof Error ? error.message : String(error)}\n`);
    setExitCode(exitCodeOf(error));
  }
}
