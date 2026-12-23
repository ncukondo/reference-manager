import type { CslItem, SupersededReason } from "../../core/csl-json/types.js";
import type { LibraryAccess, LibraryDraft } from "../../core/library-interface.js";
import {
  type DuplicateGroup,
  type DuplicateKeyType,
  scanDuplicates,
} from "../duplicate/scanner.js";
import { describeAmbiguity } from "./ambiguity.js";
import { type DeprecateErrorType, deprecateInDraft } from "./deprecate.js";
import { describeDeprecateError } from "./json-output.js";
import { findShownReference } from "./shown-reference.js";

export interface DuplicatesOperationOptions {
  /** Key types to group by (default: DEFAULT_DUPLICATE_KEY_TYPES) */
  by?: readonly DuplicateKeyType[];
  /** Report groups already linked by superseded pointers */
  includeResolved?: boolean;
}

export interface DuplicatesOperationResult {
  /** Duplicate groups, largest first */
  groups: DuplicateGroup[];
  /** How many references were examined */
  scanned: number;
}

/**
 * Scan the whole library for duplicate references.
 *
 * @param library - The library to scan
 * @param options - Key types and resolved-group handling
 */
export async function findDuplicates(
  library: LibraryAccess,
  options: DuplicatesOperationOptions = {}
): Promise<DuplicatesOperationResult> {
  const items = await library.getAll();
  return {
    groups: scanDuplicates(items, options),
    scanned: items.length,
  };
}

export interface MarkGroupResult {
  /** Citation keys that now point at the keeper */
  marked: string[];
  /** Members that could not be marked, with the reason as a sentence for the user */
  failed: { id: string; error: string }[];
}

/**
 * Point every member of a group at the chosen keeper.
 *
 * Each member goes through `deprecateInDraft`, so the existence and cycle checks apply here
 * exactly as they do for a hand-typed `ref deprecate` — a group assembled from a stale scan
 * cannot write a pointer the command itself would have refused.
 *
 * All are marked in one write: if it fails, none is.
 *
 * @param library - The library to modify
 * @param keeper - The reference to keep citing
 * @param others - The members to mark; the keeper is skipped if present
 * @param reason - Recorded as custom.superseded_reason (default: 'duplicate')
 * @param nameOf - How the result names a member (default: its citation key)
 */
export async function markGroupDuplicates(
  library: LibraryAccess,
  keeper: CslItem,
  others: CslItem[],
  reason: SupersededReason = "duplicate",
  nameOf: (item: CslItem) => string = (item) => item.id
): Promise<MarkGroupResult> {
  return library.write((draft) => {
    const result: MarkGroupResult = { marked: [], failed: [] };
    const target = findShownReference(draft, keeper);

    for (const item of others) {
      if (item === keeper) continue;
      const found = findShownReference(draft, item);
      const ambiguity = found.ambiguity ?? target.ambiguity;
      const error = ambiguity
        ? describeAmbiguity(item.id, ambiguity)
        : markInDraft(draft, [item, found.item], [keeper, target.item], reason, nameOf);
      if (error) result.failed.push({ id: nameOf(item), error });
      else result.marked.push(nameOf(item));
    }
    return result;
  });
}

/** A reference as the user was shown it, and as it is now; undefined if it was removed */
type ShownAndCurrent = [shown: CslItem, current: CslItem | undefined];

/** @returns Why the reference could not be marked, or undefined if it was */
function markInDraft(
  draft: LibraryDraft,
  [shown, item]: ShownAndCurrent,
  [shownTarget, target]: ShownAndCurrent,
  reason: SupersededReason,
  nameOf: (item: CslItem) => string
): string | undefined {
  const describe = (errorType: DeprecateErrorType) =>
    describeDeprecateError(errorType, nameOf(shown), nameOf(shownTarget));
  if (!item) return describe("not_found");
  if (!target) return describe("target_not_found");
  const { applied, errorType } = deprecateInDraft(draft, { identifier: item, target, reason });
  return applied ? undefined : describe(errorType ?? "not_found");
}
