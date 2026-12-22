import type { CslItem } from "../../core/csl-json/types.js";
import type { IdentifierType, LibraryAccess, UpdateResult } from "../../core/library-interface.js";
import { hasArrayOperations, resolveArrayOperations } from "./array-operations.js";

/**
 * Options for updateReference operation
 */
export interface UpdateOperationOptions {
  /** Reference ID or UUID */
  identifier: string;
  /** Identifier type: 'id' (default), 'uuid', 'doi', 'pmid', or 'isbn' */
  idType?: IdentifierType;
  /**
   * Partial updates to apply to the reference. A list may be given as `{ $add: value }` or
   * `{ $remove: value }` (`+=`, `-=`), which is applied to the list as it is when it is written
   */
  updates: Partial<CslItem>;
  /** How to handle ID collision: 'fail' (default) or 'suffix' */
  onIdCollision?: "fail" | "suffix";
}

/**
 * Result of updateReference operation
 */
export interface UpdateOperationResult {
  /** Whether the update was successful */
  updated: boolean;
  /** The updated item (if successful) */
  item?: CslItem;
  /** The original item before update (when item is available) */
  oldItem?: CslItem;
  /** Error type when update failed (only when updated=false) */
  errorType?: UpdateResult["errorType"];
  /** True if the ID was changed due to collision resolution */
  idChanged?: boolean;
  /** The new ID after collision resolution (only when idChanged=true) */
  newId?: string;
}

/**
 * Update a reference in the library.
 *
 * @param library - The library to update
 * @param options - Update options including identifier, updates, and collision handling
 * @returns Result indicating success and the updated item
 */
export async function updateReference(
  library: LibraryAccess,
  options: UpdateOperationOptions
): Promise<UpdateOperationResult> {
  const { identifier, idType = "id", updates, onIdCollision = "fail" } = options;

  const updateResult = await library.write((draft): UpdateResult => {
    if (!hasArrayOperations(updates as Record<string, unknown>)) {
      return draft.update(identifier, updates, { idType, onIdCollision });
    }
    // Against the current list, so that simultaneous commands add to the same one
    const current = draft.find(identifier, { idType });
    if (!current) return { updated: false };
    const resolved = resolveArrayOperations(updates as Record<string, unknown>, current);
    return draft.update(identifier, resolved as Partial<CslItem>, { idType, onIdCollision });
  });

  if (!updateResult.updated) {
    const result: UpdateOperationResult = { updated: false };
    if (updateResult.errorType) {
      result.errorType = updateResult.errorType;
    }
    if (updateResult.item) {
      result.item = updateResult.item;
    }
    if (updateResult.idChanged && updateResult.newId) {
      result.idChanged = true;
      result.newId = updateResult.newId;
    }
    return result;
  }

  // Build result from UpdateResult (item is now included)
  const result: UpdateOperationResult = { updated: true };

  if (updateResult.item) {
    result.item = updateResult.item;
  }

  if (updateResult.oldItem) {
    result.oldItem = updateResult.oldItem;
  }

  if (updateResult.idChanged && updateResult.newId) {
    result.idChanged = true;
    result.newId = updateResult.newId;
  }

  return result;
}
