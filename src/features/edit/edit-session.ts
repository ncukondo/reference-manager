import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { getPaths } from "../../config/paths.js";

/**
 * Edit session manager for handling temporary file creation,
 * editor invocation, and cleanup.
 */
export type EditFormat = "yaml" | "json";

export interface EditSessionOptions {
  format: EditFormat;
  editor: string;
}

/** How long a text that `ref edit` kept stays, counted from its last change */
export const KEEP_EDIT_TEXT_DAYS = 7;

const DAY_MS = 24 * 60 * 60 * 1000;
const EDIT_TEXT_NAME = /^ref-edit-.*\.(yaml|json)$/;

/** The folder of the texts cannot be made or used. */
export class EditTextError extends Error {}

/**
 * The folder of the texts to edit, and of those kept because they were not saved: `edit/` in the
 * cache folder of the account (XDG_CACHE_HOME on Linux, ~/Library/Caches on macOS, %LOCALAPPDATA%
 * on Windows), not in the temp directory, which accounts can share.
 */
export function getEditTextDirectory(): string {
  return path.join(getPaths().cache, "edit");
}

/** Problems of the file system in words: Node's messages name the system call */
const FOLDER_PROBLEMS: Record<string, string> = {
  ENOTDIR: "a part of its path is a file, not a folder",
  EEXIST: "a file of that name is in the way",
  EACCES: "permission denied",
  EPERM: "permission denied",
  EROFS: "the drive is read-only",
  ENOSPC: "the drive is full",
  ELOOP: "a symbolic link leads back to itself",
  EIO: "the drive reported an error",
};

/** The error of the file system in words, as an EditTextError */
function editTextError(error: unknown, directory: string): EditTextError {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  const problem =
    (code && FOLDER_PROBLEMS[code]) ??
    (code ? `system error ${code}` : error instanceof Error ? error.message : String(error));
  return new EditTextError(`Cannot keep the text to edit in ${directory}: ${problem}`);
}

/**
 * Creates the folder of the texts for this account only (0700), or makes the one there so.
 * Returns the folder.
 */
export function prepareEditTextDirectory(directory = getEditTextDirectory()): string {
  try {
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    // Windows has no such modes; the folder is under the account's own profile there
    if (process.platform !== "win32") fs.chmodSync(directory, 0o700);
  } catch (error) {
    throw editTextError(error, directory);
  }
  return directory;
}

/**
 * Deletes the texts last changed more than KEEP_EDIT_TEXT_DAYS ago, before `ref edit` makes a new
 * one. A text that cannot be deleted (open in an editor on Windows) is tried again next time.
 * Returns the paths of those deleted.
 */
export function removeOldEditTexts(directory: string, now = Date.now()): string[] {
  let names: string[];
  try {
    names = fs.readdirSync(directory);
  } catch {
    return [];
  }
  const removed: string[] = [];
  for (const name of names.filter((name) => EDIT_TEXT_NAME.test(name))) {
    const filePath = path.join(directory, name);
    try {
      const stats = fs.statSync(filePath);
      if (!stats.isFile() || now - stats.mtimeMs <= KEEP_EDIT_TEXT_DAYS * DAY_MS) continue;
      fs.unlinkSync(filePath);
      removed.push(filePath);
    } catch {
      // Deleted meanwhile, or in use
    }
  }
  return removed;
}

/**
 * Creates a temporary file for editing.
 */
export function createTempFile(
  content: string,
  format: EditFormat,
  directory = prepareEditTextDirectory()
): string {
  const extension = format === "yaml" ? ".yaml" : ".json";
  // The random part keeps edits started in the same millisecond apart; "wx" never takes a file
  // that exists, which another edit may still be using
  for (;;) {
    const fileName = `ref-edit-${Date.now()}-${randomBytes(4).toString("hex")}${extension}`;
    const filePath = path.join(directory, fileName);
    try {
      fs.writeFileSync(filePath, content, { encoding: "utf-8", flag: "wx", mode: 0o600 });
      return filePath;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw editTextError(error, directory);
    }
  }
}

/**
 * Opens the editor and waits for it to exit.
 */
export function openEditor(editor: string, filePath: string): number {
  // Use shell: true with command string to avoid DEP0190 warning
  // The filePath is quoted to handle paths with spaces
  const command = `${editor} "${filePath}"`;
  const result = spawnSync(command, {
    stdio: "inherit",
    shell: true,
  });

  return result.status ?? 1;
}

/**
 * Reads content from the temporary file.
 */
export function readTempFile(filePath: string): string {
  return fs.readFileSync(filePath, "utf-8");
}

/**
 * Writes content to an existing temporary file.
 */
export function writeTempFile(filePath: string, content: string): void {
  fs.writeFileSync(filePath, content, "utf-8");
}

/**
 * Deletes the temporary file.
 */
export function deleteTempFile(filePath: string): void {
  try {
    fs.unlinkSync(filePath);
  } catch {
    // Ignore if file doesn't exist
  }
}
