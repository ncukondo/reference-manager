import type { CslItem } from "../../core/csl-json/types.js";
import type { LibraryAccess } from "../../core/library-interface.js";

/**
 * Options for addReference operation.
 */
export interface AddReferenceOptions {
  /** The CSL item to add. */
  item: CslItem;
}

/**
 * Result of addReference operation.
 *
 * Note: this helper throws on failure, so there is no success/failure flag
 * on the result. Compare with UpdateResult.updated / RemoveResult.removed,
 * which report miss-by-identifier outcomes — an API that add() does not
 * have.
 */
export interface AddReferenceResult {
  /** The item returned by the library (with generated ID/UUID as needed). */
  item: CslItem;
}

/** Add a reference to the library and save it. */
export async function addReference(
  library: LibraryAccess,
  options: AddReferenceOptions
): Promise<AddReferenceResult> {
  return { item: await library.write((draft) => draft.add(options.item)) };
}
