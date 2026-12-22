/**
 * Move a conflict copy out of the synced folder (ADR-019, section 4).
 */

import { chmod, link, mkdir, open, readFile, readdir, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { getLibraryBackupDirectory } from "../../utils/backup";
import { computeHash } from "../../utils/hash";
import type { ConflictCopy } from "./find";

/** The copy is not the one that was listed: someone changed or replaced it meanwhile. */
export class ConflictCopyChangedError extends Error {}

/** Folder in the library's backup directory */
export const SET_ASIDE_FOLDER = "conflict-copies";
const SET_ASIDE_FILE_PATTERN = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(\d{3})Z-.+\.gz$/;
const TEMPORARY_FILE_PATTERN = /\.gz\.\d+\.tmp$/;
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
/** As with backups: the newest are kept whatever their age, so a clock that jumps ahead loses none */
const KEEP_NEWEST = 10;
/** A file dated further ahead than this was set aside while the clock was wrong */
const CLOCK_TOLERANCE_MS = 60 * 1000;
/** A temporary file older than this was left by a process that died */
const STALE_TEMPORARY_FILE_MS = HOUR_MS;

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

/**
 * The files set aside that can be deleted: older than `maxAgeDays`, except the newest 10. Files dated
 * in the future (made while the clock was wrong) are left alone and not counted, as with backups.
 */
export function selectExpiredFiles(fileNames: string[], maxAgeDays: number, now: number): string[] {
  return fileNames
    .flatMap((name) => {
      const time = parseTime(name);
      return time === undefined || time > now + CLOCK_TOLERANCE_MS ? [] : [{ name, time }];
    })
    .sort((a, b) => b.time - a.time)
    .slice(KEEP_NEWEST)
    .filter((file) => now - file.time > maxAgeDays * DAY_MS)
    .map((file) => file.name);
}

async function deleteOldFiles(folder: string, maxAgeDays: number, now: number): Promise<void> {
  const fileNames = await readdir(folder);
  for (const fileName of selectExpiredFiles(fileNames, maxAgeDays, now)) {
    await rm(join(folder, fileName), { force: true }).catch(() => {});
  }
  for (const fileName of fileNames.filter((name) => TEMPORARY_FILE_PATTERN.test(name))) {
    const path = join(folder, fileName);
    const stats = await stat(path).catch(() => undefined);
    if (stats && Date.now() - stats.mtimeMs > STALE_TEMPORARY_FILE_MS) {
      await rm(path, { force: true }).catch(() => {});
    }
  }
}

async function readHash(path: string): Promise<{ content: Buffer; hash: string }> {
  const content = await readFile(path);
  return { content, hash: computeHash(content) };
}

/** Written and synced to the disk, readable by the owner only */
async function writeDurably(path: string, content: Buffer): Promise<void> {
  const handle = await open(path, "w", 0o600);
  try {
    await handle.writeFile(content);
    await handle.sync();
  } finally {
    await handle.close();
  }
  await chmod(path, 0o600);
}

/**
 * Give the temporary file the first free name of `<base>.gz`, `<base>.2.gz`, ...; never replaces a
 * file. Through a hard link, which fails if the name is taken; where there are none, by a rename after
 * a look.
 * @returns the path
 */
async function storeUnderFreeName(temporaryPath: string, folder: string, base: string) {
  for (let number = 1; ; number++) {
    const path = join(folder, number === 1 ? `${base}.gz` : `${base}.${number}.gz`);
    try {
      await link(temporaryPath, path);
      await rm(temporaryPath, { force: true });
      return path;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "EEXIST") continue;
      if (
        await stat(path).then(
          () => true,
          () => false
        )
      )
        continue;
      await rename(temporaryPath, path);
      return path;
    }
  }
}

/**
 * Compress the copy into `conflict-copies/` of the library's backup directory, then delete it. The
 * sync client passes the deletion on, so other computers no longer see the copy.
 *
 * The copy is deleted only after the stored file has been synced to the disk and read back.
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
  const base = `${new Date(now).toISOString().replace(/[-:.]/g, "")}-${copy.name}`;
  const temporaryPath = join(folder, `${base}.gz.${process.pid}.tmp`);
  let path: string | undefined;
  try {
    await writeDurably(temporaryPath, gzipSync(content));
    path = await storeUnderFreeName(temporaryPath, folder, base);
    if (!gunzipSync(await readFile(path)).equals(content)) {
      throw new Error(`the stored file ${path} does not hold the copy. The copy was kept`);
    }
    // Deleted only if still the content stored. Meanwhile a sync client could have replaced it
    if ((await readHash(copy.path)).hash !== hash) throw changed();
    await rm(copy.path);
  } catch (error) {
    await rm(temporaryPath, { force: true }).catch(() => {});
    if (path) await rm(path, { force: true }).catch(() => {});
    throw error;
  }

  await deleteOldFiles(folder, options.maxAgeDays, now).catch(() => {});
  return { path };
}
