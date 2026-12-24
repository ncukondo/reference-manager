/**
 * Find conflict copies of the library that sync clients leave beside it (ADR-019, section 1).
 */

import {
  mkdir,
  readFile,
  lstat as readStats,
  readdir,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { CslItem } from "../../core/csl-json/types";
import { withLibraryLock } from "../../core/library-lock";
import {
  type BackupEntry,
  getBackupDirectoryOfRealPath,
  getLibraryBackupDirectory,
  listBackups,
  resolveLibraryPath,
} from "../../utils/backup";
import { computeHash } from "../../utils/hash";
import {
  type MergeOrigin,
  type MergeRecord,
  addMergeRecord,
  isBeforeMerge,
  isMergeRecorded,
  lastUndone,
  parseMergeRecords,
  undoMergeRecords,
  withoutUndoneMerges,
} from "./merge-records";
import { isClientMarkedName, isConflictCopyName, originalNameOf } from "./names";
import { type LibraryKeys, compareWithLibrary, getLibraryKeys } from "./similarity";

/**
 * - `known-state`: the library has, or has had, this content on this computer. What it holds can still be missing: a
 *   sync client can have put another version in the place of the library since
 * - `unreadable`: not JSON, such as a damaged copy or one that the client has not finished writing
 * - `not-a-library`: JSON but not an array, or too few of its references are in the library (another
 *   library kept beside it), unless a sync client has marked its name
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
  /** By `ref conflicts ignore`: until the content changes, or by name for good */
  ignored: boolean;
  /** By `ref conflicts ignore --by-name`: whatever the content, as long as the mark holds */
  ignoredByName: boolean;
  /**
   * Ignored by name, but the mark no longer holds: at least half of the library's references are now
   * in the file, which was not so when it was ignored. A sync client may have reused
   * the name for a copy
   */
  nameMarkLapsed: boolean;
  /**
   * Its present content was merged into the library, under whatever name, so nothing is left to do. Not if the
   * library is exactly as it was before that merge
   */
  merged: boolean;
  /** Merged, whatever the library is now, and `ref conflicts ignore --undo` has not told that this was undone */
  mergeRecorded: boolean;
  /** At least half of the library's references are in it: a copy of the whole library */
  likeLibrary: boolean;
  /** Its name has a mark that only a sync client gives, such as `conflicted copy` (`isClientMarkedName`) */
  clientMarked: boolean;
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
  /** Ends the wait for the library's lock, under which the verdicts are saved */
  signal?: AbortSignal;
  /**
   * How long the wait for that lock goes on while it does not change hands. The notice gives up soon:
   * the verdicts are saved by a later command
   */
  lockTimeoutMs?: number;
  /** Told during a long wait for that lock. Default: write to stderr */
  onLockWaiting?: (message: string) => void;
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
  /** With the verdict: at least half of the library's references are in it */
  likeLibrary?: boolean;
  ignoredHash?: string;
  /** By `ref conflicts merge`: the content that was merged */
  mergedHash?: string;
  ignoredByName?: boolean;
  /** `likeLibrary` when it was ignored by name */
  ignoredLikeLibrary?: boolean;
}

type Cache = Record<string, CacheEntry>;

interface CacheFile {
  copies: Cache;
  /** Not by name: they stay when a copy is set aside */
  merges: MergeRecord[];
}

const VERDICTS = new Set<string>(["known-state", "unreadable", "not-a-library", "has-changes"]);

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
    (entry.ignoredHash === undefined || typeof entry.ignoredHash === "string") &&
    (entry.mergedHash === undefined || typeof entry.mergedHash === "string") &&
    (entry.likeLibrary === undefined || typeof entry.likeLibrary === "boolean") &&
    (entry.ignoredByName === undefined || typeof entry.ignoredByName === "boolean") &&
    (entry.ignoredLikeLibrary === undefined || typeof entry.ignoredLikeLibrary === "boolean")
  );
}

/** A cache that is missing or damaged is empty. */
async function readCache(path: string, fs: ConflictCopyFileSystem): Promise<CacheFile> {
  try {
    const parsed = JSON.parse((await fs.readFile(path)).toString("utf-8"));
    if (parsed?.version !== CACHE_VERSION || typeof parsed.copies !== "object") {
      return { copies: {}, merges: [] };
    }
    const cache: Cache = {};
    for (const [name, entry] of Object.entries(parsed.copies ?? {})) {
      if (isCacheEntry(entry)) cache[name] = entry;
    }
    return { copies: cache, merges: parseMergeRecords(parsed.merges) };
  } catch {
    return { copies: {}, merges: [] };
  }
}

/** @throws if the cache cannot be written */
async function writeCache(path: string, { copies, merges }: CacheFile): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.${Date.now()}.tmp`;
  try {
    await writeFile(
      temporary,
      `${JSON.stringify({ version: CACHE_VERSION, copies, ...(merges.length > 0 && { merges }) }, null, 2)}\n`,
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

interface Judgement {
  verdict: ConflictCopyVerdict;
  /** false if the verdict can change with the library */
  cacheable: boolean;
  likeLibrary: boolean;
}

/** None if they cannot be listed */
export function readBackups(backupDir: string): BackupEntry[] {
  try {
    return listBackups(backupDir);
  } catch {
    return [];
  }
}

const hashesOf = (backups: BackupEntry[]) => new Set(backups.map((backup) => backup.hash));

/** Judges copies against the library, reading what it needs once. */
class Judge {
  private libraryKeys: LibraryKeys | undefined;
  private backups: BackupEntry[] | undefined;
  private backupHashes: Set<string> | undefined;

  constructor(
    private readonly options: FindConflictCopiesOptions,
    private readonly backupDir: string,
    private readonly merges: MergeRecord[]
  ) {}

  /** The library is exactly as it was before the merge of this content */
  isBeforeMerge(hash: string): boolean {
    return isBeforeMerge(this.merges, hash, this.options.library?.getCurrentHash());
  }

  /** Whether the library has, or has had, this content on this computer */
  isKnownState(hash: string): boolean {
    if (hash === this.options.library?.getCurrentHash()) return true;
    return this.getBackupHashes(hash).has(hash.slice(0, BACKUP_HASH_LENGTH));
  }

  /** @param clientMarked - its name has a mark that only a sync client gives */
  async judge(content: Buffer, hash: string, clientMarked: boolean): Promise<Judgement> {
    const judgement = (verdict: ConflictCopyVerdict, cacheable = true, likeLibrary = false) => ({
      verdict,
      cacheable,
      likeLibrary,
    });
    if (this.isKnownState(hash)) return judgement("known-state");
    const parsed = parseJson(content);
    if (!parsed) return judgement("unreadable");
    if (!Array.isArray(parsed.value)) return judgement("not-a-library");

    const keys = await this.getLibraryKeys();
    // Without a library to compare with, a copy may hold anything
    if (!keys) return judgement("has-changes", false);
    const { isVersion, likeLibrary } = compareWithLibrary(parsed.value, keys);
    // A client marks only copies, also of a library whose references were all replaced meanwhile
    if (clientMarked) return judgement("has-changes", true, likeLibrary);
    // A library that is empty here, such as one not yet synced to this computer, can still get them
    if (keys.count === 0) return judgement("not-a-library", false);
    return judgement(isVersion ? "has-changes" : "not-a-library", true, likeLibrary);
  }

  /** Of the backups that tell something about this copy */
  private getBackupHashes(copy: string): Set<string> {
    this.backups ??= readBackups(this.backupDir);
    if (this.merges.some((record) => record.copy === copy)) {
      const library = this.options.library?.getCurrentHash();
      return hashesOf(withoutUndoneMerges(this.backups, this.merges, copy, library));
    }
    this.backupHashes ??= hashesOf(this.backups);
    return this.backupHashes;
  }

  private async getLibraryKeys(): Promise<LibraryKeys | undefined> {
    if (!this.options.library) return undefined;
    if (!this.libraryKeys) {
      const items = await this.options.library.getAll();
      this.libraryKeys = getLibraryKeys(items);
    }
    return this.libraryKeys;
  }
}

interface Candidate {
  name: string;
  path: string;
  size: number;
  mtimeMs: number;
  clientMarked: boolean;
}

/**
 * @param realPath - The library's real path: copies lie beside the real file, also of a missing one
 * @returns undefined if the library's folder is missing; `unavailable`: names of files that are there
 * but whose details cannot be had at the moment
 */
async function listCandidates(
  realPath: string,
  fs: ConflictCopyFileSystem
): Promise<{ candidates: Candidate[]; unavailable: string[] } | undefined> {
  const folder = dirname(realPath);
  const libraryName = basename(realPath);
  let names: string[];
  try {
    names = await fs.readdir(folder);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }

  const candidates: Candidate[] = [];
  const unavailable: string[] = [];
  for (const name of names) {
    if (!isConflictCopyName(libraryName, name)) continue;
    const path = join(folder, name);
    try {
      // Not followed: a link or a folder is not a copy made by a sync client
      const stats = await fs.lstat(path);
      if (stats.isFile()) {
        const clientMarked = isClientMarkedName(libraryName, name);
        candidates.push({ name, path, size: stats.size, mtimeMs: stats.mtimeMs, clientMarked });
      }
    } catch (error) {
      // Gone meanwhile, or not readable now; looked at again by the next command
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") unavailable.push(name);
    }
  }
  return { candidates, unavailable };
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
): Promise<(Judgement & { hash: string }) | undefined> {
  // The library can have taken this content meanwhile, for example from the copy itself
  const fromCache = (verdict: ConflictCopyVerdict, hash: string) => ({
    hash,
    verdict: judge.isKnownState(hash) ? "known-state" : verdict,
    cacheable: true,
    likeLibrary: known?.likeLibrary === true,
  });
  // A known state may be one only because of a merge
  const isKept = ({ verdict, hash }: CacheEntry) =>
    verdict !== undefined &&
    !(verdict === "known-state" && judge.isBeforeMerge(hash) && !judge.isKnownState(hash));
  if (
    known?.verdict &&
    known.size === candidate.size &&
    known.mtimeMs === candidate.mtimeMs &&
    isKept(known)
  ) {
    return fromCache(known.verdict, known.hash);
  }
  let content: Buffer;
  try {
    content = await fs.readFile(candidate.path);
  } catch {
    return undefined;
  }
  const hash = computeHash(content);
  if (known?.verdict && known.hash === hash && isKept(known)) return fromCache(known.verdict, hash);
  return { hash, ...(await judge.judge(content, hash, candidate.clientMarked)) };
}

/** The names under which a merge of a file can be recorded: also the one it had before `set-aside` held it */
const namesOf = (name: string) => new Set([name, originalNameOf(name)]);

/** Forget that this content was merged, under any name of the file */
function removeMergedMark(cache: Cache, { name, hash }: Pick<ConflictCopy, "name" | "hash">): void {
  for (const recorded of namesOf(name)) {
    const entry = cache[recorded];
    if (entry?.mergedHash !== hash) continue;
    const { mergedHash: _merged, ...rest } = entry;
    cache[recorded] = rest;
  }
}

/** The copy as found, and what the cache keeps of it */
function describeCopy(
  candidate: Candidate,
  { copies: cache, merges }: CacheFile,
  judged: Judgement & { hash: string },
  isBeforeMerge: boolean
): { copy: ConflictCopy; entry: CacheEntry } {
  const { hash, verdict, cacheable, likeLibrary } = judged;
  const known = cache[candidate.name];
  // A name mark is for another library; a file that has come to hold most of this one may be a copy
  // under a reused name, such as OneDrive's library-<computer>.json
  const nameMarkLapsed =
    known?.ignoredByName === true && likeLibrary && known.ignoredLikeLibrary !== true;
  const ignoredByName = known?.ignoredByName === true && !nameMarkLapsed;
  const isMarked = [...namesOf(candidate.name)].some((name) => cache[name]?.mergedHash === hash);
  const mergeRecorded = isMarked || isMergeRecorded(merges, hash);
  return {
    copy: {
      ...candidate,
      hash,
      verdict,
      ignored: ignoredByName || known?.ignoredHash === hash,
      ignoredByName,
      nameMarkLapsed,
      merged: mergeRecorded && !isBeforeMerge,
      mergeRecorded,
      likeLibrary,
    },
    entry: {
      size: candidate.size,
      mtimeMs: candidate.mtimeMs,
      hash,
      ...(cacheable && { verdict, ...(likeLibrary && { likeLibrary }) }),
      ...takeMarks(known),
    },
  };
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
  const realPath = resolveLibraryPath(options.libraryPath);
  const listed = await listCandidates(realPath, fs);
  // A folder that is missing, such as on a drive not mounted now, changes nothing that is known
  if (!listed) return [];
  const { candidates, unavailable } = listed;

  const backupDir = getBackupDirectoryOfRealPath(realPath, options.backupDirectory);
  const cachePath = join(backupDir, CACHE_FILE_NAME);
  // Read also without candidates, to forget name marks of files that are gone: one local file
  const seen = await readCache(cachePath, fs);
  const cache = seen.copies;
  const judge = new Judge(options, backupDir, seen.merges);
  const copies: ConflictCopy[] = [];
  const next: Cache = {};

  for (const candidate of candidates) {
    const known = cache[candidate.name];
    const judged = await judgeCandidate(candidate, known, fs, judge);
    if (!judged) {
      // Not readable at the moment, but there: what is known of it stays
      if (known) next[candidate.name] = known;
      continue;
    }
    const { copy, entry } = describeCopy(candidate, seen, judged, judge.isBeforeMerge(judged.hash));
    copies.push(copy);
    next[candidate.name] = entry;
  }
  // There, but not to be looked at now: what is known of them stays
  for (const name of unavailable) {
    const known = cache[name];
    if (known) next[name] = known;
  }
  const present = { ...next };
  keepMarksOfAbsentFiles(next, cache);

  if (JSON.stringify(next) !== JSON.stringify(cache)) {
    await saveVerdicts(cachePath, present, seen, options).catch(() => {
      // Only a cache: the verdicts are found again next time
    });
  }
  return copies.sort((a, b) => a.mtimeMs - b.mtimeMs || a.name.localeCompare(b.name));
}

/** The marks of `ref conflicts ignore` and `ref conflicts merge` in an entry */
function takeMarks(
  entry: CacheEntry | undefined
): Pick<CacheEntry, "ignoredHash" | "mergedHash" | "ignoredByName" | "ignoredLikeLibrary"> {
  return {
    ...(entry?.mergedHash && { mergedHash: entry.mergedHash }),
    ...(entry?.ignoredHash && { ignoredHash: entry.ignoredHash }),
    ...(entry?.ignoredByName && { ignoredByName: true }),
    ...(entry?.ignoredLikeLibrary && { ignoredLikeLibrary: true }),
  };
}

function withoutVerdict({
  verdict: _verdict,
  likeLibrary: _like,
  ...rest
}: CacheEntry): CacheEntry {
  return rest;
}

function withoutMarks(entry: CacheEntry): CacheEntry {
  const {
    ignoredHash: _hash,
    mergedHash: _merged,
    ignoredByName: _name,
    ignoredLikeLibrary: _like,
    ...rest
  } = entry;
  return rest;
}

/**
 * A mark on a content (ignored, merged) stays while the file is away, as a sync client may bring it
 * back. A mark to ignore a name goes: a client may give the name to a new copy.
 *
 * @param seen - The cache that the search read: an entry that differs from it, or that is not in it, was
 * changed since by another command, for a file that the search did not see, and stays as it is
 */
function keepMarksOfAbsentFiles(next: Cache, cache: Cache, seen: Cache = cache): void {
  for (const [name, entry] of Object.entries(cache)) {
    if (next[name]) continue;
    if (JSON.stringify(entry) !== JSON.stringify(seen[name])) {
      next[name] = entry;
    } else if (entry.ignoredHash || entry.mergedHash) {
      const { ignoredByName: _name, ignoredLikeLibrary: _like, ...kept } = entry;
      next[name] = kept;
    }
  }
}

/**
 * Change the cache under the library's lock, on the cache as it is then: the notice of every command
 * and `ref conflicts ignore` can save at the same time, and neither may lose what the other saved.
 */
async function updateCache(
  cachePath: string,
  options: FindConflictCopiesOptions,
  update: (current: CacheFile) => CacheFile
): Promise<void> {
  await withLibraryLock(
    options.libraryPath,
    {
      signal: options.signal ?? new AbortController().signal,
      ...(options.lockTimeoutMs !== undefined && { timeoutMs: options.lockTimeoutMs }),
      ...(options.onLockWaiting && { onWaiting: options.onLockWaiting }),
    },
    async () => {
      const current = await readCache(cachePath, defaultFileSystem);
      await writeCache(cachePath, update(current));
    }
  );
}

/**
 * Marks to ignore belong to `ref conflicts ignore`: they are taken from the cache as it is now, so that
 * one set or taken back (`--undo`) since this search read the cache is neither lost nor restored.
 *
 * @param present - The entries of the files that are there; those of files gone are taken from the
 * cache as it is now, and lose a mark to ignore the name only here
 * @param seen - The cache that the search read. If a merge of a copy was undone since, the verdict rests on
 * states that no longer count
 */
async function saveVerdicts(
  cachePath: string,
  present: Cache,
  seen: CacheFile,
  options: FindConflictCopiesOptions
): Promise<void> {
  await updateCache(cachePath, options, ({ copies: current, merges }) => {
    const copies: Cache = {};
    for (const [name, entry] of Object.entries(present)) {
      const isOutdated = lastUndone(seen.merges, entry.hash) !== lastUndone(merges, entry.hash);
      const saved = isOutdated ? withoutVerdict(entry) : entry;
      copies[name] = { ...withoutMarks(saved), ...takeMarks(current[name]) };
    }
    keepMarksOfAbsentFiles(copies, current, seen.copies);
    return { copies, merges };
  });
}

/** All marks of a copy go, with or without byName, and its merge counts as undone */
function undoMarks(
  { copies, merges }: CacheFile,
  copy: ConflictCopy,
  backups: BackupEntry[]
): CacheFile {
  removeMergedMark(copies, copy);
  const saved = copies[copy.name];
  copies[copy.name] =
    saved?.hash === copy.hash
      ? withoutMarks(saved)
      : { size: copy.size, mtimeMs: copy.mtimeMs, hash: copy.hash };
  if (!merges.some((record) => record.copy === copy.hash)) return { copies, merges };
  // A known state may be one only because of the merge
  for (const [name, entry] of Object.entries(copies)) {
    if (entry.hash === copy.hash) copies[name] = withoutVerdict(entry);
  }
  return { copies, merges: undoMergeRecords(merges, copy.hash, backups) };
}

/**
 * Stop telling about a copy until its content changes, or with `byName`, whatever its content (for a
 * file kept there on purpose, such as another library). With `undo`, tell about it again.
 *
 * `undo` also tells that a merge of the copy was undone by restoring a backup: it can be merged again, and the
 * states of the library from the merge until now no longer prove anything about it. It can be told again, if the
 * backup was restored only after the first time.
 *
 * Otherwise only the mark changes: a verdict is kept as the search saved it, since one that depends on the
 * library (such as while the library is empty) is not saved.
 *
 * @returns `undone` if a merge of the copy was recorded: whether the library is as before it, or something else
 * @throws if the mark cannot be saved
 */
export async function ignoreConflictCopy(
  copy: ConflictCopy,
  options: FindConflictCopiesOptions,
  flags: { undo?: boolean; byName?: boolean } = {}
): Promise<{ undone?: "restored" | "changed" }> {
  const cachePath = getCachePath(options);
  let undone: "restored" | "changed" | undefined;
  await updateCache(cachePath, options, (file) => {
    if (flags.undo) {
      if (file.merges.some((record) => record.copy === copy.hash)) {
        const library = options.library?.getCurrentHash();
        undone = isBeforeMerge(file.merges, copy.hash, library) ? "restored" : "changed";
      }
      return undoMarks(file, copy, readBackups(dirname(cachePath)));
    }
    const { copies: cache } = file;
    const saved = cache[copy.name];
    const entry: CacheEntry =
      saved?.hash === copy.hash
        ? withoutMarks(saved)
        : { size: copy.size, mtimeMs: copy.mtimeMs, hash: copy.hash };
    if (flags.byName) {
      // Renewed if it lapsed: the user has seen that it holds most of the library
      const { ignoredLikeLibrary: _like, ...kept } = takeMarks(saved);
      cache[copy.name] = {
        ...entry,
        ...kept,
        ignoredByName: true,
        ...(copy.likeLibrary && { ignoredLikeLibrary: true }),
      };
    } else {
      cache[copy.name] = { ...entry, ...takeMarks(saved), ignoredHash: copy.hash };
    }
    return file;
  });
  return undone ? { undone } : {};
}

/**
 * Remember that this content of a copy was merged into the library: it is not told about or merged
 * again until it changes.
 *
 * @param merge - The library before the run of merges that this one belongs to, and after this one
 * @throws if the mark cannot be saved
 */
export async function markConflictCopyMerged(
  copy: ConflictCopy,
  options: FindConflictCopiesOptions,
  merge: MergeOrigin & Pick<MergeRecord, "result">
): Promise<void> {
  await updateCache(getCachePath(options), options, ({ copies: cache, merges }) => {
    const saved = cache[copy.name] ?? { size: copy.size, mtimeMs: copy.mtimeMs, hash: copy.hash };
    cache[copy.name] = { ...saved, mergedHash: copy.hash };
    return { copies: cache, merges: addMergeRecord(merges, { copy: copy.hash, ...merge }) };
  });
}

/**
 * Forget a file that has been set aside, marks included: a sync client reuses names, such as
 * OneDrive's `library-<computer>.json`, and a new copy under the name must be told about. The record of its
 * merge stays, for when the merge is undone.
 *
 * @throws if the cache cannot be changed
 */
export async function forgetConflictCopy(
  copy: Pick<ConflictCopy, "name" | "hash">,
  options: FindConflictCopiesOptions
): Promise<void> {
  await updateCache(getCachePath(options), options, (file) => {
    removeMergedMark(file.copies, copy);
    delete file.copies[copy.name];
    return file;
  });
}

/** The merges made on this computer, and which of them were undone */
export async function readMergeRecords(
  libraryPath: string,
  backupDirectory: string
): Promise<MergeRecord[]> {
  const path = getCachePath({ libraryPath, backupDirectory });
  return (await readCache(path, defaultFileSystem)).merges;
}
