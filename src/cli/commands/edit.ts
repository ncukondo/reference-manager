/**
 * Edit command implementation
 *
 * Opens references in external editor for interactive editing.
 */

import type { Config } from "../../config/schema.js";
import type { CslItem } from "../../core/csl-json/types.js";
import type { IdentifierType, LibraryDraft, UpdateResult } from "../../core/library-interface.js";
import { Library } from "../../core/library.js";
import { type EditFormat, executeEdit, resolveEditor } from "../../features/edit/index.js";
import { matchOriginal } from "../../features/edit/match-originals.js";
import { getUserChanges } from "../../features/edit/user-changes.js";
import { formatChangeDetails } from "../../features/operations/change-details.js";
import { type ExecutionContext, createExecutionContext } from "../execution-context.js";
import {
  ExitCode,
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
export type EditItemState = "updated" | "unchanged" | "not_found" | "id_collision" | "ambiguous";

const FAILURE_REASONS: Partial<Record<EditItemState, string>> = {
  not_found: "Not found",
  id_collision: "ID collision",
  ambiguous:
    "Not saved: several references have its uuid, and its id does not tell which one it is",
};

const hasFailed = ({ state }: EditItemResult) => state in FAILURE_REASONS;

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
}

/**
 * Get UUID from custom field of an item.
 */
function getUuidFromItem(item: CslItem): string | undefined {
  return (item.custom as Record<string, unknown>)?.uuid as string | undefined;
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
    const item = await context.library.find(identifier, { idType });
    if (!item) {
      return { items: [], error: `Reference not found: ${identifier}` };
    }
    items.push(item);
  }

  return { items };
}

/**
 * Convert UpdateResult to EditItemResult
 */
function toEditItemResult(
  editedId: string,
  result: UpdateResult,
  oldItem: CslItem
): EditItemResult {
  // No changes case: item present but not updated
  if (!result.updated && result.item) {
    const editResult: EditItemResult = {
      id: editedId,
      state: "unchanged",
      item: result.item,
      oldItem,
    };
    if (result.idChanged && result.newId) {
      editResult.idChanged = true;
      editResult.newId = result.newId;
    }
    return editResult;
  }
  // Error case: not updated and no item
  if (!result.updated) {
    return {
      id: editedId,
      state: result.errorType === "id_collision" ? "id_collision" : "not_found",
      oldItem,
    };
  }
  // Success case: updated with item
  if (result.item) {
    const editResult: EditItemResult = {
      id: editedId,
      state: "updated",
      item: result.item,
      oldItem,
    };
    if (result.idChanged && result.newId) {
      editResult.idChanged = true;
      editResult.newId = result.newId;
    }
    return editResult;
  }
  // Fallback: updated but no item (shouldn't happen, but be defensive)
  return { id: editedId, state: "updated", oldItem };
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

/**
 * Whether the current library does not tell which reference is the original one. That takes several
 * references with its uuid, now or when it was opened; usually the uuid alone identifies it.
 *
 * @param sharedUuids - Those that several references had when the editor was opened
 */
function findProblem(
  original: CslItem,
  current: CslItem[],
  sharedUuids: ReadonlySet<string>
): "ambiguous" | "not_found" | undefined {
  const uuid = getUuidFromItem(original);
  if (!uuid) return undefined;
  const sameUuid = current.filter((item) => getUuidFromItem(item) === uuid);
  const sameId = sameUuid.filter((item) => item.id === original.id);
  if (sameUuid.length > 1) return sameId.length === 1 ? undefined : "ambiguous";
  // The only one left is another one
  return sharedUuids.has(uuid) && sameId.length === 0 ? "not_found" : undefined;
}

/** Apply only the changes of the user, as another command can have changed the reference meanwhile. */
function applyEdits(
  edits: Edit[],
  sharedUuids: ReadonlySet<string>,
  draft?: LibraryDraft
): EditItemResult[] {
  const current = draft?.getAll() ?? [];
  return edits.map(({ editedId, original, changes }) => {
    if (!original) return { id: editedId, state: "not_found" };
    if (original === "unclear") return { id: editedId, state: "ambiguous" };
    if (!changes || !draft) {
      return { id: editedId, state: "unchanged", item: original, oldItem: original };
    }
    const problem = findProblem(original, current, sharedUuids);
    if (problem) return { id: editedId, state: problem, oldItem: original };
    const result = draft.update(original, changes, { onIdCollision: "suffix" });
    return toEditItemResult(editedId, result, result.oldItem ?? original);
  });
}

/** Uuids that several references have, as can happen in a hand-edited or merged library. */
function findSharedUuids(items: CslItem[]): Set<string> {
  const seen = new Set<string>();
  const shared = new Set<string>();
  for (const item of items) {
    const uuid = getUuidFromItem(item);
    if (!uuid) continue;
    if (seen.has(uuid)) shared.add(uuid);
    seen.add(uuid);
  }
  return shared;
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
  const sharedUuids = findSharedUuids(await context.library.getAll());

  // 2. Resolve editor
  const editor = customEditor || resolveEditor();

  // 3. Execute edit
  const editResult = await ignoringKeyboardInterruptions(() =>
    executeEdit(items, { format, editor })
  );

  if (!editResult.success) {
    return {
      success: false,
      updatedCount: 0,
      updatedIds: [],
      results: [],
      error: editResult.error ?? "Edit failed",
    };
  }

  // 4. Update the references in one write, if there is anything to write
  const { editedItems } = editResult;
  const edits = editedItems.map((item) => toEdit(item, editedItems, items, format));
  const results = edits.some(({ changes }) => changes)
    ? await context.library.write((draft) => applyEdits(edits, sharedUuids, draft))
    : applyEdits(edits, sharedUuids);
  const updatedIds = results
    .filter(({ state }) => state === "updated")
    .map(({ newId, id }) => newId ?? id);

  return {
    success: true,
    updatedCount: updatedIds.length,
    updatedIds,
    results,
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
    lines.push(`  - ${r.id} (${FAILURE_REASONS[r.state]})`);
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
      const displayId =
        r.idChanged && r.newId ? `${r.newId} (ID collision resolved: ${r.id} → ${r.newId})` : r.id;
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

/** An edit that was saved only in part has failed, too. */
export function getEditExitCode(result: EditCommandResult): number {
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
  const identifiers = await withAlternateScreen(() =>
    selectReferencesOrExit(allReferences, { multiSelect: true }, config.cli.tui)
  );

  const format = options.format ?? config.cli.edit.defaultFormat;

  return executeEditCommand(
    {
      identifiers,
      format,
      ...(options.uuid && { useUuid: true }),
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
    setExitCode(ExitCode.INTERNAL_ERROR);
  }
}
