/**
 * Move a conflict copy out of the synced folder (ADR-019, section 4).
 */

import {
  chmod,
  link,
  lstat,
  mkdir,
  open,
  readFile,
  readdir,
  rename,
  rm,
  stat,
} from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { getLibraryBackupDirectory } from "../../utils/backup";
import { computeHash } from "../../utils/hash";
import { asSentence, toVisibleLine } from "../../utils/printable";
import type { ConflictCopy } from "./find";
import { originalNameOf } from "./names";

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
  /** For tests: what can fail or be raced in the library's folder and in the backup directory */
  fs?: Partial<SetAsideFileSystem>;
}

export interface SetAsideFileSystem {
  rename(from: string, to: string): Promise<void>;
  /** A hard link; fails if `to` exists */
  link(from: string, to: string): Promise<void>;
  rm(path: string): Promise<void>;
  readFile(path: string): Promise<Buffer>;
}

const defaultFileSystem: SetAsideFileSystem = {
  rename: (from, to) => rename(from, to),
  link: (from, to) => link(from, to),
  rm: (path) => rm(path),
  readFile: (path) => readFile(path),
};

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

const exists = (path: string) =>
  lstat(path).then(
    () => true,
    () => false
  );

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
async function storeUnderFreeName(
  temporaryPath: string,
  folder: string,
  base: string,
  fs: SetAsideFileSystem
): Promise<string> {
  for (let number = 1; ; number++) {
    const path = join(folder, number === 1 ? `${base}.gz` : `${base}.${number}.gz`);
    try {
      await fs.link(temporaryPath, path);
      await rm(temporaryPath, { force: true });
      return path;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST" || (await exists(path))) continue;
      await fs.rename(temporaryPath, path);
      return path;
    }
  }
}

/**
 * Compress the content into a new file of the folder, synced to the disk and read back.
 * @returns its path
 * @throws if it cannot be stored; nothing is left then
 */
async function storeCompressed(
  content: Buffer,
  folder: string,
  base: string,
  fs: SetAsideFileSystem
): Promise<string> {
  const temporaryPath = join(folder, `${base}.gz.${process.pid}.tmp`);
  try {
    await writeDurably(temporaryPath, gzipSync(content));
    const path = await storeUnderFreeName(temporaryPath, folder, base, fs);
    try {
      if (!gunzipSync(await fs.readFile(path)).equals(content)) throw new Error();
    } catch {
      await rm(path, { force: true }).catch(() => {});
      throw new Error("the stored file did not read back the same");
    }
    return path;
  } finally {
    await rm(temporaryPath, { force: true }).catch(() => {});
  }
}

/**
 * The name under which the copy is held while it is set aside. A conflict copy's name still, so that
 * a copy left there by a process that stopped is found again.
 */
function getHeldPath(copy: ConflictCopy, now: number): string {
  const name = originalNameOf(copy.name);
  const extension = extname(name);
  const stem = name.slice(0, name.length - extension.length);
  return join(dirname(copy.path), `${stem}.set-aside-${process.pid}-${now}${extension}`);
}

/**
 * Give the held copy its name back, without replacing a file that a sync client put there meanwhile:
 * through a hard link, which fails if the name is taken. Where there are none, the copy keeps the name
 * it was held by, as a rename could replace such a file.
 * @returns what has become of the copy, if it does not just have its name again
 */
async function putBack(
  heldPath: string,
  copy: ConflictCopy,
  fs: SetAsideFileSystem
): Promise<string | undefined> {
  const held = toVisibleLine(basename(heldPath));
  try {
    await fs.link(heldPath, copy.path);
  } catch {
    return `The copy is kept as ${held} beside the library; 'ref conflicts' lists it.`;
  }
  try {
    await deleteHeld(heldPath, fs);
    return undefined;
  } catch {
    return `The copy is now beside the library under two names, ${toVisibleLine(copy.name)} and ${held}; 'ref conflicts' lists both.`;
  }
}

/** The held copy is gone, also if deleting it reported an error */
async function deleteHeld(heldPath: string, fs: SetAsideFileSystem): Promise<void> {
  try {
    await fs.rm(heldPath);
  } catch (error) {
    if (await exists(heldPath)) throw error;
  }
}

/**
 * Compress the copy into `conflict-copies/` of the library's backup directory, then delete it. The
 * sync client passes the deletion on, so other computers no longer see the copy.
 *
 * The copy is first renamed in its folder, so that a file that a sync client puts at its name
 * meanwhile is neither checked, nor stored, nor deleted in its place. Under that name it is checked
 * against the copy that was listed, stored, synced to the disk and read back, and only then deleted.
 * If anything fails, it gets its name back, unless a new file has taken it or there are no hard links.
 *
 * @returns where the copy is now
 * @throws ConflictCopyChangedError if the file is no longer the copy that was listed; it is kept
 * @throws if it cannot be stored or deleted; it is kept then too, and a stored file is removed
 */
export async function setAsideConflictCopy(
  copy: ConflictCopy,
  options: SetAsideOptions
): Promise<{ path: string }> {
  const fs = { ...defaultFileSystem, ...options.fs };
  const now = options.now ?? Date.now();
  const folder = join(
    getLibraryBackupDirectory(options.libraryPath, options.backupDirectory),
    SET_ASIDE_FOLDER
  );
  await mkdir(folder, { recursive: true });
  // A copy left under its held name by an earlier set-aside is stored by the name it had
  const base = `${new Date(now).toISOString().replace(/[-:.]/g, "")}-${originalNameOf(copy.name)}`;

  const heldPath = getHeldPath(copy, now);
  if (await exists(heldPath))
    throw new Error(`${toVisibleLine(basename(heldPath))} exists already`);
  try {
    await fs.rename(copy.path, heldPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    throw new ConflictCopyChangedError(
      `${toVisibleLine(copy.name)} is no longer there: a sync client or another command may have moved or deleted it. Run 'ref conflicts' to see the copies now.`
    );
  }
  let path: string | undefined;
  try {
    const content = await fs.readFile(heldPath);
    if (computeHash(content) !== copy.hash) {
      throw new ConflictCopyChangedError(
        `${toVisibleLine(copy.name)} has changed since it was listed. It was kept; run the command again.`
      );
    }
    path = await storeCompressed(content, folder, base, fs);
    await deleteHeld(heldPath, fs);
  } catch (error) {
    if (path) await rm(path, { force: true }).catch(() => {});
    const kept = await putBack(heldPath, copy, fs);
    if (kept && error instanceof Error) error.message = `${asSentence(error.message)} ${kept}`;
    throw error;
  }

  await deleteOldFiles(folder, options.maxAgeDays, now).catch(() => {});
  return { path };
}
