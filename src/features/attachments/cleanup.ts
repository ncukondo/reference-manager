/**
 * What happens to the attachment files of a reference that has been removed.
 *
 * `library.json` can be edited by hand or by other tools, so the recorded folder and file names are
 * not trusted: a file is deleted only if it is certain to belong to the removed reference alone.
 * Everything else is kept and reported. See spec/features/attachments.md.
 */

import { lstat, readdir, realpath, rename, rmdir, unlink } from "node:fs/promises";
import path from "node:path";
import type { Config } from "../../config/schema.js";
import type { CslItem } from "../../core/csl-json/types.js";
import { InterruptedError } from "../../core/interrupted-error.js";
import { normalizePathForOutput } from "../../utils/path.js";
import { generateDirectoryName } from "./directory.js";
import { FilesNotAnsweringError, TimeLimit, asideName, renameIfFree } from "./file-steps.js";

const NOT_RECORDED = "not recorded as an attachment";
const NOT_PLAIN = "not a plain file name";
const NOT_FOUND = "not found";
const NOT_INSIDE = "the recorded folder is not a folder inside the attachments directory";
const SYMLINK = "the folder is reached through a symbolic link";
const REPLACED = "the folder was replaced during the deletion";
const UNREACHABLE = "the attachments directory cannot be reached";
const CHANGING = "the library was changed again and again during the deletion";
/** How often the files are checked again because the library changed after the checks */
const MAX_RECHECKS = 3;

/** A file (or, with a trailing slash, a folder) that is still on disk. */
export interface KeptAttachment {
  /** Name relative to the folder of the reference */
  filename: string;
  /** Why it stays. Absent if deleting it was simply not requested */
  reason?: string;
}

/** A recorded file that was not found or could not be checked. It may still exist. */
export interface UnverifiedAttachment {
  filename: string;
  reason: string;
}

/** What became of the attachments of a removed reference. */
export interface AttachmentCleanupResult {
  /** Absolute path of the folder of the reference */
  directory: string;
  /** Names of the deleted files */
  deleted: string[];
  /** What is left in the folder */
  kept: KeptAttachment[];
  /** Recorded files that were neither deleted nor seen, e.g. because a drive is not connected */
  unverified: UnverifiedAttachment[];
}

/** Where the attachments are, and the library's own files, which are never deleted. */
export interface AttachmentLocations {
  /** Base directory (`attachments.directory` in the config) */
  attachmentsDirectory: string;
  libraryPath: string;
  backupDirectory: string;
}

export interface AttachmentCleanupOptions {
  locations: AttachmentLocations;
  /** Delete the files; otherwise only report them */
  deleteFiles: boolean;
  /** The references that remain in the library, as they are now */
  getOtherItems: () => Promise<CslItem[]>;
  /**
   * Runs `setAside` under the lock of the library if the library has not changed since the last
   * call of `getOtherItems()`, and resolves to false otherwise: then the files are checked again
   * (ADR-018, section 4). Without it, the files are set aside at once.
   */
  underLockIfUnchanged?: (setAside: () => Promise<void>) => Promise<boolean>;
}

export function getAttachmentLocations(config: Config): AttachmentLocations {
  return {
    attachmentsDirectory: config.attachments.directory,
    libraryPath: config.library,
    backupDirectory: config.backup.directory,
  };
}

/** Folder of a reference relative to the base: the recorded one, or else the default one. */
function folderNameOf(item: CslItem): string | undefined {
  const recorded = item.custom?.attachments?.directory;
  if (recorded !== undefined) return recorded;
  return item.custom?.uuid ? generateDirectoryName(item) : undefined;
}

/** Recorded file names. Nothing is assumed about them. */
export function getRecordedFilenames(item: CslItem): string[] {
  const files: unknown = item.custom?.attachments?.files;
  if (!Array.isArray(files)) return [];
  const names = files.map((file) => file?.filename).filter((name) => typeof name === "string");
  return [...new Set<string>(names)];
}

/** Nested folders are fine: an id such as `10.1000/xyz` creates one. */
function isPlainFolderPath(name: string): boolean {
  return (
    !path.isAbsolute(name) &&
    name.split(/[\\/]/).every((segment) => segment !== "" && segment !== "." && segment !== "..")
  );
}

function isPlainFileName(name: string): boolean {
  return name !== "" && name !== "." && name !== ".." && path.basename(name) === name;
}

/**
 * Key for comparing paths. Case and Unicode form are ignored whatever the file system does: taking
 * two folders for the same one only means that files are kept.
 */
function comparable(p: string): string {
  return path.resolve(p).normalize("NFC").toLowerCase();
}

function isInside(folder: string, parent: string): boolean {
  return comparable(folder).startsWith(comparable(parent) + path.sep);
}

function isSame(a: string, b: string): boolean {
  return comparable(a) === comparable(b);
}

const SYSTEM_ERRORS: Record<string, string> = {
  ENOENT: NOT_FOUND,
  ENOTDIR: NOT_FOUND,
  EACCES: "permission denied",
  EPERM: "permission denied",
  EBUSY: "in use by another program",
  EIO: "the drive reported an error",
  ELOOP: "a symbolic link leads back to itself",
  EROFS: "the drive is read-only",
};

/** The problem in words for the user. Messages of Node.js name system calls and code instead. */
export function describeProblem(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  if (error instanceof TypeError || error instanceof SyntaxError) return "unexpected data";
  // After the save: only the check was interrupted
  if (error instanceof InterruptedError) return `interrupted by ${error.signal}`;
  const { code } = error as NodeJS.ErrnoException;
  return code === undefined ? error.message : (SYSTEM_ERRORS[code] ?? `system error ${code}`);
}

/** Whether the error means that nothing can be at the path, as opposed to "could not check". */
function meansAbsent(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code ?? "";
  return ["ENOENT", "ENOTDIR", "ENAMETOOLONG", "ERR_INVALID_ARG_VALUE"].includes(code);
}

type Checked = "file" | "folder" | UnverifiedAttachment;

async function checkFile(directory: string, filename: string): Promise<Checked> {
  try {
    const stats = await lstat(path.join(directory, filename));
    return stats.isDirectory() ? "folder" : "file";
  } catch (error) {
    return {
      filename,
      reason: meansAbsent(error) ? NOT_FOUND : `could not be checked: ${describeProblem(error)}`,
    };
  }
}

/** Report recorded files that are not to be deleted. */
async function reportRecorded(
  result: AttachmentCleanupResult,
  filenames: string[],
  reason: string
): Promise<void> {
  for (const filename of filenames) {
    const checked = await checkFile(result.directory, filename);
    if (checked === "file") {
      result.kept.push({ filename, reason });
    } else if (checked !== "folder") {
      result.unverified.push(checked);
    }
  }
}

/** Real path of a folder below `base`, or undefined if a symbolic link leads to it. */
async function resolveWithoutLinks(base: string, folderName: string): Promise<string | undefined> {
  const realBase = await realpath(base);
  let current = realBase;
  for (const segment of folderName.split(/[\\/]/)) {
    current = path.join(current, segment);
    // Comparing paths is not enough: a link may differ from its target only in case
    if ((await lstat(current)).isSymbolicLink()) return undefined;
  }
  const real = await realpath(path.join(base, folderName));
  return isSame(real, path.join(realBase, folderName)) ? real : undefined;
}

/** Why nothing may be deleted, in words for the user. */
class Obstacle extends Error {}

interface UsedFolder {
  item: CslItem;
  /** Real path of the folder, or path of a symbolic link that leads to it */
  folder: string;
}

/** The user of a file or folder: a reference that has its files there, below it or behind it. */
function findUserOf(entryPath: string, used: UsedFolder[]): CslItem | undefined {
  return used.find(({ folder }) => isSame(folder, entryPath) || isInside(folder, entryPath))?.item;
}

/** Real path of a location below `base`, and of every symbolic link on the way to it. */
async function findPathsTo(base: string, location: string): Promise<string[]> {
  // From the configured base, as the other commands do: `..` leads elsewhere from the real one
  const target = path.join(base, location);
  const realBase = await realpath(base);
  const relative = path.relative(base, target);
  const real = await realpath(target).catch((error) => {
    if (meansAbsent(error)) return undefined;
    throw error;
  });
  if (relative.startsWith("..") || (real && isSame(real, path.join(realBase, relative)))) {
    return real ? [real] : [];
  }

  const links: string[] = [];
  let current = realBase;
  for (const segment of relative.split(path.sep)) {
    const next = path.join(current, segment);
    try {
      current = await realpath(next);
    } catch (error) {
      if (!meansAbsent(error)) throw error;
      // Possibly a link to a drive that is not connected
      return [...links, next];
    }
    if (!isSame(current, next)) links.push(next);
  }
  return [...links, current];
}

/**
 * Where the remaining references have their files.
 *
 * Paths are resolved on disk only if they can lead somewhere else than their name says. Doing so
 * for every reference would take one round trip each on a network drive.
 * @throws Obstacle if the folder of a reference cannot be determined
 */
async function findUsedFolders(base: string, others: CslItem[]): Promise<UsedFolder[]> {
  const realBase = await realpath(base);
  const links = new Set(
    (await readdir(realBase, { withFileTypes: true }))
      .filter((entry) => entry.isSymbolicLink())
      .map((entry) => comparable(path.join(realBase, entry.name)))
  );
  const isOwnName = (name: string) =>
    isPlainFileName(name) &&
    !links.has(comparable(path.join(realBase, name))) &&
    // Windows ignores trailing dots and spaces, and gives long names a short form such as LONG~1
    !/[. ]$|~\d/.test(name);

  const used: UsedFolder[] = [];
  for (const item of others) {
    try {
      const name = folderNameOf(item);
      if (name === undefined) continue;
      const elsewhere = getRecordedFilenames(item)
        .filter((filename) => !isPlainFileName(filename))
        .map((filename) => path.dirname(path.join(name, filename)));
      for (const location of [name, ...elsewhere]) {
        const paths = isOwnName(location)
          ? [path.join(realBase, location)]
          : await findPathsTo(base, location);
        used.push(...paths.map((folder) => ({ item, folder })));
      }
    } catch (error) {
      throw new Obstacle(
        `could not check whether [${item.id}] uses the folder: ${describeProblem(error)}`
      );
    }
  }
  return used;
}

async function realpathIfPossible(p: string): Promise<string> {
  return realpath(p).catch(() => path.resolve(p));
}

/** Files next to the library file (temporary files, copies) and backups are not attachments. */
async function findLibraryFiles(
  folder: string,
  { libraryPath, backupDirectory }: AttachmentLocations
): Promise<string | undefined> {
  // Empty when the caller does not know them
  const libraryPaths = libraryPath ? [libraryPath, await realpathIfPossible(libraryPath)] : [];
  for (const file of libraryPaths) {
    if (isSame(folder, await realpathIfPossible(path.dirname(file)))) {
      return "the folder holds the library file";
    }
  }
  if (!backupDirectory) return undefined;
  const backups = await realpathIfPossible(backupDirectory);
  return isSame(folder, backups) || isInside(folder, backups)
    ? "the folder holds the library backups"
    : undefined;
}

/** What may be deleted, after the checks without the lock. */
interface DeletionPlan {
  deletable: string[];
  failures: Map<string, string>;
  unverified: UnverifiedAttachment[];
}

/** Find the recorded files that may be deleted. */
async function planDeletion(
  folder: string,
  filenames: string[],
  used: UsedFolder[]
): Promise<DeletionPlan> {
  const plan: DeletionPlan = { deletable: [], failures: new Map(), unverified: [] };
  for (const filename of filenames) {
    // A symbolic link to the folder of another reference; listKept() tells whose it is
    if (findUserOf(path.join(folder, filename), used)) continue;
    const checked = await checkFile(folder, filename);
    if (checked === "folder") {
      plan.failures.set(filename, "a folder, not a file");
    } else if (checked !== "file") {
      plan.unverified.push(checked);
    } else {
      plan.deletable.push(filename);
    }
  }
  return plan;
}

/** The files that were set aside, and the one being set aside, with their new paths. */
interface SetAside {
  aside: Map<string, string>;
  renaming?: [filename: string, asidePath: string] | undefined;
}

/**
 * Under the lock: rename the files aside, checking the folder again before each one. Another `ref`
 * cannot record them meanwhile.
 */
async function setAside(
  folder: string,
  plan: DeletionPlan,
  isUnchanged: () => Promise<boolean>,
  limit: TimeLimit,
  progress: SetAside
): Promise<void> {
  for (const filename of plan.deletable) {
    if (!(await limit.run(isUnchanged))) {
      plan.failures.set(filename, REPLACED);
      continue;
    }
    const asidePath = path.join(folder, asideName());
    progress.renaming = [filename, asidePath];
    try {
      await limit.run(() => rename(path.join(folder, filename), asidePath));
      progress.aside.set(filename, asidePath);
    } catch (error) {
      if (error instanceof FilesNotAnsweringError) throw error;
      plan.failures.set(filename, `could not be deleted: ${describeProblem(error)}`);
    }
    progress.renaming = undefined;
  }
}

/** After a folder did not answer: where the files that were being deleted are now. */
function reportSetAside(
  { aside, renaming }: SetAside,
  error: FilesNotAnsweringError,
  result: AttachmentCleanupResult
): void {
  const problem = describeProblem(error);
  for (const [filename, asidePath] of aside) {
    result.unverified.push({
      filename,
      reason: `renamed ${asidePath}, and not deleted: ${problem}`,
    });
  }
  if (renaming) {
    const [filename, asidePath] = renaming;
    const reason = `maybe renamed ${asidePath}, and not deleted: ${problem}`;
    result.unverified.push({ filename, reason });
  }
}

/** Give a file that was set aside its name again, or say what it is called now. */
async function putBack(asidePath: string, filePath: string, reason: string): Promise<string> {
  try {
    await renameIfFree(asidePath, filePath);
    return reason;
  } catch {
    return `${reason}; the file was renamed ${path.basename(asidePath)}`;
  }
}

/** After the lock: delete the files that were set aside. */
async function deleteSetAside(
  folder: string,
  aside: Map<string, string>,
  isUnchanged: () => Promise<boolean>,
  plan: DeletionPlan,
  result: AttachmentCleanupResult
): Promise<void> {
  for (const [filename, asidePath] of aside) {
    const filePath = path.join(folder, filename);
    if (!(await isUnchanged())) {
      plan.failures.set(filename, await putBack(asidePath, filePath, REPLACED));
      continue;
    }
    try {
      // For a symbolic link this removes the link, never the file it points to
      await unlink(asidePath);
      result.deleted.push(filename);
    } catch (error) {
      const reason = `could not be deleted: ${describeProblem(error)}`;
      plan.failures.set(filename, await putBack(asidePath, filePath, reason));
    }
  }
}

/** List what is in the folder, with the reason why it is still there. */
async function listKept(
  folder: string,
  recorded: string[],
  failures: Map<string, string>,
  used: UsedFolder[]
): Promise<KeptAttachment[]> {
  const entries = await readdir(folder, { withFileTypes: true });
  return entries
    .map((entry) => {
      const user = findUserOf(path.join(folder, entry.name), used);
      const ownReason = recorded.includes(entry.name) ? failures.get(entry.name) : NOT_RECORDED;
      const reason = user ? `used by [${user.id}]` : ownReason;
      return {
        filename: entry.isDirectory() ? `${entry.name}/` : entry.name,
        ...(reason !== undefined && { reason }),
      };
    })
    .sort((a, b) => (a.filename < b.filename ? -1 : 1));
}

/** Read the remaining references and find out where they have their files. */
async function readUsedFolders(options: AttachmentCleanupOptions): Promise<UsedFolder[]> {
  let others: CslItem[];
  try {
    others = await options.getOtherItems();
    // Not assumed to be valid
    if (!Array.isArray(others) || others.some((item) => !(item instanceof Object))) {
      throw new TypeError("not a list of references");
    }
  } catch (error) {
    throw new Obstacle(
      `could not check whether other references use the folder: ${describeProblem(error)}`
    );
  }
  return findUsedFolders(options.locations.attachmentsDirectory, others);
}

/** The folder that may be cleaned up, or the reason why nothing in it may be deleted. */
async function findOwnFolder(
  folderName: string,
  options: AttachmentCleanupOptions
): Promise<{ folder: string; used: UsedFolder[] } | { obstacle: string }> {
  try {
    // Reading the references can take a while, so the folder is examined after it
    const used = await readUsedFolders(options);
    const folder = await resolveWithoutLinks(options.locations.attachmentsDirectory, folderName);
    if (folder === undefined) return { obstacle: SYMLINK };

    const user = used.find((u) => isSame(u.folder, folder));
    if (user) return { obstacle: `the folder is also used by [${user.item.id}]` };

    const libraryFiles = await findLibraryFiles(folder, options.locations);
    return libraryFiles ? { obstacle: libraryFiles } : { folder, used };
  } catch (error) {
    return {
      obstacle:
        error instanceof Obstacle
          ? error.message
          : `the folder could not be checked: ${describeProblem(error)}`,
    };
  }
}

/** Why the folder cannot be examined at all, or undefined if it is there. */
async function findAccessProblem(base: string, directory: string): Promise<string | undefined> {
  try {
    await realpath(base);
  } catch (error) {
    return meansAbsent(error) ? UNREACHABLE : `${UNREACHABLE}: ${describeProblem(error)}`;
  }
  try {
    await realpath(directory);
    return undefined;
  } catch (error) {
    return meansAbsent(error) ? NOT_FOUND : `could not be checked: ${describeProblem(error)}`;
  }
}

async function cleanUpFolder(
  folderName: string,
  recorded: string[],
  options: AttachmentCleanupOptions,
  result: AttachmentCleanupResult
): Promise<void> {
  const base = options.locations.attachmentsDirectory;
  if (!isPlainFolderPath(folderName)) {
    return reportRecorded(result, recorded, NOT_INSIDE);
  }
  const problem = await findAccessProblem(base, result.directory);
  if (problem !== undefined) {
    result.unverified.push(...recorded.map((filename) => ({ filename, reason: problem })));
    return;
  }

  const plain = recorded.filter(isPlainFileName);
  let failures = new Map<string, string>();
  let own: Awaited<ReturnType<typeof findOwnFolder>>;
  for (let checks = 0; ; checks++) {
    own = await findOwnFolder(folderName, options);
    if ("obstacle" in own) {
      // The folder may hold files of others, so only the recorded ones are listed
      return reportRecorded(result, recorded, own.obstacle);
    }
    if (!options.deleteFiles) break;
    const deletion = await deleteInFolder(base, folderName, plain, own, options, result);
    if (deletion === "changed" && checks < MAX_RECHECKS) continue;
    failures = deletion === "changed" ? keepAll(plain, CHANGING) : deletion;
    break;
  }

  const { folder, used } = own;
  await reportRest(folder, recorded, plain, failures, used, options, result);
}

const keepAll = (filenames: string[], reason: string) =>
  new Map(filenames.map((filename) => [filename, reason]));

/**
 * Check the files, set them aside under the lock if the library has not changed since the checks,
 * and delete them (ADR-018, section 4).
 * @returns Why files could not be deleted, or "changed" if the library changed after the checks
 */
async function deleteInFolder(
  base: string,
  folderName: string,
  plain: string[],
  { folder, used }: { folder: string; used: UsedFolder[] },
  options: AttachmentCleanupOptions,
  result: AttachmentCleanupResult
): Promise<Map<string, string> | "changed"> {
  const isUnchanged = () =>
    resolveWithoutLinks(base, folderName).then(
      (now) => now === folder,
      () => false
    );
  const plan = await planDeletion(folder, plain, used);
  const limit = new TimeLimit(folder);
  const progress: SetAside = { aside: new Map() };
  const setAsideFiles = async () => {
    try {
      await setAside(folder, plan, isUnchanged, limit, progress);
    } catch (error) {
      if (error instanceof FilesNotAnsweringError) reportSetAside(progress, error, result);
      throw error;
    }
  };
  const isDone = options.underLockIfUnchanged
    ? await options.underLockIfUnchanged(setAsideFiles)
    : await setAsideFiles().then(() => true);
  if (!isDone) return "changed";

  result.unverified.push(...plan.unverified);
  await deleteSetAside(folder, progress.aside, isUnchanged, plan, result);
  // Succeeds only for an empty folder; what is left in it is reported below
  if (await isUnchanged()) await rmdir(folder).catch(() => {});
  return plan.failures;
}

/** Report what is left. */
async function reportRest(
  folder: string,
  recorded: string[],
  plain: string[],
  failures: Map<string, string>,
  used: UsedFolder[],
  options: AttachmentCleanupOptions,
  result: AttachmentCleanupResult
): Promise<void> {
  const rest = plain.filter((filename) => !result.deleted.includes(filename));
  if ([...failures.values()].includes(REPLACED)) {
    const reasonOf = (filename: string) => failures.get(filename) ?? REPLACED;
    result.kept.push(...rest.map((filename) => ({ filename, reason: reasonOf(filename) })));
    return;
  }
  try {
    result.kept.push(...(await listKept(folder, plain, failures, used)));
  } catch (error) {
    if (!meansAbsent(error)) {
      await reportRecorded(result, rest, `the folder cannot be listed: ${describeProblem(error)}`);
    }
  }
  if (!options.deleteFiles) {
    const checks = await Promise.all(rest.map((filename) => checkFile(folder, filename)));
    result.unverified.push(...checks.filter((checked) => typeof checked === "object"));
  }
  const notPlain = recorded.filter((filename) => !isPlainFileName(filename));
  await reportRecorded(result, notPlain, NOT_PLAIN);
}

/**
 * Delete or report the attachments of a reference that is no longer in the library.
 * Call only after the removal has been saved.
 *
 * Never throws: the reference is gone by now, so a problem with its files is reported as files that
 * were kept or not confirmed, not as a failed removal.
 * @returns undefined if there is nothing to report
 */
export async function cleanUpAttachments(
  item: CslItem,
  options: AttachmentCleanupOptions
): Promise<AttachmentCleanupResult | undefined> {
  const base = path.resolve(options.locations.attachmentsDirectory);
  const result: AttachmentCleanupResult = {
    directory: base,
    deleted: [],
    kept: [],
    unverified: [],
  };
  const recorded = getRecordedFilenames(item);
  try {
    const folderName = folderNameOf(item);
    if (folderName === undefined) return undefined;
    result.directory = path.join(base, folderName);
    await cleanUpFolder(folderName, recorded, options, result);
  } catch (error) {
    const reported = new Set([
      ...result.deleted,
      ...[...result.kept, ...result.unverified].map((file) => file.filename),
    ]);
    const reason = `could not be checked: ${describeProblem(error)}`;
    result.unverified.push(
      ...recorded.filter((name) => !reported.has(name)).map((filename) => ({ filename, reason }))
    );
  }
  if (result.deleted.length + result.kept.length + result.unverified.length === 0) {
    return undefined;
  }
  return { ...result, directory: normalizePathForOutput(result.directory) };
}

function formatFiles(heading: string, files: KeptAttachment[]): string[] {
  if (files.length === 0) return [];
  const lines = files.map(({ filename, reason }) =>
    reason ? `  ${filename} (${reason})` : `  ${filename}`
  );
  return [heading, ...lines];
}

/** Text for the user about deleted and remaining files. */
export function formatAttachmentCleanup(result: AttachmentCleanupResult): string {
  const deleted = result.deleted.map((filename) => ({ filename }));
  return [
    ...formatFiles(`Deleted attachments in ${result.directory}:`, deleted),
    ...formatFiles(`Files left in ${result.directory}:`, result.kept),
    ...formatFiles(
      `Recorded attachments that could not be confirmed in ${result.directory}:`,
      result.unverified
    ),
  ].join("\n");
}
