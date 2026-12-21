/**
 * ILibrary - Common interface for library implementations.
 *
 * Both Library (local file-based) and ServerClient (HTTP-based) implement this interface,
 * allowing operations to work with either implementation interchangeably.
 *
 * Design notes:
 * - All methods are async to support HTTP-based implementations (ServerClient)
 * - Methods return CslItem directly (not Reference) for simplicity and HTTP compatibility
 * - Library internally uses Reference for ID generation and indexing, but exposes CslItem via ILibrary
 * - ServerClient naturally returns CslItem from HTTP responses
 */

import type { CslItem } from "./csl-json/types.js";

/**
 * Identifier types for find/remove/update operations.
 */
export type IdentifierType = "id" | "uuid" | "doi" | "pmid" | "isbn";

/**
 * Options for find operations.
 */
export interface FindOptions {
  /**
   * Specifies the type of identifier being searched.
   * - 'id': Citation ID (default)
   * - 'uuid': Internal UUID
   * - 'doi': Digital Object Identifier
   * - 'pmid': PubMed ID
   * - 'isbn': International Standard Book Number
   */
  idType?: IdentifierType;
}

/**
 * Options for remove operations.
 * Currently identical to FindOptions, but defined separately for clarity and future extensibility.
 */
export type RemoveOptions = FindOptions;

/**
 * Result of a remove operation.
 */
export interface RemoveResult {
  /** Whether the removal was successful */
  removed: boolean;
  /** The removed item (only when removed=true, may be undefined if not available from server) */
  removedItem?: CslItem;
}

export interface UpdateOptions {
  /** How to handle ID collision: 'fail' (default) or 'suffix' */
  onIdCollision?: "fail" | "suffix";

  /**
   * Specifies the type of identifier being searched.
   * - 'id': Citation ID (default)
   * - 'uuid': Internal UUID
   * - 'doi': Digital Object Identifier
   * - 'pmid': PubMed ID
   * - 'isbn': International Standard Book Number
   */
  idType?: IdentifierType;
}

/**
 * Result of an update operation.
 */
export interface UpdateResult {
  /** Whether the update was successful */
  updated: boolean;
  /** The updated item (only when updated=true) */
  item?: CslItem;
  /** The original item before update (when item is available) */
  oldItem?: CslItem;
  /** Error type when update failed (only when updated=false) */
  errorType?: "not_found" | "id_collision";
  /** True if the ID was changed due to collision resolution */
  idChanged?: boolean;
  /** The new ID after collision resolution (only when idChanged=true) */
  newId?: string;
}

/**
 * Custom fields excluded from library change detection.
 * These fields are managed internally and should not trigger "no changes" results.
 */
export const PROTECTED_CUSTOM_FIELDS = new Set(["uuid", "created_at", "timestamp"]);

/**
 * Custom fields excluded from user display/edit.
 * Superset of PROTECTED_CUSTOM_FIELDS — also hides fields that users should not manually edit.
 *
 * The superseded_* fields are here so `ref deprecate` is their only writer: hand-editing them
 * would bypass the successor-exists and cycle checks. They are deliberately NOT in
 * PROTECTED_CUSTOM_FIELDS, so marking a reference still registers as a real change.
 * See spec/features/superseded.md.
 */
export const MANAGED_CUSTOM_FIELDS = new Set([
  ...PROTECTED_CUSTOM_FIELDS,
  "attachments",
  "superseded_by",
  "superseded_reason",
  "superseded_at",
]);

/**
 * A reference to look up: an identifier, or an item that was read earlier. The item is found again
 * by its uuid, or by its id if the file has no uuid for it.
 */
export type ReferenceTarget = string | CslItem;

/**
 * The current content of the library, to be changed in `ILibrary.write()`.
 *
 * Synchronous, so that a change cannot wait for anything while other processes wait for the lock.
 * Do not modify the items that it returns; use `update()`.
 */
export interface LibraryDraft {
  /** @param options - Applies to a string only */
  find(target: ReferenceTarget, options?: FindOptions): CslItem | undefined;

  getAll(): CslItem[];

  /**
   * Add a reference, with a new id and uuid if it has none.
   * @returns The added item
   * @throws CslValidationError if the item does not match the schema
   */
  add(item: CslItem): CslItem;

  /**
   * Update a reference.
   * @param updates - `null` or `undefined` removes a field, at the top level and directly under
   *   `custom`. Other fields under `custom` stay
   * @throws CslValidationError if the updated item would not match the schema
   */
  update(target: ReferenceTarget, updates: Partial<CslItem>, options?: UpdateOptions): UpdateResult;

  remove(target: ReferenceTarget, options?: RemoveOptions): RemoveResult;
}

/**
 * Common interface for library implementations.
 */
export interface ILibrary {
  // ─────────────────────────────────────────────────────────────────────────
  // Query methods
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * Find a reference by citation ID or UUID.
   * @param identifier - The citation ID or UUID of the reference to find
   * @param options - Find options (byUuid to use UUID lookup)
   * @returns The CSL item if found, undefined otherwise
   */
  find(identifier: string, options?: FindOptions): Promise<CslItem | undefined>;

  /**
   * Get all references.
   * @returns Array of all CSL items in the library
   */
  getAll(): Promise<CslItem[]>;

  // ─────────────────────────────────────────────────────────────────────────
  // Write methods
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * Add a new reference to the library.
   * @param item - The CSL item to add
   * @returns The added CSL item (with generated ID and UUID if not present)
   */
  add(item: CslItem): Promise<CslItem>;

  /**
   * Update a reference by citation ID or UUID.
   * @param identifier - The citation ID or UUID of the reference to update
   * @param updates - Partial CSL item with fields to update
   * @param options - Update options (byUuid to use UUID lookup, onIdCollision for collision handling)
   * @returns Update result indicating success/failure, updated item, and any ID changes
   */
  update(
    identifier: string,
    updates: Partial<CslItem>,
    options?: UpdateOptions
  ): Promise<UpdateResult>;

  /**
   * Remove a reference by citation ID or UUID.
   * @param identifier - The citation ID or UUID of the reference to remove
   * @param options - Remove options (byUuid to use UUID lookup)
   * @returns Remove result with removed status and optionally the removed item
   */
  remove(identifier: string, options?: RemoveOptions): Promise<RemoveResult>;

  // ─────────────────────────────────────────────────────────────────────────
  // Persistence
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * Save the library to persistent storage.
   * For Library: writes to file
   * For ServerClient: no-op (HTTP requests are already persisted)
   */
  save(): Promise<void>;
}
