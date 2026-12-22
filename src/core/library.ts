import { existsSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import {
  type BackupEntry,
  type BackupSettings,
  backupLibraryFile,
  getLibraryBackupDirectory,
  listBackups,
} from "../utils/backup";
import { computeHash } from "../utils/hash";
import { reportWarning } from "../utils/warnings";
import { assertReadableCslJson, isReadableCslJson, parseLibraryFile } from "./csl-json/parser";
import { serializeCslJson } from "./csl-json/serializer";
import type { CslItem } from "./csl-json/types";
import type { FileSteps, FindOptions, LibraryDraft } from "./library-interface.js";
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
  FileSteps,
  FindOptions,
  FoundAgain,
  IdentifierType,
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

/** Problems of the file system in words: Node's messages name the system call (#160) */
const READ_PROBLEMS: Record<string, string> = {
  EISDIR: "it is a folder, not a file",
  ENOTDIR: "a part of its path is a file, not a folder",
  EACCES: "permission denied",
  EPERM: "permission denied",
  EBUSY: "it is in use by another program",
  ELOOP: "a symbolic link leads back to itself",
  EIO: "the drive reported an error",
};

/** Puts a file system error that reading the library gave in words. Its type and code stay. */
function describeReadError(error: unknown, filePath: string): void {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  if (!(error instanceof Error) || typeof code !== "string") return;
  const problem = READ_PROBLEMS[code] ?? `system error ${code}`;
  error.message = `Cannot read the library ${filePath}: ${problem}`;
}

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
 * Library manager for CSL-JSON references: read it, and change it with `write()`.
 */
export class Library {
  private filePath: string;
  private collection: ReferenceCollection;
  private currentHash: string | null = null;
  // Writes run one at a time, in the order they were requested. See enqueue().
  private queue: Promise<unknown> = Promise.resolve();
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
  private repeatedUuids: ReadonlySet<string> = new Set();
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
      describeReadError(error, this.filePath);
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
    this.collection = new ReferenceCollection(items, this.generatedUuids, this.repeatedUuids);
    this.repeatedUuids = this.collection.getRepeatedUuids();
    this.currentHash = hash;
  }

  /**
   * Change the library and save it, under the lock that all `ref` processes share (ADR-018).
   *
   * The change is made to a copy of the current file. Only when that is saved, it becomes the
   * content in memory. So a failed change leaves no trace, and nobody's saved changes get lost.
   *
   * Writes of this process run one after another. A change must not wait for another write.
   *
   * When this resolves, the change is in the file. If it rejects, nothing was changed, neither in
   * the file nor in memory, unless the error comes from `steps.afterSave`.
   *
   * @param change - Gets the current content of the file. It must be synchronous, and it can run
   *   more than once, so it must compute everything from the draft again and collect its results
   *   in new variables
   * @param steps - Steps on files around the save, under the lock; see `FileSteps`
   * @returns What `change` returned
   * @throws LibraryLockUnavailableError, LibraryLockTimeoutError, LibrarySaveError
   * @throws whatever `change` or a step throws, and the reason of the `signal` given to `load()`
   */
  async write<T>(change: (draft: LibraryDraft) => T, steps: FileSteps<T> = {}): Promise<T> {
    return this.enqueue(() => this.writeWhenReadable(change, steps));
  }

  /** A library that cannot be read is tried again without the lock, so that others can go on. */
  private async writeWhenReadable<T>(
    change: (draft: LibraryDraft) => T,
    steps: FileSteps<T>
  ): Promise<T> {
    let deadline: number | undefined;
    while (true) {
      this.signal.throwIfAborted();
      try {
        this.createFileIfNew();
        return await this.writeUnderLock(change, steps);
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

  /** Steps 1 to 8 of ADR-018, section 1, with the steps on files of section 4. */
  private async writeUnderLock<T>(
    change: (draft: LibraryDraft) => T,
    steps: FileSteps<T>
  ): Promise<T> {
    let directoryOfFirstWrite: string | undefined;
    const result = await withLibraryLock(
      this.filePath,
      { signal: this.signal },
      async (realPath, lockDirectory) => {
        let isPrepared = false;
        const prepare = async (result: T) => {
          if (isPrepared) return;
          await steps.beforeSave?.(result);
          isPrepared = true;
        };
        let saved: { result: T; isWritten: boolean };
        try {
          saved = await this.saveChange(realPath, change, prepare);
        } catch (error) {
          // Its own failures are for the caller of write() to deal with
          if (isPrepared) await steps.undo?.().catch(() => {});
          throw error;
        }
        if (saved.isWritten && !this.isNewFile) directoryOfFirstWrite = lockDirectory;
        await steps.afterSave?.(saved.result);
        return saved.result;
      }
    );
    if (directoryOfFirstWrite) reportOldVersionsOnce(directoryOfFirstWrite);
    return result;
  }

  /**
   * Apply the change to the current file and save it, starting again if another program changes
   * the file meanwhile. Call only under the lock.
   * @param prepare - Runs after each run of `change`, before anything is saved
   */
  private async saveChange<T>(
    realPath: string,
    change: (draft: LibraryDraft) => T,
    prepare: (result: T) => Promise<void>
  ): Promise<{ result: T; isWritten: boolean }> {
    const { signal } = this;
    for (let restarts = 0; restarts <= MAX_RESTARTS; restarts++) {
      signal.throwIfAborted();
      const { content, hash } = this.readCurrent(realPath);

      const draft = this.collection.copy(hash);
      const result = change(draft);
      if (result instanceof Promise) {
        throw new TypeError("A change to the library must be synchronous");
      }
      await prepare(result);
      if (!draft.isChanged()) return { result, isWritten: false };
      const newContent = serializeValid(draft.getAll());

      // After validation, so that a refused change leaves the backups alone
      this.backupBeforeWrite(content);
      if (await replaceLibraryFile(realPath, newContent, hash, signal)) {
        this.commit(draft, newContent);
        deleteStaleTemporaryFiles(realPath);
        return { result, isWritten: true };
      }
    }
    throw new LibrarySaveError(
      this.filePath,
      "another program changes it again and again. Try again later"
    );
  }

  /** Read the file, and make it the content in memory if it is not. */
  private readCurrent(realPath: string): { content: Buffer; hash: string } {
    try {
      const content = readFileSync(realPath);
      const hash = computeHash(content);
      if (hash !== this.currentHash) this.replaceMemory(content);
      return { content, hash };
    } catch (error) {
      throw new UnreadableLibraryError(reasonOf(error), { cause: error });
    }
  }

  /** The draft is saved: now it becomes the content in memory. */
  private commit(draft: ReferenceCollection, content: string): void {
    this.collection = draft;
    this.repeatedUuids = draft.getRepeatedUuids();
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

  /** Run a task after all earlier ones have settled, whether or not they succeeded. */
  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const result = this.queue.then(task);
    this.queue = result.catch(() => {});
    return result;
  }

  /**
   * Back up the on-disk file that is about to be overwritten.
   *
   * A failed backup only warns. The write itself is atomic, and an unwritable backup directory
   * should not make the library read-only.
   */
  private backupBeforeWrite(content: Buffer): void {
    if (!this.backupSettings) return;
    try {
      const result = backupLibraryFile(this.filePath, this.backupSettings, {
        content,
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

  /** A lasting problem is written to stderr only once: a command may write many times. */
  private reportBackupProblem(kind: "backup" | "deletion", error: unknown, summary: string): void {
    if (error === undefined) {
      this.loggedBackupProblems.delete(kind);
      return;
    }
    if (this.loggedBackupProblems.has(kind)) return;
    // Node appends the failed call and a file name that differs each time: "EACCES: ..., open '...'"
    const reason = (error instanceof Error ? error.message : String(error)).split(", ")[0];
    const place = `${kind === "backup" ? "to" : "in"} ${this.backupSettings?.directory}`;
    const consequence = kind === "backup" ? ". Continuing without a backup" : "";
    reportWarning(`${summary} ${place}: ${reason}${consequence}`);
    this.loggedBackupProblems.add(kind);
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

  /** See `LibraryDraft.isGeneratedUuid()` */
  isGeneratedUuid(uuid: string): boolean {
    return this.collection.isGeneratedUuid(uuid);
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
