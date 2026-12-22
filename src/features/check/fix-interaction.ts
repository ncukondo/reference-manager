import { render } from "ink";
import { createElement } from "react";
import type { CslItem } from "../../core/csl-json/types.js";
import { CslValidationError } from "../../core/csl-json/validator.js";
import type { LibraryAccess } from "../../core/library-interface.js";
import type { AttachmentLocations } from "../attachments/cleanup.js";
import type { ContactOptions } from "../import/fetcher.js";
import { restoreStdinAfterInk } from "../interactive/alternate-screen.js";
import { Select } from "../interactive/components/index.js";
import type { SelectOption } from "../interactive/components/index.js";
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
}

function selectFixAction(
  message: string,
  options: SelectOption<FixActionType>[]
): Promise<FixActionType | null> {
  return new Promise<FixActionType | null>((resolve) => {
    let selected: FixActionType | null = null;

    const { waitUntilExit } = render(
      createElement(Select<FixActionType>, {
        options,
        message,
        onSelect: (value: FixActionType) => {
          selected = value;
        },
        onCancel: () => {
          selected = null;
        },
      })
    );

    waitUntilExit()
      .then(() => {
        restoreStdinAfterInk();
        resolve(selected);
      })
      .catch(() => {
        restoreStdinAfterInk();
        resolve(null);
      });
  });
}

function getStatusLabel(type: string): string {
  switch (type) {
    case "retracted":
      return "RETRACTED";
    case "concern":
      return "CONCERN";
    case "version_changed":
      return "VERSION";
    case "metadata_mismatch":
      return "MISMATCH";
    case "metadata_outdated":
      return "OUTDATED";
    default:
      return "WARNING";
  }
}

function buildSelectOptions(finding: CheckFinding): SelectOption<FixActionType>[] {
  return getFixActionsForFinding(finding).map((a) => ({
    label: a.label,
    value: a.type,
  }));
}

/**
 * Ask for a fix of one finding and apply it.
 * @returns The reference after the fix, for the next finding
 */
async function processFinding(
  result: FixInteractionResult,
  library: LibraryAccess,
  item: CslItem,
  resultId: string,
  finding: CheckFinding,
  locations: AttachmentLocations | undefined,
  contact: ContactOptions
): Promise<CslItem> {
  result.totalFindings++;
  const options = buildSelectOptions(finding);
  if (options.length === 0) return item;

  const label = getStatusLabel(finding.type);
  const message = `[${label}] ${resultId}: ${finding.message}`;
  const selectedAction = await selectFixAction(message, options);

  if (selectedAction === null) {
    result.skipped++;
    return item;
  }

  let actionResult: Awaited<ReturnType<typeof applyFixAction>>;
  try {
    actionResult = await applyFixAction(library, item, finding, selectedAction, locations, contact);
  } catch (error) {
    // The value of this fix cannot be saved (#157); the other findings can still be fixed
    if (!(error instanceof CslValidationError)) throw error;
    process.stderr.write(`  Not applied: ${error.message.replaceAll("\n", "\n  ")}\n`);
    return item;
  }

  if (!actionResult.applied) {
    process.stderr.write(`  Error: ${actionResult.message}\n`);
    return item;
  }

  process.stderr.write(`  ${actionResult.message}\n`);
  if (selectedAction === "skip") {
    result.skipped++;
  } else {
    result.applied++;
    if (actionResult.removed) {
      result.removed.push(resultId);
    }
  }
  // Otherwise the next fix would take its own change for one of another command
  return actionResult.item ?? item;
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
  const interactionResult: FixInteractionResult = {
    totalFindings: 0,
    applied: 0,
    skipped: 0,
    removed: [],
  };

  const warningResults = results.filter((r) => r.status === "warning");

  for (const checkResult of warningResults) {
    let item = findItem(checkResult);
    if (!item) continue;

    for (const finding of checkResult.findings) {
      try {
        item = await processFinding(
          interactionResult,
          library,
          item,
          checkResult.id,
          finding,
          locations,
          contact
        );
      } catch (error) {
        // Such as a lock that is not free: the next fixes would fail the same way
        const reason = error instanceof Error ? error.message : String(error);
        process.stderr.write(`  Error: ${reason}. Not saved\n`);
        interactionResult.error = reason;
        return interactionResult;
      }
    }
  }

  return interactionResult;
}
