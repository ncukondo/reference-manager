import type { CslItem } from "../../core/csl-json/types.js";
import { CslValidationError } from "../../core/csl-json/validator.js";
import type { LibraryAccess } from "../../core/library-interface.js";
import { toPrintable, toPrintableLine } from "../../utils/printable.js";
import type { AttachmentLocations } from "../attachments/cleanup.js";
import type { ContactOptions } from "../import/fetcher.js";
import type { SelectOption } from "../interactive/components/index.js";
import { runSelectPrompt } from "../interactive/select-prompt.js";
import { findingLabel } from "./finding-types.js";
import { type FixActionType, applyFixAction, getFixActionsForFinding } from "./fix-actions.js";
import type { CheckFinding, CheckResult } from "./types.js";

export interface FixInteractionResult {
  totalFindings: number;
  applied: number;
  skipped: number;
  removed: string[];
  /**
   * Why the fixes stopped: one could not be saved. The fixes counted as applied were saved, this one
   * and those after it were not
   */
  error?: string;
  /** Set if the user ended the fixes with Ctrl-C: this finding and those after it were left as they are */
  interrupted?: true;
}

/** Write to stderr: the text may have parts of a service */
function writeError(text: string): void {
  process.stderr.write(toPrintable(text));
}

function buildSelectOptions(finding: CheckFinding): SelectOption<FixActionType>[] {
  return getFixActionsForFinding(finding).map((a) => ({
    label: a.label,
    value: a.type,
  }));
}

/**
 * Ask for a fix of one finding and apply it.
 * @returns The reference after the fix, for the next finding, or why there is no next one
 */
async function processFinding(
  result: FixInteractionResult,
  library: LibraryAccess,
  item: CslItem,
  resultId: string,
  finding: CheckFinding,
  locations: AttachmentLocations | undefined,
  contact: ContactOptions
): Promise<CslItem | "removed" | "interrupted"> {
  result.totalFindings++;
  const options = buildSelectOptions(finding);
  if (options.length === 0) return item;

  const label = findingLabel(finding.type);
  const message = toPrintableLine(`[${label}] ${resultId}: ${finding.message}`);
  const answer = await runSelectPrompt(message, options);

  if (answer.type === "interrupted") return "interrupted";
  if (answer.type === "cancelled") {
    result.skipped++;
    return item;
  }
  const selectedAction = answer.value;

  let actionResult: Awaited<ReturnType<typeof applyFixAction>>;
  try {
    actionResult = await applyFixAction(library, item, finding, selectedAction, locations, contact);
  } catch (error) {
    // The value of this fix cannot be saved (#157); the other findings can still be fixed
    if (!(error instanceof CslValidationError)) throw error;
    writeError(`  Not applied: ${error.message.replaceAll("\n", "\n  ")}\n`);
    return item;
  }

  if (!actionResult.applied) {
    writeError(`  Error: ${actionResult.message}\n`);
    return item;
  }

  writeError(`  ${actionResult.message}\n`);
  if (selectedAction === "skip") {
    result.skipped++;
  } else {
    result.applied++;
    if (actionResult.removed) {
      result.removed.push(resultId);
      return "removed";
    }
  }
  // Otherwise the next fix would take its own change for one of another command
  return actionResult.item ?? item;
}

/** Ask about the findings of one reference, until it is removed or the user ends the fixes */
async function processResult(
  result: FixInteractionResult,
  library: LibraryAccess,
  checkedItem: CslItem,
  checkResult: CheckResult,
  locations: AttachmentLocations | undefined,
  contact: ContactOptions
): Promise<"done" | "removed" | "interrupted"> {
  let item = checkedItem;
  for (const finding of checkResult.findings) {
    const next = await processFinding(
      result,
      library,
      item,
      checkResult.id,
      finding,
      locations,
      contact
    );
    if (next === "removed" || next === "interrupted") return next;
    item = next;
  }
  return "done";
}

export async function runFixInteraction(
  results: CheckResult[],
  library: LibraryAccess,
  /** The reference of a result: by its uuid, as another reference may have its id */
  findItem: (result: CheckResult) => CslItem | undefined,
  locations?: AttachmentLocations,
  /** The user's contact address, sent with the DOI requests (#162) */
  contact: ContactOptions = {}
): Promise<FixInteractionResult> {
  const result: FixInteractionResult = {
    totalFindings: 0,
    applied: 0,
    skipped: 0,
    removed: [],
  };

  // A reference can have several results: `ref check <id> <id>`
  const removedItems = new Set<CslItem>();

  for (const checkResult of results.filter((r) => r.status === "warning")) {
    const item = findItem(checkResult);
    if (!item || removedItems.has(item)) continue;

    try {
      const end = await processResult(result, library, item, checkResult, locations, contact);
      if (end === "removed") removedItems.add(item);
      if (end === "interrupted") {
        result.interrupted = true;
        return result;
      }
    } catch (error) {
      // Such as a lock that is not free: the next fixes would fail the same way
      const reason = error instanceof Error ? error.message : String(error);
      writeError(`  Error: ${reason}. Not saved\n`);
      result.error = reason;
      return result;
    }
  }

  return result;
}
