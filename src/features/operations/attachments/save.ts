import type { CslItem } from "../../../core/csl-json/types.js";
import type { FoundAgain, LibraryAccess } from "../../../core/library-interface.js";
import type { Attachments } from "../../attachments/types.js";

/** Why the reference that was read earlier could not be changed. */
export type AttachmentsProblem = NonNullable<FoundAgain["problem"]>;

/**
 * The new list of attachments, computed from the current one, and what to tell the caller.
 * `attachments: undefined` removes the entry; the same object as the current one changes nothing.
 */
export interface AttachmentsChange<T> {
  attachments: Attachments | undefined;
  result: T;
}

/**
 * Change the list of attachments of a reference, as it is when this is written: another command
 * may have changed it since the reference was read (ADR-018, section 3). Nothing else of the
 * reference is written.
 *
 * @param item - The reference, as it was read earlier
 * @param change - Gets the current list. It must be synchronous, and it may run more than once
 * @returns What `change` returned, or why the reference is not there any more
 */
export async function updateAttachments<T>(
  library: LibraryAccess,
  item: CslItem,
  change: (current: Attachments | undefined) => AttachmentsChange<T>
): Promise<
  { result: T; problem?: undefined } | { result?: undefined; problem: AttachmentsProblem }
> {
  return library.write((draft) => {
    const found = draft.findAgain(item);
    if (!found.item) return { problem: found.problem };
    const current = found.item.custom?.attachments;
    const { attachments, result } = change(current);
    if (attachments !== current) {
      draft.update(found.item, { custom: { attachments } } as Partial<CslItem>);
    }
    return { result };
  });
}

/** The reason for the user. */
export function describeAttachmentsProblem(
  identifier: string,
  problem: AttachmentsProblem
): string {
  return problem === "removed"
    ? `Reference '${identifier}' was removed meanwhile`
    : `Several references have the uuid of '${identifier}', so it is not certain which one is meant`;
}
