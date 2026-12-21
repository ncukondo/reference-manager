import { randomUUID } from "node:crypto";
import {
  closeSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readlinkSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";

/**
 * Create an empty library if there is no file yet: only an existing one has a real path, and with
 * it a lock. Never replaces a file, also not one that another process creates in the meantime.
 *
 * @returns whether this call created it
 * @throws if it cannot be created, or if the path is a symbolic link to a missing file
 */
export function createLibraryFile(libraryPath: string): boolean {
  if (exists(libraryPath)) return false;
  mkdirSync(dirname(libraryPath), { recursive: true });

  // The name appears only when the content is complete, whenever the process or the disk fails
  const temporaryPath = `${libraryPath}.${randomUUID()}.tmp`;
  writeNewFile(temporaryPath);
  try {
    linkSync(temporaryPath, libraryPath);
    return true;
  } catch (error) {
    if (isExistsError(error)) return false;
    return createWithoutLink(libraryPath);
  } finally {
    deleteIfPossible(temporaryPath);
  }
}

/**
 * For file systems without hard links, such as exFAT. A process that is killed between creating
 * and filling the file leaves it empty. The alternative, a rename, could replace a library that
 * another process has just created and filled, which is worse.
 */
function createWithoutLink(libraryPath: string): boolean {
  try {
    writeNewFile(libraryPath);
    return true;
  } catch (error) {
    if (isExistsError(error)) return false;
    throw error;
  }
}

/** Create a file with an empty library. Leaves no file behind if that fails. */
function writeNewFile(path: string): void {
  const file = openSync(path, "wx");
  let isComplete = false;
  try {
    writeFileSync(file, "[]");
    fsyncSync(file);
    isComplete = true;
  } finally {
    closeSync(file);
    if (!isComplete) deleteIfPossible(path);
  }
}

/** The library exists already. On Windows, a virus scanner can have the temporary file open */
function deleteIfPossible(path: string): void {
  try {
    rmSync(path, { force: true });
  } catch {
    // A temporary file that stays does no harm
  }
}

function isExistsError(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === "EEXIST";
}

function exists(libraryPath: string): boolean {
  if (statSync(libraryPath, { throwIfNoEntry: false })) return true;
  if (!lstatSync(libraryPath, { throwIfNoEntry: false })) return false;
  // Neither replace the link nor create the target: the disk with the real library may be missing
  throw new Error(
    `The library ${libraryPath} is a symbolic link to ${readlinkSync(libraryPath)}, which does not exist`
  );
}
