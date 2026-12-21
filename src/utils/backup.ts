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
  writeFileSync,
} from "node:fs";
import { basename, extname, join, resolve } from "node:path";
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
  | { status: "created"; path: string }
  /** Nothing worth a new generation: no file, an empty library, or already backed up */
  | { status: "skipped" }
  /** Content was not a JSON array; kept outside the rotation at `path` */
  | { status: "invalid"; path: string };

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** Newest backups that are never thinned out */
const RECENT_BACKUPS = 10;
/** Minimum spacing between backups older than the recent ones */
const THINNING_INTERVAL_MS = HOUR_MS;

const HASH_LENGTH = 12;
const INVALID_FILE_NAME = "last-invalid.json";
const LIBRARY_PATH_FILE_NAME = "library-path.txt";
/** e.g. 20260115T120000000Z-0123456789ab.json.gz */
const BACKUP_FILE_PATTERN =
  /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(\d{3})Z-([0-9a-f]{12})\.json\.gz$/;

function resolveLibraryPath(libraryPath: string): string {
  try {
    return realpathSync.native(libraryPath);
  } catch {
    return resolve(libraryPath);
  }
}

/**
 * Get the directory holding the backups of one library.
 * The path hash keeps libraries with the same file name apart.
 */
export function getLibraryBackupDirectory(libraryPath: string, directory: string): string {
  const realPath = resolveLibraryPath(libraryPath);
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

/**
 * Decide which backups to delete.
 *
 * Thinning keeps a burst of saves from replacing the whole history: the newest
 * backups are all kept, older ones only when spaced by THINNING_INTERVAL_MS.
 * Then the age and generation limits apply.
 *
 * @param backups - Backups sorted newest first
 */
export function selectBackupsToDelete(
  backups: BackupEntry[],
  limits: Pick<BackupSettings, "maxGenerations" | "maxAgeDays">,
  now: number
): BackupEntry[] {
  // Leave at least half of the generations for older backups
  const recentCount = Math.min(RECENT_BACKUPS, Math.ceil(limits.maxGenerations / 2));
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

  const recent = backups.slice(0, recentCount).filter((backup) => backup.time >= oldestTime);
  const keep = new Set([...recent, ...spaced].slice(0, limits.maxGenerations));
  return backups.filter((backup) => !keep.has(backup));
}

function isEmptyLibrary(content: Buffer): boolean {
  return content.length < 1024 && /^\s*(\[\s*\]\s*)?$/.test(content.toString("utf-8"));
}

function isJsonArray(content: Buffer): boolean {
  try {
    return Array.isArray(JSON.parse(content.toString("utf-8")));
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
 * Synchronous on purpose: the caller must not yield between changing the
 * library in memory and serializing it (see Library.save()).
 *
 * @param options.trustedHash - SHA-256 of content known to be a valid library;
 *   a match skips the JSON check
 * @throws if the library cannot be read or the backup cannot be written
 */
export function backupLibraryFile(
  libraryPath: string,
  settings: BackupSettings,
  options: { trustedHash?: string | null; now?: number } = {}
): BackupResult {
  const content = readLibraryFile(libraryPath);
  if (content === null || isEmptyLibrary(content)) return { status: "skipped" };

  const backupDir = getLibraryBackupDirectory(libraryPath, settings.directory);
  const fullHash = createHash("sha256").update(content).digest("hex");

  if (fullHash !== options.trustedHash && !isJsonArray(content)) {
    mkdirSync(backupDir, { recursive: true });
    const path = join(backupDir, INVALID_FILE_NAME);
    writeBackupFile(path, content);
    return { status: "invalid", path };
  }

  const hash = fullHash.slice(0, HASH_LENGTH);
  const newest = listBackups(backupDir)[0];
  if (newest?.hash === hash) return { status: "skipped" };

  mkdirSync(backupDir, { recursive: true });
  const libraryPathFile = join(backupDir, LIBRARY_PATH_FILE_NAME);
  if (!existsSync(libraryPathFile)) {
    writeFileSync(libraryPathFile, `${resolveLibraryPath(libraryPath)}\n`);
  }

  const now = options.now ?? Date.now();
  // Keep file names in creation order even within one millisecond
  const time = newest ? Math.max(now, newest.time + 1) : now;
  const timestamp = new Date(time).toISOString().replace(/[-:.]/g, "");
  const path = join(backupDir, `${timestamp}-${hash}.json.gz`);
  // Level 1: higher levels take about twice as long for a few percent
  writeBackupFile(path, gzipSync(content, { level: 1 }));

  for (const old of selectBackupsToDelete(listBackups(backupDir), settings, now)) {
    rmSync(old.path, { force: true });
  }
  return { status: "created", path };
}
