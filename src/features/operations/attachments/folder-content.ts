/**
 * Reading the folder of a reference for `attach sync`: what cannot be read is told apart from what is
 * not there (#200).
 */

import { lstat, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { describeProblem } from "../../attachments/cleanup.js";
import { isWorkingName } from "../../attachments/file-steps.js";

/** An entry of the folder of which sync cannot tell whether it is a file, such as a broken link */
export interface UnreadableEntry {
  filename: string;
  /** In words for the user */
  reason: string;
}

export interface FolderContent {
  /** All names in the folder, also of folders and unreadable entries */
  names: string[];
  files: string[];
  unreadable: UnreadableEntry[];
}

/** The folder is there, but cannot be read. */
export class UnreadableFolderError extends Error {
  constructor(directory: string, reason: string, options?: ErrorOptions) {
    super(`Cannot read the attachments directory ${directory}: ${reason}`, options);
    this.name = "UnreadableFolderError";
  }
}

const codeOf = (error: unknown) => (error as NodeJS.ErrnoException | undefined)?.code;
const isNotFound = (error: unknown) => ["ENOENT", "ENOTDIR"].includes(codeOf(error) ?? "");

async function isLink(path: string): Promise<boolean> {
  return lstat(path).then(
    (stats) => stats.isSymbolicLink(),
    () => false
  );
}

/** Why `stat` failed. For a link whose target is not there, "not found" would mislead. */
async function describeStatError(path: string, error: unknown): Promise<string> {
  if (isNotFound(error) && (await isLink(path))) return "a broken link";
  return describeProblem(error);
}

/** By code unit of the names in NFC, then of the names as they are */
function compareNames(a: string, b: string): number {
  const [nfcA, nfcB] = [a.normalize("NFC"), b.normalize("NFC")];
  if (nfcA !== nfcB) return nfcA < nfcB ? -1 : 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * List the names in the folder.
 * @param directory - How the folder is called in the error
 * @returns `undefined` if there is no such folder
 * @throws UnreadableFolderError
 */
export async function listFolder(
  dirPath: string,
  directory: string
): Promise<string[] | undefined> {
  try {
    return await readdir(dirPath);
  } catch (error) {
    if (codeOf(error) === "ENOENT" && !(await isLink(dirPath))) return undefined;
    const reason =
      codeOf(error) === "ENOTDIR" ? "it is not a folder" : await describeStatError(dirPath, error);
    throw new UnreadableFolderError(directory, reason, { cause: error });
  }
}

/**
 * Read the folder. Files that other commands are adding or deleting are left out.
 * @returns `undefined` if there is no such folder
 * @throws UnreadableFolderError
 */
export async function readFolder(
  dirPath: string,
  directory: string
): Promise<FolderContent | undefined> {
  const listed = await listFolder(dirPath, directory);
  if (!listed) return undefined;
  // In the same order on every system; macOS may give the names in NFD
  const names = listed.filter((name) => !isWorkingName(name)).sort(compareNames);
  const content: FolderContent = { names, files: [], unreadable: [] };
  const notFound = new Set<string>();
  for (const name of names) {
    const path = join(dirPath, name);
    try {
      if ((await stat(path)).isFile()) content.files.push(name);
    } catch (error) {
      if (isNotFound(error)) notFound.add(name);
      content.unreadable.push({ filename: name, reason: await describeStatError(path, error) });
    }
  }
  if (notFound.size === 0) return content;

  // Those that were deleted since the folder was listed are simply not there
  const listedNow = await listFolder(dirPath, directory);
  if (!listedNow) return undefined;
  const isGone = (name: string) => notFound.has(name) && !listedNow.includes(name);
  return {
    names: names.filter((name) => !isGone(name)),
    files: content.files,
    unreadable: content.unreadable.filter(({ filename }) => !isGone(filename)),
  };
}
