/**
 * Move a conflict copy out of the synced folder (ADR-019, section 4).
 */

import { chmod, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { getLibraryBackupDirectory } from "../../utils/backup";
import { computeHash } from "../../utils/hash";
import type { ConflictCopy } from "./find";

/** The copy is not the one that was listed: someone changed or replaced it meanwhile. */
export class ConflictCopyChangedError extends Error {}

/** Folder in the library's backup directory */
export const SET_ASIDE_FOLDER = "conflict-copies";
const SET_ASIDE_FILE_PATTERN = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(\d{3})Z-.+\.gz$/;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface SetAsideOptions {
  libraryPath: string;
  /** `backup.directory` */
  backupDirectory: string;
  /** `backup.max_age_days`: older copies that were set aside are deleted */
  maxAgeDays: number;
  now?: number;
}

function parseTime(fileName: string): number | undefined {
  const match = SET_ASIDE_FILE_PATTERN.exec(fileName);
  if (!match) return undefined;
  const [, year, month, day, hour, minute, second, ms] = match;
  return Date.parse(`${year}-${month}-${day}T${hour}:${minute}:${second}.${ms}Z`);
}

async function deleteExpired(folder: string, maxAgeDays: number, now: number): Promise<void> {
  for (const fileName of await readdir(folder)) {
    const time = parseTime(fileName);
    if (time !== undefined && now - time > maxAgeDays * DAY_MS) {
      await rm(join(folder, fileName), { force: true }).catch(() => {});
    }
  }
}

async function readHash(path: string): Promise<{ content: Buffer; hash: string }> {
  const content = await readFile(path);
  return { content, hash: computeHash(content) };
}

/**
 * Compress the copy into `conflict-copies/` of the library's backup directory, then delete it. The
 * sync client passes the deletion on, so other computers no longer see the copy.
 *
 * @returns where the copy is now
 * @throws ConflictCopyChangedError if the file is no longer the copy that was listed; it is kept
 * @throws if it cannot be stored or deleted; it is kept then too, and a stored file is removed
 */
export async function setAsideConflictCopy(
  copy: ConflictCopy,
  options: SetAsideOptions
): Promise<{ path: string }> {
  const now = options.now ?? Date.now();
  const changed = () =>
    new ConflictCopyChangedError(
      `${copy.name} has changed since it was listed. It was kept; run the command again.`
    );

  const { content, hash } = await readHash(copy.path);
  if (hash !== copy.hash) throw changed();

  const folder = join(
    getLibraryBackupDirectory(options.libraryPath, options.backupDirectory),
    SET_ASIDE_FOLDER
  );
  await mkdir(folder, { recursive: true });
  const timestamp = new Date(now).toISOString().replace(/[-:.]/g, "");
  const path = join(folder, `${timestamp}-${copy.name}.gz`);
  const temporaryPath = `${path}.${process.pid}.tmp`;
  try {
    await writeFile(temporaryPath, gzipSync(content), { mode: 0o600 });
    await chmod(temporaryPath, 0o600);
    await rename(temporaryPath, path);
  } catch (error) {
    await rm(temporaryPath, { force: true }).catch(() => {});
    throw error;
  }

  // Deleted only if still the content stored. The rest of the time a sync client could replace it
  try {
    if ((await readHash(copy.path)).hash !== hash) throw changed();
    await rm(copy.path);
  } catch (error) {
    await rm(path, { force: true }).catch(() => {});
    throw error;
  }

  await deleteExpired(folder, options.maxAgeDays, now).catch(() => {});
  return { path };
}
