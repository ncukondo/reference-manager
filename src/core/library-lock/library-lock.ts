import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { LOCK_DIR_VARIABLE, getLockDirectory, getLockFileName } from "./lock-place";
import { type LockDatabase, isBusyError, openLockDatabase, tryLock } from "./sqlite";

/**
 * One lock per library, held by one process at a time during a write (ADR-018, section 2).
 *
 * It is an open write transaction on an empty SQLite file. The operating system releases it when
 * the process ends for any reason, so a lock never has to be judged stale. Never open a lock file
 * in another way or delete it: on Linux and macOS, closing any handle of a file drops the locks
 * that the process has on it, and a new file at the same place is another lock.
 */

const RETRY_MIN_MS = 10;
const RETRY_MAX_MS = 30;
const FIRST_NOTICE_MS = 2000;
const NOTICE_INTERVAL_MS = 10000;
const TIMEOUT_MS = 30000;
/** How often a lock file may be replaced while this process waits for it */
const MAX_REPLACEMENTS = 10;

const CHANGE_DIRECTORY_HINT = `set ${LOCK_DIR_VARIABLE} to a writable directory on a local disk, the same for every process that writes the library`;

/** Without a usable lock, reading works and writing does not. */
export class LibraryLockUnavailableError extends Error {
  constructor(cause: unknown, directory?: string) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    const place = directory ? ` in ${directory}` : "";
    super(
      `Cannot write to the library, because the lock against simultaneous writes${place} is not usable: ${reason}. To use another place, ${CHANGE_DIRECTORY_HINT}.`,
      { cause }
    );
    this.name = "LibraryLockUnavailableError";
  }
}

/** The library file is missing or cannot be reached, so it has no lock. */
export class LibraryPathError extends Error {
  readonly code: string | undefined;

  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
    this.name = "LibraryPathError";
    this.code = (cause as NodeJS.ErrnoException | undefined)?.code;
  }
}

/** The lock was not released for too long. */
export class LibraryLockTimeoutError extends Error {
  constructor(timeoutMs: number, lockFile: string, explanation: string) {
    super(
      `Cannot write to the library: the lock ${lockFile} was not released for ${timeoutMs / 1000} s. ${explanation}.`
    );
    this.name = "LibraryLockTimeoutError";
  }
}

export interface LibraryLockOptions {
  /**
   * Ends the waiting, for example on Ctrl+C. Required, because a handler for SIGINT that does not
   * end the process would otherwise let the write happen after the user has given up.
   */
  signal: AbortSignal;
  /** Longest wait without the lock changing hands */
  timeoutMs?: number;
  /** Called from time to time during a long wait. Default: write to stderr */
  onWaiting?: (message: string) => void;
}

/** Who took the lock last. For messages only: it is out of date if the holder could not write it */
interface Holder {
  /** Different each time the lock is taken, also by the same process */
  acquisition: string;
  pid: number;
  /** When that process started (epoch ms) */
  startedAt: number;
}

/**
 * The locks this process holds, with their lock files. Without this reference, garbage collection
 * could close a database and drop the lock during the write.
 */
const heldDatabases = new Map<LockDatabase, string>();
/** When this process last released each lock file */
const releaseTimes = new Map<string, number>();

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function getHolderFile(lockFile: string): string {
  return lockFile.replace(/\.sqlite$/, ".holder.json");
}

function readHolder(lockFile: string): Holder | undefined {
  try {
    const { acquisition, pid, startedAt } = JSON.parse(
      readFileSync(getHolderFile(lockFile), "utf-8")
    ) as Partial<Holder>;
    const isComplete = acquisition && typeof pid === "number" && typeof startedAt === "number";
    return isComplete ? { acquisition, pid, startedAt } : undefined;
  } catch {
    // Not written yet, or being written
    return undefined;
  }
}

function writeHolder(lockFile: string): void {
  const holder: Holder = {
    acquisition: randomUUID(),
    pid: process.pid,
    startedAt: Math.round(performance.timeOrigin),
  };
  try {
    writeFileSync(getHolderFile(lockFile), JSON.stringify(holder), { mode: 0o600 });
  } catch {
    // The lock works without it
  }
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

/** A process that has ended does not hold the lock, whatever the file says */
function describeHolder(holder: Holder | undefined): string | undefined {
  if (!holder || !isRunning(holder.pid)) return undefined;
  const start = new Date(holder.startedAt).toLocaleString();
  return `last known holder: process ${holder.pid}, started ${start}`;
}

function createNotice(waitedMs: number, holder: Holder | undefined): string {
  const seconds = Math.floor(waitedMs / 1000);
  const description = describeHolder(holder);
  const details = description ? `${seconds} s; ${description}` : `${seconds} s`;
  return `Waiting for other writes to the library to finish (${details})...`;
}

function createTimeoutError(
  timeoutMs: number,
  lockFile: string,
  holder: Holder | undefined
): Error {
  const createError = (text: string) => new LibraryLockTimeoutError(timeoutMs, lockFile, text);
  if ([...heldDatabases.values()].includes(lockFile)) {
    return createError(
      "This process holds it itself, which is a bug: a write must not wait for another write"
    );
  }
  const description = describeHolder(holder);
  if (description) {
    return createError(`If the process that holds it hangs, end it and try again (${description})`);
  }
  const directory = dirname(lockFile);
  if (!supportsLocks(directory)) {
    return new LibraryLockUnavailableError("it does not support file locks", directory);
  }
  return createError(
    "Its holder is unknown. Try again when no other process writes to the library"
  );
}

/**
 * Wait until the lock is taken. There is no limit as long as it changes hands.
 * @param tryOnce - Returns undefined if the lock is in use
 */
async function waitForLock<T>(
  lockFile: string,
  tryOnce: () => T | undefined,
  options: LibraryLockOptions
): Promise<T> {
  const {
    signal,
    timeoutMs = TIMEOUT_MS,
    onWaiting = (message) => void process.stderr.write(`${message}\n`),
  } = options;
  const start = performance.now();
  let lastChange = start;
  let nextNotice = start + FIRST_NOTICE_MS;
  let holder: Holder | undefined;

  while (true) {
    const result = tryOnce();
    if (result !== undefined) return result;

    const now = performance.now();
    const current = readHolder(lockFile);
    if (current && current.acquisition !== holder?.acquisition) {
      if (holder) lastChange = now;
      holder = current;
    }
    if (now - lastChange >= timeoutMs) {
      throw createTimeoutError(timeoutMs, lockFile, holder);
    }
    if (now >= nextNotice) {
      nextNotice += NOTICE_INTERVAL_MS;
      onWaiting(createNotice(now - start, holder));
    }
    // Random, so that waiting processes do not keep colliding
    await sleep(RETRY_MIN_MS + Math.random() * (RETRY_MAX_MS - RETRY_MIN_MS));
    signal.throwIfAborted();
  }
}

/** Which file is at a path, without opening it */
function identifyFile(path: string): string | undefined {
  const stats = statSync(path, { bigint: true, throwIfNoEntry: false });
  return stats && `${stats.dev}:${stats.ino}`;
}

/**
 * Some file systems without file locks report that every file is in use. Only then is another
 * directory the right advice: for one process alone, it would remove the protection.
 */
function supportsLocks(directory: string): boolean {
  const file = join(directory, `probe-${randomUUID()}.sqlite`);
  let database: LockDatabase | undefined;
  try {
    database = openLockDatabase(file);
    tryLock(database);
    return true;
  } catch (error) {
    return !isBusyError(error);
  } finally {
    database?.close();
    deleteIfPossible(file);
  }
}

function deleteIfPossible(file: string): void {
  try {
    rmSync(file, { force: true });
  } catch {
    // For example, a virus scanner has it open
  }
}

/** Take the lock. The database is in `heldDatabases` until `releaseLock()`. */
async function takeLock(
  directory: string,
  lockFile: string,
  options: LibraryLockOptions
): Promise<LockDatabase> {
  let database: LockDatabase | undefined;
  let openedFile: string | undefined;
  let replacements = 0;

  /** "In use" can be the answer to any statement and always means to wait */
  const tryOnce = (): LockDatabase | undefined => {
    try {
      if (!database) {
        database = openLockDatabase(lockFile);
        openedFile = identifyFile(lockFile);
      }
      tryLock(database);
      if (openedFile && openedFile === identifyFile(lockFile)) return database;
    } catch (error) {
      if (isBusyError(error)) return undefined;
      throw new LibraryLockUnavailableError(error, directory);
    }
    // A file that was deleted meanwhile excludes nobody any more. Open the new one
    database.close();
    database = undefined;
    if (++replacements < MAX_REPLACEMENTS) return undefined;
    throw new LibraryLockUnavailableError(`${lockFile} is replaced again and again`, directory);
  };

  try {
    try {
      mkdirSync(directory, { recursive: true, mode: 0o700 });
    } catch (error) {
      throw new LibraryLockUnavailableError(error, directory);
    }
    const taken = await waitForLock(lockFile, tryOnce, options);
    heldDatabases.set(taken, lockFile);
    writeHolder(lockFile);
    return taken;
  } catch (error) {
    database?.close();
    throw error;
  }
}

function releaseLock(database: LockDatabase, lockFile: string): void {
  heldDatabases.delete(database);
  releaseTimes.set(lockFile, performance.now());
  // Rolls the transaction back
  database.close();
}

/** Others retry only now and then. Without a pause, a series of writes would leave them no turn. */
async function giveOthersATurn(lockFile: string): Promise<void> {
  const elapsed = performance.now() - (releaseTimes.get(lockFile) ?? Number.NEGATIVE_INFINITY);
  if (elapsed >= 0 && elapsed < RETRY_MAX_MS) await sleep(RETRY_MAX_MS - elapsed);
}

function resolvePath(libraryPath: string): string {
  try {
    return realpathSync.native(libraryPath);
  } catch (error) {
    throw new LibraryPathError(error);
  }
}

/**
 * Run an action under the lock of a library, waiting for the lock if necessary.
 *
 * The action gets the real path of the library and must write to that: a symbolic link may change
 * meanwhile. It also gets the directory of the lock. It must not start or wait for another write,
 * which would wait for this one.
 *
 * After `signal` is aborted, the action does not start any more. An action that is running is not
 * interrupted.
 *
 * @param libraryPath - An existing file; see `createLibraryFile()`
 * @throws {LibraryPathError} if the file is missing
 * @throws {LibraryLockTimeoutError} if the lock is not released for too long
 * @throws {LibraryLockUnavailableError} if locking does not work here
 * @throws the reason of `signal` if it is aborted before the action starts
 */
export async function withLibraryLock<T>(
  libraryPath: string,
  options: LibraryLockOptions,
  action: (realPath: string, lockDirectory: string) => T | Promise<T>
): Promise<T> {
  const { signal } = options;
  signal.throwIfAborted();
  const realPath = resolvePath(libraryPath);
  let directory: string;
  try {
    directory = getLockDirectory();
  } catch (error) {
    throw new LibraryLockUnavailableError(error);
  }
  const lockFile = join(directory, getLockFileName(realPath));

  await giveOthersATurn(lockFile);
  signal.throwIfAborted();
  const database = await takeLock(directory, lockFile, options);
  try {
    // Ctrl+C during the synchronous steps before is only reported in the next turn
    await new Promise((resolve) => setImmediate(resolve));
    signal.throwIfAborted();
    return await action(realPath, directory);
  } finally {
    releaseLock(database, lockFile);
  }
}
