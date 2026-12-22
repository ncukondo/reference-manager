/**
 * Find conflict copies of the library that sync clients leave beside it (ADR-019, section 1).
 */

import {
  mkdir,
  readFile,
  lstat as readStats,
  readdir,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import type { CslItem } from "../../core/csl-json/types";
import { getLibraryBackupDirectory, listBackups } from "../../utils/backup";
import { computeHash } from "../../utils/hash";
import { isConflictCopyName } from "./names";

/**
 * - `known-state`: the library has had this content on this computer, so nothing in it can be missing
 * - `unreadable`: not JSON, such as a damaged copy or one that the client has not finished writing
 * - `not-a-library`: JSON but not an array, or no reference in it is in the library
 * - `has-changes`: anything else; its changes may be missing from the library
 */
export type ConflictCopyVerdict = "known-state" | "unreadable" | "not-a-library" | "has-changes";

export interface ConflictCopy {
  name: string;
  path: string;
  size: number;
  mtimeMs: number;
  /** SHA-256 of the content */
  hash: string;
  verdict: ConflictCopyVerdict;
  /** By `ref conflicts ignore`, until the content changes */
  ignored: boolean;
}

/** What the search does in the library's folder, which can be on a cloud drive */
export interface ConflictCopyFileSystem {
  readdir(path: string): Promise<string[]>;
  lstat(path: string): Promise<{ isFile(): boolean; size: number; mtimeMs: number }>;
  readFile(path: string): Promise<Buffer>;
}

export interface FindConflictCopiesOptions {
  libraryPath: string;
  /** The backup directory of all libraries (`backup.directory`); the verdicts are kept in the library's */
  backupDirectory: string;
  /** Absent if the library cannot be loaded: copies that may share references then count as changed */
  library?: { getCurrentHash(): string | null; getAll(): Promise<CslItem[]> } | undefined;
  fs?: ConflictCopyFileSystem;
}

const defaultFileSystem: ConflictCopyFileSystem = {
  readdir: (path) => readdir(path),
  lstat: (path) => readStats(path),
  readFile: (path) => readFile(path),
};

const CACHE_FILE_NAME = "conflict-copies.json";
const CACHE_VERSION = 1;
/** Length of the hash in the name of a backup */
const BACKUP_HASH_LENGTH = 12;
/** A temporary file of the cache older than this was left by a process that died */
const STALE_TEMPORARY_FILE_MS = 60 * 60 * 1000;
const TEMPORARY_FILE_PATTERN = /^conflict-copies\.json\.\d+\.\d+\.tmp$/;

interface CacheEntry {
  size: number;
  mtimeMs: number;
  hash: string;
  /** Absent if it must be found again next time */
  verdict?: ConflictCopyVerdict;
  ignoredHash?: string;
}

type Cache = Record<string, CacheEntry>;

const VERDICTS = new Set<string>(["known-state", "unreadable", "not-a-library", "has-changes"]);

/** The library's real path: copies lie beside the real file, also of a missing one. */
async function resolveRealPath(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch {
    const absolute = resolve(path);
    try {
      return join(await realpath(dirname(absolute)), basename(absolute));
    } catch {
      return absolute;
    }
  }
}

function getCachePath(options: FindConflictCopiesOptions): string {
  return join(
    getLibraryBackupDirectory(options.libraryPath, options.backupDirectory),
    CACHE_FILE_NAME
  );
}

function isCacheEntry(value: unknown): value is CacheEntry {
  if (typeof value !== "object" || value === null) return false;
  const entry = value as Record<string, unknown>;
  return (
    typeof entry.size === "number" &&
    typeof entry.mtimeMs === "number" &&
    typeof entry.hash === "string" &&
    (entry.verdict === undefined || VERDICTS.has(String(entry.verdict))) &&
    (entry.ignoredHash === undefined || typeof entry.ignoredHash === "string")
  );
}

/** A cache that is missing or damaged is empty. */
async function readCache(path: string, fs: ConflictCopyFileSystem): Promise<Cache> {
  try {
    const parsed = JSON.parse((await fs.readFile(path)).toString("utf-8"));
    if (parsed?.version !== CACHE_VERSION || typeof parsed.copies !== "object") return {};
    const cache: Cache = {};
    for (const [name, entry] of Object.entries(parsed.copies ?? {})) {
      if (isCacheEntry(entry)) cache[name] = entry;
    }
    return cache;
  } catch {
    return {};
  }
}

/** @throws if the cache cannot be written */
async function writeCache(path: string, cache: Cache): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.${Date.now()}.tmp`;
  try {
    await writeFile(
      temporary,
      `${JSON.stringify({ version: CACHE_VERSION, copies: cache }, null, 2)}\n`,
      {
        mode: 0o600,
      }
    );
    await rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
  await deleteStaleTemporaryFiles(dirname(path));
}

/** Temporary files of the cache left by processes that died */
async function deleteStaleTemporaryFiles(directory: string): Promise<void> {
  try {
    for (const name of await readdir(directory)) {
      if (!TEMPORARY_FILE_PATTERN.test(name)) continue;
      const path = join(directory, name);
      const stats = await readStats(path).catch(() => undefined);
      if (stats && Date.now() - stats.mtimeMs > STALE_TEMPORARY_FILE_MS) {
        await rm(path, { force: true });
      }
    }
  } catch {
    // Tried again after the next change of the cache
  }
}

/** @returns undefined if the content is not JSON */
function parseJson(content: Buffer): { value: unknown } | undefined {
  try {
    return { value: JSON.parse(content.toString("utf-8").replace(/^\uFEFF/, "")) };
  } catch {
    return undefined;
  }
}

/** Whether a reference of the copy is in the library: by uuid or by id, either is enough */
function isShared(item: unknown, keys: { uuids: Set<string>; ids: Set<string> }): boolean {
  if (typeof item !== "object" || item === null) return false;
  const { id, custom } = item as { id?: unknown; custom?: { uuid?: unknown } };
  // Two computers can give one reference different uuids: each writes new ones for references
  // that had none in the file. So the id counts too
  if (typeof custom?.uuid === "string" && keys.uuids.has(custom.uuid)) return true;
  return typeof id === "string" && keys.ids.has(id);
}

/** Judges copies against the library, reading what it needs once. */
class Judge {
  private libraryKeys: { uuids: Set<string>; ids: Set<string> } | undefined;
  private backupHashes: Set<string> | undefined;

  constructor(private readonly options: FindConflictCopiesOptions) {}

  /** Whether the library has had this content on this computer: then nothing in it can be missing */
  isKnownState(hash: string): boolean {
    if (hash === this.options.library?.getCurrentHash()) return true;
    return this.getBackupHashes().has(hash.slice(0, BACKUP_HASH_LENGTH));
  }

  /** @returns `cacheable: false` if the verdict can change with the library */
  async judge(
    content: Buffer,
    hash: string
  ): Promise<{ verdict: ConflictCopyVerdict; cacheable: boolean }> {
    if (this.isKnownState(hash)) return { verdict: "known-state", cacheable: true };
    const parsed = parseJson(content);
    if (!parsed) return { verdict: "unreadable", cacheable: true };
    if (!Array.isArray(parsed.value)) return { verdict: "not-a-library", cacheable: true };

    const keys = await this.getLibraryKeys();
    // Without a library to compare with, a copy may hold anything
    if (!keys) return { verdict: "has-changes", cacheable: false };
    // A library that is empty here, such as one not yet synced to this computer, can still get them
    if (keys.uuids.size === 0 && keys.ids.size === 0) {
      return { verdict: "not-a-library", cacheable: false };
    }
    const shared = parsed.value.some((item) => isShared(item, keys));
    return { verdict: shared ? "has-changes" : "not-a-library", cacheable: true };
  }

  private getBackupHashes(): Set<string> {
    if (!this.backupHashes) {
      try {
        const backupDir = getLibraryBackupDirectory(
          this.options.libraryPath,
          this.options.backupDirectory
        );
        this.backupHashes = new Set(listBackups(backupDir).map((backup) => backup.hash));
      } catch {
        this.backupHashes = new Set();
      }
    }
    return this.backupHashes;
  }

  private async getLibraryKeys(): Promise<{ uuids: Set<string>; ids: Set<string> } | undefined> {
    if (!this.options.library) return undefined;
    if (!this.libraryKeys) {
      const items = await this.options.library.getAll();
      this.libraryKeys = {
        uuids: new Set(items.flatMap((item) => (item.custom?.uuid ? [item.custom.uuid] : []))),
        ids: new Set(items.map((item) => item.id)),
      };
    }
    return this.libraryKeys;
  }
}

interface Candidate {
  name: string;
  path: string;
  size: number;
  mtimeMs: number;
}

async function listCandidates(
  libraryPath: string,
  fs: ConflictCopyFileSystem
): Promise<Candidate[]> {
  const realPath = await resolveRealPath(libraryPath);
  const folder = dirname(realPath);
  const libraryName = basename(realPath);
  let names: string[];
  try {
    names = await fs.readdir(folder);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }

  const candidates: Candidate[] = [];
  for (const name of names) {
    if (!isConflictCopyName(libraryName, name)) continue;
    const path = join(folder, name);
    try {
      // Not followed: a link or a folder is not a copy made by a sync client
      const stats = await fs.lstat(path);
      if (stats.isFile()) candidates.push({ name, path, size: stats.size, mtimeMs: stats.mtimeMs });
    } catch {
      // Gone meanwhile, or not readable now; looked at again by the next command
    }
  }
  return candidates;
}

/**
 * The verdict of the cache if the file is unchanged, otherwise a new one.
 * @returns undefined if the file cannot be read now
 */
async function judgeCandidate(
  candidate: Candidate,
  known: CacheEntry | undefined,
  fs: ConflictCopyFileSystem,
  judge: Judge
): Promise<{ hash: string; verdict: ConflictCopyVerdict; cacheable: boolean } | undefined> {
  if (known?.verdict && known.size === candidate.size && known.mtimeMs === candidate.mtimeMs) {
    // The library can have taken this content meanwhile, for example from the copy itself
    const verdict = judge.isKnownState(known.hash) ? "known-state" : known.verdict;
    return { hash: known.hash, verdict, cacheable: true };
  }
  let content: Buffer;
  try {
    content = await fs.readFile(candidate.path);
  } catch {
    return undefined;
  }
  const hash = computeHash(content);
  if (known?.verdict && known.hash === hash) {
    const verdict = judge.isKnownState(hash) ? "known-state" : known.verdict;
    return { hash, verdict, cacheable: true };
  }
  return { hash, ...(await judge.judge(content, hash)) };
}

/**
 * Find the files beside the library that can be conflict copies of it, oldest first.
 *
 * Lists the library's folder once. Only a file that is new or has changed since the last search is
 * read; the verdicts are kept in `conflict-copies.json` in the library's backup directory. A file that
 * cannot be read now is left out.
 *
 * @throws if the library's folder cannot be listed
 */
export async function findConflictCopies(
  options: FindConflictCopiesOptions
): Promise<ConflictCopy[]> {
  const fs = options.fs ?? defaultFileSystem;
  const candidates = await listCandidates(options.libraryPath, fs);
  if (candidates.length === 0) return [];

  const cachePath = getCachePath(options);
  const cache = await readCache(cachePath, fs);
  const judge = new Judge(options);
  const copies: ConflictCopy[] = [];
  const next: Cache = {};

  for (const candidate of candidates) {
    const known = cache[candidate.name];
    const judged = await judgeCandidate(candidate, known, fs, judge);
    if (!judged) continue;
    const { hash, verdict, cacheable } = judged;

    copies.push({ ...candidate, hash, verdict, ignored: known?.ignoredHash === hash });
    next[candidate.name] = {
      size: candidate.size,
      mtimeMs: candidate.mtimeMs,
      hash,
      ...(cacheable && { verdict }),
      ...(known?.ignoredHash && { ignoredHash: known.ignoredHash }),
    };
  }
  // A mark to ignore a file stays while the file is away, as a sync client may bring it back
  for (const [name, entry] of Object.entries(cache)) {
    if (!next[name] && entry.ignoredHash) next[name] = entry;
  }

  if (JSON.stringify(next) !== JSON.stringify(cache)) {
    await saveVerdicts(cachePath, next).catch(() => {
      // Only a cache: the verdicts are found again next time
    });
  }
  return copies.sort((a, b) => a.mtimeMs - b.mtimeMs || a.name.localeCompare(b.name));
}

/**
 * Marks to ignore belong to `ref conflicts ignore`: they are taken from the cache as it is now, so that
 * one set or taken back (`--undo`) since this search read the cache is neither lost nor restored.
 */
async function saveVerdicts(cachePath: string, next: Cache): Promise<void> {
  const current = await readCache(cachePath, defaultFileSystem);
  for (const [name, { ignoredHash: _, ...entry }] of Object.entries(next)) {
    const now = current[name];
    if (now) next[name] = { ...entry, ...(now.ignoredHash && { ignoredHash: now.ignoredHash }) };
  }
  for (const [name, entry] of Object.entries(current)) {
    if (!next[name] && entry.ignoredHash) next[name] = entry;
  }
  await writeCache(cachePath, next);
}

/**
 * Stop telling about a copy until its content changes, or with `undo`, tell about it again.
 *
 * @throws if the mark cannot be saved
 */
export async function ignoreConflictCopy(
  copy: ConflictCopy,
  options: FindConflictCopiesOptions,
  flags: { undo?: boolean } = {}
): Promise<void> {
  const cachePath = getCachePath(options);
  const cache = await readCache(cachePath, defaultFileSystem);
  const entry: CacheEntry = {
    size: copy.size,
    mtimeMs: copy.mtimeMs,
    hash: copy.hash,
    verdict: copy.verdict,
  };
  cache[copy.name] = flags.undo ? entry : { ...entry, ignoredHash: copy.hash };
  await writeCache(cachePath, cache);
}
