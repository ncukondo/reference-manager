import { randomUUID } from "node:crypto";
import {
  closeSync,
  fchmodSync,
  fchownSync,
  fstatSync,
  fsyncSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { computeHash } from "../utils/hash";

/**
 * Replaces the library file at the end of a write: steps 5 to 7 of ADR-018, section 1. Call it only
 * under the lock of the library.
 */

/** How long a refused rename is tried again */
const RENAME_TIMEOUT_MS = 2000;
const RENAME_RETRY_MS = 20;
/** On Windows, and on its drives in WSL, while another program has the file open */
const REFUSED_RENAME_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);

/** An older temporary file was left by a process that was killed */
const STALE_TEMPORARY_FILE_MS = 24 * 60 * 60 * 1000;
/** Like those of `createLibraryFile()` */
const TEMPORARY_SUFFIX = /^\.[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\.tmp$/;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const codeOf = (error: unknown) => (error as NodeJS.ErrnoException | undefined)?.code;

/** The new content could not be written. The library is as it was. */
export class LibrarySaveError extends Error {
  constructor(libraryPath: string, cause: unknown) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    super(`Cannot save the library ${libraryPath}: ${reason}. The library was not changed.`, {
      cause,
    });
    this.name = "LibrarySaveError";
  }
}

/**
 * Replace the content of the library if it is still the expected one.
 *
 * @param realPath - Path without symbolic links, as they would be replaced
 * @param expectedHash - Hash of the content that the new one is based on
 * @param signal - Ends the repeated attempts to rename. Without them, nothing is interrupted
 * @returns false if the library was changed by another program. It is not replaced then
 * @throws {LibrarySaveError}
 * @throws the reason of `signal`
 */
export async function replaceLibraryFile(
  realPath: string,
  content: string,
  expectedHash: string,
  signal: AbortSignal
): Promise<boolean> {
  const temporaryPath = `${realPath}.${randomUUID()}.tmp`;
  try {
    // A missing library is one that was changed
    const library = statSync(realPath, { throwIfNoEntry: false });
    if (!library) return false;
    attempt(realPath, () => writeTemporaryFile(temporaryPath, content, library));

    const deadline = performance.now() + RENAME_TIMEOUT_MS;
    while (true) {
      // Immediately before the rename, as other programs do not know the lock
      if (!holdsContent(realPath, expectedHash)) return false;
      if (tryRename(temporaryPath, realPath, performance.now() < deadline)) return true;
      await sleep(RENAME_RETRY_MS);
      signal.throwIfAborted();
    }
  } finally {
    // It is gone after a successful rename
    deleteIfPossible(temporaryPath);
  }
}

function attempt<T>(libraryPath: string, action: () => T): T {
  try {
    return action();
  } catch (error) {
    throw new LibrarySaveError(libraryPath, error);
  }
}

/** @returns false if the rename was refused and can be tried again */
function tryRename(temporaryPath: string, realPath: string, canRetry: boolean): boolean {
  try {
    renameSync(temporaryPath, realPath);
    return true;
  } catch (error) {
    if (canRetry && REFUSED_RENAME_CODES.has(codeOf(error) ?? "")) return false;
    throw new LibrarySaveError(realPath, error);
  }
}

function writeTemporaryFile(
  path: string,
  content: string,
  library: { mode: number; uid: number; gid: number }
): void {
  // Nobody else can read it before it has the owner and mode of the library
  const file = openSync(path, "wx", 0o600);
  try {
    writeFileSync(file, content);
    if (process.platform !== "win32") {
      const { uid, gid } = fstatSync(file);
      if (uid !== library.uid || gid !== library.gid) {
        ignoreIfNotPermitted(() => fchownSync(file, library.uid, library.gid));
      }
      ignoreIfNotPermitted(() => fchmodSync(file, library.mode & 0o7777));
    }
    fsyncSync(file);
  } finally {
    closeSync(file);
  }
}

/** Only root can give files away, and some file systems have no owners and modes */
function ignoreIfNotPermitted(action: () => void): void {
  try {
    action();
  } catch (error) {
    const isRoot = process.getuid?.() === 0;
    const code = codeOf(error) ?? "";
    if (code !== "ENOSYS" && (isRoot || !["EINVAL", "EPERM"].includes(code))) throw error;
  }
}

/**
 * Whether the library still has this content. Size and times can stay the same when a sync client
 * replaces it, hence the hash. They show that it changed while it was read.
 */
function holdsContent(path: string, hash: string): boolean {
  try {
    const before = describeState(path);
    const content = readFileSync(path);
    return computeHash(content) === hash && describeState(path) === before;
  } catch {
    // Missing, or being replaced. Reading the library again will tell
    return false;
  }
}

function describeState(path: string): string {
  const { ino, size, mtimeNs, ctimeNs } = statSync(path, { bigint: true });
  return `${ino}:${size}:${mtimeNs}:${ctimeNs}`;
}

/** Delete what killed processes have left beside the library. Errors do not matter. */
export function deleteStaleTemporaryFiles(realPath: string): void {
  const directory = dirname(realPath);
  const name = basename(realPath);
  try {
    for (const file of readdirSync(directory)) {
      if (!file.startsWith(name) || !TEMPORARY_SUFFIX.test(file.slice(name.length))) continue;
      const path = join(directory, file);
      const stats = statSync(path, { throwIfNoEntry: false });
      if (stats && Date.now() - stats.mtimeMs > STALE_TEMPORARY_FILE_MS) deleteIfPossible(path);
    }
  } catch {
    // They do no harm
  }
}

function deleteIfPossible(path: string): void {
  try {
    rmSync(path, { force: true });
  } catch {
    // For example, a virus scanner has it open. It is deleted a day later
  }
}
