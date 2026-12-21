import { isAbsolute, join } from "node:path";
import { computeHash } from "../../utils/hash";
import { getAccountHome } from "./account-home";

/**
 * Overrides the lock directory. Set in only one of two processes, it silently removes the
 * protection, as they then use different locks.
 */
export const LOCK_DIR_VARIABLE = "REFERENCE_MANAGER_LOCK_DIR";

/**
 * The directory of the lock files, the same for every process of this account.
 * @throws if it cannot be determined
 */
export function getLockDirectory(): string {
  const directory = process.env[LOCK_DIR_VARIABLE];
  if (!directory) return join(getAccountHome(), ".reference-manager", "locks");
  // On Windows, \locks is absolute for Node, but depends on the current drive
  const dependsOnDrive = process.platform === "win32" && /^[\\/](?![\\/])/.test(directory);
  if (!isAbsolute(directory) || dependsOnDrive) {
    throw new Error(`${LOCK_DIR_VARIABLE} must be an absolute path, not "${directory}"`);
  }
  return directory;
}

/**
 * The lock file of a library: one of 256, so that they do not accumulate. Two libraries with the
 * same one only wait for each other.
 *
 * Never change this: versions with different names would not protect the library from each other.
 * That already holds for characters whose lower case only a newer Unicode version knows, as it
 * comes with Node or Bun. Those are too rare to matter.
 *
 * @param realPath - Path without symbolic links
 */
export function getLockFileName(realPath: string): string {
  // Some file systems ignore case or the Unicode form
  const hash = computeHash(realPath.normalize("NFC").toLowerCase());
  return `library-${hash.slice(0, 2)}.sqlite`;
}
