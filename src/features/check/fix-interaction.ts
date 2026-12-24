import type { CslItem } from "../../core/csl-json/types.js";
import { CslValidationError } from "../../core/csl-json/validator.js";
import type { LibraryAccess } from "../../core/library-interface.js";
import { toPrintable, toPrintableLine, toVisibleLine } from "../../utils/printable.js";
import type { AttachmentLocations } from "../attachments/cleanup.js";
import type { ContactOptions } from "../import/fetcher.js";
import type { SelectOption } from "../interactive/components/index.js";
import { referenceName } from "../interactive/reference-name.js";
import { runSelectPrompt } from "../interactive/select-prompt.js";
import { findingLabel } from "./finding-types.js";
import { type FixActionType, applyFixAction, getFixActionsForFinding } from "./fix-actions.js";
import type { CheckFinding, CheckResult, FieldDiff } from "./types.js";

export interface FixInteractionResult {
  totalFindings: number;
  applied: number;
  skipped: number;
  /** Findings whose fix could not be applied, and those not asked as the reference was gone */
  notApplied: number;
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

/** The longest value in a question, which must fit in the terminal */
const MAX_SHOWN_LENGTH = 200;

/** The two values of a field; of long ones the part where they begin to differ */
function formatChange({ field, local, remote }: FieldDiff): string {
  const [before, after] = [local, remote].map((value) => Array.from(value ?? ""));
  const longest = Math.max(before?.length ?? 0, after?.length ?? 0);
  const firstDifference = before?.findIndex((character, i) => character !== after?.[i]) ?? 0;
  const at = firstDifference < 0 ? (before?.length ?? 0) : firstDifference;
  const start = longest > MAX_SHOWN_LENGTH ? Math.max(0, at - MAX_SHOWN_LENGTH / 4) : 0;
  const show = (value: string | null, characters: string[] = []) => {
    if (value === null) return "(none)";
    const end = start + MAX_SHOWN_LENGTH;
    const part = characters.slice(start, end).join("");
    return `"${start > 0 ? "…" : ""}${part}${characters.length > end ? "…" : ""}"`;
  };
  return toVisibleLine(`${field}: ${show(local, before)} → ${show(remote, after)}`);
}

/** What updating the fields would change, also those that differ only in notation (#209) */
function formatChanges(finding: CheckFinding, notationDiffs: FieldDiff[]): string[] {
  if (!isAboutMetadata(finding)) return [];
  const notation = notationDiffs.map((diff) => `    ${formatChange(diff)}`);
  return [
    ...(finding.details?.fieldDiffs ?? []).map((diff) => `  ${formatChange(diff)}`),
    ...(notation.length > 0
      ? ["  An update also changes how these are written:", ...notation]
      : []),
  ];
}

const isAboutMetadata = ({ type }: CheckFinding) =>
  type === "metadata_mismatch" || type === "metadata_outdated";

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
  /** The id, and what tells the reference apart from another one with this id */
  name: string,
  finding: CheckFinding,
  notationDiffs: FieldDiff[],
  agency: string | undefined,
  locations: AttachmentLocations | undefined,
  contact: ContactOptions
): Promise<CslItem | "removed" | "gone" | "interrupted"> {
  result.totalFindings++;
  const options = buildSelectOptions(finding);
  if (options.length === 0) return item;

  const label = findingLabel(finding.type);
  const message = [
    toPrintableLine(`[${label}] ${name}: ${finding.message}`),
    ...formatChanges(finding, notationDiffs),
  ].join("\n");
  const answer = await runSelectPrompt(message, options);

  if (answer.type === "interrupted") return "interrupted";
  if (answer.type === "cancelled") {
    result.skipped++;
    return item;
  }
  const selectedAction = answer.value;

  let actionResult: Awaited<ReturnType<typeof applyFixAction>>;
  try {
    actionResult = await applyFixAction(
      library,
      item,
      finding,
      selectedAction,
      locations,
      contact,
      notationDiffs,
      agency
    );
  } catch (error) {
    // The value of this fix cannot be saved (#157); the other findings can still be fixed
    if (!(error instanceof CslValidationError)) throw error;
    result.notApplied++;
    writeError(`  Not applied: ${error.message.replaceAll("\n", "\n  ")}\n`);
    return item;
  }

  if (!actionResult.applied) {
    result.notApplied++;
    writeError(`  Error: ${actionResult.message}\n`);
    return actionResult.gone ? "gone" : item;
  }

  writeError(`  ${actionResult.message}\n`);
  if (selectedAction === "skip") {
    result.skipped++;
  } else {
    result.applied++;
    if (actionResult.removed) {
      result.removed.push(item.id);
      return "removed";
    }
  }
  // Otherwise the next fix would take its own change for one of another command
  return actionResult.item ?? item;
}

/**
 * Ask about the findings of one reference, until it is not in the library any more or the user ends
 * the fixes.
 * @returns Whether to go on with the next reference
 */
async function processResult(
  result: FixInteractionResult,
  library: LibraryAccess,
  checkedItem: CslItem,
  name: string,
  { findings, notationDiffs = [], unverified = [] }: CheckResult,
  locations: AttachmentLocations | undefined,
  contact: ContactOptions
): Promise<boolean> {
  let item = checkedItem;
  // Of a finding kept from an earlier check only this check may know that the DOI is of another agency
  const [agency] = unverified.flatMap((entry) =>
    entry.reason === "other_agency" ? [entry.agency] : []
  );
  for (const [index, finding] of findings.entries()) {
    const next = await processFinding(
      result,
      library,
      item,
      name,
      finding,
      notationDiffs,
      finding.details?.agency ?? agency,
      locations,
      contact
    );
    if (next === "interrupted") {
      result.interrupted = true;
      return false;
    }
    if (next === "removed") return true;
    if (next === "gone") {
      const unasked = findings.length - index - 1;
      result.totalFindings += unasked;
      result.notApplied += unasked;
      return true;
    }
    item = next;
  }
  return true;
}

export async function runFixInteraction(
  results: CheckResult[],
  library: LibraryAccess,
  /** The reference of a result: by its uuid, as another reference may have its id */
  findItem: (result: CheckResult) => CslItem | undefined,
  /** All references of the library, to name those whose id occurs twice so that they can be told apart */
  references: readonly CslItem[],
  locations?: AttachmentLocations,
  /** The user's contact address, sent with the DOI requests (#162) */
  contact: ContactOptions = {}
): Promise<FixInteractionResult> {
  const result: FixInteractionResult = {
    totalFindings: 0,
    applied: 0,
    skipped: 0,
    notApplied: 0,
    removed: [],
  };

  // Each reference once, also if it has several results: `ref check <id> <id>`
  const checkOf = new Map<CslItem, CheckResult>();
  for (const checkResult of results.filter((r) => r.status === "warning")) {
    const item = findItem(checkResult);
    if (item && !checkOf.has(item)) checkOf.set(item, checkResult);
  }

  try {
    for (const [item, checkResult] of checkOf) {
      const name = referenceName(item, references);
      if (!(await processResult(result, library, item, name, checkResult, locations, contact)))
        break;
    }
  } catch (error) {
    // Such as a lock that is not free: the next fixes would fail the same way
    const reason = error instanceof Error ? error.message : String(error);
    writeError(`  Error: ${reason}. Not saved\n`);
    result.error = reason;
  }
  return result;
}
