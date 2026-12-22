/**
 * Types of what operations do with a library: read it, and change it with `Library.write()`.
 *
 * Methods return CslItem directly (not Reference) for simplicity.
 */

import type { CslItem } from "./csl-json/types.js";
import type { Library } from "./library.js";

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
  /** The removed item (only when removed=true) */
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
  /**
   * Error type when update failed (only when updated=false). "ambiguous": the reference was read
   * earlier, and its uuid, or its id if the file has none for it, occurs twice
   */
  errorType?: "not_found" | "id_collision" | "ambiguous";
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
 * A reference that was read earlier, as it is now; or why it is not found: it was removed, or which
 * one it is would be a guess, as its uuid (or its id if the file has no uuid for it) occurs twice.
 */
export type FoundAgain =
  | { item: CslItem; problem?: undefined; ambiguity?: undefined }
  | { item?: undefined; problem: "removed"; ambiguity?: undefined }
  | { item?: undefined; problem: "ambiguous"; ambiguity: Ambiguity };

/** Why a reference that was read earlier cannot be told apart from others. */
export interface Ambiguity {
  /** The uuid occurs twice, or the id when the file has no uuid for the reference */
  key: "uuid" | "id";
  value: string;
  /**
   * The ids of the references that have it now. Fewer than two if another reference had it when
   * the library was read earlier
   */
  ids: string[];
}

/**
 * The current content of the library, to be changed in `Library.write()`.
 *
 * Synchronous, so that a change cannot wait for anything while other processes wait for the lock.
 * Do not modify the items that it returns; use `update()`.
 */
export interface LibraryDraft {
  /**
   * Names the content of the library that the draft starts from: two drafts with the same version
   * start from the same content. To tell whether the library has changed since an earlier write
   */
  readonly version: string;

  /** @param options - Applies to a string only */
  find(target: ReferenceTarget, options?: FindOptions): CslItem | undefined;

  /** Like `find()` with an item that was read earlier, but tells why it is not found. */
  findAgain(item: CslItem): FoundAgain;

  getAll(): CslItem[];

  /**
   * Add a reference, with a new id if it has none, and a new uuid if it has none or another
   * reference has its uuid.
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

  /**
   * Put a complete item in the place of the reference with its uuid, as it is (a merge has computed
   * it): fields that it does not have go, and its timestamp is kept.
   * @throws CslValidationError if the item does not match the schema
   * @throws if the reference was removed, or several have its uuid
   */
  replace(item: CslItem): void;

  remove(target: ReferenceTarget, options?: RemoveOptions): RemoveResult;

  /**
   * Whether the file has no uuid for the reference: this one was made up when the file was read, and
   * another read makes up another
   */
  isGeneratedUuid(uuid: string): boolean;
}

/**
 * Steps on files that run under the lock of a write, around the saving of the change: renames of
 * attachment files (ADR-018, section 4). They hold up every other process that writes the library,
 * so the caller limits their time.
 */
export interface FileSteps<T> {
  /**
   * Runs once, after `change` has run for the first time, before anything is saved; also if nothing
   * is to be saved. If it throws, nothing is saved, and `write()` throws its error.
   */
  beforeSave?: (result: T) => Promise<void>;
  /**
   * Runs after the change was saved, or if nothing was to be saved, with what the last run of
   * `change` returned. If it throws, the change stays saved, and `write()` throws its error.
   */
  afterSave?: (result: T) => Promise<void>;
  /** Runs if `beforeSave` has run and the change was not saved. Then `write()` throws. */
  undo?: () => Promise<void>;
}

/**
 * What operations use of a `Library`. CLI commands pass them `OperationsLibrary`, which passes these
 * methods on to its `Library`.
 */
export type LibraryAccess = Pick<Library, "find" | "getAll" | "write">;
