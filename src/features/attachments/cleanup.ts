/**
 * What happens to the attachment files of a reference that has been removed.
 *
 * `library.json` can be edited by hand or by other tools, so the recorded folder and file names are
 * not trusted: a file is deleted only if it is certain to belong to the removed reference alone.
 * Everything else is kept and reported. See spec/features/attachments.md.
 */

import { lstat, readdir, realpath, rmdir, unlink } from "node:fs/promises";
import path from "node:path";
import type { CslItem } from "../../core/csl-json/types.js";
import { normalizePathForOutput } from "../../utils/path.js";
import { generateDirectoryName } from "./directory.js";

const NOT_RECORDED = "not recorded as an attachment";
const NOT_PLAIN = "not a plain file name";
const NOT_INSIDE = "the recorded folder is not a folder inside the attachments directory";
const SYMLINK = "the folder is reached through a symbolic link";

/** A file (or, with a trailing slash, a folder) that is still on disk. */
export interface KeptAttachment {
  /** Name relative to the folder of the reference */
  filename: string;
  /** Why it stays. Absent if deleting it was simply not requested */
  reason?: string;
}

/** What became of the attachments of a removed reference. */
export interface AttachmentCleanupResult {
  /** Absolute path of the folder of the reference */
  directory: string;
  /** Names of the deleted files */
  deleted: string[];
  /** What is left in the folder */
  kept: KeptAttachment[];
}

export interface AttachmentCleanupOptions {
  /** Base directory (`attachments.directory` in the config) */
  attachmentsDirectory: string;
  /** Delete the files; otherwise only report them */
  deleteFiles: boolean;
  /** The references that remain in the library */
  getOtherItems: () => Promise<CslItem[]>;
}

/** Folder of a reference relative to the base: the recorded one, or else the default one. */
function folderNameOf(item: CslItem): string | undefined {
  const recorded = item.custom?.attachments?.directory;
  if (recorded !== undefined) return recorded;
  return item.custom?.uuid ? generateDirectoryName(item) : undefined;
}

function fileNamesOf(item: CslItem): string[] {
  return item.custom?.attachments?.files.map((file) => file.filename) ?? [];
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

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException).code;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Whether something other than a folder is there, or may be: if in doubt, it is reported. */
async function isFilePresent(file: string): Promise<boolean> {
  try {
    return !(await lstat(file)).isDirectory();
  } catch (error) {
    const absent = ["ENOENT", "ENOTDIR", "ENAMETOOLONG", "ERR_INVALID_ARG_VALUE"];
    return !absent.includes(errorCode(error) ?? "");
  }
}

async function keepPresent(
  directory: string,
  filenames: string[],
  reason: string
): Promise<KeptAttachment[]> {
  const kept: KeptAttachment[] = [];
  for (const filename of filenames) {
    if (await isFilePresent(path.join(directory, filename))) kept.push({ filename, reason });
  }
  return kept;
}

/**
 * Find a remaining reference whose files are in `folder` (a real path).
 *
 * Paths are resolved on disk only where a symbolic link can be involved. Doing so for every
 * reference would take one round trip each on a network drive.
 */
async function findOtherUser(
  folder: string,
  base: string,
  others: CslItem[]
): Promise<CslItem | undefined> {
  const target = comparable(folder);
  const links = new Set(
    (await readdir(base, { withFileTypes: true }))
      .filter((entry) => entry.isSymbolicLink())
      .map((entry) => comparable(path.join(base, entry.name)))
  );

  const isTarget = async (location: string): Promise<boolean> => {
    if (comparable(location) === target) return true;
    if (path.dirname(location) === base && !links.has(comparable(location))) return false;
    return realpath(location).then(
      (real) => comparable(real) === target,
      () => false
    );
  };

  for (const item of others) {
    const name = folderNameOf(item);
    if (name === undefined) continue;
    const locations = [
      name,
      ...fileNamesOf(item)
        .filter((filename) => !isPlainFileName(filename))
        .map((filename) => path.dirname(path.join(name, filename))),
    ];
    for (const location of locations) {
      if (await isTarget(path.resolve(path.join(base, location)))) return item;
    }
  }
  return undefined;
}

/**
 * Why nothing in the folder may be deleted, or undefined if its own files may be.
 * @param real - Real path of the folder
 */
async function findObstacle(
  real: string,
  base: string,
  folderName: string,
  getOtherItems: () => Promise<CslItem[]>
): Promise<string | undefined> {
  const realBase = await realpath(base);
  if (comparable(real) !== comparable(path.join(realBase, folderName))) return SYMLINK;

  const other = await findOtherUser(real, realBase, await getOtherItems());
  return other && `the folder is also used by [${other.id}]`;
}

async function deleteFiles(
  directory: string,
  filenames: string[]
): Promise<{ deleted: string[]; failures: Map<string, string> }> {
  const deleted: string[] = [];
  const failures = new Map<string, string>();
  for (const filename of filenames) {
    const file = path.join(directory, filename);
    try {
      if ((await lstat(file)).isDirectory()) {
        failures.set(filename, "a folder");
        continue;
      }
      // For a symbolic link this removes the link, never the file it points to
      await unlink(file);
      deleted.push(filename);
    } catch (error) {
      if (errorCode(error) !== "ENOENT") failures.set(filename, messageOf(error));
    }
  }
  return { deleted, failures };
}

/** List what is in the folder, with the reason why it is still there. */
async function listKept(
  directory: string,
  recorded: string[],
  failures: Map<string, string>
): Promise<KeptAttachment[]> {
  let entries: Awaited<ReturnType<typeof readFolder>>;
  try {
    entries = await readFolder(directory);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return [];
    // The folder cannot be listed: report at least the recorded files
    return keepPresent(directory, recorded, messageOf(error));
  }
  return entries
    .map((entry) => {
      const reason = recorded.includes(entry.name) ? failures.get(entry.name) : NOT_RECORDED;
      return {
        filename: entry.isDirectory() ? `${entry.name}/` : entry.name,
        ...(reason !== undefined && { reason }),
      };
    })
    .sort((a, b) => (a.filename < b.filename ? -1 : 1));
}

function readFolder(directory: string) {
  return readdir(directory, { withFileTypes: true });
}

/**
 * Delete or report the attachments of a reference that is no longer in the library.
 * Call only after the removal has been saved.
 *
 * Never throws: the reference is gone by now, so a problem with its files is reported as files that
 * were kept, not as a failed removal.
 * @returns undefined if there was nothing on disk
 */
export async function cleanUpAttachments(
  item: CslItem,
  options: AttachmentCleanupOptions
): Promise<AttachmentCleanupResult | undefined> {
  const folderName = folderNameOf(item);
  if (folderName === undefined) return undefined;

  const base = path.resolve(options.attachmentsDirectory);
  const directory = path.join(base, folderName);
  const recorded = [...new Set(fileNamesOf(item))];

  const resultOf = (deleted: string[], kept: KeptAttachment[]) =>
    deleted.length + kept.length > 0
      ? { directory: normalizePathForOutput(directory), deleted, kept }
      : undefined;

  let obstacle: string | undefined = NOT_INSIDE;
  if (isPlainFolderPath(folderName)) {
    try {
      const real = await realpath(directory).catch((error) => {
        if (errorCode(error) === "ENOENT") return undefined;
        throw error;
      });
      if (real === undefined) return undefined;
      obstacle = await findObstacle(real, base, folderName, options.getOtherItems);
    } catch (error) {
      obstacle = messageOf(error);
    }
  }
  if (obstacle !== undefined) {
    // The folder may hold files of others, so only the recorded ones are listed
    return resultOf([], await keepPresent(directory, recorded, obstacle));
  }

  const plain = recorded.filter(isPlainFileName);
  const { deleted, failures } = options.deleteFiles
    ? await deleteFiles(directory, plain)
    : { deleted: [], failures: new Map<string, string>() };
  if (options.deleteFiles) {
    // Succeeds only for an empty folder; what is left in it is reported below
    await rmdir(directory).catch(() => {});
  }

  const notPlain = recorded.filter((filename) => !isPlainFileName(filename));
  return resultOf(deleted, [
    ...(await listKept(directory, plain, failures)),
    ...(await keepPresent(directory, notPlain, NOT_PLAIN)),
  ]);
}

/** Text for the user about deleted and remaining files, shared by the CLI and the MCP server. */
export function formatAttachmentCleanup(result: AttachmentCleanupResult): string {
  const lines: string[] = [];
  if (result.deleted.length > 0) {
    lines.push(`Deleted attachments in ${result.directory}:`);
    lines.push(...result.deleted.map((filename) => `  ${filename}`));
  }
  if (result.kept.length > 0) {
    lines.push(`Files left in ${result.directory}:`);
    lines.push(
      ...result.kept.map(({ filename, reason }) =>
        reason ? `  ${filename} (${reason})` : `  ${filename}`
      )
    );
  }
  return lines.join("\n");
}
