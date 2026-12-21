import type { CslItem } from "../../../core/csl-json/types.js";
import type { LibraryAccess } from "../../../core/library-interface.js";
import type { Attachments } from "../../attachments/types.js";

/**
 * Save the attachments of a reference.
 *
 * The new list is still computed from `item`, as it was read before (ADR-018, step 4 changes that).
 * Nothing else of the reference is written, as it may have changed since.
 *
 * @param item - The reference, as it was read earlier
 * @param attachments - `undefined` removes the entry
 * @returns false if the reference does not exist any more
 */
export async function saveAttachments(
  library: LibraryAccess,
  item: CslItem,
  attachments: Attachments | undefined
): Promise<boolean> {
  return library.write((draft) => {
    if (!draft.find(item)) return false;
    draft.update(item, { custom: { attachments } } as Partial<CslItem>);
    return true;
  });
}
