import { existsSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import {
  type BackupEntry,
  type BackupSettings,
  backupLibraryFile,
  getLibraryBackupDirectory,
  listBackups,
} from "../utils/backup";
import { writeFileAtomic } from "../utils/file";
import { computeFileHash, computeHash } from "../utils/hash";
import { reportWarning } from "../utils/warnings";
import {
  assertReadableCslJson,
  isReadableCslJson,
  parseCslJson,
  parseLibraryFile,
} from "./csl-json/parser";
import { serializeCslJson } from "./csl-json/serializer";
import type { CslItem } from "./csl-json/types";
import type {
  FindOptions,
  ILibrary,
  LibraryDraft,
  RemoveOptions,
  RemoveResult,
  UpdateOptions,
  UpdateResult,
} from "./library-interface.js";
import {
  LibraryPathError,
  createLibraryFile,
  reportOldVersionsOnce,
  withLibraryLock,
} from "./library-lock";
import { ReferenceCollection } from "./reference-collection";
import {
  LibrarySaveError,
  deleteStaleTemporaryFiles,
  replaceLibraryFile,
} from "./replace-library-file";

// Re-export types from library-interface for backward compatibility
export type {
  FindOptions,
  IdentifierType,
  ILibrary,
  LibraryDraft,
  UpdateOptions,
  UpdateResult,
} from "./library-interface.js";

/**
 * Options for loading a library.
 */
export interface LibraryLoadOptions {
  /** Back up the file before each save. No backups are made when omitted. */
  backup?: BackupSettings & { enabled?: boolean };
  /**
   * Ends the waiting of `write()`, for example on Ctrl+C: a change that is not being written yet is
   * not made. Without it, `write()` cannot be interrupted.
   */
  signal?: AbortSignal;
}

/** How often a write starts again because another program has changed the library */
const MAX_RESTARTS = 5;
/** How long to wait for a library that cannot be read: a sync client may be replacing it */
const UNREADABLE_TIMEOUT_MS = 2000;
const UNREADABLE_RETRY_MS = 100;
/** Another process is renaming the file at this moment (Windows, and its drives in WSL) */
const TRANSIENT_READ_ERRORS = new Set(["EPERM", "EBUSY", "EACCES"]);

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const reasonOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The library file is missing, damaged, or cannot be read, so a change has nothing to start from. */
class UnreadableLibraryError extends Error {}

/** @returns undefined if there is no file */
async function readFileIfExists(filePath: string): Promise<Buffer | undefined> {
  const deadline = performance.now() + UNREADABLE_TIMEOUT_MS;
  while (true) {
    try {
      return await readFile(filePath);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "";
      if (code === "ENOENT") return undefined;
      if (!TRANSIENT_READ_ERRORS.has(code) || performance.now() >= deadline) throw error;
      await sleep(UNREADABLE_RETRY_MS);
    }
  }
}

/**
 * The content of the library file for these items. Checked as written, the way reading the file
 * checks it: a value such as a Date passes a check of the items, but is written as a text that
 * reading rejects (#142).
 * @throws CslValidationError if the content could not be read back from a file
 */
function serializeValid(items: CslItem[]): string {
  const content = serializeCslJson(items);
  assertReadableCslJson(content, {
    heading: "Refusing to save a library that could not be read back",
  });
  return content;
}

/**
 * Library manager for CSL-JSON references. Change it with `write()`.
 *
 * `add()`, `update()`, `remove()`, `save()` and `reload()` do not know the lock between processes.
 * Only the HTTP server and tests still use them; they go together with it (ADR-018, step 3b).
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
  // Known also if no backups are made
  private backupDirectory: string | undefined;
  private signal: AbortSignal = new AbortController().signal;
  // By a write of this object: then nobody can have used it with an older version
  private isNewFile = false;
  // By the warning that the library is missing
  private hasNamedBackup = false;
  // See ReferenceCollection. Collected over all reads, as callers may still have items of each
  private generatedUuids = new Map<string, string>();
  // Backup problems already written to stderr; cleared when they are over
  private loggedBackupProblems = new Set<"backup" | "deletion">();

  private constructor(filePath: string) {
    this.filePath = filePath;
    this.collection = new ReferenceCollection([]);
  }

  /**
   * Load library from file. Reads only: if there is no file, the library is empty, and the first
   * `write()` creates the file.
   *
   * If there are backups, a warning says that a missing library is not new, and the error for a
   * damaged one names the newest.
   */
  static async load(filePath: string, options: LibraryLoadOptions = {}): Promise<Library> {
    const library = new Library(filePath);
    const { backup, signal } = options;
    library.backupDirectory = backup?.directory;
    if (backup && backup.enabled !== false) library.backupSettings = backup;
    if (signal) library.signal = signal;
    await library.loadFile();
    return library;
  }

  private async loadFile(): Promise<void> {
    try {
      const content = await readFileIfExists(this.filePath);
      if (content) this.replaceMemory(content);
      else this.warnIfNotNew();
    } catch (error) {
      const backup = this.describeNewestBackup();
      // Its type stays, as callers look at it
      if (backup && error instanceof Error) error.message += `\n${backup}`;
      throw error;
    }
  }

  private warnIfNotNew(): void {
    const backup = this.describeNewestBackup();
    if (!backup) return;
    this.hasNamedBackup = true;
    reportWarning(
      `The library ${this.filePath} does not exist, but it has backups. It is treated as empty.\n${backup}`
    );
  }

  /** @returns undefined if there is none */
  private describeNewestBackup(): string | undefined {
    try {
      const newest = this.listBackups()[0];
      if (!newest) return undefined;
      return `The newest backup of this library, from ${new Date(newest.time).toLocaleString()}: ${newest.path}`;
    } catch {
      return undefined; // Reading must not fail because of the backups
    }
  }

  /** Take over the content of the file. */
  private replaceMemory(content: Buffer): void {
    const { items, hash, generatedUuids } = parseLibraryFile(content, this.filePath);
    for (const [uuid, id] of generatedUuids) this.generatedUuids.set(uuid, id);
    this.collection = new ReferenceCollection(items, this.generatedUuids);
    this.currentHash = hash;
    this.dirty = false;
    this.reloadDeferred = false;
  }

  /**
   * Change the library and save it, under the lock that all `ref` processes share (ADR-018).
   *
   * The change is made to a copy of the current file. Only when that is saved, it becomes the
   * content in memory. So a failed change leaves no trace, and nobody's saved changes get lost.
   * Changes made with `add()`, `update()` or `remove()` that were not saved are discarded.
   *
   * Writes of this process run one after another. A change must not wait for another write.
   *
   * @param change - Synchronous. It can run more than once, see `ILibrary.write()`
   * @returns What `change` returned
   * @throws LibraryLockUnavailableError, LibraryLockTimeoutError, LibrarySaveError
   * @throws whatever `change` throws, and the reason of the `signal` given to `load()`
   */
  async write<T>(change: (draft: LibraryDraft) => T): Promise<T> {
    return this.enqueue(() => this.writeWhenReadable(change));
  }

  /** A library that cannot be read is tried again without the lock, so that others can go on. */
  private async writeWhenReadable<T>(change: (draft: LibraryDraft) => T): Promise<T> {
    let deadline: number | undefined;
    while (true) {
      this.signal.throwIfAborted();
      try {
        this.createFileIfNew();
        return await this.writeUnderLock(change);
      } catch (error) {
        const isUnreadable =
          error instanceof UnreadableLibraryError || error instanceof LibraryPathError;
        if (!isUnreadable) throw error;
        deadline ??= performance.now() + UNREADABLE_TIMEOUT_MS;
        if (performance.now() >= deadline) throw this.createUnreadableError(error);
        await sleep(UNREADABLE_RETRY_MS);
      }
    }
  }

  /** Steps 1 to 8 of ADR-018, section 1. */
  private async writeUnderLock<T>(change: (draft: LibraryDraft) => T): Promise<T> {
    const { signal } = this;
    let directoryOfFirstWrite: string | undefined;
    const result = await withLibraryLock(
      this.filePath,
      { signal },
      async (realPath, lockDirectory) => {
        for (let restarts = 0; restarts <= MAX_RESTARTS; restarts++) {
          signal.throwIfAborted();
          const { content, hash } = this.readCurrent(realPath);

          const draft = this.collection.copy();
          const result = change(draft);
          if (result instanceof Promise) {
            throw new TypeError("A change to the library must be synchronous");
          }
          if (!draft.isChanged()) return result;
          const newContent = serializeValid(draft.getAll());

          // After validation, so that a refused change leaves the backups alone
          this.backupBeforeWrite(content);
          if (await replaceLibraryFile(realPath, newContent, hash, signal)) {
            this.commit(draft, newContent);
            deleteStaleTemporaryFiles(realPath);
            if (!this.isNewFile) directoryOfFirstWrite = lockDirectory;
            return result;
          }
        }
        throw new LibrarySaveError(
          this.filePath,
          "another program changes it again and again. Try again later"
        );
      }
    );
    if (directoryOfFirstWrite) reportOldVersionsOnce(directoryOfFirstWrite);
    return result;
  }

  /** Read the file, and make it the content in memory if it is not. */
  private readCurrent(realPath: string): { content: Buffer; hash: string } {
    try {
      const content = readFileSync(realPath);
      const hash = computeHash(content);
      if (hash !== this.currentHash || this.dirty) this.replaceMemory(content);
      return { content, hash };
    } catch (error) {
      throw new UnreadableLibraryError(reasonOf(error), { cause: error });
    }
  }

  /** The draft is saved: now it becomes the content in memory. */
  private commit(draft: ReferenceCollection, content: string): void {
    this.collection = draft;
    this.currentHash = computeHash(content);
    // These are in the file now
    for (const uuid of this.generatedUuids.keys()) {
      if (draft.hasUuid(uuid)) this.generatedUuids.delete(uuid);
    }
  }

  private createFileIfNew(): void {
    if (existsSync(this.filePath) || this.isExpectedToExist()) return;
    try {
      if (createLibraryFile(this.filePath)) this.isNewFile = true;
    } catch (error) {
      throw new LibrarySaveError(this.filePath, error);
    }
  }

  /** A missing library is new only if nothing speaks against it. */
  private isExpectedToExist(): boolean {
    return this.currentHash !== null || this.listBackups().length > 0;
  }

  private listBackups(): BackupEntry[] {
    if (!this.backupDirectory) return [];
    return listBackups(getLibraryBackupDirectory(this.filePath, this.backupDirectory));
  }

  private createUnreadableError(error: Error): Error {
    const lines = [
      `Cannot write to the library ${this.filePath}, because it cannot be read: ${error.message}`,
      "Nothing was changed.",
    ];
    const backup = this.describeNewestBackup();
    if (backup && !this.hasNamedBackup) lines.push(backup);
    if (!existsSync(this.filePath)) {
      lines.push("To start with an empty library instead, create this file with the content []");
    }
    return new Error(lines.join("\n"), { cause: error });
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
    const content = serializeValid(items);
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
  private backupBeforeWrite(content?: Buffer): void {
    if (!this.backupSettings) return;
    try {
      const result = backupLibraryFile(this.filePath, this.backupSettings, {
        ...(content && { content }),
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
