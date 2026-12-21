import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { type BackupSettings, backupLibraryFile } from "../utils/backup";
import { writeFileAtomic } from "../utils/file";
import { computeFileHash, computeHash } from "../utils/hash";
import { reportWarning } from "../utils/warnings";
import { isReadableCslJson, parseCslJson, readCslJson } from "./csl-json/parser";
import { serializeCslJson, writeCslJson } from "./csl-json/serializer";
import type { CslItem } from "./csl-json/types";
import { validateCslJson } from "./csl-json/validator";
import type {
  FindOptions,
  ILibrary,
  RemoveOptions,
  RemoveResult,
  UpdateOptions,
  UpdateResult,
} from "./library-interface.js";
import { ReferenceCollection } from "./reference-collection";

// Re-export types from library-interface for backward compatibility
export type {
  FindOptions,
  IdentifierType,
  ILibrary,
  UpdateOptions,
  UpdateResult,
} from "./library-interface.js";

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
  private collection: ReferenceCollection;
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

  private constructor(filePath: string, items: CslItem[]) {
    this.filePath = filePath;
    this.collection = new ReferenceCollection(items);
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
    const items = this.collection.getAll();
    const changeCount = this.changeCount;
    this.pendingSaves++;
    await this.enqueue(async () => {
      try {
        await this.writeItems(items);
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
  private async writeItems(items: CslItem[]): Promise<void> {
    validateCslJson(items, { heading: "Refusing to save a library that could not be read back" });
    const content = serializeCslJson(items);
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

    this.collection = new ReferenceCollection(items);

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
    const added = this.collection.add(item);
    this.markChanged();
    return added;
  }

  /**
   * Remove a reference by citation ID or UUID.
   * @param identifier - The citation ID or UUID of the reference to remove
   * @param options - Remove options (byUuid to use UUID lookup)
   * @returns Remove result with removed status and the removed item
   */
  async remove(identifier: string, options: RemoveOptions = {}): Promise<RemoveResult> {
    const result = this.collection.remove(identifier, options);
    if (result.removed) this.markChanged();
    return result;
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
    const result = this.collection.update(identifier, updates, options);
    if (result.updated) this.markChanged();
    return result;
  }

  /**
   * Find a reference by citation ID or UUID.
   * @param identifier - The citation ID or UUID of the reference to find
   * @param options - Find options (byUuid to use UUID lookup)
   * @returns The CSL item if found, undefined otherwise
   */
  async find(identifier: string, options: FindOptions = {}): Promise<CslItem | undefined> {
    return this.collection.find(identifier, options);
  }

  /**
   * Get all references
   */
  async getAll(): Promise<CslItem[]> {
    return this.collection.getAll();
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
}
