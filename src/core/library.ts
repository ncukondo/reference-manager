import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { type BackupSettings, backupLibraryFile } from "../utils/backup";
import { writeFileAtomic } from "../utils/file";
import { computeFileHash, computeHash } from "../utils/hash";
import { isEqual, isPlainObject } from "../utils/object";
import { reportWarning } from "../utils/warnings";
import {
  assertReadableCslJson,
  isReadableCslJson,
  parseCslJson,
  parseKeyword,
  readCslJson,
} from "./csl-json/parser";
import { serializeCslJson, writeCslJson } from "./csl-json/serializer";
import type { CslItem } from "./csl-json/types";
import { CslValidationError, assertValidCslItem } from "./csl-json/validator";
import {
  type FindOptions,
  type ILibrary,
  MANAGED_CUSTOM_FIELDS,
  PROTECTED_CUSTOM_FIELDS,
  type RemoveOptions,
  type RemoveResult,
  type UpdateOptions,
  type UpdateResult,
} from "./library-interface.js";
import { Reference } from "./reference";

// Re-export types from library-interface for backward compatibility
export type {
  FindOptions,
  IdentifierType,
  ILibrary,
  UpdateOptions,
  UpdateResult,
} from "./library-interface.js";

/** Fields an update may change but not remove. */
const REQUIRED_FIELDS = ["id", "type"] as const;

/**
 * Turn `null` into `undefined`, i.e. "remove this field".
 *
 * A `null` that is already stored is left alone. The schema lets unknown fields hold `null`, and
 * callers such as `edit` and `check` send back everything they read, so treating it as a removal
 * would drop another tool's data.
 */
function nullToRemoval(
  existing: Record<string, unknown>,
  updates: Record<string, unknown>
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(updates).map(([key, value]) => [
      key,
      value === null && existing[key] !== null ? undefined : value,
    ])
  );
}

function withoutUndefined<T extends object>(obj: T): T {
  return Object.fromEntries(Object.entries(obj).filter(([, value]) => value !== undefined)) as T;
}

function refuseRemoval(itemId: string, field: string, hint = ""): never {
  const message = `Cannot remove "${field}" of [${itemId}]${hint}`;
  throw new CslValidationError(message, [{ id: itemId, field, message }]);
}

/**
 * Refuse to remove a field that cannot be removed.
 *
 * `null` comes from user input, so it is refused for fields that `update --set` refuses too.
 * Code that manages those fields (e.g. `deprecate --unset`, detaching the last attachment) removes
 * them with `undefined`. Required and protected fields are refused either way, instead of being
 * kept without a word.
 * @throws CslValidationError
 */
function checkRemovals(existingItem: CslItem, raw: Record<string, unknown>): void {
  for (const field of REQUIRED_FIELDS) {
    if (field in raw && raw[field] == null) {
      refuseRemoval(existingItem.id, field, ": it is required");
    }
  }
  if (raw.custom === null) {
    // It holds the uuid, attachments and superseded pointers
    refuseRemoval(existingItem.id, "custom", " as a whole. Set the fields inside it to null");
  }
  if (!isPlainObject(raw.custom)) return;

  for (const field of MANAGED_CUSTOM_FIELDS) {
    const removed = PROTECTED_CUSTOM_FIELDS.has(field)
      ? field in raw.custom && raw.custom[field] == null
      : raw.custom[field] === null;
    if (removed) {
      refuseRemoval(existingItem.id, `custom.${field}`, ": it is managed by reference-manager");
    }
  }
}

/**
 * Interpret `null` in updates as field removal, at the top level and directly under `custom`.
 * @throws CslValidationError if a field that cannot be removed is to be removed
 */
function resolveRemovals(existingItem: CslItem, updates: Partial<CslItem>): Partial<CslItem> {
  const raw = updates as Record<string, unknown>;
  checkRemovals(existingItem, raw);

  const resolved = nullToRemoval(existingItem, raw);
  if (typeof raw.keyword === "string") {
    // The form CSL-JSON files use; an empty string means no keywords
    resolved.keyword = parseKeyword(raw.keyword);
  }
  if (isPlainObject(raw.custom)) {
    resolved.custom = nullToRemoval(existingItem.custom ?? {}, raw.custom);
  }
  return resolved as Partial<CslItem>;
}

/**
 * Options for loading a library.
 */
export interface LibraryLoadOptions {
  /** Back up the file before each save. No backups are made when omitted. */
  backup?: BackupSettings & { enabled?: boolean };
}

/**
 * Library manager for CSL-JSON references.
 * Implements ILibrary interface for use with operations layer.
 */
export class Library implements ILibrary {
  private filePath: string;
  private references: Reference[] = [];
  private currentHash: string | null = null;
  // Saves and reloads run one at a time, in the order they were requested. See enqueue().
  private queue: Promise<unknown> = Promise.resolve();
  private pendingSaves = 0;
  // Counts add/update/remove, to notice changes made while a save or reload is awaiting I/O
  private changeCount = 0;
  // An external change was not loaded because it would have discarded newer changes in memory
  private reloadDeferred = false;
  // Tracks whether in-memory state has diverged from the on-disk file.
  // Mutations (add/update/remove) set this; reload() clears it, and so does save()
  // unless something changed after it was called.
  // Callers like the server's dispose() hook use it to skip a no-op save.
  private dirty = false;
  private backupSettings: BackupSettings | null = null;
  // Backup problems already written to stderr; cleared when they are over
  private loggedBackupProblems = new Set<"backup" | "deletion">();

  // Indices for fast lookup
  private uuidIndex: Map<string, Reference> = new Map();
  private idIndex: Map<string, Reference> = new Map();
  private doiIndex: Map<string, Reference> = new Map();
  private pmidIndex: Map<string, Reference> = new Map();
  private isbnIndex: Map<string, Reference> = new Map();

  private constructor(filePath: string, items: CslItem[]) {
    this.filePath = filePath;

    // Create references and build indices
    for (const item of items) {
      const ref = new Reference(item);
      this.references.push(ref);
      this.addToIndices(ref);
    }
  }

  /**
   * Load library from file.
   * If the file does not exist, creates an empty library file.
   */
  static async load(filePath: string, options: LibraryLoadOptions = {}): Promise<Library> {
    // Check if file exists, create empty library if not
    if (!existsSync(filePath)) {
      // Create parent directories if needed
      const dir = dirname(filePath);
      await mkdir(dir, { recursive: true });
      // Create empty library file
      await writeCslJson(filePath, []);
    }

    // Hash of the bytes that were parsed: the file may already have changed again
    const { items, hash } = await readCslJson(filePath);
    const library = new Library(filePath, items);
    library.currentHash = hash;
    if (options.backup && options.backup.enabled !== false) {
      library.backupSettings = options.backup;
    }
    return library;
  }

  /**
   * Save library to file. When this resolves, the state at the time of the call is on disk.
   *
   * Saves are serialized: overlapping ones would write in an arbitrary order and could leave an
   * older state in the file. Each writes the state at its own call, so no state is skipped. A
   * failed save rejects for its caller only; the ones behind it still run.
   *
   * currentHash is derived from the in-memory serialized bytes (not from
   * re-reading the file after writing). That closes a race where an
   * external writer could overwrite the file between our write and a
   * disk-read hash, poisoning currentHash with the external content's
   * hash and causing a later reload() to silently skip the external
   * change as a "self-write".
   */
  async save(): Promise<void> {
    const references = [...this.references];
    const changeCount = this.changeCount;
    this.pendingSaves++;
    await this.enqueue(async () => {
      try {
        await this.writeReferences(references);
      } catch (error) {
        this.pendingSaves--;
        await this.loadDeferredChange(changeCount);
        throw error;
      }
      this.pendingSaves--;
      this.reloadDeferred = false;
      if (this.changeCount === changeCount) {
        this.dirty = false;
      }
    });
  }

  /** Everything between the snapshot and the finished write. Call only from the queue. */
  private async writeReferences(references: Reference[]): Promise<void> {
    const items = references.map((ref) => ref.getItem());
    const content = serializeCslJson(items);
    assertReadableCslJson(content, {
      heading: "Refusing to save a library that could not be read back",
    });
    // After validation, so that a refused save leaves the backups alone
    this.backupBeforeWrite();
    await writeFileAtomic(this.filePath, content);
    this.currentHash = computeHash(content);
  }

  /** Record a change to the references in memory. */
  private markChanged(): void {
    this.changeCount++;
    this.dirty = true;
  }

  /** Run a task after all earlier ones have settled, whether or not they succeeded. */
  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const result = this.queue.then(task);
    this.queue = result.catch(() => {});
    return result;
  }

  /**
   * Back up the on-disk file that is about to be overwritten. Call only from the queue: then the
   * file holds the result of the previous save, so each overwritten state is backed up.
   *
   * A failed backup only warns. The write itself is atomic, and an unwritable backup directory
   * should not make the library read-only.
   */
  private backupBeforeWrite(): void {
    if (!this.backupSettings) return;
    try {
      const result = backupLibraryFile(this.filePath, this.backupSettings, {
        trustedHash: this.currentHash,
        isReadable: isReadableCslJson,
      });
      this.loggedBackupProblems.delete("backup");
      if (result.status === "invalid") {
        reportWarning(
          `${this.filePath} was not a valid library before this write; its content was kept in ${result.path}`
        );
      }
      if (result.status === "created") {
        this.reportBackupProblem("deletion", result.deletionError, "Failed to delete old backups");
      }
    } catch (error) {
      this.reportBackupProblem("backup", error, `Failed to back up ${this.filePath}`);
    }
  }

  /**
   * Every operation gets the warning, but a lasting problem is written to stderr only once: a
   * command may save many times.
   */
  private reportBackupProblem(kind: "backup" | "deletion", error: unknown, summary: string): void {
    if (error === undefined) {
      this.loggedBackupProblems.delete(kind);
      return;
    }
    // Node appends the failed call and a file name that differs each time: "EACCES: ..., open '...'"
    const reason = (error instanceof Error ? error.message : String(error)).split(", ")[0];
    const place = `${kind === "backup" ? "to" : "in"} ${this.backupSettings?.directory}`;
    const consequence = kind === "backup" ? ". Continuing without a backup" : "";
    reportWarning(`${summary} ${place}: ${reason}${consequence}`, {
      log: !this.loggedBackupProblems.has(kind),
    });
    this.loggedBackupProblems.add(kind);
  }

  /**
   * Whether the in-memory state has unsaved changes relative to disk.
   * Cleared by reload(), and by save() unless something changed after it was called.
   */
  isDirty(): boolean {
    return this.dirty;
  }

  /**
   * Reloads the library from file if it was modified externally.
   * Self-writes (detected via hash comparison) are skipped.
   *
   * Changes that are waiting to be saved, or were made after this call, are not discarded. Their
   * save overwrites the external change; only if it fails is the external change loaded.
   * @returns true if reload occurred, false if skipped (self-write detected) or deferred
   */
  async reload(): Promise<boolean> {
    const changeCount = this.changeCount;
    return this.enqueue(() => this.loadExternalChange(changeCount));
  }

  /** After a failed save: load the external change that was held back for it, if any. */
  private async loadDeferredChange(changeCount: number): Promise<void> {
    if (!this.reloadDeferred) return;
    try {
      await this.loadExternalChange(changeCount);
    } catch {
      // Keep the state in memory; the caller gets the error of the save
    }
  }

  /**
   * Replace memory with the file, unless memory has changed since `changeCount` was taken.
   * Call only from the queue.
   */
  private async loadExternalChange(changeCount: number): Promise<boolean> {
    const newHash = await computeFileHash(this.filePath);

    if (newHash === this.currentHash) {
      // Self-write detected, skip reload
      return false;
    }

    // External change detected, reload
    const items = await parseCslJson(this.filePath);
    if (this.pendingSaves > 0 || this.changeCount !== changeCount) {
      this.reloadDeferred = true;
      return false;
    }

    // Clear and rebuild indices
    this.references = [];
    this.uuidIndex.clear();
    this.idIndex.clear();
    this.doiIndex.clear();
    this.pmidIndex.clear();

    for (const item of items) {
      const ref = new Reference(item);
      this.references.push(ref);
      this.addToIndices(ref);
    }

    // Update hash
    this.currentHash = newHash;
    // External state is now authoritative; discard any dirty flag that may
    // have been set by pending in-memory mutations.
    this.dirty = false;
    this.reloadDeferred = false;

    return true;
  }

  /**
   * Add a reference to the library
   * @param item - The CSL item to add
   * @returns The added CSL item (with generated ID and UUID)
   * @throws CslValidationError if the item does not match the schema
   */
  async add(item: CslItem): Promise<CslItem> {
    // Check before the item enters memory: a long-running server that accepted an invalid item
    // could not save anything afterwards. The id may be absent here; it is generated below.
    assertValidCslItem(
      { ...item, id: item?.id || "" },
      { heading: "Cannot add an invalid reference" }
    );

    // Collect existing IDs for collision check
    const existingIds = new Set(this.references.map((ref) => ref.getId()));

    // Create reference with collision check
    const ref = Reference.create(item, { existingIds });

    // Add to library
    this.references.push(ref);
    this.addToIndices(ref);
    this.markChanged();

    // Return the added item
    return ref.getItem();
  }

  /**
   * Remove a reference by citation ID or UUID.
   * @param identifier - The citation ID or UUID of the reference to remove
   * @param options - Remove options (byUuid to use UUID lookup)
   * @returns Remove result with removed status and the removed item
   */
  async remove(identifier: string, options: RemoveOptions = {}): Promise<RemoveResult> {
    const { idType = "id" } = options;
    let ref: Reference | undefined;
    switch (idType) {
      case "uuid":
        ref = this.uuidIndex.get(identifier);
        break;
      case "doi":
        ref = this.doiIndex.get(identifier);
        break;
      case "pmid":
        ref = this.pmidIndex.get(identifier);
        break;
      case "isbn":
        ref = this.isbnIndex.get(identifier);
        break;
      default: // "id" or unknown
        ref = this.idIndex.get(identifier);
        break;
    }
    if (!ref) {
      return { removed: false };
    }
    const removedItem = ref.getItem();
    const removed = this.removeReference(ref);
    return { removed, removedItem };
  }

  /**
   * Update a reference by citation ID or UUID.
   * @param identifier - The citation ID or UUID of the reference to update
   * @param updates - Partial updates to apply to the reference. `null` or `undefined` removes a
   *   field, at the top level and directly under `custom`
   * @param options - Update options (byUuid to use UUID lookup, onIdCollision for collision handling)
   * @returns Update result with updated item, success status, and any ID changes
   * @throws CslValidationError if the updated item would not match the schema
   */
  async update(
    identifier: string,
    updates: Partial<CslItem>,
    options: UpdateOptions = {}
  ): Promise<UpdateResult> {
    const { idType = "id", ...updateOptions } = options;
    let ref: Reference | undefined;
    switch (idType) {
      case "uuid":
        ref = this.uuidIndex.get(identifier);
        break;
      case "doi":
        ref = this.doiIndex.get(identifier);
        break;
      case "pmid":
        ref = this.pmidIndex.get(identifier);
        break;
      case "isbn":
        ref = this.isbnIndex.get(identifier);
        break;
      default: // "id" or unknown
        ref = this.idIndex.get(identifier);
        break;
    }

    if (!ref) {
      return { updated: false };
    }

    return this.updateReference(ref, updates, updateOptions);
  }

  /**
   * Find a reference by citation ID or UUID.
   * @param identifier - The citation ID or UUID of the reference to find
   * @param options - Find options (byUuid to use UUID lookup)
   * @returns The CSL item if found, undefined otherwise
   */
  async find(identifier: string, options: FindOptions = {}): Promise<CslItem | undefined> {
    const { idType = "id" } = options;

    let ref: Reference | undefined;
    switch (idType) {
      case "uuid":
        ref = this.uuidIndex.get(identifier);
        break;
      case "doi":
        ref = this.doiIndex.get(identifier);
        break;
      case "pmid":
        ref = this.pmidIndex.get(identifier);
        break;
      case "isbn":
        ref = this.isbnIndex.get(identifier);
        break;
      default: // "id" or unknown
        ref = this.idIndex.get(identifier);
        break;
    }

    return ref?.getItem();
  }

  /**
   * Get all references
   */
  async getAll(): Promise<CslItem[]> {
    return this.references.map((ref) => ref.getItem());
  }

  /**
   * Get the file path
   */
  getFilePath(): string {
    return this.filePath;
  }

  /**
   * Get the current file hash
   * Returns null if the library has not been loaded or saved yet
   */
  getCurrentHash(): string | null {
    return this.currentHash;
  }

  /**
   * Add reference to all indices
   */
  private addToIndices(ref: Reference): void {
    // UUID index
    this.uuidIndex.set(ref.getUuid(), ref);

    // ID index
    this.idIndex.set(ref.getId(), ref);

    // DOI index
    const doi = ref.getDoi();
    if (doi) {
      this.doiIndex.set(doi, ref);
    }

    // PMID index
    const pmid = ref.getPmid();
    if (pmid) {
      this.pmidIndex.set(pmid, ref);
    }

    // ISBN index
    const isbn = ref.getIsbn();
    if (isbn) {
      this.isbnIndex.set(isbn, ref);
    }
  }

  /**
   * Remove reference from all indices and array
   */
  private removeReference(ref: Reference): boolean {
    const index = this.references.indexOf(ref);
    if (index === -1) {
      return false;
    }
    this.references.splice(index, 1);
    this.removeFromIndices(ref);
    this.markChanged();
    return true;
  }

  /**
   * Update a reference with partial updates.
   * Preserves uuid and created_at, updates timestamp.
   */
  private updateReference(
    ref: Reference,
    requestedUpdates: Partial<CslItem>,
    options: UpdateOptions = {}
  ): UpdateResult {
    const index = this.references.indexOf(ref);
    if (index === -1) {
      return { updated: false };
    }

    const existingItem = ref.getItem();
    const currentId = ref.getId();
    const updates = resolveRemovals(existingItem, requestedUpdates);
    const { newId, idChanged, collision } = this.resolveNewId(
      updates.id ?? existingItem.id,
      currentId,
      options
    );

    if (collision) {
      return { updated: false, errorType: "id_collision" };
    }

    // Check for actual changes (excluding protected fields like uuid, created_at, timestamp)
    if (!this.hasChanges(existingItem, updates, newId)) {
      // No changes detected - return the item without updating timestamp
      // But if collision resolution occurred, report it so the user knows their requested ID was taken
      const result: UpdateResult = { updated: false, item: existingItem };
      if (idChanged) {
        result.idChanged = true;
        result.newId = newId;
      }
      return result;
    }

    const updatedItem = this.buildUpdatedItem(existingItem, updates, newId);
    // Check before touching memory; see add()
    assertValidCslItem(updatedItem, {
      id: currentId,
      heading: "Cannot update with an invalid value",
    });

    // Remove old reference from indices
    this.removeFromIndices(ref);

    // Create new reference and replace in array
    const newRef = new Reference(updatedItem);
    this.references[index] = newRef;
    this.addToIndices(newRef);
    this.markChanged();

    const result: UpdateResult = { updated: true, item: newRef.getItem(), oldItem: existingItem };
    if (idChanged) {
      result.idChanged = true;
      result.newId = newId;
    }
    return result;
  }

  /**
   * Resolve the new ID, handling collisions based on options.
   */
  private resolveNewId(
    requestedId: string,
    currentId: string,
    options: UpdateOptions
  ): { newId: string; idChanged: boolean; collision: boolean } {
    if (requestedId === currentId) {
      return { newId: requestedId, idChanged: false, collision: false };
    }

    const conflictingRef = this.idIndex.get(requestedId);
    if (!conflictingRef) {
      // ID changed without collision
      return { newId: requestedId, idChanged: true, collision: false };
    }

    const onIdCollision = options.onIdCollision ?? "fail";
    if (onIdCollision === "fail") {
      return { newId: requestedId, idChanged: false, collision: true };
    }

    // onIdCollision === "suffix": resolve by adding suffix
    const existingIds = new Set(this.references.map((r) => r.getId()));
    existingIds.delete(currentId);
    const resolvedId = this.resolveIdCollision(requestedId, existingIds);
    return { newId: resolvedId, idChanged: true, collision: false };
  }

  /**
   * Check if there are actual changes between existing item and updates.
   * Ignores protected fields (uuid, created_at, timestamp).
   */
  private hasChanges(existingItem: CslItem, updates: Partial<CslItem>, newId: string): boolean {
    if (newId !== existingItem.id) return true;

    for (const [key, value] of Object.entries(updates)) {
      if (key === "id") continue;
      if (key === "custom") {
        if (this.hasCustomFieldChanges(existingItem.custom, value as CslItem["custom"])) {
          return true;
        }
        continue;
      }
      if (!isEqual(existingItem[key as keyof CslItem], value)) return true;
    }
    return false;
  }

  /**
   * Check if custom fields have changes (excluding protected fields).
   */
  private hasCustomFieldChanges(existing: CslItem["custom"], updates: CslItem["custom"]): boolean {
    if (updates === undefined) return false;
    if (!isPlainObject(updates)) return true; // rejected by validation
    for (const [key, value] of Object.entries(updates)) {
      if (PROTECTED_CUSTOM_FIELDS.has(key)) continue;
      if (!isEqual(existing?.[key], value)) return true;
    }
    return false;
  }

  /**
   * Build the updated CslItem, preserving uuid and created_at. Removed fields lose their key.
   */
  private buildUpdatedItem(
    existingItem: CslItem,
    updates: Partial<CslItem>,
    newId: string
  ): CslItem {
    const updated = withoutUndefined({ ...existingItem, ...updates, id: newId });
    updated.type = updates.type ?? existingItem.type;

    if (updates.custom !== undefined && !isPlainObject(updates.custom)) {
      return updated; // keep the bad value as is, so that validation reports it
    }

    updated.custom = withoutUndefined({
      ...existingItem.custom,
      ...updates.custom,
      uuid: existingItem.custom?.uuid || "",
      created_at: existingItem.custom?.created_at || new Date().toISOString(),
      timestamp: new Date().toISOString(),
    });
    return updated;
  }

  /**
   * Remove a reference from all indices.
   */
  private removeFromIndices(ref: Reference): void {
    this.uuidIndex.delete(ref.getUuid());
    this.idIndex.delete(ref.getId());

    const doi = ref.getDoi();
    if (doi) {
      this.doiIndex.delete(doi);
    }

    const pmid = ref.getPmid();
    if (pmid) {
      this.pmidIndex.delete(pmid);
    }

    const isbn = ref.getIsbn();
    if (isbn) {
      this.isbnIndex.delete(isbn);
    }
  }

  /**
   * Generate an alphabetic suffix for ID collision resolution.
   * 0 -> 'a', 1 -> 'b', ..., 25 -> 'z', 26 -> 'aa', etc.
   */
  private generateSuffix(index: number): string {
    const alphabet = "abcdefghijklmnopqrstuvwxyz";
    let suffix = "";
    let n = index;

    do {
      suffix = alphabet[n % 26] + suffix;
      n = Math.floor(n / 26) - 1;
    } while (n >= 0);

    return suffix;
  }

  /**
   * Resolve ID collision by appending alphabetic suffix.
   */
  private resolveIdCollision(baseId: string, existingIds: Set<string>): string {
    if (!existingIds.has(baseId)) {
      return baseId;
    }

    let index = 0;
    let newId: string;

    do {
      const suffix = this.generateSuffix(index);
      newId = `${baseId}${suffix}`;
      index++;
    } while (existingIds.has(newId));

    return newId;
  }
}
