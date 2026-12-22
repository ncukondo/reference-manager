import type { CslItem } from "../../../core/csl-json/types.js";
import type { FileSteps, FoundAgain, LibraryAccess } from "../../../core/library-interface.js";
import type { Attachments } from "../../attachments/types.js";
import { describeAmbiguity } from "../ambiguity.js";

/** Why the reference that was read earlier could not be changed. */
export type AttachmentsProblem = Exclude<FoundAgain, { problem?: undefined }>;

/**
 * The new list of attachments, computed from the current one, and what to tell the caller.
 * `attachments: undefined` removes the entry; the same object as the current one changes nothing.
 */
export interface AttachmentsChange<T> {
  attachments: Attachments | undefined;
  result: T;
}

/** What `updateAttachments()` resolves to. */
export type AttachmentsOutcome<T> =
  | { result: T; problem?: undefined }
  | (AttachmentsProblem & { result?: undefined });

/**
 * Change the list of attachments of a reference, as it is when this is written: another command
 * may have changed it since the reference was read (ADR-018, section 3). Nothing else of the
 * reference is written.
 *
 * @param item - The reference, as it was read earlier
 * @param change - Gets the current list. It must be synchronous, and it may run more than once
 * @param steps - Renames of files under the lock, around the save (ADR-018, section 4)
 * @returns What `change` returned, or why the reference is not there any more
 */
export async function updateAttachments<T>(
  library: LibraryAccess,
  item: CslItem,
  change: (current: Attachments | undefined) => AttachmentsChange<T>,
  steps?: FileSteps<AttachmentsOutcome<T>>
): Promise<AttachmentsOutcome<T>> {
  return library.write((draft): AttachmentsOutcome<T> => {
    const found = draft.findAgain(item);
    if (!found.item) return found;
    const current = found.item.custom?.attachments;
    const { attachments, result } = change(current);
    if (attachments !== current) {
      draft.update(found.item, { custom: { attachments } } as Partial<CslItem>);
    }
    return { result };
  }, steps);
}

/** The reason for the user, with what to do about it. */
export function describeAttachmentsProblem(
  identifier: string,
  failure: AttachmentsProblem
): string {
  return failure.problem === "removed"
    ? `Reference '${identifier}' was removed meanwhile`
    : describeAmbiguity(identifier, failure.ambiguity);
}
