import type { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { computeHash } from "./hash";

export interface BackupSettings {
  /** Base directory; each library gets its own subdirectory */
  directory: string;
  maxGenerations: number;
  maxAgeDays: number;
}

export interface BackupEntry {
  path: string;
  /** Creation time (epoch ms), taken from the file name */
  time: number;
  /** Leading part of the SHA-256 of the uncompressed content */
  hash: string;
}

export type BackupResult =
  /** `deletionError`: the backup exists, but an old file could not be deleted */
  | { status: "created"; path: string; deletionError?: Error }
  /** Nothing worth a new generation: no file, an empty library, or already backed up */
  | { status: "skipped" }
  /** Content was not a readable library; kept outside the rotation at `path` */
  | { status: "invalid"; path: string };

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** See `countRecentBackups()` */
const RECENT_BACKUPS = 10;
/** Minimum spacing between backups older than the recent ones */
const THINNING_INTERVAL_MS = HOUR_MS;

/** A backup dated further ahead than this was made while the clock was wrong */
const CLOCK_TOLERANCE_MS = 60 * 1000;
/** A temporary file older than this was left by a process that died */
const STALE_TEMPORARY_FILE_MS = HOUR_MS;

const HASH_LENGTH = 12;
const INVALID_FILE_NAME = "last-invalid.json";
const LIBRARY_PATH_FILE_NAME = "library-path.txt";
/** e.g. 20260115T120000000Z-0123456789ab.json.gz */
const BACKUP_FILE_PATTERN =
  /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(\d{3})Z-([0-9a-f]{12})\.json\.gz$/;

const TEMPORARY_FILE_PATTERN =
  /^(\d{8}T\d{9}Z-[0-9a-f]{12}\.json\.gz|last-invalid\.json)\.\d+\.tmp$/;

/**
 * The library's real path, also of a missing file (the real folder and its name): its backups are
 * looked for when it has disappeared.
 */
export function resolveLibraryPath(libraryPath: string): string {
  try {
    return realpathSync.native(libraryPath);
  } catch {
    const path = resolve(libraryPath);
    const directory = dirname(path);
    return directory === path ? path : join(resolveLibraryPath(directory), basename(path));
  }
}

/**
 * Get the directory holding the backups of one library.
 * The path hash keeps libraries with the same file name apart.
 */
export function getLibraryBackupDirectory(libraryPath: string, directory: string): string {
  return getBackupDirectoryOfRealPath(resolveLibraryPath(libraryPath), directory);
}

/** `getLibraryBackupDirectory()` for a path from `resolveLibraryPath()`, without resolving it again */
export function getBackupDirectoryOfRealPath(realPath: string, directory: string): string {
  const name = basename(realPath, extname(realPath));
  return join(directory, `${name}-${computeHash(realPath).slice(0, 8)}`);
}

function parseBackupFileName(backupDir: string, fileName: string): BackupEntry | null {
  const match = BACKUP_FILE_PATTERN.exec(fileName);
  if (!match) return null;
  const [, year, month, day, hour, minute, second, ms, hash = ""] = match;
  return {
    path: join(backupDir, fileName),
    time: Date.parse(`${year}-${month}-${day}T${hour}:${minute}:${second}.${ms}Z`),
    hash,
  };
}

/**
 * List the backups in a library's backup directory, newest first.
 */
export function listBackups(backupDir: string): BackupEntry[] {
  if (!existsSync(backupDir)) return [];
  return readdirSync(backupDir)
    .map((fileName) => parseBackupFileName(backupDir, fileName))
    .filter((entry) => entry !== null)
    .sort((a, b) => b.time - a.time);
}

function isFutureDated(backup: BackupEntry, now: number): boolean {
  return backup.time > now + CLOCK_TOLERANCE_MS;
}

/** How many of the newest backups are all kept, neither thinned out nor deleted for their age */
export function countRecentBackups(maxGenerations: number): number {
  // Leave at least half of the generations for older backups
  return Math.min(RECENT_BACKUPS, Math.ceil(maxGenerations / 2));
}

/**
 * Decide which backups to delete.
 *
 * Thinning keeps a burst of saves from replacing the whole history: the newest
 * backups are all kept, older ones only when spaced by THINNING_INTERVAL_MS
 * and within the age limit. The generation limit applies to the result.
 *
 * The newest ones are exempt from the age limit because they may be the only
 * good ones: after a long pause, the first new backups can hold a library that
 * was damaged in the meantime.
 *
 * Backups dated in the future are left alone and do not count. Their real age
 * is unknown, and it may be the current clock that is wrong.
 *
 * @param allBackups - Backups sorted newest first
 */
export function selectBackupsToDelete(
  allBackups: BackupEntry[],
  limits: Pick<BackupSettings, "maxGenerations" | "maxAgeDays">,
  now: number
): BackupEntry[] {
  const backups = allBackups.filter((backup) => !isFutureDated(backup, now));
  const recentCount = countRecentBackups(limits.maxGenerations);
  const oldestTime = now - limits.maxAgeDays * DAY_MS;

  const spaced: BackupEntry[] = [];
  // Walk from the oldest so that the choice stays the same on every run
  for (const backup of backups.slice(recentCount).reverse()) {
    if (backup.time < oldestTime) continue;
    const previous = spaced[0];
    if (!previous || backup.time - previous.time >= THINNING_INTERVAL_MS) {
      spaced.unshift(backup);
    }
  }

  const recent = backups.slice(0, recentCount);
  const keep = new Set([...recent, ...spaced].slice(0, limits.maxGenerations));
  return backups.filter((backup) => !keep.has(backup));
}

function isEmptyLibrary(content: Buffer): boolean {
  return content.length < 1024 && /^\s*(\[\s*\]\s*)?$/.test(content.toString("utf-8"));
}

function isJsonArray(content: string): boolean {
  try {
    return Array.isArray(JSON.parse(content));
  } catch {
    return false;
  }
}

/** Write via a temporary file so that an interrupted write never looks like a backup */
function writeBackupFile(path: string, content: Buffer): void {
  const temporaryPath = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(temporaryPath, content, { mode: 0o600 });
    renameSync(temporaryPath, path);
  } catch (error) {
    rmSync(temporaryPath, { force: true });
    throw error;
  }
}

/**
 * Delete old backups and stale temporary files.
 * One that cannot be deleted (e.g. locked on Windows) does not stop the others.
 * @returns the first error
 */
function deleteOldFiles(
  backupDir: string,
  settings: BackupSettings,
  now: number
): Error | undefined {
  let firstError: Error | undefined;
  const attempt = (action: () => void) => {
    try {
      action();
    } catch (error) {
      firstError ??= error instanceof Error ? error : new Error(String(error));
    }
  };

  for (const old of selectBackupsToDelete(listBackups(backupDir), settings, now)) {
    attempt(() => rmSync(old.path, { force: true }));
  }
  for (const fileName of readdirSync(backupDir)) {
    if (!TEMPORARY_FILE_PATTERN.test(fileName)) continue;
    const path = join(backupDir, fileName);
    attempt(() => {
      // The file may be renamed at any moment by the process writing it
      const stats = statSync(path, { throwIfNoEntry: false });
      if (stats && Date.now() - stats.mtimeMs > STALE_TEMPORARY_FILE_MS) {
        rmSync(path, { force: true });
      }
    });
  }
  return firstError;
}

function readLibraryFile(libraryPath: string): Buffer | null {
  try {
    return readFileSync(libraryPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/**
 * Back up the current content of a library file, then remove old backups.
 * Call this right before overwriting the file.
 *
 * @param options.content - The content of the file, if it has just been read
 * @param options.trustedHash - SHA-256 of content known to be a valid library;
 *   a match skips the check of `isReadable`
 * @param options.isReadable - Whether content can be loaded as a library.
 *   Unreadable content does not become a generation. Default: any JSON array
 * @throws if the library cannot be read or the backup cannot be written
 */
export function backupLibraryFile(
  libraryPath: string,
  settings: BackupSettings,
  options: {
    content?: Buffer;
    trustedHash?: string | null;
    isReadable?: (content: string) => boolean;
    now?: number;
  } = {}
): BackupResult {
  const content = options.content ?? readLibraryFile(libraryPath);
  if (content === null || isEmptyLibrary(content)) return { status: "skipped" };

  const backupDir = getLibraryBackupDirectory(libraryPath, settings.directory);
  const fullHash = createHash("sha256").update(content).digest("hex");

  const isReadable = options.isReadable ?? isJsonArray;
  if (fullHash !== options.trustedHash && !isReadable(content.toString("utf-8"))) {
    mkdirSync(backupDir, { recursive: true });
    const path = join(backupDir, INVALID_FILE_NAME);
    writeBackupFile(path, content);
    return { status: "invalid", path };
  }

  const hash = fullHash.slice(0, HASH_LENGTH);
  const now = options.now ?? Date.now();
  const newest = listBackups(backupDir).find((backup) => !isFutureDated(backup, now));
  if (newest?.hash === hash) return { status: "skipped" };

  mkdirSync(backupDir, { recursive: true });
  const libraryPathFile = join(backupDir, LIBRARY_PATH_FILE_NAME);
  if (!existsSync(libraryPathFile)) {
    writeFileSync(libraryPathFile, `${resolveLibraryPath(libraryPath)}\n`);
  }

  // Keep file names in creation order even within one millisecond
  const time = newest ? Math.max(now, newest.time + 1) : now;
  const timestamp = new Date(time).toISOString().replace(/[-:.]/g, "");
  const path = join(backupDir, `${timestamp}-${hash}.json.gz`);
  // Level 1: higher levels take about twice as long for a few percent
  writeBackupFile(path, gzipSync(content, { level: 1 }));

  const deletionError = deleteOldFiles(backupDir, settings, now);
  return { status: "created", path, ...(deletionError && { deletionError }) };
}
