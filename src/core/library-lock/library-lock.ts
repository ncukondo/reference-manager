import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { LOCK_DIR_VARIABLE, getLockDirectory, getLockFileName } from "./lock-place";
import { type LockDatabase, isBusyError, openLockDatabase } from "./sqlite";

/**
 * One lock per library, held by one process at a time during a write (ADR-018, section 2).
 *
 * It is an open write transaction on an empty SQLite file. The operating system releases it when
 * the process ends for any reason, so a lock never has to be judged stale. Never open a lock file
 * in another way or delete it: on Linux and macOS, closing any handle of a file drops the locks
 * that the process has on it.
 */

const RETRY_MIN_MS = 10;
const RETRY_MAX_MS = 30;
const NOTICE_AFTER_MS = 2000;
const TIMEOUT_MS = 30000;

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

/** Another process has kept the lock for too long. */
export class LibraryLockTimeoutError extends Error {
  constructor(timeoutMs: number, lockFile: string, holder: Holder | undefined) {
    const advice = holder
      ? "If that process hangs, end it and try again"
      : `If no other process is writing, that directory may not support file locks: ${CHANGE_DIRECTORY_HINT}`;
    super(
      `Cannot write to the library: ${describeHolder(holder)} has held the lock ${lockFile} for ${timeoutMs / 1000} s. ${advice}.`
    );
    this.name = "LibraryLockTimeoutError";
  }
}

export interface LibraryLock {
  /** The locked library without symbolic links. Write to this path: a link may change meanwhile */
  readonly realPath: string;
  /** Can be called more than once */
  release(): void;
}

export interface LibraryLockOptions {
  /** Longest wait while the same process holds the lock */
  timeoutMs?: number;
  /** Called once if the wait is long. Default: write to stderr */
  onWaiting?: (message: string) => void;
}

/** The process that took the lock last. For messages only, as it can be out of date */
interface Holder {
  pid: number;
  /** When that process started (epoch ms) */
  startedAt: number;
}

/**
 * Databases with an open transaction. Without a reference, garbage collection would close them and
 * drop the lock during the write.
 */
const heldDatabases = new Set<LockDatabase>();

function describeHolder(holder: Holder | undefined): string {
  if (!holder) return "another process";
  return `process ${holder.pid} (started ${new Date(holder.startedAt).toLocaleString()})`;
}

function getHolderFile(lockFile: string): string {
  return lockFile.replace(/\.sqlite$/, ".holder.json");
}

function readHolder(lockFile: string): Holder | undefined {
  try {
    const holder: Partial<Holder> | null = JSON.parse(
      readFileSync(getHolderFile(lockFile), "utf-8")
    );
    if (typeof holder?.pid !== "number" || typeof holder.startedAt !== "number") return undefined;
    return { pid: holder.pid, startedAt: holder.startedAt };
  } catch {
    // Not written yet, or being written
    return undefined;
  }
}

function writeHolder(lockFile: string): void {
  const holder: Holder = { pid: process.pid, startedAt: Math.round(performance.timeOrigin) };
  try {
    writeFileSync(getHolderFile(lockFile), JSON.stringify(holder), { mode: 0o600 });
  } catch {
    // The lock works without it
  }
}

/** @returns false if another connection has the lock */
function tryLock(database: LockDatabase): boolean {
  try {
    database.exec("BEGIN IMMEDIATE");
    return true;
  } catch (error) {
    if (isBusyError(error)) return false;
    throw error;
  }
}

async function waitForLock(
  database: LockDatabase,
  lockFile: string,
  options: LibraryLockOptions
): Promise<void> {
  const {
    timeoutMs = TIMEOUT_MS,
    onWaiting = (message) => void process.stderr.write(`${message}\n`),
  } = options;
  const start = performance.now();
  let holderSince = start;
  let holder: Holder | undefined;
  let isNoticeDue = true;

  while (!tryLock(database)) {
    const now = performance.now();
    const current = readHolder(lockFile);
    if (current && (current.pid !== holder?.pid || current.startedAt !== holder.startedAt)) {
      if (holder) holderSince = now;
      holder = current;
    }
    if (now - holderSince >= timeoutMs) {
      throw new LibraryLockTimeoutError(timeoutMs, lockFile, holder);
    }
    if (isNoticeDue && now - start >= NOTICE_AFTER_MS) {
      isNoticeDue = false;
      onWaiting(`Waiting for ${describeHolder(holder)} to finish writing to the library...`);
    }
    // Random, so that waiting processes do not keep colliding
    const delay = RETRY_MIN_MS + Math.random() * (RETRY_MAX_MS - RETRY_MIN_MS);
    await new Promise((resolve) => setTimeout(resolve, delay));
  }
}

/**
 * Take the lock of a library, waiting for it if necessary. It is not reentrant: a second call in
 * the same process waits like any other.
 *
 * @param libraryPath - An existing file; see `createLibraryFile()`
 * @throws {LibraryLockTimeoutError} if one process keeps the lock for too long
 * @throws {LibraryLockUnavailableError} if locking does not work here
 */
export async function acquireLibraryLock(
  libraryPath: string,
  options: LibraryLockOptions = {}
): Promise<LibraryLock> {
  const realPath = realpathSync.native(libraryPath);
  let directory: string | undefined;
  let database: LockDatabase | undefined;
  try {
    directory = getLockDirectory();
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const lockFile = join(directory, getLockFileName(realPath));
    const opened = openLockDatabase(lockFile);
    database = opened;
    // SQLite's own waiting would block the process
    opened.exec("PRAGMA busy_timeout = 0");
    await waitForLock(opened, lockFile, options);
    heldDatabases.add(opened);
    writeHolder(lockFile);
    return { realPath, release: () => releaseDatabase(opened) };
  } catch (error) {
    database?.close();
    if (error instanceof LibraryLockTimeoutError) throw error;
    throw new LibraryLockUnavailableError(error, directory);
  }
}

function releaseDatabase(database: LockDatabase): void {
  if (!heldDatabases.delete(database)) return;
  try {
    database.exec("ROLLBACK");
  } finally {
    database.close();
  }
}

/** Run an action under the lock of a library. It gets the real path, which it must write to. */
export async function withLibraryLock<T>(
  libraryPath: string,
  action: (realPath: string) => T | Promise<T>,
  options: LibraryLockOptions = {}
): Promise<T> {
  const lock = await acquireLibraryLock(libraryPath, options);
  try {
    return await action(lock.realPath);
  } finally {
    lock.release();
  }
}

/**
 * Create an empty library if there is no file yet: only an existing one has a real path, and with
 * it a lock. Never replaces a file that another process created in the meantime.
 *
 * @returns whether this call created it
 */
export function createLibraryFile(libraryPath: string): boolean {
  mkdirSync(dirname(libraryPath), { recursive: true });
  try {
    writeFileSync(libraryPath, "[]", { flag: "wx" });
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  }
}
